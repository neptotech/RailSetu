/** The reservation engine: holds, payments, bookings, cancellation, recovery. */
import { randomInt } from 'node:crypto';
import { CHART_HOURS, fareFor } from '../public/shared/reference.js';
import { Auth, id } from './auth.js';
import { berthLabel, findBooking, findHold, listBookings, listHolds, toHold, toPayment } from './bookings.js';
import { Config } from './config.js';
import { ApiError, forbidden, holdExpired, invalid, notFound } from './errors.js';
import { claimKey, idempotent, storeResponse } from './idempotency.js';
import { Inventory, Rejection, audit, logEvent, refundUnusedPayments } from './inventory.js';
import {
  bookingBlock,
  chartPrepared,
  refundFor,
  resolveRun,
  validatePassengers,
  validateQuota,
} from './rules.js';
import { TrainSearch } from './search.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const owns = (user, record) => record.userId === user.id || user.role === 'admin';
const PAYMENT_METHODS = ['UPI', 'Card', 'Net Banking', 'Wallet'];

export class Engine {
  /** @param options.config fixed settings; options.seatLimit / raceDelayMs: see Inventory */
  constructor(db, options = {}) {
    this.db = db;
    this.config = new Config(db, options.config);
    this.auth = new Auth(db);
    this.inventory = new Inventory(db, this.config, options);
    this.trains = new TrainSearch(db, this.config, this.inventory);
  }

  /* ---------- holds ---------- */

  async createHold(user, request, key) {
    const cfg = await this.config.get();
    const quota = validateQuota(request.quota || 'GN');
    const { cls } = request;
    const run = resolveRun({ ...request, cls: cls ?? '' });
    const block = bookingBlock(run.journey, quota);
    if (block)
      throw new ApiError('NOT_BOOKABLE', `This journey cannot be booked: ${block.toLowerCase()}`, 422);
    const passengers = validatePassengers(request.passengers, quota, cls, cfg.maxPax);
    const phone = String(request.contactPhone ?? '').trim();
    if (phone && !/^\d{10}$/.test(phone)) throw invalid('Enter a valid 10-digit mobile number');
    const { seatIds } = request;
    if (seatIds !== undefined && (!Array.isArray(seatIds) || seatIds.some((s) => typeof s !== 'string')))
      throw invalid('Invalid seat selection');

    const per = fareFor(run.train, cls, run.journey.km, quota);
    const fare = { per, count: passengers.length, total: per.total * passengers.length };
    const journey = {
      trainNo: run.train.no,
      trainName: run.train.name,
      runDate: run.runDate,
      from: request.from,
      to: request.to,
      fromIdx: run.fromIdx,
      toIdx: run.toIdx,
      cls,
      quota,
      ...run.journey,
    };

    return this.inventory.change(
      { trainNo: run.train.no, runDate: run.runDate, cls },
      async (t, inv) => {
        const active = await t.query(
          "SELECT count(*) AS n FROM ~holds WHERE user_id = $1 AND status = 'HELD' AND expires_at > clock_timestamp()",
          [user.id],
        );
        if (active.row.n >= cfg.maxActiveHolds)
          throw new ApiError(
            'BOOKING_LIMIT',
            `You already have ${active.row.n} pending bookings. Complete or release them first.`,
            422,
          );

        const free = this.inventory.freeSeats(
          inv,
          await this.inventory.occupancy(t, inv),
          run.fromIdx,
          run.toIdx,
        );
        const seats = this.inventory.allocate(free, passengers, seatIds);
        if (!seats) await this.#checkWaitlist(t, inv, run, passengers.length, free.length, request, cfg);

        await inv.beginWrite();
        const holdId = id('H');
        const pax = passengers.map((p, i) => ({ ...p, seat: seats?.[i] ?? null }));
        const label = `${holdId} ${run.train.no} ${request.from}-${request.to} ${cls} x${pax.length}`;
        // One statement for hold, berths and audit keeps the time spent holding the lock short.
        const { row } = await t.query(
          `WITH hold AS (
             INSERT INTO ~holds (id, user_id, inv_id, waitlist, journey, passengers, fare, contact_phone, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp() + make_interval(secs => $9))
             RETURNING *
           ), berths AS (
             INSERT INTO ~seat_allocations (inv_id, seat_id, segment, kind, hold_id, pax_idx, expires_at)
             SELECT hold.inv_id, s.seat, int4range($10, $11), 'HOLD', hold.id, s.n - 1, hold.expires_at
             FROM hold, unnest($12::text[]) WITH ORDINALITY AS s (seat, n)
           ), log AS (
             INSERT INTO ~audit_log (actor, action, detail) VALUES ($13, 'HOLD_CREATED', $14)
           )
           SELECT * FROM hold`,
          [
            holdId,
            user.id,
            inv.id,
            !seats,
            journey,
            JSON.stringify(pax),
            fare,
            phone,
            cfg.holdTtlSec,
            run.fromIdx,
            run.toIdx,
            seats ?? [],
            user.email,
            seats ? label : `${label} (waitlist)`,
          ],
        );
        return toHold(row);
      },
      { idem: idempotent(user.id, 'hold', key, request), lockUser: user.id },
    );
  }

