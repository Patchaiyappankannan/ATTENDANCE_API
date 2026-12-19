const router = require('express').Router();
const dayjs = require('dayjs');
const { query } = require('../config/db');
const { auth, requireRole } = require('../middleware/auth');
const { wrap, isHR, getSettings, getBreaks, clientIp, parseIps, ipAllowed, parseWeekOff, timeToMin, netMinutes } = require('../utils/helpers');

router.use(auth);

const SEL = `SELECT Id, EmployeeId, CONVERT(varchar(10),WorkDate,23) WorkDate, Mode, CheckIn, CheckOut,
  WorkHours, Status, ArrivalType, IsLate, Remark FROM dbo.Attendance`;

async function graceUsed(empId, date) {
  const f = dayjs(date).startOf('month');
  const [r] = await query(
    `SELECT COUNT(*) c FROM dbo.Attendance WHERE EmployeeId=@id AND ArrivalType='GRACE' AND WorkDate BETWEEN @f AND @t`,
    { id: empId, f: f.format('YYYY-MM-DD'), t: f.endOf('month').format('YYYY-MM-DD') });
  return r.c;
}

function officeNetworkStatus(req, s) {
  const ips = parseIps(s.OFFICE_IPS);
  if (!ips.length) return 'NOT_CONFIGURED';
  return ipAllowed(clientIp(req), ips) ? 'OK' : 'OUTSIDE';
}

router.get('/today', wrap(async (req, res) => {
  const today = dayjs().format('YYYY-MM-DD');
  const s = await getSettings();
  const [record] = await query(`${SEL} WHERE EmployeeId=@id AND WorkDate=@d`, { id: req.user.id, d: today });
  const [holiday] = await query('SELECT Name FROM dbo.Holidays WHERE HolidayDate=@d', { d: today });
  const upcoming = await query(
    `SELECT TOP 3 CONVERT(varchar(10),HolidayDate,23) date, Name name FROM dbo.Holidays WHERE HolidayDate>@d ORDER BY HolidayDate`, { d: today });
  const breakRecords = record
    ? await query('SELECT Id, StartedAt, EndedAt FROM dbo.AttendanceBreaks WHERE AttendanceId=@id ORDER BY StartedAt', { id: record.Id })
    : [];
  res.json({
    record: record || null,
    info: {
      workStart: s.WORK_START, workEnd: s.WORK_END, graceEnd: s.GRACE_END, graceAllowed: Number(s.GRACE_PER_MONTH),
      graceUsed: await graceUsed(req.user.id, today), breaks: await getBreaks(), breakRecords,
      activeBreak: breakRecords.find((b) => !b.EndedAt) || null,
      holiday: holiday ? holiday.Name : null, upcomingHolidays: upcoming,
      officeNetwork: officeNetworkStatus(req, s), wfhLocationRequired: s.WFH_LOCATION_REQUIRED === '1',
    },
  });
}));

router.post('/checkin', wrap(async (req, res) => {
  const { mode, lat, lng } = req.body;
  if (!['OFFICE', 'WFH'].includes(mode)) return res.status(400).json({ message: 'Mode must be OFFICE or WFH' });
  const s = await getSettings();
  const now = dayjs();
  const today = now.format('YYYY-MM-DD');

  if (parseWeekOff(s.WEEK_OFF).includes(now.day())) return res.status(400).json({ message: 'Today is a week off' });
  const [hol] = await query('SELECT Name FROM dbo.Holidays WHERE HolidayDate=@d', { d: today });
  if (hol) return res.status(400).json({ message: `Today is a company holiday (${hol.Name})` });

  const [leave] = await query(
    `SELECT 1 x FROM dbo.LeaveRequests WHERE EmployeeId=@id AND Status='APPROVED' AND @d BETWEEN FromDate AND ToDate`,
    { id: req.user.id, d: today });
  if (leave) return res.status(400).json({ message: 'You are on approved leave today' });

  const [existing] = await query(`${SEL} WHERE EmployeeId=@id AND WorkDate=@d`, { id: req.user.id, d: today });
  if (existing && existing.CheckIn) {
    const [activeBreak] = await query(
      'SELECT Id FROM dbo.AttendanceBreaks WHERE AttendanceId=@id AND EndedAt IS NULL', { id: existing.Id });
    if (activeBreak) {
      await query('UPDATE dbo.AttendanceBreaks SET EndedAt=@at WHERE Id=@id', { id: activeBreak.Id, at: now.toDate() });
    } else if (existing.CheckOut) {
      await query(
        'INSERT INTO dbo.AttendanceBreaks (AttendanceId, StartedAt, EndedAt) VALUES (@id, @start, @end)',
        { id: existing.Id, start: existing.CheckOut, end: now.toDate() });
    } else {
      return res.status(400).json({ message: 'Already checked in today' });
    }
    const actualBreaks = await query(
      'SELECT StartedAt, EndedAt FROM dbo.AttendanceBreaks WHERE AttendanceId=@id AND EndedAt IS NOT NULL', { id: existing.Id });
    const hours = Math.round((netMinutes(existing.CheckIn, now, await getBreaks(), actualBreaks) / 60) * 100) / 100;
    await query('UPDATE dbo.Attendance SET CheckOut=NULL, WorkHours=@h WHERE Id=@id', { h: hours, id: existing.Id });
    const [updated] = await query(`${SEL} WHERE Id=@id`, { id: existing.Id });
    return res.json({ ...updated, breakEnded: true });
  }

  if (mode === 'OFFICE') {
    const st = officeNetworkStatus(req, s);
    if (st === 'NOT_CONFIGURED')
      return res.status(400).json({ message: 'Office network is not set up yet. Please ask the CEO / MD to add the office WiFi IP.' });
    if (st === 'OUTSIDE')
      return res.status(400).json({ message: 'Work From Office is allowed only on the office WiFi. You are on a different network (mobile data / other WiFi). Connect to office WiFi or choose WFH.' });
  }
  if (mode === 'WFH' && s.WFH_LOCATION_REQUIRED === '1' && (lat == null || lng == null))
    return res.status(400).json({ message: 'Location is required for WFH check-in. Please allow location access and try again.' });

  // Arrival: <= start = on time; <= grace end (and grace quota left) = grace; else late
  const nowMin = now.hour() * 60 + now.minute();
  let arrival = 'ON_TIME';
  if (nowMin > timeToMin(s.WORK_START)) {
    const used = await graceUsed(req.user.id, today);
    arrival = nowMin <= timeToMin(s.GRACE_END) && used < Number(s.GRACE_PER_MONTH) ? 'GRACE' : 'LATE';
  }
  const p = { id: req.user.id, d: today, mode, ci: now.toDate(), at: arrival, late: arrival === 'LATE' ? 1 : 0, lat: mode === 'WFH' ? lat ?? null : null, lng: mode === 'WFH' ? lng ?? null : null, ip: clientIp(req) };
  if (existing) {
    await query(`UPDATE dbo.Attendance SET Mode=@mode, CheckIn=@ci, ArrivalType=@at, IsLate=@late, Latitude=@lat, Longitude=@lng, IpAddress=@ip, Status='PRESENT'
                 WHERE Id=@aid`, { ...p, aid: existing.Id });
  } else {
    await query(`INSERT INTO dbo.Attendance (EmployeeId, WorkDate, Mode, CheckIn, ArrivalType, IsLate, Latitude, Longitude, IpAddress, Status)
                 VALUES (@id,@d,@mode,@ci,@at,@late,@lat,@lng,@ip,'PRESENT')`, p);
  }
  const [row] = await query(`${SEL} WHERE EmployeeId=@id AND WorkDate=@d`, { id: req.user.id, d: today });
  res.json(row);
}));

