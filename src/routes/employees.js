const router = require('express').Router();
const bcrypt = require('bcryptjs');
const ExcelJS = require('exceljs');
const dayjs = require('dayjs');
const { query } = require('../config/db');
const { auth, requireRole } = require('../middleware/auth');
const { memUpload } = require('../utils/upload');
const { wrap, genPassword, getCompany } = require('../utils/helpers');
const { sendMail, row, wrapHtml } = require('../utils/mailer');

router.use(auth);
const ROLES = ['EMPLOYEE', 'MANAGER', 'HR'];

async function createEmployee(f, companyName) {
  if (!f.empCode || !f.name || !f.email) throw new Error('Employee code, name and email are required');
  if (f.role && !ROLES.includes(f.role)) throw new Error(`Role must be one of ${ROLES.join(', ')}`);
  const [dup] = await query('SELECT 1 x FROM dbo.Employees WHERE Email=@e OR EmpCode=@c', { e: f.email, c: f.empCode });
  if (dup) throw new Error('Email or employee code already exists');
  const tempPassword = genPassword();
  const [ins] = await query(
    `INSERT INTO dbo.Employees (EmpCode, Name, Email, PasswordHash, MustChangePassword, Role, ManagerId, Department,
       Designation, Phone, JoinDate)
     OUTPUT INSERTED.Id VALUES (@c,@n,@e,@p,1,@r,@m,@d,@ds,@ph,@j)`,
    { c: f.empCode, n: f.name, e: f.email, p: await bcrypt.hash(tempPassword, 10), r: f.role || 'EMPLOYEE',
      m: f.managerId || null, d: f.department || null, ds: f.designation || null, ph: f.phone || null, j: f.joinDate || null });
  sendMail({
    to: f.email, subject: `Welcome to ${companyName} - your HR Portal login`,
    html: wrapHtml(`Welcome to ${companyName}!`, [
      row('Login URL', process.env.CLIENT_URL), row('Email', f.email), row('Temporary password', tempPassword),
    ], 'You must change this password on your first login.'),
  });
  return { id: ins.Id, empCode: f.empCode, name: f.name, email: f.email, tempPassword };
}

router.get('/', requireRole('HR', 'ADMIN', 'MANAGER'), wrap(async (_req, res) => {
  res.json(await query(
    `SELECT e.Id, e.EmpCode, e.Name, e.Email, e.Role, e.Department, e.Designation, e.Phone, e.ManagerId, m.Name ManagerName,
       e.IsActive, CONVERT(varchar(10),e.JoinDate,23) JoinDate, e.PhotoUrl
     FROM dbo.Employees e LEFT JOIN dbo.Employees m ON m.Id=e.ManagerId ORDER BY e.Name`));
}));

router.get('/export', requireRole('HR', 'ADMIN', 'MANAGER'), wrap(async (_req, res) => {
  const employees = await query(
    `SELECT e.EmpCode, e.Name, e.Email, e.Role, e.Department, e.Designation, m.Name ManagerName, e.Phone,
       CONVERT(varchar(10),e.JoinDate,23) JoinDate, e.IsActive
     FROM dbo.Employees e LEFT JOIN dbo.Employees m ON m.Id=e.ManagerId ORDER BY e.Name`);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Employees');
  ws.columns = [
    { header: 'Code', key: 'EmpCode', width: 16 }, { header: 'Name', key: 'Name', width: 24 },
    { header: 'Email', key: 'Email', width: 30 }, { header: 'Role', key: 'Role', width: 14 },
    { header: 'Department', key: 'Department', width: 22 }, { header: 'Designation', key: 'Designation', width: 24 },
    { header: 'Manager', key: 'ManagerName', width: 24 }, { header: 'Phone', key: 'Phone', width: 18 },
    { header: 'Join Date', key: 'JoinDate', width: 14 }, { header: 'Active', key: 'IsActive', width: 10 },
  ];
  ws.addRows(employees.map((e) => ({ ...e, Role: e.Role === 'ADMIN' ? 'CEO / MD' : e.Role, IsActive: e.IsActive ? 'Yes' : 'No' })));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];

  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename=employees.xlsx');
  await wb.xlsx.write(res);
  res.end();
}));

router.post('/', requireRole('HR', 'ADMIN'), wrap(async (req, res) => {
  try {
    const c = await getCompany();
    res.json(await createEmployee(req.body, c?.Name || 'the company'));
  } catch (e) { res.status(400).json({ message: e.message }); }
}));

