/** Compares concurrency-control strategies under the same race. */
import assert from 'node:assert/strict';
import { after, it } from 'node:test';
import { createPool } from '../server/db.js';
import { compareStrategies } from '../server/lab/index.js';

const pool = createPool();
after(() => pool.end());

it('strategy comparison: unprotected writes oversell, every real strategy does not', async () => {
  const results = await compareStrategies(pool, 30);
  for (const r of results) assert.equal(r.safe, r.strategy !== 'none', JSON.stringify(r));
});
