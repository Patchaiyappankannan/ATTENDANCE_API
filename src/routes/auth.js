const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { query } = require('../config/db');
const { auth } = require('../middleware/auth');
const { imageUpload } = require('../utils/upload');
const { wrap, makeToken } = require('../utils/helpers');

router.post('/login', wrap(async (req, res) => {
  const { email, password } = req.body;
  const [u] = await query('SELECT * FROM dbo.Employees WHERE Email=@email AND IsActive=1', { email: (email || '').trim() });
  if (!u || !(await bcrypt.compare(password || '', u.PasswordHash)))
    return res.status(400).json({ message: 'Invalid email or password' });
  res.json(makeToken(u));
}));

const ME = `SELECT e.Id id, e.EmpCode empCode, e.Name name, e.Email email, e.Role role, e.Department department,
  e.Designation designation, e.Phone phone, e.Gender gender, CONVERT(varchar(10),e.DOB,23) dob, e.Address address,
  e.EmergencyContact emergencyContact, e.PhotoUrl photoUrl, CONVERT(varchar(10),e.JoinDate,23) joinDate,
  m.Name managerName, e.MustChangePassword mustChangePassword
  FROM dbo.Employees e LEFT JOIN dbo.Employees m ON m.Id=e.ManagerId WHERE e.Id=@id`;

router.get('/me', auth, wrap(async (req, res) => { const [u] = await query(ME, { id: req.user.id }); res.json(u); }));

router.put('/profile', auth, imageUpload.single('photo'), wrap(async (req, res) => {
  const b = req.body;
  await query(
    `UPDATE dbo.Employees SET Phone=@ph, Gender=@g, DOB=@dob, Address=@a, EmergencyContact=@ec,
       PhotoUrl = COALESCE(@photo, PhotoUrl) WHERE Id=@id`,
    { ph: b.phone || null, g: b.gender || null, dob: b.dob || null, a: b.address || null, ec: b.emergencyContact || null,
      photo: req.file ? `/uploads/${req.file.filename}` : null, id: req.user.id });
  const [u] = await query(ME, { id: req.user.id });
  res.json(u);
}));

router.post('/change-password', auth, wrap(async (req, res) => {
  const { oldPassword, newPassword } = req.body;
  if (!newPassword || newPassword.length < 6) return res.status(400).json({ message: 'New password must be at least 6 characters' });
  const [u] = await query('SELECT PasswordHash FROM dbo.Employees WHERE Id=@id', { id: req.user.id });
  if (!(await bcrypt.compare(oldPassword || '', u.PasswordHash))) return res.status(400).json({ message: 'Old (temporary) password is wrong' });
  await query('UPDATE dbo.Employees SET PasswordHash=@h, MustChangePassword=0 WHERE Id=@id',
    { h: await bcrypt.hash(newPassword, 10), id: req.user.id });
  res.json({ message: 'Password changed' });
}));

module.exports = router;
