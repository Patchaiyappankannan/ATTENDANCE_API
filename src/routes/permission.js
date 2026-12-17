const router = require('express').Router();
const dayjs = require('dayjs');
const { query } = require('../config/db');
const { auth, requireRole } = require('../middleware/auth');
const { wrap, isHR, getSettings } = require('../utils/helpers');
const { sendMail, row, wrapHtml } = require('../utils/mailer');

router.use(auth);

const PSEL = `SELECT p.Id, p.EmployeeId, e.Name EmployeeName, e.EmpCode, CONVERT(varchar(10),p.PermDate,23) PermDate,
  p.FromTime, p.ToTime, p.Hours, p.Reason, p.Status, p.ApproverRemark, p.CreatedAt
  FROM dbo.PermissionRequests p JOIN dbo.Employees e ON e.Id=p.EmployeeId`;

async function usedCount(empId, date) {
  const f = dayjs(date).startOf('month');
  const [u] = await query(
    `SELECT COUNT(*) c FROM dbo.PermissionRequests WHERE EmployeeId=@id AND Status IN ('PENDING','APPROVED')
     AND PermDate BETWEEN @f AND @t`,
    { id: empId, f: f.format('YYYY-MM-DD'), t: f.endOf('month').format('YYYY-MM-DD') });
  return u.c;
}

router.get('/summary', wrap(async (req, res) => {
  const s = await getSettings();
  res.json({ limit: Number(s.PERM_PER_MONTH), maxHours: Number(s.PERM_MAX_HOURS), used: await usedCount(req.user.id, dayjs()) });
}));

router.post('/apply', wrap(async (req, res) => {
  const { permDate, fromTime, toTime, reason } = req.body;
  if (!permDate || !fromTime || !toTime) return res.status(400).json({ message: 'Date, from time and to time are required' });
  const hours = Math.round((dayjs(`${permDate} ${toTime}`).diff(dayjs(`${permDate} ${fromTime}`), 'minute') / 60) * 100) / 100;
  if (hours <= 0) return res.status(400).json({ message: 'To time must be after from time' });

  const s = await getSettings();
  const maxH = Number(s.PERM_MAX_HOURS), limit = Number(s.PERM_PER_MONTH);
  if (hours > maxH) return res.status(400).json({ message: `Each permission can be maximum ${maxH} hour(s)` });
  const used = await usedCount(req.user.id, permDate);
  if (used >= limit) return res.status(400).json({ message: `Only ${limit} permissions are allowed per month. Already used/pending: ${used}` });

  const [ins] = await query(
    `INSERT INTO dbo.PermissionRequests (EmployeeId, PermDate, FromTime, ToTime, Hours, Reason)
     OUTPUT INSERTED.Id VALUES (@id,@d,@ft,@tt,@h,@r)`,
    { id: req.user.id, d: permDate, ft: fromTime, tt: toTime, h: hours, r: reason || null });

  const [mgr] = await query('SELECT m.Email FROM dbo.Employees e JOIN dbo.Employees m ON m.Id=e.ManagerId WHERE e.Id=@id', { id: req.user.id });
  sendMail({
    to: mgr ? mgr.Email : process.env.HR_EMAIL,
    subject: `Permission request from ${req.user.name} (${permDate})`,
    html: wrapHtml('New Permission Request', [
      row('Employee', req.user.name), row('Date', permDate), row('Time', `${fromTime} - ${toTime}`),
      row('Hours', hours), row('Reason', reason || '-'),
    ], `Please login to ${process.env.CLIENT_URL} to approve or reject.`),
  });
  res.json({ id: ins.Id, hours });
}));

router.get('/my', wrap(async (req, res) =>
  res.json(await query(`${PSEL} WHERE p.EmployeeId=@id ORDER BY p.CreatedAt DESC`, { id: req.user.id }))));

router.post('/:id/cancel', wrap(async (req, res) => {
  const [r] = await query('SELECT * FROM dbo.PermissionRequests WHERE Id=@id AND EmployeeId=@e', { id: req.params.id, e: req.user.id });
  if (!r) return res.status(404).json({ message: 'Not found' });
  if (r.Status !== 'PENDING') return res.status(400).json({ message: 'Only pending requests can be cancelled' });
  await query("UPDATE dbo.PermissionRequests SET Status='CANCELLED' WHERE Id=@id", { id: r.Id });
  res.json({ message: 'Cancelled' });
}));

router.get('/pending', requireRole('MANAGER', 'HR', 'ADMIN'), wrap(async (req, res) => {
  const scope = isHR(req.user.role) ? '' : 'AND e.ManagerId=@mid';
  res.json(await query(`${PSEL} WHERE p.Status='PENDING' ${scope} ORDER BY p.CreatedAt`, { mid: req.user.id }));
}));

router.post('/:id/decide', requireRole('MANAGER', 'HR', 'ADMIN'), wrap(async (req, res) => {
  const { decision, remark } = req.body;
  if (!['APPROVED', 'REJECTED'].includes(decision)) return res.status(400).json({ message: 'Invalid decision' });
  const [r] = await query(`SELECT p.*, e.ManagerId, e.Email FROM dbo.PermissionRequests p JOIN dbo.Employees e ON e.Id=p.EmployeeId WHERE p.Id=@id`,
    { id: req.params.id });
  if (!r) return res.status(404).json({ message: 'Not found' });
  if (r.Status !== 'PENDING') return res.status(400).json({ message: 'Already decided' });
  if (!isHR(req.user.role) && r.ManagerId !== req.user.id) return res.status(403).json({ message: 'Not your team member' });
  if (r.EmployeeId === req.user.id) return res.status(403).json({ message: 'You cannot approve your own request' });

  await query(`UPDATE dbo.PermissionRequests SET Status=@s, ApproverId=@a, ApproverRemark=@rm, DecidedAt=SYSDATETIME() WHERE Id=@id`,
    { s: decision, a: req.user.id, rm: remark || null, id: r.Id });
  sendMail({
    to: r.Email, subject: `Your permission request has been ${decision.toLowerCase()}`,
    html: wrapHtml(`Permission ${decision}`, [
      row('Date', dayjs(r.PermDate).format('YYYY-MM-DD')), row('Time', `${r.FromTime} - ${r.ToTime}`),
      row('By', req.user.name), row('Remark', remark || '-'),
    ]),
  });
  res.json({ message: `Permission ${decision.toLowerCase()}` });
}));

module.exports = router;