router.post('/checkout', wrap(async (req, res) => {
  const today = dayjs().format('YYYY-MM-DD');
  const [row] = await query(`${SEL} WHERE EmployeeId=@id AND WorkDate=@d`, { id: req.user.id, d: today });
  if (!row || !row.CheckIn) return res.status(400).json({ message: 'You have not checked in today' });
  if (row.CheckOut) return res.status(400).json({ message: 'Already checked out' });
  const [activeBreak] = await query('SELECT Id FROM dbo.AttendanceBreaks WHERE AttendanceId=@id AND EndedAt IS NULL', { id: row.Id });
  if (activeBreak) return res.status(400).json({ message: 'You are already checked out' });
  const out = dayjs();
  const breaks = await getBreaks();
  const actualBreaks = await query('SELECT StartedAt, EndedAt FROM dbo.AttendanceBreaks WHERE AttendanceId=@id AND EndedAt IS NOT NULL', { id: row.Id });
  const hours = Math.round((netMinutes(row.CheckIn, out, breaks, actualBreaks) / 60) * 100) / 100;
  const [started] = await query(
    'INSERT INTO dbo.AttendanceBreaks (AttendanceId, StartedAt) OUTPUT INSERTED.Id, INSERTED.StartedAt, INSERTED.EndedAt VALUES (@id, @at)',
    { id: row.Id, at: out.toDate() });
  await query('UPDATE dbo.Attendance SET CheckOut=@co, WorkHours=@h WHERE Id=@id', { co: out.toDate(), h: hours, id: row.Id });
  const [updated] = await query(`${SEL} WHERE Id=@id`, { id: row.Id });
  res.json({ ...updated, breakStarted: true, break: started });
}));

router.get('/my', wrap(async (req, res) => {
  const f = dayjs((req.query.month || dayjs().format('YYYY-MM')) + '-01');
  res.json(await query(`${SEL} WHERE EmployeeId=@id AND WorkDate BETWEEN @f AND @t ORDER BY WorkDate DESC`,
    { id: req.user.id, f: f.format('YYYY-MM-DD'), t: f.endOf('month').format('YYYY-MM-DD') }));
}));

router.get('/team', requireRole('MANAGER', 'HR', 'ADMIN'), wrap(async (req, res) => {
  const date = req.query.date || dayjs().format('YYYY-MM-DD');
  const scope = isHR(req.user.role) ? '' : 'AND e.ManagerId=@mid';
  res.json(await query(
    `SELECT e.Id EmployeeId, e.EmpCode, e.Name, a.Mode, a.CheckIn, a.CheckOut, a.WorkHours, a.IsLate, a.ArrivalType,
       COALESCE(a.Status, CASE WHEN EXISTS (SELECT 1 FROM dbo.LeaveRequests l WHERE l.EmployeeId=e.Id
         AND l.Status='APPROVED' AND @d BETWEEN l.FromDate AND l.ToDate) THEN 'LEAVE' ELSE 'NOT MARKED' END) Status
     FROM dbo.Employees e LEFT JOIN dbo.Attendance a ON a.EmployeeId=e.Id AND a.WorkDate=@d
     WHERE e.IsActive=1 AND e.Role NOT IN ('HR','ADMIN') ${scope} ORDER BY e.Name`,
    { d: date, mid: req.user.id }));
}));

module.exports = router;
