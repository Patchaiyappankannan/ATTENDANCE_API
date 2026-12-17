const sql = require('mssql');
let pool;

async function getPool() {
  if (!pool) {
    pool = await new sql.ConnectionPool({
      server: process.env.DB_SERVER,
      database: process.env.DB_NAME,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      port: Number(process.env.DB_PORT || 1433),
      options: { encrypt: false, trustServerCertificate: true, useUTC: false },
      pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    }).connect();
  }
  return pool;
}

async function query(text, params = {}) {
  const p = await getPool();
  const req = p.request();
  for (const [k, v] of Object.entries(params)) req.input(k, v);
  const res = await req.query(text);
  return res.recordset || [];
}

module.exports = { query, getPool, sql };
