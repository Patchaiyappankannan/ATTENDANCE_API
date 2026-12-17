const cron = require('node-cron');
const dayjs = require('dayjs');
const { query } = require('../config/db');
const { getSettings, parseWeekOff } = require('../utils/helpers');

function start() {
  // Every day 23:30 -> mark ABSENT for employees with no attendance / leave row
  cron.schedule('30 23 * * *', async () => {
    try {
      const s = await getSettings();
      const today = dayjs();
      if (parseWeekOff(s.WEEK_OFF).includes(today.day())) return;
      const d = today.format('YYYY-MM-DD');
      const [hol] = await query('SELECT 1 x FROM dbo.Holidays WHERE HolidayDate=@d', { d });
      if (hol) return; // company holiday - nobody is absent
      await query(
        `INSERT INTO dbo.Attendance (EmployeeId, WorkDate, Status)
         SELECT e.Id, @d, 'ABSENT' FROM dbo.Employees e
         WHERE e.IsActive=1 AND e.Role NOT IN ('HR','ADMIN')
           AND NOT EXISTS (SELECT 1 FROM dbo.Attendance a WHERE a.EmployeeId=e.Id AND a.WorkDate=@d)`, { d });
      console.log('[CRON] Absent marked for', d);
    } catch (e) { console.error('[CRON] absent job failed', e.message); }
  });

}

module.exports = { start };
