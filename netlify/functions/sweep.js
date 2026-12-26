/**
 * Scheduled clean-up. Hourly is enough: expired holds are ignored on every read, and normal
 * traffic triggers a sweep every few seconds. Running it more often would keep the free Neon
 * database awake and use up its monthly compute allowance.
 */
import { Database, createPool } from '../../server/db.js';
import { Engine } from '../../server/engine.js';

export default async () => {
  const pool = createPool(undefined, { max: 2 });
  try {
    console.log('sweep', await new Engine(new Database(pool)).sweep({ housekeeping: true }));
  } finally {
    await pool.end();
  }
};

export const config = { schedule: '@hourly' };
