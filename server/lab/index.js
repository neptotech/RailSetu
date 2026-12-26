/** Runs evidence scenarios and the strategy comparison. Shared by npm test, npm run evidence and the UI. */
import { checkConsistency } from '../consistency.js';
import { notFound } from '../errors.js';
import { addDays, today } from '../../public/shared/time.js';
import { createSandbox } from './sandbox.js';
import { scenarios } from './scenarios.js';

export const listScenarios = () => scenarios.map(({ id, req, name }) => ({ id, req, name }));

export async function runScenario(pool, id) {
  const scenario = scenarios.find((s) => s.id === id);
  if (!scenario) throw notFound('Test');
  const lines = [];
  const assertions = [];
  const sandboxes = [];
  const log = (text) => lines.push(text);
  const check = (ok, text) => {
    assertions.push({ ok: Boolean(ok), text });
    lines.push(`${ok ? '  PASS' : '  FAIL'}  ${text}`);
  };
  const started = performance.now();
  try {
    await scenario.run({
      log,
      check,
      sandbox: async (options) => {
        const s = await createSandbox(pool, options);
        sandboxes.push(s);
        return s;
      },
    });
    for (const s of sandboxes) {
      const { ok, checks } = await checkConsistency(s.engine);
      const broken = checks.filter((c) => c.violations).map((c) => `${c.name} (${c.violations})`);
      check(
        ok,
        `consistency audit: ${checks.length} invariants hold${ok ? '' : ` EXCEPT ${broken.join('; ')}`}`,
      );
    }
  } catch (e) {
    check(false, `unexpected error: ${e.message}`);
    console.error(id, e);
  } finally {
    await Promise.all(sandboxes.map((s) => s.destroy()));
  }
  return {
    id,
    requirement: scenario.req,
    name: scenario.name,
    pass: assertions.length > 0 && assertions.every((a) => a.ok),
    ms: Math.round(performance.now() - started),
    assertions,
    log: lines,
  };
}

/** N users request the same seat at once under each strategy. Only one should be told yes. */
export async function compareStrategies(pool, users = 40) {
  const n = Math.min(Math.max(Math.trunc(Number(users)) || 40, 5), 150);
  const results = [];
  for (const strategy of ['none', 'pessimistic', 'optimistic', 'constraint']) {
    const s = await createSandbox(pool, {
      config: { strategy },
      raceDelayMs: 4,
      dropConstraint: strategy === 'none',
    });
    try {
      const clients = await s.users(n);
      const request = {
        trainNo: '12002',
        date: addDays(today(), 3),
        from: 'NDLS',
        to: 'BPL',
        cls: 'CC',
        passengers: [{ name: 'Racer', age: 30, gender: 'M' }],
      };
      const race = async (extra) => {
        const latencies = [];
        const started = performance.now();
        const responses = await Promise.all(
          clients.map(async (c) => {
            const t = performance.now();
            const r = await c.hold({ ...request, ...extra });
            latencies.push(performance.now() - t);
            return r;
          }),
        );
        latencies.sort((a, b) => a - b);
        return {
          granted: responses.filter((r) => r.ok).length,
          ms: Math.round(performance.now() - started),
          p95: Math.round(latencies[Math.ceil(latencies.length * 0.95) - 1]),
        };
      };
      // Create the inventory row first; otherwise its creation would accidentally serialise the race.
      const target = { trainNo: request.trainNo, runDate: request.date, cls: request.cls };
      await s.engine.inventory.change(target, async () => null);
      const sameSeat = await race({ seatIds: ['C2-7'] });
      const retriesSameSeat = s.engine.inventory.stats.retries;
      const anySeat = await race({});
      const { row } = await s.db.query(
        `SELECT count(*) FROM ~seat_allocations a JOIN ~seat_allocations b
         ON a.seat_id = b.seat_id AND a.segment && b.segment AND a.id < b.id`,
      );
      results.push({
        strategy,
        users: n,
        granted: sameSeat.granted,
        oversold: Math.max(0, sameSeat.granted - 1),
        ms: sameSeat.ms,
        retries: retriesSameSeat,
        anySeat: { ...anySeat, retries: s.engine.inventory.stats.retries - retriesSameSeat },
        conflictingPairs: row.count,
        safe: row.count === 0 && sameSeat.granted === 1,
      });
    } finally {
      await s.destroy();
    }
  }
  return results;
}
