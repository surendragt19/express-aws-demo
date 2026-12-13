const mysql = require('mysql2/promise');
const Redis = require('ioredis');
const { MongoClient } = require('mongodb');

// ---------- MySQL ----------
const mysqlPool = mysql.createPool({
  host: process.env.MYSQL_HOST,
  port: Number(process.env.MYSQL_PORT || 3306),
  user: process.env.MYSQL_USER,
  password: process.env.MYSQL_PASSWORD,
  database: process.env.MYSQL_DB,
  waitForConnections: true,
  connectionLimit: 5,
});

// ---------- Redis ----------
const redis = new Redis({
  host: process.env.REDIS_HOST,
  port: Number(process.env.REDIS_PORT || 6379),
  maxRetriesPerRequest: 1,
});
redis.on('ready', () => console.log('Redis connected'));
redis.on('error', (err) => console.error('Redis error:', err.message));

// ---------- MongoDB ----------
const mongoClient = new MongoClient(process.env.MONGO_URI, { serverSelectionTimeoutMS: 3000 });
let mongoDb = null;

async function getMongo() {
  if (!mongoDb) {
    await mongoClient.connect();
    mongoDb = mongoClient.db(process.env.MONGO_DB);
  }
  return mongoDb;
}

// ---------- Startup ----------
async function init() {
  try {
    await mysqlPool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        email VARCHAR(150) NOT NULL UNIQUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )`);
    console.log('MySQL connected, users table ready');
  } catch (err) {
    console.error('MySQL failed:', err.message);
  }

  try {
    await getMongo();
    console.log('MongoDB connected');
  } catch (err) {
    console.error('MongoDB failed:', err.message);
  }
}

async function closeAll() {
  await Promise.allSettled([mysqlPool.end(), redis.quit(), mongoClient.close()]);
}

module.exports = { mysqlPool, redis, getMongo, init, closeAll };