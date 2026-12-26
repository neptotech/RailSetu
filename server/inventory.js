/**
 * Seat inventory. Every change to who holds which berth goes through Inventory.change(), which
 * runs the caller's work in one transaction under a concurrency-control strategy:
 *
 *   pessimistic  lock the (train run, class) row first; competing writers queue up  [default]
 *   optimistic   read without a lock; before the first write, check that the row's version is
 *                unchanged and take the lock, else start again (locks up front after 6 losses)
 *   constraint   no lock and no version; rely on the EXCLUDE constraint, retry on violation [lab]
 *   none         no protection at all, to demonstrate the race                      [lab]
 *
 * Whatever the strategy, the no_double_booking constraint makes PostgreSQL reject overlapping
 * allocations of a berth. (The lab drops it for "none"; otherwise the race could not be shown.)
 */
import { classSeats } from '../public/shared/reference.js';
import { ApiError, busy, invalid } from './errors.js';
import { claimKey, releaseKey, storeResponse } from './idempotency.js';

const MAX_ATTEMPTS = 20;
/** After losing this many races, an optimistic writer takes the lock so it cannot starve. */
const OPTIMISTIC_ATTEMPTS = 6;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class VersionConflict extends Error {}

/** Returned by a change() body to commit its side effects (e.g. a refund) and still fail the request. */
export class Rejection {
  constructor(error) {
    this.error = error;
  }
}

const RETRY_CONSTRAINTS = new Set(['bookings_pkey', 'bookings_hold_id_key', 'bookings_payment_id_key']);
const lostRace = (e) =>
  e instanceof VersionConflict ||
  e.code === '40001' || // serialization failure
  e.code === '40P01' || // deadlock
  e.code === '23P01' || // no_double_booking violated
  (e.code === '23505' && RETRY_CONSTRAINTS.has(e.constraint));

export class Inventory {
  /**
   * @param options.seatLimit   sell only the first N seats of each class (tests)
   * @param options.raceDelayMs pause between reading and writing, to widen race windows (tests)
   */
  constructor(db, config, { seatLimit = 0, raceDelayMs = 0 } = {}) {
    this.db = db;
    this.config = config;
    this.seatLimit = seatLimit;
    this.raceDelayMs = raceDelayMs;
    this.stats = { retries: 0 };
  }

  seats(cls) {
    const { seats } = classSeats(cls);
    return this.seatLimit ? seats.slice(0, this.seatLimit) : seats;
  }

