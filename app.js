require('dotenv').config();
const express = require('express');
const { mysqlPool, redis, getMongo, init, closeAll } = require('./db');

const app = express();
app.use(express.json());
app.set('trust proxy', 1); // read real visitor IP from Nginx (X-Forwarded-For)

// small helper so async errors go to the error handler
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Home
app.get('/', (req, res) => {
  res.json({ message: 'Express test app on AWS EC2', yourIp: req.ip });
});

// Health: checks all 3 databases
app.get('/health', h(async (req, res) => {
  const check = async (fn) => { try { await fn(); return 'up'; } catch { return 'down'; } };
  const mysql = await check(() => mysqlPool.query('SELECT 1'));
  const mongo = await check(async () => (await getMongo()).command({ ping: 1 }));
  const redisStatus = await check(() => redis.ping());
  const ok = [mysql, mongo, redisStatus].every((s) => s === 'up');
  res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', mysql, mongo, redis: redisStatus });
}));

// Create user -> MySQL + log in MongoDB
app.post('/users', h(async (req, res) => {
  const { name, email } = req.body || {};
  if (!name || !email) return res.status(400).json({ error: 'name and email are required' });

  try {
    const [result] = await mysqlPool.query('INSERT INTO users (name, email) VALUES (?, ?)', [name, email]);
    const user = { id: result.insertId, name, email };

    try {
      const db = await getMongo();
      await db.collection('activities').insertOne({ action: 'USER_CREATED', userId: user.id, ip: req.ip, at: new Date() });
    } catch (err) {
      console.error('Mongo log failed:', err.message);
    }

    res.status(201).json(user);
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'email already exists' });
    throw err;
  }
}));

// List users -> MySQL
app.get('/users', h(async (req, res) => {
  const [rows] = await mysqlPool.query('SELECT * FROM users ORDER BY id DESC');
  res.json(rows);
}));

// Recent activity -> MongoDB
app.get('/activities', h(async (req, res) => {
  const db = await getMongo();
  const logs = await db.collection('activities').find().sort({ at: -1 }).limit(20).toArray();
  res.json(logs);
}));

// Get one user -> Redis cache first, then MySQL
app.get('/users/:id', h(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'id must be a number' });
  const key = `user:${id}`;

  try {
    const cached = await redis.get(key);
    if (cached) return res.json({ source: 'redis-cache', data: JSON.parse(cached) });
  } catch (err) {
    console.error('Redis read failed, using MySQL:', err.message);
  }

  const [rows] = await mysqlPool.query('SELECT * FROM users WHERE id = ?', [id]);
  if (rows.length === 0) return res.status(404).json({ error: `user ${id} not found` });

  try {
    await redis.set(key, JSON.stringify(rows[0]), 'EX', Number(process.env.REDIS_TTL || 60));
  } catch (err) {
    console.error('Redis write failed:', err.message);
  }

  res.json({ source: 'mysql', data: rows[0] });
}));

// Error handler
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: err.message });
});

// Start
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

init().then(() => {
  app.listen(PORT, HOST, () => console.log(`API running on http://${HOST}:${PORT}`));
});

// Graceful shutdown (PM2 sends SIGINT on restart)
process.on('SIGINT', async () => {
  console.log('Shutting down...');
  await closeAll();
  process.exit(0);
});