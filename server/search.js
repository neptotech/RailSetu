/** Read-only queries: train search, availability, seat maps, live-update tokens. */
import {
  ARP_DAYS,
  CLASSES,
  STATIONS,
  TRAINS,
  TRAIN_BY_NO,
  classSeats,
  fareFor,
  findRun,
} from '../public/shared/reference.js';
import { addDays, isDate, today } from '../public/shared/time.js';
import { invalid, notFound } from './errors.js';
import { bookingBlock, chartPrepared, resolveRun, validateQuota } from './rules.js';

export class TrainSearch {
  constructor(db, config, inventory) {
    this.db = db;
    this.config = config;
    this.inventory = inventory;
  }

  schedule(trainNo) {
    const train = TRAIN_BY_NO[trainNo];
    if (!train) throw notFound('Train');
    return train;
  }

  /** Trains on one date or, with `flex`, every train that runs up to three days either side of it. */
  async search({ from, to, date, cls, quota, flex }) {
    quota = validateQuota(quota || 'GN');
    if (!Object.hasOwn(STATIONS, from ?? '') || !Object.hasOwn(STATIONS, to ?? ''))
      throw invalid('Choose valid From and To stations');
    if (from === to) throw invalid('From and To stations must be different');
    if (!isDate(date) || date < today() || date > addDays(today(), ARP_DAYS))
      throw invalid(`Journey date must be within the next ${ARP_DAYS} days`);

    if (cls && !Object.hasOwn(CLASSES, cls)) throw invalid('Unknown class');
    const flexible = flex === '1';
    const dates = (flexible ? [-3, -2, -1, 0, 1, 2, 3] : [0])
      .map((d) => addDays(date, d))
      .filter((d) => d >= today() && d <= addDays(today(), ARP_DAYS));
    // A train that does not run is only worth listing when one particular day was asked for.
    const runs = dates
      .flatMap((d) => TRAINS.map((t) => findRun(t, from, to, d)))
      .filter((r) => r && (r.runs || !flexible) && (!cls || r.train.cls.includes(cls)));
    const statusOf = await this.#availability(runs);
    return runs
      .map((r) => {
        const block = r.runs ? bookingBlock(r.journey, quota) : 'Not running';
        return {
          trainNo: r.train.no,
          name: r.train.name,
          type: r.train.type,
          days: r.train.days,
          runs: r.runs,
          runDate: r.runDate,
          from,
          to,
          ...r.journey,
          classes: r.train.cls
            .filter((c) => !cls || c === cls)
            .map((c) => ({
              cls: c,
              fare: fareFor(r.train, c, r.journey.km, quota),
              avail: block ? { status: 'NA', note: block } : statusOf(r, c),
            })),
        };
      })
      .sort((a, b) => b.runs - a.runs || a.depMs - b.depMs);
  }

  /** Availability on 1-7 consecutive dates. */
  async availability({ trainNo, date, from, to, cls, quota, days = 1 }) {
    quota = validateQuota(quota || 'GN');
    const train = TRAIN_BY_NO[trainNo];
    if (!train) throw notFound('Train');
    if (!isDate(date)) throw invalid('Invalid journey date');
    if (!train.cls.includes(cls)) throw invalid('Class not available on this train');
    const count = Math.min(Math.max(Math.trunc(Number(days)) || 1, 1), 7);
    const runs = Array.from({ length: count }, (_, i) => findRun(train, from, to, addDays(date, i)));
    if (!runs[0]) throw invalid('This train does not run between the selected stations');
    const statusOf = await this.#availability(runs);
    return runs.map((r) => {
      const block = r.runs ? bookingBlock(r.journey, quota) : 'Not running';
      return {
        date: r.journey.date,
        fare: fareFor(train, cls, r.journey.km, quota).total,
        ...(block ? { status: 'NA', note: block } : statusOf(r, cls)),
      };
    });
  }

