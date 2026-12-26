/**
 * An isolated copy of the whole system for one scenario: its own PostgreSQL schema, engine and HTTP
 * handler. Requests go through the real handler, so authentication, routing and errors are covered.
 */
import { randomBytes } from 'node:crypto';
import { fetchSafe } from './client.js';
import { sha256 } from '../auth.js';
import { Database } from '../db.js';
import { Engine } from '../engine.js';
import { createHandler } from '../http.js';

const LAB_CONFIG = {
  holdTtlSec: 300,
  strategy: 'pessimistic',
  maxPax: 6,
  maxActiveHolds: 10,
  wlLimit: 40,
  rateLimitPerMin: 1000,
  reconcileGraceSec: 20,
};
const STALE_MS = 10 * 60e3;

export async function createSandbox(
  pool,
  { config = {}, engineClass = Engine, dropConstraint = false, ...options } = {},
) {
  const schema = `lab_${Date.now()}_${randomBytes(4).toString('hex')}`;
  await dropStaleSchemas(pool);
  const db = new Database(pool, schema);
  await db.createTables();
  if (dropConstraint) await db.query('ALTER TABLE ~seat_allocations DROP CONSTRAINT no_double_booking');
  const engine = new engineClass(db, { config: { ...LAB_CONFIG, ...config }, ...options });
  const handle = createHandler(engine);

  const sandbox = {
    db,
    engine,
    schema,
    client: (token) => fetchSafe(handle, token),
    /** Create n signed-in accounts directly in the database and return an API client for each. */
    async users(n, role = 'passenger') {
      const rows = Array.from({ length: n }, () => ({
        id: `U${randomBytes(6).toString('hex')}`,
        token: randomBytes(24).toString('base64url'),
      }));
      const ids = rows.map((r) => r.id);
      await db.query(
        `INSERT INTO ~users (id, name, email, role, password_hash)
         SELECT u, 'Tester', lower(u) || '@lab.test', $2, 'scrypt$AA==$AA==' FROM unnest($1::text[]) u`,
        [ids, role],
      );
      await db.query(
        `INSERT INTO ~sessions (token_hash, user_id, expires_at)
         SELECT h, u, now() + interval '1 hour' FROM unnest($1::text[], $2::text[]) AS x (h, u)`,
        [rows.map((r) => sha256(r.token)), ids],
      );
      return rows.map((r) => Object.assign(sandbox.client(r.token), { id: r.id }));
    },
    destroy: () => pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`),
  };
  return sandbox;
}

/** Remove sandboxes left behind by runs that were killed. */
async function dropStaleSchemas(pool) {
  const { rows } = await pool.query(
    "SELECT nspname FROM pg_namespace WHERE nspname ~ '^lab_[0-9]{13}_[0-9a-f]{8}$' ORDER BY 1 LIMIT 5",
  );
  for (const { nspname } of rows)
    if (Date.now() - Number(nspname.split('_')[1]) > STALE_MS)
      await pool.query(`DROP SCHEMA IF EXISTS "${nspname}" CASCADE`);
}
