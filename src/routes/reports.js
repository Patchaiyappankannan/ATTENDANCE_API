const router = require('express').Router();
const dayjs = require('dayjs');
const ExcelJS = require('exceljs');
const { query } = require('../config/db');
const { auth, requireRole } = require('../middleware/auth');
const { wrap, isHR } = require('../utils/helpers');

router.use(auth, requireRole('MANAGER', 'HR', 'ADMIN'));

async function summary(month, user) {
  const f = dayjs(month + '-01');
  const scope = isHR(user.role) ? '' : 'AND e.ManagerId=@mid';
  return query(
    `SELECT e.Id, e.EmpCode, e.Name,
       SUM(CASE WHEN a.Status='PRESENT' AND a.Mode='OFFICE' THEN 1 ELSE 0 END) OfficeDays,
       SUM(CASE WHEN a.Status='PRESENT' AND a.Mode='WFH' THEN 1 ELSE 0 END) WfhDays,
       SUM(CASE WHEN a.Status='LEAVE' THEN 1 ELSE 0 END) LeaveDays,
       SUM(CASE WHEN a.Status='ABSENT' THEN 1 ELSE 0 END) AbsentDays,
       SUM(CASE WHEN a.ArrivalType='GRACE' THEN 1 ELSE 0 END) GraceDays,
       SUM(CASE WHEN a.IsLate=1 THEN 1 ELSE 0 END) LateMarks,
       ISNULL(SUM(a.WorkHours),0) TotalHours
     FROM dbo.Employees e
     LEFT JOIN dbo.Attendance a ON a.EmployeeId=e.Id AND a.WorkDate BETWEEN @f AND @t
     WHERE e.IsActive=1 AND e.Role NOT IN ('HR','ADMIN') ${scope}
     GROUP BY e.Id, e.EmpCode, e.Name ORDER BY e.Name`,
    { f: f.format('YYYY-MM-DD'), t: f.endOf('month').format('YYYY-MM-DD'), mid: user.id });
}

router.get('/attendance', wrap(async (req, res) =>
  res.json(await summary(req.query.month || dayjs().format('YYYY-MM'), req.user))));

router.get('/attendance/export', wrap(async (req, res) => {
  const month = req.query.month || dayjs().format('YYYY-MM');
  const f = dayjs(month + '-01');
  const data = await summary(month, req.user);
  const scope = req.isHR(user.role) ? '' : 'AND e.ManagerId=@mid';
  const daily = await query(
    `SELECT e.EmpCode, e.Name, CONVERT(varchar(10),a.WorkDate,23) WorkDate, a.Status, a.Mode,
       FORMAT(a.CheckIn,'HH:mm') CheckIn, FORMAT(a.CheckOut,'HH:mm') CheckOut, a.WorkHours, a.ArrivalType
     FROM dbo.Attendance a JOIN dbo.Employees e ON e.Id=a.EmployeeId
     WHERE a.WorkDate BETWEEN @f AND @t ${scope} ORDER BY e.Name, a.WorkDate`,
    { f: f.format('YYYY-MM-DD'), t: f.endOf('month').format('YYYY-MM-DD'), mid: req.user.id });

  const wb = new ExcelJS.Workbook();
  const s1 = wb.addWorksheet('Summary');
  s1.columns = [
    { header: 'Emp Code', key: 'EmpCode', width: 14 }, { header: 'Name', key: 'Name', width: 26 },
    { header: 'Office Days', key: 'OfficeDays', width: 13 }, { header: 'WFH Days', key: 'WfhDays', width: 11 },
    { header: 'Leave', key: 'LeaveDays', width: 9 }, { header: 'Absent', key: 'AbsentDays', width: 9 },
    { header: 'Grace Used', key: 'GraceDays', width: 11 }, { header: 'Late Marks', key: 'LateMarks', width: 11 }, { header: 'Total Hours', key: 'TotalHours', width: 12 },
  ];
  s1.addRows(data);
  const s2 = wb.addWorksheet('Daily');
  s2.columns = [
    { header: 'Emp Code', key: 'EmpCode', width: 14 }, { header: 'Name', key: 'Name', width: 26 },
    { header: 'Date', key: 'WorkDate', width: 13 }, { header: 'Status', key: 'Status', width: 11 },
    { header: 'Mode', key: 'Mode', width: 10 }, { header: 'Check In', key: 'CheckIn', width: 10 },
    { header: 'Check Out', key: 'CheckOut', width: 10 }, { header: 'Hours', key: 'WorkHours', width: 8 },
    { header: 'Arrival', key: 'ArrivalType', width: 10 },
  ];
  s2.addRows(daily);
  [s1, s2].forEach((ws) => { ws.getRow(1).font = { bold: true }; });

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename=attendance-${month}.xlsx`);
  await wb.xlsx.write(res);
  res.end();
}));

module.exports = router;
