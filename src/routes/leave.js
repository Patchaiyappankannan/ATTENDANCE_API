const router = require('express').Router();
const dayjs = require('dayjs');
const { query } = require('../config/db');
const { auth, requireRole } = require('../middleware/auth');
const { wrap, isHR, getSettings, workingDays, parseWeekOff, holidaysBetween } = require('../utils/helpers');
const { sendMail, row, wrapHtml } = require('../utils/mailer');

router.use(auth);

const LSEL = `SELECT r.Id, r.EmployeeId, e.Name EmployeeName, e.EmpCode, t.Code LeaveCode, t.Name LeaveType, t.IsPaid,
  CONVERT(varchar(10),r.FromDate,23) FromDate, CONVERT(varchar(10),r.ToDate,23) ToDate, r.Days, r.Reason,
  r.Status, r.ApproverRemark, r.CreatedAt, r.DecidedAt
  FROM dbo.LeaveRequests r JOIN dbo.Employees e ON e.Id=r.EmployeeId JOIN dbo.LeaveTypes t ON t.Id=r.LeaveTypeId`;

const byMonth = (dates) => dates.reduce((m, d) => ((m[d.slice(0, 7)] = (m[d.slice(0, 7)] || 0) + 1), m), {});

// paid-leave days (pending + approved) already taken per month, within the given range
async function paidUsed(empId, from, to, s) {
  const rows = await query(
    `SELECT CONVERT(varchar(10),r.FromDate,23) f, CONVERT(varchar(10),r.ToDate,23) t
     FROM dbo.LeaveRequests r JOIN dbo.LeaveTypes t ON t.Id=r.LeaveTypeId
     WHERE r.EmployeeId=@id AND t.IsPaid=1 AND r.Status IN ('PENDING','APPROVED') AND r.ToDate>=@f AND r.FromDate<=@t`,
    { id: empId, f: dayjs(from).startOf('month').format('YYYY-MM-DD'), t: dayjs(to).endOf('month').format('YYYY-MM-DD') });
  const wo = parseWeekOff(s.WEEK_OFF), m = {};
  const hol = await holidaysBetween(dayjs(from).startOf('month').format('YYYY-MM-DD'), dayjs(to).endOf('month').format('YYYY-MM-DD'));
  rows.forEach((r) => workingDays(r.f, r.t, wo, hol).forEach((d) => { m[d.slice(0, 7)] = (m[d.slice(0, 7)] || 0) + 1; }));
  return m;
}

router.get('/types', wrap(async (_req, res) => res.json(await query('SELECT * FROM dbo.LeaveTypes'))));

// Monthly paid leave (CL or SL) quota
router.get('/balance', wrap(async (req, res) => {
  const s = await getSettings();
  const month = req.query.month || dayjs().format('YYYY-MM');
  const used = (await paidUsed(req.user.id, month + '-01', month + '-01', s))[month] || 0;
  const quota = Number(s.PAID_LEAVE_PER_MONTH);
  res.json({ month, quota, used, remaining: Math.max(0, quota - used) });
}));

router.post('/apply', wrap(async (req, res) => {
  const { leaveTypeId, fromDate, toDate, reason } = req.body;
  if (!leaveTypeId || !fromDate || !toDate) return res.status(400).json({ message: 'Leave type, from and to date are required' });
  if (dayjs(toDate).isBefore(dayjs(fromDate))) return res.status(400).json({ message: 'To date cannot be before from date' });

  const s = await getSettings();
  const dates = workingDays(fromDate, toDate, parseWeekOff(s.WEEK_OFF), await holidaysBetween(fromDate, toDate));
  if (!dates.length) return res.status(400).json({ message: 'Selected dates are all week-offs / holidays' });

  const [overlap] = await query(
    `SELECT 1 x FROM dbo.LeaveRequests WHERE EmployeeId=@id AND Status IN ('PENDING','APPROVED') AND FromDate<=@t AND ToDate>=@f`,
    { id: req.user.id, f: fromDate, t: toDate });
  if (overlap) return res.status(400).json({ message: 'You already have a leave request in these dates' });

  const [type] = await query('SELECT * FROM dbo.LeaveTypes WHERE Id=@id', { id: leaveTypeId });
  if (!type) return res.status(400).json({ message: 'Invalid leave type' });

  if (type.IsPaid) {
    const quota = Number(s.PAID_LEAVE_PER_MONTH);
    const used = await paidUsed(req.user.id, fromDate, toDate, s);
    for (const [m, n] of Object.entries(byMonth(dates))) {
      if ((used[m] || 0) + n > quota)
        return res.status(400).json({
          message: `Only ${quota} paid leave (CL/SL) is allowed per month. ${m}: already ${used[m] || 0}, requested ${n}. Apply Loss of Pay (LOP) for the extra day(s).`,
        });
    }
  }

  const [ins] = await query(
    `INSERT INTO dbo.LeaveRequests (EmployeeId, LeaveTypeId, FromDate, ToDate, Days, Reason)
     OUTPUT INSERTED.Id VALUES (@id,@lt,@f,@t,@days,@reason)`,
    { id: req.user.id, lt: leaveTypeId, f: fromDate, t: toDate, days: dates.length, reason: reason || null });

  const [mgr] = await query('SELECT m.Email FROM dbo.Employees e JOIN dbo.Employees m ON m.Id=e.ManagerId WHERE e.Id=@id', { id: req.user.id });
  sendMail({
    to: mgr ? mgr.Email : process.env.HR_EMAIL,
    subject: `Leave request from ${req.user.name} (${fromDate} to ${toDate})`,
    html: wrapHtml('New Leave Request', [
      row('Employee', req.user.name), row('Type', type.Name), row('From', fromDate), row('To', toDate),
      row('Days', dates.length), row('Reason', reason || '-'),
    ], `Please login to ${process.env.CLIENT_URL} to approve or reject.`),
  });
  res.json({ id: ins.Id, days: dates.length });
}));

