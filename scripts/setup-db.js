/** Create tables and demo accounts. Idempotent; runs on every Netlify deploy. */
import { Database, createPool } from '../server/db.js';
import { seedAccounts } from '../server/seed.js';

const pool = createPool();
try {
  const db = new Database(pool);
  await db.createTables();
  await seedAccounts(db);
  console.log('Database ready.');
} finally {
  await pool.end();
}