  /** Not enough seats: allow a waitlist hold if asked for and there is room, otherwise reject. */
  async #checkWaitlist(t, inv, run, wanted, free, { allowWaitlist }, { wlLimit }) {
    const { row } = await t.query(
      `SELECT (SELECT count(*) FROM ~booking_passengers WHERE inv_id = $1 AND status = 'WL') AS waiting,
         (SELECT coalesce(sum(jsonb_array_length(passengers)), 0) FROM ~holds
          WHERE inv_id = $1 AND status = 'HELD' AND waitlist) AS reserving`,
      [inv.id],
    );
    if (row.waiting + row.reserving + wanted > wlLimit || chartPrepared(run.journey.depMs))
      throw new ApiError('REGRET', 'No seats left and the waitlist is closed for this class (REGRET)', 409, {
        free,
      });
    if (!allowWaitlist)
      throw new ApiError(
        'INSUFFICIENT_SEATS',
        free
          ? `Only ${free} seat${free > 1 ? 's' : ''} left for this journey`
          : 'No seats available, but you can join the waitlist',
        409,
        { free, wl: row.waiting + 1 },
      );
  }

  async getHold(user, holdId) {
    const { invId, ...hold } = await this.findOwnHold(user, holdId);
    return hold;
  }

  async findOwnHold(user, holdId) {
    const hold = await findHold(this.db, holdId);
    if (!hold) throw notFound('Reservation hold');
    if (!owns(user, hold)) throw forbidden();
    return hold;
  }

  /** End a hold early. Holds that already ended are returned unchanged. */
  async releaseHold(user, holdId) {
    const { invId } = await this.findOwnHold(user, holdId);
    await this.inventory.change({ invId }, async (t, inv) => {
      await inv.beginWrite();
      const { count } = await t.query(
        "UPDATE ~holds SET status = 'RELEASED', ended_at = clock_timestamp() WHERE id = $1 AND status = 'HELD'",
        [holdId],
      );
      if (!count) return;
      await this.inventory.releaseHolds(t, inv, [holdId], 'Seats were released before confirmation');
      await audit(t, user.email, 'HOLD_RELEASED', holdId);
    });
    return this.getHold(user, holdId);
  }

  async activity(user) {
    await this.#settlePayments(this.db);
    const [holds, payments] = await Promise.all([
      listHolds(this.db, user.id),
      this.db.query('SELECT * FROM ~payments WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30', [
        user.id,
      ]),
    ]);
    return { holds, payments: payments.rows.map(toPayment) };
  }

  /* ---------- payments (simulated gateway) ---------- */

  /** A hold has one live payment at a time; asking again returns it rather than charging twice. */
  async createPayment(user, { holdId, method = 'UPI' }, key) {
    if (!PAYMENT_METHODS.includes(method)) throw invalid('Unknown payment method');
    const idem = idempotent(user.id, 'payment', key, { holdId, method });
    return this.db.transaction(async (t) => {
      const replay = await claimKey(t, idem);
      if (replay) return replay;
      const { row: hold } = await t.query(
        "SELECT *, status = 'HELD' AND expires_at > clock_timestamp() AS active FROM ~holds WHERE id = $1 FOR UPDATE",
        [holdId],
      );
      if (!hold) throw notFound('Reservation hold');
      if (hold.user_id !== user.id) throw forbidden();
      if (!hold.active) throw holdExpired();
      let { row } = await t.query(
        "SELECT * FROM ~payments WHERE hold_id = $1 AND status IN ('INITIATED', 'PENDING', 'CAPTURED')",
        [holdId],
      );
      if (!row)
        ({ row } = await t.query(
          'INSERT INTO ~payments (id, hold_id, user_id, amount, method) VALUES ($1, $2, $3, $4, $5) RETURNING *',
          [id('P'), holdId, user.id, hold.fare.total, method],
        ));
      const payment = toPayment(row);
      await storeResponse(t, idem, payment);
      return payment;
    });
  }

  /**
   * Stand-in for the bank. "success" captures; "failure" declines; "timeout" answers 504 and
   * captures about 1.5 s later; "interrupted" captures but the client is expected to vanish.
   */
  async simulateGateway(user, paymentId, outcome = 'success') {
    if (!['success', 'failure', 'timeout', 'interrupted'].includes(outcome))
      throw invalid('Unknown gateway outcome');
    const { row } = await this.db.query('SELECT * FROM ~payments WHERE id = $1', [paymentId]);
    if (!row) throw notFound('Payment');
    if (row.user_id !== user.id) throw forbidden('This payment belongs to another account');
    if (row.status !== 'INITIATED') return this.getPayment(user, paymentId);
    await sleep(150);
    // Conditional on INITIATED, so concurrent gateway callbacks take effect once.
    const status = { failure: 'FAILED', timeout: 'PENDING' }[outcome] ?? 'CAPTURED';
    await this.db.query(
      `UPDATE ~payments SET status = $2,
         captured_at = CASE WHEN $2 = 'CAPTURED' THEN clock_timestamp() END,
         settles_at = CASE WHEN $2 = 'PENDING' THEN clock_timestamp() + interval '1.5 seconds' END
       WHERE id = $1 AND status = 'INITIATED'`,
      [paymentId, status],
    );
    if (outcome === 'failure')
      throw new ApiError(
        'PAYMENT_FAILED',
        'Payment was declined by your bank (simulated). No amount was deducted.',
        402,
      );
    if (outcome === 'timeout')
      throw new ApiError('GATEWAY_TIMEOUT', 'The payment gateway did not respond in time', 504);
    return this.getPayment(user, paymentId);
  }

  async getPayment(user, paymentId) {
    await this.#settlePayments(this.db, paymentId);
    const { row } = await this.db.query('SELECT * FROM ~payments WHERE id = $1', [paymentId]);
    if (!row) throw notFound('Payment');
    const payment = toPayment(row);
    if (!owns(user, payment)) throw forbidden('This payment belongs to another account');
    return payment;
  }

  /** Apply simulated late captures that have come due. */
  #settlePayments(t, paymentId = null) {
    return t.query(
      `UPDATE ~payments SET status = 'CAPTURED', captured_at = settles_at
       WHERE status = 'PENDING' AND settles_at <= clock_timestamp() AND ($1::text IS NULL OR id = $1)`,
      [paymentId],
    );
  }

  /* ---------- bookings ---------- */

  /** Turn a paid hold into a booking, exactly once. Repeats return the existing booking. */
  async confirmBooking(user, { holdId, paymentId }, key) {
    const hold = await findHold(this.db, String(holdId ?? ''));
    if (!hold) throw notFound('Reservation hold');
    if (hold.userId !== user.id) throw forbidden();
    const idem = idempotent(user.id, 'confirm', key, { holdId, paymentId });
    return this.#confirm(hold, paymentId, 'client', idem);
  }

  #confirm({ id: holdId, invId, userId }, paymentId, via, idem = null) {
    return this.inventory.change(
      { invId },
      async (t, inv) => {
        await this.#settlePayments(t, paymentId);
        // Everything is re-read here, inside the transaction that will write.
        const { row: hold } = await t.query('SELECT * FROM ~holds WHERE id = $1', [holdId]);
        if (hold.status === 'CONSUMED') {
          const { row } = await t.query('SELECT pnr FROM ~bookings WHERE hold_id = $1', [holdId]);
          return { ...(await findBooking(t, row.pnr)), _replayed: true };
        }
        const { row: payment } = await t.query('SELECT * FROM ~payments WHERE id = $1 FOR UPDATE', [
          paymentId,
        ]);
        if (payment?.hold_id !== holdId)
          throw new ApiError('PAYMENT_INVALID', 'Payment does not belong to this reservation', 422);
        // Commit (expiry and refund are already done in this transaction), then report the failure.
        if (hold.status !== 'HELD') return new Rejection(holdExpired());
        if (['INITIATED', 'PENDING'].includes(payment.status))
          throw new ApiError('PAYMENT_PENDING', 'Payment is still being processed', 409);
        if (payment.status !== 'CAPTURED')
          throw new ApiError('PAYMENT_FAILED', 'Payment was not successful', 402);
        if (payment.amount !== hold.fare.total)
          throw new ApiError('PAYMENT_MISMATCH', 'Payment amount does not match the fare', 422);

        await inv.beginWrite();
        const pnr = await this.insertBooking(t, inv, hold, paymentId, via);
        if (hold.waitlist) await this.inventory.promoteWaitlist(t, inv); // seats may have freed up since
        const booking = await findBooking(t, pnr);
        await audit(
          t,
          via === 'client' ? booking.email : 'system',
          via === 'client' ? 'BOOKING_CONFIRMED' : 'BOOKING_RECOVERED',
          `${pnr} ${booking.trainNo} ${inv.cls} x${booking.pax.length}`,
        );
        return booking;
      },
      { idem },
    );
  }

  /** Write booking, passengers, berths, hold and payment together. Runs inside #confirm's transaction. */
  async insertBooking(t, inv, hold, paymentId, via) {
    const { journey: j, passengers } = hold;
    const pnr = String(randomInt(2, 9)) + String(randomInt(1e9)).padStart(9, '0');
    await t.query(
      `INSERT INTO ~bookings
         (pnr, hold_id, user_id, inv_id, payment_id, journey, fare, from_idx, to_idx, departs_at, contact_phone, via)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, to_timestamp($10::float8 / 1000), $11, $12)`,
      [
        pnr,
        hold.id,
        hold.user_id,
        inv.id,
        paymentId,
        j,
        hold.fare,
        j.fromIdx,
        j.toIdx,
        j.depMs,
        hold.contact_phone,
        via,
      ],
    );
    const { row: queue } = await t.query(
      "SELECT count(*) AS waiting FROM ~booking_passengers WHERE inv_id = $1 AND status = 'WL'",
      [inv.id],
    );
    const rows = passengers.map((p, i) => ({
      ...p,
      idx: i,
      booked_as: hold.waitlist ? `WL ${queue.waiting + i + 1}` : berthLabel(inv.cls, p.seat),
    }));
    await t.query(
      `INSERT INTO ~booking_passengers (pnr, idx, inv_id, name, age, gender, pref, status, seat_id, booked_as, wl_seq)
       SELECT $1, idx, $2, name, age, gender, pref, $3::text, seat, booked_as,
         CASE WHEN $3::text = 'WL' THEN nextval('~waitlist_seq') END
       FROM (SELECT * FROM jsonb_to_recordset($4::jsonb) AS x
         (idx int, name text, age int, gender text, pref text, seat text, booked_as text) ORDER BY idx) p`,
      [pnr, inv.id, hold.waitlist ? 'WL' : 'CNF', JSON.stringify(rows)],
    );
    if (!hold.waitlist) {
      const { count } = await t.query(
        "UPDATE ~seat_allocations SET kind = 'BOOKED', pnr = $2, expires_at = NULL WHERE hold_id = $1 AND kind = 'HOLD'",
        [hold.id, pnr],
      );
      if (count !== passengers.length) throw new Error(`Hold ${hold.id} lost its seats`);
    }
    await t.query("UPDATE ~holds SET status = 'CONSUMED', ended_at = clock_timestamp() WHERE id = $1", [
      hold.id,
    ]);
    await t.query('UPDATE ~payments SET pnr = $2 WHERE id = $1', [paymentId, pnr]);
    await logEvent(
      t,
      pnr,
      via === 'client' ? 'Booked' : 'Booking completed automatically after an interrupted session',
    );
    return pnr;
  }

  myBookings(user) {
    return listBookings(this.db, user.id);
  }

  async getBooking(user, pnr) {
    const booking = await findBooking(this.db, pnr);
    if (!booking) throw new ApiError('NOT_FOUND', 'No booking found for this PNR', 404);
    if (!owns(user, booking)) throw forbidden('This booking belongs to another account');
    return booking;
  }

  /** Public enquiry: passenger names are masked and nothing about the account is included. */
  async pnrStatus(pnr) {
    if (!/^\d{10}$/.test(pnr)) throw invalid('PNR must be a 10-digit number');
    const b = await findBooking(this.db, pnr);
    if (!b) throw new ApiError('NOT_FOUND', 'PNR not found. Check the number and try again.', 404);
    const mask = (name) =>
      name
        .split(' ')
        .map((w) => w[0] + '*'.repeat(Math.max(1, w.length - 1)))
        .join(' ');
    const { trainNo, trainName, date, runDate, from, to, cls, quota, j, status } = b;
    return {
      pnr,
      trainNo,
      trainName,
      date,
      runDate,
      from,
      to,
      cls,
      quota,
      j,
      status,
      chart: chartPrepared(j.depMs) ? 'Chart prepared' : 'Chart not prepared',
      pax: b.pax.map((p, i) => ({ n: i + 1, name: mask(p.name), bookedAs: p.bookedAs, current: p.current })),
    };
  }

  /* ---------- cancellation ---------- */

  #refundLines(booking, indexes) {
    const per = booking.fare.per.total;
    return indexes.map((i) => ({
      i,
      ...refundFor(booking.pax[i].status, booking.cls, per, booking.j.depMs),
    }));
  }

  /** Requested passengers (default: all) that are not cancelled yet. */
  #cancellable(booking, paxIdx) {
    const all = booking.pax.map((_, i) => i);
    const wanted = paxIdx?.length ? [...new Set(paxIdx.map(Number))] : all;
    if (wanted.some((i) => !all.includes(i))) throw invalid('Invalid passenger selection');
    return wanted.filter((i) => booking.pax[i].status !== 'CAN');
  }

  async refundQuote(user, pnr, paxIdx) {
    const booking = await this.getBooking(user, pnr);
    return this.#refundLines(booking, this.#cancellable(booking, paxIdx));
  }

  async cancelBooking(user, pnr, paxIdx, key) {
    if (paxIdx !== undefined && !Array.isArray(paxIdx)) throw invalid('Invalid passenger selection');
    const booking = await this.getBooking(user, pnr); // checks ownership
    const { row } = await this.db.query('SELECT inv_id FROM ~bookings WHERE pnr = $1', [pnr]);
    return this.inventory.change(
      { invId: row.inv_id },
      async (t, inv) => {
        const current = await findBooking(t, pnr);
        const targets = this.#cancellable(current, paxIdx);
        if (!targets.length)
          throw new ApiError('ALREADY_CANCELLED', 'Selected passengers are already cancelled', 409);
        if (current.departed)
          throw new ApiError('NOT_ALLOWED', 'Cancellation is not allowed after departure', 422);
        const lines = this.#refundLines(current, targets);
        const by = booking.userId === user.id ? 'passenger' : 'admin';
        const amount = await this.#cancelPassengers(t, inv, pnr, lines, by, 'Cancelled');
        await audit(
          t,
          user.email,
          'CANCELLED',
          `${pnr} passengers ${targets.map((i) => i + 1)} refund Rs ${amount}`,
        );
        return { booking: await findBooking(t, pnr), refund: { amount, lines } };
      },
      { idem: idempotent(user.id, 'cancel', key, { pnr, paxIdx }) },
    );
  }

  /** Mark passengers cancelled, free their berths, record one refund, move the waitlist up. */
  async #cancelPassengers(t, inv, pnr, lines, by, verb) {
    const indexes = lines.map((l) => l.i);
    const amount = lines.reduce((sum, l) => sum + l.refund, 0);
    await inv.beginWrite();
    await t.query(
      "UPDATE ~booking_passengers SET status = 'CAN', seat_id = NULL WHERE pnr = $1 AND idx = ANY($2)",
      [pnr, indexes],
    );
    await t.query('DELETE FROM ~seat_allocations WHERE pnr = $1 AND pax_idx = ANY($2)', [pnr, indexes]);
    await t.query(
      'INSERT INTO ~refunds (id, pnr, amount, passengers, issued_by) VALUES ($1, $2, $3, $4, $5)',
      [id('R'), pnr, amount, indexes, by],
    );
    const who = `passenger${indexes.length > 1 ? 's' : ''} ${indexes.map((i) => i + 1).join(', ')}`;
    await logEvent(t, pnr, `${verb} ${who} · refund ₹${amount.toLocaleString('en-IN')}`);
    await this.inventory.promoteWaitlist(t, inv);
    return amount;
  }

  /* ---------- recovery ---------- */

  /**
   * Background worker: expires holds, completes or refunds interrupted bookings, and closes
   * waitlists at charting. Every step is idempotent and safe to run on many instances at once.
   * Correctness never depends on it running on time; it only makes clean-up prompt.
   */
  async sweep({ housekeeping = false } = {}) {
    const report = { expired: 0, recovered: 0, refunded: 0, charted: 0 };
    const { reconcileGraceSec } = await this.config.get();
    await this.#settlePayments(this.db);

    const lapsed = await this.db.query(
      "SELECT DISTINCT inv_id FROM ~holds WHERE status = 'HELD' AND expires_at <= now() LIMIT 50",
    );
    for (const { inv_id } of lapsed.rows)
      await this.#attempt(async () => {
        report.expired += (
          await this.inventory.change({ invId: inv_id }, async (_, inv) => ({ n: inv.expired }))
        ).n;
      });

    const interrupted = await this.db.query(
      `SELECT p.id, p.hold_id FROM ~payments p JOIN ~holds h ON h.id = p.hold_id
       WHERE p.status = 'CAPTURED' AND p.pnr IS NULL AND h.status = 'HELD' AND h.expires_at > now()
         AND p.captured_at <= now() - make_interval(secs => $1) LIMIT 50`,
      [reconcileGraceSec],
    );
    for (const p of interrupted.rows)
      await this.#attempt(async () => {
        const booking = await this.#confirm(await findHold(this.db, p.hold_id), p.id, 'reconciler');
        if (!booking._replayed) report.recovered++;
      });

    report.refunded = await refundUnusedPayments(this.db, 'Seat hold ended before the booking was confirmed');

    const charted = await this.db.query(
      `SELECT DISTINCT b.pnr, b.inv_id FROM ~bookings b JOIN ~booking_passengers p USING (pnr)
       WHERE p.status = 'WL' AND b.departs_at <= now() + make_interval(hours => $1) LIMIT 50`,
      [CHART_HOURS],
    );
    for (const { pnr, inv_id } of charted.rows)
      await this.#attempt(async () => {
        await this.inventory.change({ invId: inv_id }, async (t, inv) => {
          const booking = await findBooking(t, pnr);
          const fare = booking.fare.per.total;
          const lines = booking.pax.flatMap((p, i) =>
            p.status === 'WL' ? [{ i, fare, deduction: 0, refund: fare }] : [],
          );
          if (!lines.length) return;
          const amount = await this.#cancelPassengers(
            t,
            inv,
            pnr,
            lines,
            'system',
            'Chart prepared, waitlist not cleared:',
          );
          await audit(t, 'system', 'WL_CLOSED', `${pnr} refund Rs ${amount}`);
          report.charted++;
        });
      });

    if (housekeeping) {
      await this.db.query('DELETE FROM ~sessions WHERE expires_at < now()');
      await this.db.query("DELETE FROM ~rate_limits WHERE window_start < now() - interval '1 hour'");
      await this.db.query("DELETE FROM ~idempotency_keys WHERE created_at < now() - interval '3 days'");
      await this.db.query("DELETE FROM ~audit_log WHERE created_at < now() - interval '90 days'");
    }
    return report;
  }

  /** One failing record must not stop the sweep; it is retried on the next one. */
  async #attempt(fn) {
    try {
      await fn();
    } catch (e) {
      if (!(e instanceof ApiError)) console.error('sweep:', e);
    }
  }
}
