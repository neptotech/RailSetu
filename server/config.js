/** Runtime configuration: defaults, bounds, and the row stored in the database. */
import { invalid } from './errors.js';

export const DEFAULTS = {
  holdTtlSec: 300,
  strategy: 'pessimistic',
  maxPax: 6,
  maxActiveHolds: 3,
  wlLimit: 40,
  rateLimitPerMin: 20,
  reconcileGraceSec: 20,
};

const BOUNDS = {
  holdTtlSec: [10, 1800, 'Seat hold duration'],
  maxPax: [1, 6, 'Passengers per ticket'],
  maxActiveHolds: [1, 10, 'Concurrent holds per user'],
  wlLimit: [0, 500, 'Waitlist limit'],
  rateLimitPerMin: [1, 1000, 'Hold requests per minute'],
  reconcileGraceSec: [0, 600, 'Reconciler grace'],
};

export function validatePatch(patch) {
  const clean = {};
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (key === 'strategy') {
      if (!['pessimistic', 'optimistic'].includes(value))
        throw invalid('Strategy must be pessimistic or optimistic. Unsafe modes exist only in the Test Lab.');
      clean.strategy = value;
    } else if (BOUNDS[key]) {
      const [min, max, label] = BOUNDS[key];
      const n = Number(value);
      if (value === '' || value === null || !Number.isInteger(n) || n < min || n > max)
        throw invalid(`${label} must be a whole number between ${min} and ${max}`);
      clean[key] = n;
    } else throw invalid(`Unknown setting: ${key}`);
  }
  return clean;
}

/** Cached for a few seconds per server instance to save a query on every request. */
export class Config {
  #cache = null;
  #expires = 0;

  /** @param overrides fixed values that win over the database (used by the Test Lab) */
  constructor(db, overrides = {}) {
    this.db = db;
    this.overrides = overrides;
  }

  async get() {
    if (!this.#cache || Date.now() > this.#expires) {
      const { row } = await this.db.query('SELECT config FROM ~settings');
      this.#cache = { ...DEFAULTS, ...row?.config, ...this.overrides };
      this.#expires = Date.now() + 5000;
    }
    return this.#cache;
  }

  async update(patch) {
    await this.db.query(
      `INSERT INTO ~settings (config) VALUES ($1)
       ON CONFLICT (id) DO UPDATE SET config = ~settings.config || excluded.config`,
      [JSON.stringify(validatePatch(patch))],
    );
    this.#cache = null;
    return this.get();
  }
}
