/** Queries for the admin console. Access is enforced by the router (see routes.js). */
import { TRAINS, runsOn } from '../public/shared/reference.js';
import { isDate } from '../public/shared/time.js';
import { listBookings, listHolds } from './bookings.js';
import { invalid } from './errors.js';
import { audit } from './inventory.js';
import { seedAccounts } from './seed.js';

export class Admin {
  constructor(engine) {
    this.engine = engine;
    this.db = engine.db;
  }

  async stats() {
    const { row } = await this.db.query(`
      SELECT
        (SELECT count(*) FROM ~bookings) AS bookings,
        (SELECT count(*) FROM ~booking_passengers WHERE status = 'CNF') AS cnf,
        (SELECT count(*) FROM ~booking_passengers WHERE status = 'WL') AS wl,
        (SELECT count(*) FROM ~booking_passengers WHERE status = 'CAN') AS can,
        (SELECT coalesce(sum((fare->>'total')::int), 0) FROM ~bookings) AS gross,
        (SELECT coalesce(sum(amount), 0) FROM ~refunds) AS refunds,
        (SELECT count(*) FROM ~holds WHERE status = 'HELD' AND expires_at > now()) AS "activeHolds",
        (SELECT count(*) FROM ~seat_allocations WHERE expires_at > now()) AS "heldSeats",
        (SELECT count(*) FROM ~users) AS users,
        (SELECT coalesce(json_object_agg(status, n), '{}')
           FROM (SELECT status, count(*) AS n FROM ~payments GROUP BY status) s) AS payments`);
    return { ...row, net: row.gross - row.refunds };
  }

  bookings() {
    return listBookings(this.db);
  }

  holds() {
    return listHolds(this.db, null, 200);
  }

  async expireHold(admin, holdId) {
    const { invId } = await this.engine.findOwnHold(admin, holdId);
    await this.db.query(
      "UPDATE ~holds SET expires_at = clock_timestamp() WHERE id = $1 AND status = 'HELD'",
      [holdId],
    );
    await this.engine.inventory.change({ invId }, async () => null);
    await audit(this.db, admin.email, 'FORCE_EXPIRE', holdId);
    return this.engine.getHold(admin, holdId);
  }

  async occupancy(date) {
    if (!isDate(date)) throw invalid('Invalid date');
    const { rows } = await this.db.query(
      `SELECT i.train_no, i.cls,
         (SELECT count(DISTINCT seat_id) FROM ~seat_allocations a WHERE a.inv_id = i.id AND kind = 'BOOKED') AS booked,
         (SELECT count(DISTINCT seat_id) FROM ~seat_allocations a WHERE a.inv_id = i.id AND expires_at > now()) AS held,
         (SELECT count(*) FROM ~booking_passengers p WHERE p.inv_id = i.id AND p.status = 'WL') AS wl
       FROM ~inventory i WHERE i.run_date = $1`,
      [date],
    );
    const found = new Map(rows.map((r) => [`${r.train_no}:${r.cls}`, r]));
    return TRAINS.filter((t) => runsOn(t, date)).map((t) => ({
      trainNo: t.no,
      name: t.name,
      from: t.stops[0].code,
      to: t.stops.at(-1).code,
      classes: t.cls.map((cls) => {
        const { booked = 0, held = 0, wl = 0 } = found.get(`${t.no}:${cls}`) ?? {};
        return { cls, total: this.engine.inventory.seats(cls).length, booked, held, wl };
      }),
    }));
  }

  async updateUser(admin, userId, patch) {
    const user = await this.engine.auth.updateUser(admin, userId, patch);
    await audit(this.db, admin.email, 'USER_UPDATED', `${user.email} ${JSON.stringify(patch)}`);
    return user;
  }

  async updateConfig(admin, patch) {
    const config = await this.engine.config.update(patch);
    await audit(this.db, admin.email, 'CONFIG_UPDATED', JSON.stringify(patch));
    return config;
  }

  async auditLog() {
    const { rows } = await this.db.query('SELECT * FROM ~audit_log ORDER BY id DESC LIMIT 300');
    return rows.map((r) => ({ t: r.created_at, actor: r.actor, action: r.action, detail: r.detail }));
  }

  /** Demo reset: delete all accounts, bookings, payments and settings, then recreate demo accounts. */
  async reset() {
    await this.db.query(`TRUNCATE ~users, ~sessions, ~inventory, ~holds, ~bookings, ~booking_passengers,
      ~seat_allocations, ~payments, ~refunds, ~booking_events, ~idempotency_keys, ~rate_limits, ~audit_log, ~settings`);
    await seedAccounts(this.db);
    return { ok: true };
  }
}
