/** Every evidence scenario, each in its own PostgreSQL schema. The same ones run in the Test Lab page. */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { createPool } from '../server/db.js';
import { listScenarios, runScenario } from '../server/lab/index.js';

const pool = createPool();
after(() => pool.end());

describe('evidence scenarios', { concurrency: 4 }, () => {
  for (const { id, name } of listScenarios())
    it(`${id} ${name}`, async () => {
      const result = await runScenario(pool, id);
      assert.ok(result.pass, `\n${result.log.join('\n')}`);
    });
});
