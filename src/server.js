require('dotenv').config();
const express = require('express');
const cors = require('cors');
const cron = require('./jobs/cron');
const { uploadDir } = require('./utils/upload');

const app = express();
// Set TRUST_PROXY=true ONLY when running behind nginx / load balancer that sets X-Forwarded-For
app.set('trust proxy', process.env.TRUST_PROXY === 'true');
const clientOrigin = process.env.CLIENT_URL ? new URL(process.env.CLIENT_URL).origin : '*';
const allowedOrigins = [clientOrigin];
if (process.env.NODE_ENV !== 'production') {
  allowedOrigins.push('http://localhost:5173', 'http://127.0.0.1:5173');
}
app.use(cors({ origin: (origin, callback) => {
  if (!origin || clientOrigin === '*' || allowedOrigins.includes(origin)) return callback(null, true);
  return callback(new Error('Origin is not allowed by CORS'));
} }));
app.use(express.json());
app.use('/uploads', express.static(uploadDir));

app.get('/api/health', (_req, res) => res.json({ ok: true }));
app.use('/api/company', require('./routes/company'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/attendance', require('./routes/attendance'));
app.use('/api/holidays', require('./routes/holidays'));
app.use('/api/leave', require('./routes/leave'));
app.use('/api/permission', require('./routes/permission'));
app.use('/api/employees', require('./routes/employees'));
app.use('/api/reports', require('./routes/reports'));

app.use((err, _req, res, _next) => {
  console.error(err);
  if (err.code === 'LIMIT_FILE_SIZE')
    return res.status(413).json({ message: 'Image must be 2 MB or smaller.' });
  res.status(err.status || 500).json({ message: err.message || 'Server error' });
});

const port = process.env.PORT || 5000;
app.listen(port, () => {
  console.log(`API running on http://localhost:${port}`);
  cron.start();
});
