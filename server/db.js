/** PostgreSQL access: connection pool, schema-scoped queries, transactions, schema setup. */
import pg from 'pg';
import ddl from '../db/schema.js';

const { Pool } = pg;

// Dates stay "YYYY-MM-DD" strings, timestamps become epoch ms, bigints become numbers.
const parsers = {
  [pg.types.builtins.DATE]: (v) => v,
  [pg.types.builtins.TIMESTAMPTZ]: (v) => Date.parse(v),
  [pg.types.builtins.INT8]: Number,
};
const types = {
  getTypeParser: (oid, format) =>
    (format !== 'binary' && parsers[oid]) || pg.types.getTypeParser(oid, format),
};

export function createPool(connectionString = databaseUrl(), options = {}) {
  const pool = new Pool({
    connectionString,
    types,
    max: 20,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    ...options,
  });
  // An idle connection dropped by the server (e.g. Neon scaling to zero) must not crash the process.
  pool.on('error', (e) => console.warn('idle database connection lost:', e.message));
  return pool;
}

export function databaseUrl() {
  const url = process.env.DATABASE_URL || process.env.NETLIFY_DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Copy .env.example to .env, or set it in Netlify.');
  return url;
}

/** Runs queries against one schema. In SQL text, ~name means "<schema>"."name". */
export class Database {
  constructor(pool, schema = 'public') {
    if (!/^[a-z_][a-z0-9_]*$/.test(schema)) throw new Error(`Invalid schema name: ${schema}`);
    this.pool = pool;
    this.schema = schema;
  }

  sql(text) {
    return text.replace(/~([a-z_]+)/g, `"${this.schema}"."$1"`);
  }

  async query(text, params) {
    return this.#run(this.pool, text, params);
  }

  async #run(client, text, params) {
    const result = await client.query(this.sql(text), params);
    return { rows: result.rows, row: result.rows?.[0], count: result.rowCount };
  }

  /** Run fn inside one transaction. Any throw rolls everything back. */
  async transaction(fn) {
    const client = await this.pool.connect();
    let broken;
    const onError = (e) => (broken = e);
    client.on('error', onError);
    try {
      await client.query("BEGIN; SET LOCAL lock_timeout = '10s'; SET LOCAL statement_timeout = '20s'");
      const result = await fn({ query: (text, params) => this.#run(client, text, params) });
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK').catch((err) => (broken = err));
      throw e;
    } finally {
      client.off('error', onError);
      client.release(broken); // a broken connection is discarded, not reused
    }
  }

  /** Create all tables. Safe to run repeatedly and concurrently. */
  async createTables() {
    await this.transaction(async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtext('railsetu-setup'))");
      await t.query('CREATE EXTENSION IF NOT EXISTS btree_gist');
      if (this.schema !== 'public') await t.query(`CREATE SCHEMA IF NOT EXISTS "${this.schema}"`);
      await t.query(ddl);
    });
  }
}
