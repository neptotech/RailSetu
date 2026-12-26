/** Reading bookings and holds: SQL rows -> API objects. */
import { classSeats } from '../public/shared/reference.js';

const ms = (column) => `(extract(epoch FROM ${column}) * 1000)::bigint`;

// Waitlist position is derived from queue order, so it moves up by itself as others clear.
const BOOKING_SQL = `
  SELECT b.*, u.email,
    (SELECT json_agg(json_build_object(
        'name', p.name, 'age', p.age, 'gender', p.gender, 'pref', p.pref, 'status', p.status,
        'seat', p.seat_id, 'bookedAs', p.booked_as,
        'position', CASE WHEN p.status = 'WL' THEN
          (SELECT count(*) FROM ~booking_passengers q
           WHERE q.inv_id = p.inv_id AND q.status = 'WL' AND q.wl_seq <= p.wl_seq) END
      ) ORDER BY p.idx) FROM ~booking_passengers p WHERE p.pnr = b.pnr) AS pax,
    (SELECT coalesce(json_agg(json_build_object(
        'ref', r.id, 'amount', r.amount, 'pax', r.passengers, 'by', r.issued_by, 't', ${ms('r.created_at')}
      ) ORDER BY r.created_at), '[]') FROM ~refunds r WHERE r.pnr = b.pnr) AS refunds,
    (SELECT coalesce(json_agg(json_build_object('t', ${ms('e.created_at')}, 'ev', e.event) ORDER BY e.id), '[]')
      FROM ~booking_events e WHERE e.pnr = b.pnr) AS history
  FROM ~bookings b JOIN ~users u ON u.id = b.user_id`;

export const berthLabel = (cls, seatId) => {
  const s = classSeats(cls).byId.get(seatId);
  return `CNF/${s.coach}/${s.no}/${s.berth}`;
};

function overallStatus(pax) {
  const active = pax.filter((p) => p.status !== 'CAN');
  if (!active.length) return 'CANCELLED';
  if (active.every((p) => p.status === 'WL')) return 'WAITLISTED';
  if (active.some((p) => p.status === 'WL')) return 'PARTIALLY CONFIRMED';
  return active.length < pax.length ? 'PARTIALLY CANCELLED' : 'CONFIRMED';
}

/** The journey snapshot splits into identifying fields and a "j" object with times. */
function journeyFields({ trainNo, trainName, runDate, from, to, cls, quota, ...j }) {
  return { trainNo, trainName, runDate, from, to, cls, quota, date: j.date, j };
}

function toBooking(row) {
  const journey = journeyFields(row.journey);
  const pax = row.pax.map(({ position, ...p }) => ({
    ...p,
    current:
      p.status === 'CNF' ? berthLabel(journey.cls, p.seat) : p.status === 'WL' ? `WL ${position}` : 'CAN',
  }));
  return {
    pnr: row.pnr,
    ...journey,
    userId: row.user_id,
    email: row.email,
    status: overallStatus(pax),
    pax,
    fare: row.fare,
    contactPhone: row.contact_phone,
    paymentId: row.payment_id,
    holdId: row.hold_id,
    via: row.via,
    createdAt: row.created_at,
    departed: row.departs_at <= Date.now(),
    refunds: row.refunds,
    refundTotal: row.refunds.reduce((sum, r) => sum + r.amount, 0),
    history: row.history,
  };
}

export async function findBooking(t, pnr) {
  const { row } = await t.query(`${BOOKING_SQL} WHERE b.pnr = $1`, [pnr]);
  return row && toBooking(row);
}

export async function listBookings(t, userId = null) {
  const { rows } = await t.query(
    `${BOOKING_SQL} WHERE $1::text IS NULL OR b.user_id = $1 ORDER BY b.created_at DESC LIMIT 200`,
    [userId],
  );
  return rows.map(toBooking);
}

const HOLD_SQL = 'SELECT h.*, b.pnr FROM ~holds h LEFT JOIN ~bookings b ON b.hold_id = h.id';

export function toHold(row) {
  const lapsed = row.status === 'HELD' && row.expires_at <= Date.now();
  return {
    id: row.id,
    userId: row.user_id,
    ...journeyFields(row.journey),
    pax: row.passengers,
    fare: row.fare,
    wl: row.waitlist,
    contactPhone: row.contact_phone,
    status: lapsed ? 'EXPIRED' : row.status,
    pnr: row.pnr ?? null,
    createdAt: row.created_at,
    exp: row.expires_at,
  };
}

export async function findHold(t, id) {
  const { row } = await t.query(`${HOLD_SQL} WHERE h.id = $1`, [id]);
  return row && { ...toHold(row), invId: row.inv_id };
}

export async function listHolds(t, userId = null, limit = 30) {
  const { rows } = await t.query(
    `${HOLD_SQL} WHERE $1::text IS NULL OR h.user_id = $1 ORDER BY h.created_at DESC LIMIT $2`,
    [userId, limit],
  );
  return rows.map(toHold);
}

export const toPayment = (p) => ({
  id: p.id,
  holdId: p.hold_id,
  userId: p.user_id,
  amount: p.amount,
  method: p.method,
  status: p.status,
  pnr: p.pnr,
  refundReason: p.refund_reason,
  capturedAt: p.captured_at,
  createdAt: p.created_at,
});
