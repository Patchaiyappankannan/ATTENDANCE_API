const nodemailer = require('nodemailer');

let transporter = null;
if (process.env.SMTP_HOST) {
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

async function sendMail({ to, subject, html }) {
  if (!to) return;
  if (!transporter) {
    console.log(`[MAIL-LOG] To: ${to}\nSubject: ${subject}\n${html.replace(/<[^>]+>/g, ' ')}\n`);
    return;
  }
  try {
    await transporter.sendMail({ from: process.env.MAIL_FROM, to, subject, html });
  } catch (e) {
    console.error('Mail failed:', e.message); // never break the request because of mail
  }
}

const row = (k, v) => `<tr><td style="padding:4px 12px;color:#666">${k}</td><td style="padding:4px 12px"><b>${v}</b></td></tr>`;
const wrapHtml = (title, rows, note = '') =>
  `<div style="font-family:Arial,sans-serif"><h3>${title}</h3><table>${rows.join('')}</table><p>${note}</p></div>`;

module.exports = { sendMail, row, wrapHtml };