router.put('/:id', requireRole('HR', 'ADMIN'), wrap(async (req, res) => {
  const { name, role, managerId, department, designation, phone, joinDate, isActive } = req.body;
  const [t] = await query('SELECT Role FROM dbo.Employees WHERE Id=@id', { id: req.params.id });
  if (!t) return res.status(404).json({ message: 'Not found' });
  const newRole = t.Role === 'ADMIN' ? 'ADMIN' : role; // owner role is fixed
  if (t.Role === 'ADMIN' && !isActive) return res.status(400).json({ message: 'The owner account cannot be deactivated' });
  await query(
    `UPDATE dbo.Employees SET Name=@n, Role=@r, ManagerId=@m, Department=@d, Designation=@ds, Phone=@ph, JoinDate=@j, IsActive=@a WHERE Id=@id`,
    { n: name, r: newRole, m: managerId || null, d: department || null, ds: designation || null, ph: phone || null,
      j: joinDate || null, a: isActive ? 1 : 0, id: req.params.id });
  res.json({ message: 'Updated' });
}));

router.post('/:id/reset-password', requireRole('HR', 'ADMIN'), wrap(async (req, res) => {
  const [e] = await query('SELECT Email, Name FROM dbo.Employees WHERE Id=@id', { id: req.params.id });
  if (!e) return res.status(404).json({ message: 'Not found' });
  const tempPassword = genPassword();
  await query('UPDATE dbo.Employees SET PasswordHash=@h, MustChangePassword=1 WHERE Id=@id',
    { h: await bcrypt.hash(tempPassword, 10), id: req.params.id });
  sendMail({
    to: e.Email, subject: 'Your HR Portal password was reset',
    html: wrapHtml('Password reset', [row('Email', e.Email), row('Temporary password', tempPassword)], 'Please change it after login.'),
  });
  res.json({ items: [{ name: e.Name, email: e.Email, tempPassword }] });
}));

// ---- Bulk import via Excel ----
const COLS = ['EmpCode', 'Name', 'Email', 'Role', 'ManagerEmail', 'Department', 'Designation', 'Phone', 'JoinDate'];

router.get('/import/template', requireRole('HR', 'ADMIN'), wrap(async (_req, res) => {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Employees');
  ws.columns = COLS.map((c) => ({ header: c, key: c, width: 20 }));
  ws.addRow(['EMP002', 'Ravi Kumar', 'ravi@company.com', 'MANAGER', '', 'Production', 'Production Manager', '9876543210', '2024-06-01']);
  ws.addRow(['EMP003', 'Priya S', 'priya@company.com', 'EMPLOYEE', 'ravi@company.com', 'Production', 'Executive', '9876500000', '2025-01-10']);
  ws.getRow(1).font = { bold: true };
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename=employee-import-template.xlsx');
  await wb.xlsx.write(res);
  res.end();
}));

router.post('/import', requireRole('HR', 'ADMIN'), memUpload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ message: 'Please choose an .xlsx file' });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(req.file.buffer);
  const ws = wb.worksheets[0];
  const head = {};
  ws.getRow(1).eachCell((c, i) => { head[String(c.text).trim()] = i; });
  if (!head.EmpCode || !head.Name || !head.Email) return res.status(400).json({ message: 'Header must contain EmpCode, Name, Email' });

  const c = await getCompany();
  const items = [], errors = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const g = (k) => (head[k] ? String(ws.getCell(r, head[k]).text || '').trim() : '');
    if (!g('EmpCode') && !g('Email')) continue;
    try {
      let managerId = null;
      if (g('ManagerEmail')) {
        const [m] = await query('SELECT Id FROM dbo.Employees WHERE Email=@e', { e: g('ManagerEmail') });
        if (!m) throw new Error(`Manager ${g('ManagerEmail')} not found (list managers above their team)`);
        managerId = m.Id;
      }
      const jd = head.JoinDate ? ws.getCell(r, head.JoinDate).value : null;
      items.push(await createEmployee({
        empCode: g('EmpCode'), name: g('Name'), email: g('Email'), role: (g('Role') || 'EMPLOYEE').toUpperCase(),
        managerId, department: g('Department'), designation: g('Designation'), phone: g('Phone'),
        joinDate: jd ? dayjs(jd instanceof Date ? jd : g('JoinDate')).format('YYYY-MM-DD') : null,
      }, c?.Name || 'the company'));
    } catch (e) { errors.push({ row: r, message: e.message }); }
  }
  res.json({ items, errors });
}));

module.exports = router;