  /**
   * Run body(t, inv) as one atomic change to a train run's class.
   * Lock order is always: idempotency key -> user -> inventory -> everything else.
   *
   * @param target {invId} or {trainNo, runDate, cls}
   * @param options.idem     from idempotent(); the response is stored in the same transaction
   * The body must call inv.beginWrite() after its reads and before its first write.
   * @param options.lockUser serialise this user's requests (makes per-user limits exact)
   */
  async change(target, body, { idem = null, lockUser = null } = {}) {
    const { strategy } = await this.config.get();
    const locksRow = strategy === 'pessimistic' || strategy === 'optimistic';
    const attempts = strategy === 'constraint' ? 8 : MAX_ATTEMPTS;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const result = await this.db.transaction(async (t) => {
          const replay = await claimKey(t, idem);
          if (replay) return replay;
          // NO KEY UPDATE does not conflict with the key-share locks taken by foreign keys, so a
          // confirmation that already holds the inventory lock can never deadlock with this.
          if (lockUser) await t.query('SELECT 1 FROM ~users WHERE id = $1 FOR NO KEY UPDATE', [lockUser]);
          const lockNow =
            strategy === 'pessimistic' || (strategy === 'optimistic' && attempt > OPTIMISTIC_ATTEMPTS);
          const inv = await this.#open(t, target, lockNow);
          let writing = lockNow; // the lock already bumped the version
          // Checking the version before writing (not at commit) matters: writers that insert first
          // wait on each other inside the EXCLUDE constraint and only a deadlock timeout ends it.
          inv.beginWrite = async () => {
            if (writing || !locksRow) return;
            writing = true;
            if (!(await bumpVersion(t, inv, inv.version))) throw new VersionConflict();
          };
          if (strategy === 'constraint') await t.query("SET LOCAL lock_timeout = '40ms'");
          await this.#expireHolds(t, inv);
          const outcome = await body(t, inv);
          await (locksRow ? inv.beginWrite() : bumpVersion(t, inv));
          if (outcome instanceof Rejection) await releaseKey(t, idem);
          else await storeResponse(t, idem, outcome);
          return outcome;
        });
        if (result instanceof Rejection) throw result.error;
        return result;
      } catch (e) {
        const timedOut = e.code === '55P03' || e.code === '57014'; // lock or statement timeout
        if (timedOut && strategy !== 'constraint') throw busy();
        if (!timedOut && !lostRace(e)) throw e;
        this.stats.retries++;
        await sleep(Math.random() * Math.min(100, 5 * attempt));
      }
    }
    throw busy();
  }

  /** Load the inventory row. With lock, one UPDATE both takes the row lock and bumps the version. */
  async #open(t, target, lock) {
    const byId = target.invId !== undefined;
    const where = byId ? 'id = $1' : 'train_no = $1 AND run_date = $2 AND cls = $3';
    const params = byId ? [target.invId] : [target.trainNo, target.runDate, target.cls];
    const open = lock
      ? `UPDATE ~inventory SET version = version + 1 WHERE ${where} RETURNING id, cls, version`
      : `SELECT id, cls, version FROM ~inventory WHERE ${where}`;
    let { row } = await t.query(open, params);
    if (!row && !byId) {
      await t.query(
        'INSERT INTO ~inventory (train_no, run_date, cls) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        params,
      );
      ({ row } = await t.query(open, params));
    }
    return { ...row, expired: 0, promoted: [] };
  }

  /** Occupied berths as Map(seatId -> [[from, to], ...]). */
  async occupancy(t, inv) {
    const { rows } = await t.query(
      'SELECT seat_id, lower(segment) AS f, upper(segment) AS t FROM ~seat_allocations WHERE inv_id = $1',
      [inv.id],
    );
    const map = new Map();
    for (const { seat_id, f, t: to } of rows) {
      if (!map.has(seat_id)) map.set(seat_id, []);
      map.get(seat_id).push([f, to]);
    }
    if (this.raceDelayMs) await sleep(this.raceDelayMs);
    return map;
  }

  freeSeats(inv, occupied, from, to) {
    return this.seats(inv.cls).filter(
      (s) => !(occupied.get(s.id) ?? []).some(([f, t]) => f < to && from < t),
    );
  }

  /**
   * Choose a seat for each passenger, or return null if there are not enough.
   * Chosen seats must all be free. Otherwise the group is kept in one coach when possible, and
   * berth preferences are honoured (passengers aged 60+ get lower berths first).
   */
  allocate(free, passengers, chosen) {
    if (chosen?.length) {
      if (chosen.length !== passengers.length || new Set(chosen).size !== chosen.length)
        throw invalid('Select exactly one distinct seat per passenger');
      const available = new Set(free.map((s) => s.id));
      const taken = chosen.filter((s) => !available.has(s));
      if (taken.length)
        throw new ApiError(
          'SEAT_UNAVAILABLE',
          `Seat${taken.length > 1 ? 's' : ''} ${taken.join(', ')} ${taken.length > 1 ? 'are' : 'is'} no longer available`,
          409,
          { seats: taken },
        );
      return [...chosen];
    }
    if (free.length < passengers.length) return null;
    const perCoach = Map.groupBy(free, (s) => s.coach);
    const pool = [...([...perCoach.values()].find((seats) => seats.length >= passengers.length) ?? free)];
    return passengers.map((p) => {
      let i = p.pref && p.pref !== 'NP' ? pool.findIndex((s) => s.berth === p.pref) : -1;
      if (i < 0 && (p.age >= 60 || p.pref === 'LB'))
        i = pool.findIndex((s) => s.berth === 'LB' || s.berth === 'SL');
      return pool.splice(Math.max(i, 0), 1)[0].id;
    });
  }

  /** Expired holds stop counting at once, whether or not the background worker has run. */
  async #expireHolds(t, inv) {
    const lapsed = "inv_id = $1 AND status = 'HELD' AND expires_at <= clock_timestamp()";
    if (!(await t.query(`SELECT 1 FROM ~holds WHERE ${lapsed} LIMIT 1`, [inv.id])).row) return;
    await inv.beginWrite();
    const { rows } = await t.query(
      `UPDATE ~holds SET status = 'EXPIRED', ended_at = clock_timestamp() WHERE ${lapsed} RETURNING id`,
      [inv.id],
    );
    inv.expired = rows.length;
    await this.releaseHolds(
      t,
      inv,
      rows.map((r) => r.id),
      'Seat hold expired before confirmation',
    );
    await audit(t, 'system', 'HOLD_EXPIRED', rows.map((r) => r.id).join(', '));
  }

  /** Free the berths of ended holds, refund any payment captured for them, and move the waitlist up. */
  async releaseHolds(t, inv, holdIds, reason) {
    await t.query("DELETE FROM ~seat_allocations WHERE hold_id = ANY($1) AND kind = 'HOLD'", [holdIds]);
    await refundUnusedPayments(t, reason, holdIds);
    await this.promoteWaitlist(t, inv);
  }

  /**
   * Give free berths to waitlisted passengers in queue order. Runs inside every transaction that
   * frees a berth, so a free berth is never offered to newcomers while someone waiting could use it.
   */
  async promoteWaitlist(t, inv) {
    const { rows: queue } = await t.query(
      `SELECT p.pnr, p.idx, p.age, p.pref, b.from_idx, b.to_idx
       FROM ~booking_passengers p JOIN ~bookings b USING (pnr)
       WHERE p.inv_id = $1 AND p.status = 'WL' AND b.departs_at > now() ORDER BY p.wl_seq`,
      [inv.id],
    );
    if (!queue.length) return;
    const occupied = await this.occupancy(t, inv);
    const promoted = [];
    for (const p of queue) {
      const seat = this.allocate(this.freeSeats(inv, occupied, p.from_idx, p.to_idx), [p])?.[0];
      if (!seat) continue;
      if (!occupied.has(seat)) occupied.set(seat, []);
      occupied.get(seat).push([p.from_idx, p.to_idx]);
      promoted.push({ ...p, seat });
    }
    if (promoted.length) await inv.beginWrite();
    for (const p of promoted) {
      await t.query(
        `INSERT INTO ~seat_allocations (inv_id, seat_id, segment, kind, pnr, pax_idx)
         VALUES ($1, $2, int4range($3, $4), 'BOOKED', $5, $6)`,
        [inv.id, p.seat, p.from_idx, p.to_idx, p.pnr, p.idx],
      );
      await t.query(
        "UPDATE ~booking_passengers SET status = 'CNF', seat_id = $3 WHERE pnr = $1 AND idx = $2",
        [p.pnr, p.idx, p.seat],
      );
      await logEvent(t, p.pnr, `Waitlist cleared: passenger ${p.idx + 1} confirmed on ${p.seat}`);
      await audit(t, 'system', 'WL_PROMOTED', `${p.pnr} passenger ${p.idx + 1} -> ${p.seat}`);
    }
    inv.promoted.push(...promoted);
  }
}