  /** One query for any number of runs. Runs nobody has booked yet have no row and are fully free. */
  async #availability(runs) {
    const { rows } = await this.db.query(
      `SELECT i.train_no, i.run_date, i.cls,
         (SELECT count(DISTINCT a.seat_id) FROM ~seat_allocations a
          WHERE a.inv_id = i.id AND a.segment && int4range(q.f, q.t)
            AND (a.expires_at IS NULL OR a.expires_at > now())) AS busy,
         (SELECT count(*) FROM ~booking_passengers p WHERE p.inv_id = i.id AND p.status = 'WL') AS waiting
       FROM unnest($1::text[], $2::date[], $3::int[], $4::int[]) AS q (train_no, run_date, f, t)
       JOIN ~inventory i USING (train_no, run_date)`,
      [
        runs.map((r) => r.train.no),
        runs.map((r) => r.runDate),
        runs.map((r) => r.fromIdx),
        runs.map((r) => r.toIdx),
      ],
    );
    const key = (no, date, cls) => `${no}:${date}:${cls}`;
    const found = new Map(rows.map((r) => [key(r.train_no, r.run_date, r.cls), r]));
    const { wlLimit } = await this.config.get();
    return (run, cls) => {
      const { busy = 0, waiting = 0 } = found.get(key(run.train.no, run.runDate, cls)) ?? {};
      const free = this.inventory.seats(cls).length - busy;
      if (free > 0) return { status: 'AVL', count: free };
      if (waiting >= wlLimit || chartPrepared(run.journey.depMs)) return { status: 'REGRET', count: 0 };
      return { status: 'WL', count: waiting + 1 };
    };
  }

  async seatMap(query) {
    const run = resolveRun({ ...query, cls: query.cls ?? '' });
    const { rows } = await this.db.query(
      `SELECT a.seat_id, bool_or(a.kind = 'BOOKED') AS booked
       FROM ~seat_allocations a JOIN ~inventory i ON i.id = a.inv_id
       WHERE i.train_no = $1 AND i.run_date = $2 AND i.cls = $3 AND a.segment && int4range($4, $5)
         AND (a.expires_at IS NULL OR a.expires_at > now())
       GROUP BY a.seat_id`,
      [run.train.no, run.runDate, query.cls, run.fromIdx, run.toIdx],
    );
    const taken = new Map(rows.map((r) => [r.seat_id, r.booked ? 'booked' : 'held']));
    const seats = this.inventory.seats(query.cls).map((s) => ({ ...s, state: taken.get(s.id) ?? 'free' }));
    return {
      cls: query.cls,
      pat: classSeats(query.cls).pat,
      coaches: [...Map.groupBy(seats, (s) => s.coach)].map(([coach, list]) => ({
        id: coach,
        seats: list,
        free: list.filter((s) => s.state === 'free').length,
      })),
    };
  }

  /** Change tokens for train runs ("12002:2026-12-30"). A client refreshes when a token changes. */
  async live(runs) {
    const keys = String(runs ?? '')
      .split(',')
      .filter(Boolean)
      .slice(0, 100);
    const pairs = keys.map((k) => k.split(':'));
    if (pairs.some(([no, date]) => !TRAIN_BY_NO[no] || !isDate(date))) throw invalid('Invalid run list');
    const { rows } = await this.db.query(
      `SELECT i.train_no || ':' || i.run_date AS key, sum(i.version) AS version,
         sum((SELECT count(*) FROM ~seat_allocations a WHERE a.inv_id = i.id AND a.expires_at > now())) AS held
       FROM unnest($1::text[], $2::date[]) AS q (train_no, run_date) JOIN ~inventory i USING (train_no, run_date)
       GROUP BY 1`,
      [pairs.map((p) => p[0]), pairs.map((p) => p[1])],
    );
    const found = new Map(rows.map((r) => [r.key, `${r.version}.${r.held}`]));
    return Object.fromEntries(keys.map((k) => [k, found.get(k) ?? '0.0']));
  }
}
