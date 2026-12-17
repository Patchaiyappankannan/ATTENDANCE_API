const router = require('express').Router();
const bcrypt = require('bcryptjs');
const { query, getPool, sql } = require('../config/db');
const { auth, requireRole } = require('../middleware/auth');
const { imageUpload } = require('../utils/upload');
const {
  wrap, DEFAULTS, DEFAULT_BREAKS, getSettings, getBreaks, clearSettingsCache, getCompany, makeToken,
  clientIp, parseIps, validIpEntry,
} = require('../utils/helpers');

// ---------- Public: setup status (used for branding + first-run wizard) ----------
router.get('/status', wrap(async (_req, res) => {
  const c = await getCompany();
  res.json({ initialized: !!c, company: c ? { name: c.Name, logoUrl: c.LogoUrl } : null });
}));

// ---------- Public, one-time: CEO/MD registers the company ----------
router.post('/setup', imageUpload.single('logo'), wrap(async (req, res) => {
  if (await getCompany()) return res.status(403).json({ message: 'Company is already registered. Please login.' });
  const b = req.body;
  if (!b.companyName || !b.adminName || !b.adminEmail || !b.adminPassword)
    return res.status(400).json({ message: 'Company name, your name, email and password are required' });
  if (b.adminPassword.length < 6) return res.status(400).json({ message: 'Password must be at least 6 characters' });

  await query(
    `INSERT INTO dbo.Company (Name, Address, City, Phone, Email, Website, LogoUrl) VALUES (@n,@a,@c,@p,@e,@w,@l)`,
    { n: b.companyName, a: b.address || null, c: b.city || null, p: b.phone || null, e: b.companyEmail || null,
      w: b.website || null, l: req.file ? `/uploads/${req.file.filename}` : null });

  const [admin] = await query(
    `INSERT INTO dbo.Employees (EmpCode, Name, Email, PasswordHash, MustChangePassword, Role, Designation, Phone, JoinDate)
     OUTPUT INSERTED.* VALUES (@code,@n,@e,@p,0,'ADMIN',@d,@ph,SYSDATETIME())`,
    { code: b.adminEmpCode || 'EMP001', n: b.adminName, e: b.adminEmail, p: await bcrypt.hash(b.adminPassword, 10),
      d: b.adminDesignation || 'CEO / MD', ph: b.adminPhone || null });

  for (const [k, v] of Object.entries(DEFAULTS))
    await query('INSERT INTO dbo.Settings ([Key],[Value]) VALUES (@k,@v)', { k, v });
  for (const br of DEFAULT_BREAKS)
    await query('INSERT INTO dbo.Breaks (Name, StartTime, EndTime) VALUES (@n,@s,@e)', { n: br.name, s: br.start, e: br.end });
  clearSettingsCache();
  res.json(makeToken(admin)); // logs the owner in immediately
}));

router.use(auth);

router.get('/', wrap(async (_req, res) => res.json(await getCompany())));

router.put('/', requireRole('ADMIN', 'HR'), imageUpload.single('logo'), wrap(async (req, res) => {
  const b = req.body;
  if (!b.name) return res.status(400).json({ message: 'Company name is required' });
  await query(
    `UPDATE dbo.Company SET Name=@n, Address=@a, City=@c, Phone=@p, Email=@e, Website=@w,
       LogoUrl = COALESCE(@l, LogoUrl)`,
    { n: b.name, a: b.address || null, c: b.city || null, p: b.phone || null, e: b.email || null, w: b.website || null,
      l: req.file ? `/uploads/${req.file.filename}` : null });
  res.json(await getCompany());
}));

// ---------- Policy: office timings, grace, leave/permission rules, breaks ----------
// OFFICE_IPS is never sent with the general policy; only the CEO/MD can read or change it (see /office-network)
const publicSettings = async () => { const { OFFICE_IPS, ...rest } = await getSettings(); return rest; };
router.get('/policy', wrap(async (_req, res) => res.json({ settings: await publicSettings(), breaks: await getBreaks() })));

router.put('/policy', requireRole('ADMIN', 'HR'), wrap(async (req, res) => {
  const { settings = {}, breaks = [] } = req.body;
  const re = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (const k of ['WORK_START', 'WORK_END', 'GRACE_END'])
    if (settings[k] && !re.test(settings[k])) return res.status(400).json({ message: `${k} must be HH:mm` });
  for (const b of breaks)
    if (!b.name || !re.test(b.StartTime || '') || !re.test(b.EndTime || '') || b.StartTime >= b.EndTime)
      return res.status(400).json({ message: 'Each break needs a name and a valid start < end time' });

  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    for (const k of Object.keys(DEFAULTS)) {
      if (settings[k] === undefined) continue;
      const r = new sql.Request(tx);
      r.input('k', k); r.input('v', String(settings[k]));
      await r.query(`MERGE dbo.Settings AS t USING (SELECT @k [Key], @v [Value]) s ON t.[Key]=s.[Key]
        WHEN MATCHED THEN UPDATE SET [Value]=s.[Value] WHEN NOT MATCHED THEN INSERT ([Key],[Value]) VALUES (s.[Key], s.[Value]);`);
    }
    await new sql.Request(tx).query('DELETE FROM dbo.Breaks');
    for (const b of breaks) {
      const r = new sql.Request(tx);
      r.input('n', b.name); r.input('s', b.StartTime); r.input('e', b.EndTime);
      await r.query('INSERT INTO dbo.Breaks (Name, StartTime, EndTime) VALUES (@n,@s,@e)');
    }
    await tx.commit();
  } catch (e) { await tx.rollback(); throw e; }
  clearSettingsCache();
  res.json({ settings: await publicSettings(), breaks: await getBreaks() });
}));

// ---------- Office WiFi IP allow-list: CEO / MD (ADMIN) only ----------
router.get('/my-ip', requireRole('ADMIN'), wrap(async (req, res) => res.json({ ip: clientIp(req) })));

router.get('/office-network', requireRole('ADMIN'), wrap(async (_req, res) => {
  res.json({ ips: parseIps((await getSettings()).OFFICE_IPS) });
}));

router.put('/office-network', requireRole('ADMIN'), wrap(async (req, res) => {
  const ips = [...new Set((req.body.ips || []).map((x) => String(x).trim()).filter(Boolean))];
  const bad = ips.find((x) => !validIpEntry(x));
  if (bad) return res.status(400).json({ message: `"${bad}" is not a valid IP / CIDR (example: 203.0.113.10 or 203.0.113.0/24)` });
  await query(`MERGE dbo.Settings AS t USING (SELECT 'OFFICE_IPS' [Key], @v [Value]) s ON t.[Key]=s.[Key]
    WHEN MATCHED THEN UPDATE SET [Value]=s.[Value] WHEN NOT MATCHED THEN INSERT ([Key],[Value]) VALUES (s.[Key], s.[Value]);`,
    { v: ips.join(',') });
  clearSettingsCache();
  res.json({ ips });
}));

module.exports = router;