/** Increment the version, optionally only if it still has the expected value. */
async function bumpVersion(t, inv, expected = null) {
  const { count } = await t.query(
    'UPDATE ~inventory SET version = version + 1 WHERE id = $1 AND ($2::bigint IS NULL OR version = $2)',
    [inv.id, expected],
  );
  return count === 1;
}

/** Refund captured payments that never became a booking. Limited to the given holds if any. */
export async function refundUnusedPayments(t, reason, holdIds = null) {
  const { rows } = await t.query(
    `UPDATE ~payments p SET status = 'REFUNDED', refunded_at = now(), refund_reason = $1
     FROM ~holds h
     WHERE h.id = p.hold_id AND p.status = 'CAPTURED' AND p.pnr IS NULL AND h.status <> 'HELD'
       AND ($2::text[] IS NULL OR h.id = ANY($2))
     RETURNING p.id, p.amount`,
    [reason, holdIds],
  );
  for (const p of rows) await audit(t, 'system', 'AUTO_REFUND', `${p.id} Rs ${p.amount}: ${reason}`);
  return rows.length;
}

export const audit = (t, actor, action, detail = '') =>
  t.query('INSERT INTO ~audit_log (actor, action, detail) VALUES ($1, $2, $3)', [actor, action, detail]);

export const logEvent = (t, pnr, event) =>
  t.query('INSERT INTO ~booking_events (pnr, event) VALUES ($1, $2)', [pnr, event]);
