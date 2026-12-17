const dayjs = require('dayjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { query } = require('../config/db');

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const isHR = (role) => role === 'HR' || role === 'ADMIN';

const DEFAULTS = {
  WORK_START: '10:00', WORK_END: '19:00', GRACE_END: '10:15', GRACE_PER_MONTH: '3',
  PERM_PER_MONTH: '3', PERM_MAX_HOURS: '1', PAID_LEAVE_PER_MONTH: '1', WEEK_OFF: '0',
  WFH_LOCATION_REQUIRED: '0',
};
const DEFAULT_BREAKS = [
  { name: 'Tea Break', start: '12:00', end: '12:15' },
  { name: 'Lunch', start: '14:00', end: '14:45' },
  { name: 'Tea Break', start: '16:00', end: '16:10' },
];

let sCache = null, bCache = null, at = 0;
const fresh = () => Date.now() - at < 30000;
async function getSettings() {
  if (sCache && fresh()) return sCache;
  const rows = await query('SELECT [Key] k, [Value] v FROM dbo.Settings');
  sCache = { ...DEFAULTS, ...Object.fromEntries(rows.map((r) => [r.k, r.v])) };
  at = Date.now();
  return sCache;
}
async function getBreaks() {
  if (bCache && fresh()) return bCache;
  bCache = await query('SELECT Id, Name, StartTime, EndTime FROM dbo.Breaks ORDER BY StartTime');
  return bCache;
}
const clearSettingsCache = () => { sCache = null; bCache = null; };

const timeToMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };

// Net working minutes = (out - in) minus overlap with each break window
function netMinutes(checkIn, checkOut, breaks) {
  const ci = dayjs(checkIn), co = dayjs(checkOut);
  let total = co.diff(ci, 'minute');
  const day = ci.startOf('day');
  for (const b of breaks) {
    const bs = day.add(timeToMin(b.StartTime), 'minute').valueOf();
    const be = day.add(timeToMin(b.EndTime), 'minute').valueOf();
    const overlap = Math.min(co.valueOf(), be) - Math.max(ci.valueOf(), bs);
    if (overlap > 0) total -= Math.round(overlap / 60000);
  }
  return Math.max(0, total);
}

// ---- Office network (IP allow-list) ----
const normIp = (ip) => {
  ip = String(ip || '').trim();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip === '::1' ? '127.0.0.1' : ip;
};
const isV4 = (ip) => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every((o) => Number(o) <= 255);
const v4ToInt = (ip) => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0);
const clientIp = (req) => normIp(req.ip);
const parseIps = (str) => String(str || '').split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
// valid entry: IPv4, IPv4/CIDR (e.g. 203.0.113.0/24) or a single IPv6 address
const validIpEntry = (e) => {
  const [base, bits] = e.split('/');
  if (isV4(base)) return bits === undefined || (/^\d+$/.test(bits) && Number(bits) <= 32);
  return bits === undefined && base.includes(':');
};
function ipAllowed(ip, entries) {
  ip = normIp(ip);
  return entries.some((e) => {
    const [base, bits] = e.split('/');
    if (bits === undefined) return normIp(base) === ip;
    if (!isV4(ip)) return false;
    const n = Number(bits);
    const block = 2 ** (32 - n);
    return Math.floor(v4ToInt(ip) / block) === Math.floor(v4ToInt(base) / block);
  });
}

async function holidaysBetween(from, to) {
  const rows = await query(`SELECT CONVERT(varchar(10),HolidayDate,23) d FROM dbo.Holidays WHERE HolidayDate BETWEEN @f AND @t`, { f: from, t: to });
  return rows.map((r) => r.d);
}

// working days = not a week-off and not a company holiday
function workingDays(from, to, weekOff = [0], holidays = []) {
  const list = [];
  let d = dayjs(from);
  const end = dayjs(to);
  while (!d.isAfter(end, 'day')) {
    const key = d.format('YYYY-MM-DD');
    if (!weekOff.includes(d.day()) && !holidays.includes(key)) list.push(key);
    d = d.add(1, 'day');
  }
  return list;
}
const parseWeekOff = (s) => String(s ?? '0').split(',').filter((x) => x.trim() !== '').map((x) => Number(x.trim()));

function makeToken(u) {
  const user = { id: u.Id, name: u.Name, email: u.Email, role: u.Role, managerId: u.ManagerId };
  const token = jwt.sign(user, process.env.JWT_SECRET, { expiresIn: process.env.JWT_EXPIRES || '12h' });
  return { token, user: { ...user, mustChangePassword: !!u.MustChangePassword, photoUrl: u.PhotoUrl || null } };
}

const genPassword = () => crypto.randomBytes(6).toString('base64').replace(/[^A-Za-z0-9]/g, 'k').slice(0, 8) + '@7';

async function getCompany() {
  const [c] = await query('SELECT TOP 1 Id, Name, Address, City, Phone, Email, Website, LogoUrl FROM dbo.Company');
  return c || null;
}

module.exports = {
  wrap, isHR, DEFAULTS, DEFAULT_BREAKS, getSettings, getBreaks, clearSettingsCache, timeToMin, netMinutes,
  holidaysBetween, clientIp, parseIps, validIpEntry, ipAllowed, workingDays, parseWeekOff, makeToken, genPassword, getCompany,
};