router.get('/my', wrap(async (req, res) =>
  res.json(await query(`${LSEL} WHERE r.EmployeeId=@id ORDER BY r.CreatedAt DESC`, { id: req.user.id }))));

router.post('/:id/cancel', wrap(async (req, res) => {
  const [r] = await query('SELECT * FROM dbo.LeaveRequests WHERE Id=@id AND EmployeeId=@e', { id: req.params.id, e: req.user.id });
  if (!r) return res.status(404).json({ message: 'Not found' });
  if (r.Status !== 'PENDING') return res.status(400).json({ message: 'Only pending requests can be cancelled' });
  await query("UPDATE dbo.LeaveRequests SET Status='CANCELLED' WHERE Id=@id", { id: r.Id });
  res.json({ message: 'Cancelled' });
}));

router.get('/pending', requireRole('MANAGER', 'HR', 'ADMIN'), wrap(async (req, res) => {
  const scope = isHR(req.user.role) ? '' : 'AND e.ManagerId=@mid';
  res.json(await query(`${LSEL} WHERE r.Status='PENDING' ${scope} ORDER BY r.CreatedAt`, { mid: req.user.id }));
}));

router.post('/:id/decide', requireRole('MANAGER', 'HR', 'ADMIN'), wrap(async (req, res) => {
  const { decision, remark } = req.body;
  if (!['APPROVED', 'REJECTED'].includes(decision)) return res.status(400).json({ message: 'Invalid decision' });
  const [r] = await query(
    `SELECT r.*, e.ManagerId, e.Email, t.Name TypeName FROM dbo.LeaveRequests r
     JOIN dbo.Employees e ON e.Id=r.EmployeeId JOIN dbo.LeaveTypes t ON t.Id=r.LeaveTypeId WHERE r.Id=@id`, { id: req.params.id });
  if (!r) return res.status(404).json({ message: 'Not found' });
  if (r.Status !== 'PENDING') return res.status(400).json({ message: 'Already decided' });
  if (!isHR(req.user.role) && r.ManagerId !== req.user.id) return res.status(403).json({ message: 'Not your team member' });
  if (r.EmployeeId === req.user.id) return res.status(403).json({ message: 'You cannot approve your own request' });

  const fromDate = dayjs(r.FromDate).format('YYYY-MM-DD'), toDate = dayjs(r.ToDate).format('YYYY-MM-DD');
  await query(`UPDATE dbo.LeaveRequests SET Status=@s, ApproverId=@a, ApproverRemark=@rm, DecidedAt=SYSDATETIME() WHERE Id=@id`,
    { s: decision, a: req.user.id, rm: remark || null, id: r.Id });

  if (decision === 'APPROVED') {
    const s = await getSettings();
    for (const d of workingDays(fromDate, toDate, parseWeekOff(s.WEEK_OFF), await holidaysBetween(fromDate, toDate))) {
      await query(`IF NOT EXISTS (SELECT 1 FROM dbo.Attendance WHERE EmployeeId=@e AND WorkDate=@d)
                   INSERT INTO dbo.Attendance (EmployeeId, WorkDate, Status) VALUES (@e,@d,'LEAVE')`, { e: r.EmployeeId, d });
    }
  }
  sendMail({
    to: r.Email, subject: `Your leave request has been ${decision.toLowerCase()}`,
    html: wrapHtml(`Leave ${decision}`, [
      row('Type', r.TypeName), row('From', fromDate), row('To', toDate), row('Days', r.Days),
      row('Decided by', req.user.name), row('Remark', remark || '-'),
    ]),
  });
  res.json({ message: `Leave ${decision.toLowerCase()}` });
}));

module.exports = router;
