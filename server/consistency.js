/**
 * Independent audit of the database. It re-derives the truth from raw rows instead of trusting the
 * engine, and every count must be zero. Used by the tests, the Test Lab and the admin console.
 */
const CHECKS = {
  'No berth is allocated twice for overlapping segments': `
    SELECT count(*) FROM ~seat_allocations a JOIN ~seat_allocations b
      ON a.inv_id = b.inv_id AND a.seat_id = b.seat_id AND a.segment && b.segment AND a.id < b.id`,
  'Every confirmed passenger has exactly the berth on their ticket': `
    SELECT count(*) FROM ~booking_passengers p JOIN ~bookings b USING (pnr)
    WHERE p.status = 'CNF' AND NOT EXISTS (
      SELECT 1 FROM ~seat_allocations a WHERE a.pnr = p.pnr AND a.pax_idx = p.idx AND a.seat_id = p.seat_id
        AND a.inv_id = p.inv_id AND a.segment = int4range(b.from_idx, b.to_idx))`,
  'Every booked berth belongs to a confirmed passenger': `
    SELECT count(*) FROM ~seat_allocations a WHERE a.kind = 'BOOKED' AND NOT EXISTS (
      SELECT 1 FROM ~booking_passengers p WHERE p.pnr = a.pnr AND p.idx = a.pax_idx AND p.status = 'CNF')`,
  'Held berths belong only to live holds': `
    SELECT count(*) FROM ~seat_allocations a JOIN ~holds h ON h.id = a.hold_id
    WHERE a.kind = 'HOLD' AND h.status <> 'HELD'`,
  'Consumed holds and bookings match one to one': `
    SELECT count(*) FROM ~holds h FULL JOIN ~bookings b ON b.hold_id = h.id
    WHERE (h.status = 'CONSUMED') IS DISTINCT FROM (b.pnr IS NOT NULL)`,
  'Every booking is backed by its own captured payment of the right amount': `
    SELECT count(*) FROM ~bookings b LEFT JOIN ~payments p ON p.id = b.payment_id
    WHERE p.status IS DISTINCT FROM 'CAPTURED' OR p.pnr IS DISTINCT FROM b.pnr
       OR p.amount <> (b.fare->>'total')::int`,
  'No refund exceeds the fare paid, and no passenger is refunded twice': `
    SELECT count(*) FROM ~bookings b JOIN LATERAL (
      SELECT sum(amount) AS total, sum(cardinality(passengers)) AS n FROM ~refunds r WHERE r.pnr = b.pnr) r ON true
    WHERE r.total > (b.fare->>'total')::int
       OR r.n <> (SELECT count(*) FROM ~booking_passengers p WHERE p.pnr = b.pnr AND p.status = 'CAN')`,
};

/** @returns {{ok: boolean, checks: {name: string, violations: number}[]}} */
export async function checkConsistency(engine) {
  const checks = [];
  for (const [name, sql] of Object.entries(CHECKS))
    checks.push({ name, violations: (await engine.db.query(sql)).row.count });
  checks.push({
    name: 'Nobody is waitlisted while a berth they could use is free',
    violations: await avoidableWaits(engine),
  });
  return { ok: checks.every((c) => c.violations === 0), checks };
}

async function avoidableWaits({ db, inventory }) {
  const { rows } = await db.query(
    `SELECT DISTINCT p.inv_id AS id, i.cls, b.from_idx, b.to_idx
     FROM ~booking_passengers p JOIN ~bookings b USING (pnr) JOIN ~inventory i ON i.id = p.inv_id
     WHERE p.status = 'WL' AND b.departs_at > now()`,
  );
  let violations = 0;
  for (const r of rows) {
    const occupied = await inventory.occupancy(db, r);
    if (inventory.freeSeats(r, occupied, r.from_idx, r.to_idx).length) violations++;
  }
  return violations;
}
