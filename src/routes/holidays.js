const router = require('express').Router();
const dayjs = require('dayjs');
const { query } = require('../config/db');
const { auth, requireRole } = require('../middleware/auth');
const { wrap } = require('../utils/helpers');

router.use(auth);

// Everyone can see the holiday list; only CEO/MD and HR can change it
router.get('/', wrap(async (req, res) => {
  const year = Number(req.query.year) || dayjs().year();
  res.json(await query(
    `SELECT Id, CONVERT(varchar(10),HolidayDate,23) HolidayDate, Name FROM dbo.Holidays
     WHERE YEAR(HolidayDate)=@y ORDER BY HolidayDate`, { y: year }));
}));

router.post('/', requireRole('ADMIN', 'HR'), wrap(async (req, res) => {
  const { date, name } = req.body;
  if (!date || !name || !name.trim()) return res.status(400).json({ message: 'Date and holiday name are required' });
  if (!dayjs(date).isValid()) return res.status(400).json({ message: 'Invalid date' });
  const [dup] = await query('SELECT 1 x FROM dbo.Holidays WHERE HolidayDate=@d', { d: date });
  if (dup) return res.status(400).json({ message: 'A holiday already exists on this date' });
  const [ins] = await query('INSERT INTO dbo.Holidays (HolidayDate, Name) OUTPUT INSERTED.Id VALUES (@d,@n)', { d: date, n: name.trim() });
  res.json({ id: ins.Id });
}));

router.delete('/:id', requireRole('ADMIN', 'HR'), wrap(async (req, res) => {
  await query('DELETE FROM dbo.Holidays WHERE Id=@id', { id: req.params.id });
  res.json({ message: 'Deleted' });
}));

module.exports = router;
