/**
 * Evidence scenarios. Each receives:
 *   sandbox(options)  create an isolated system (see sandbox.js)
 *   log(text)         add a line to the evidence log
 *   check(ok, text)   record an assertion
 */
import { addDays, today } from '../../public/shared/time.js';
import { TRAIN_BY_NO, findRun } from '../../public/shared/reference.js';
import { Engine } from '../engine.js';
import { tally } from './client.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const passengers = (n = 1) =>
  Array.from({ length: n }, (_, i) => ({
    name: `Lab Passenger ${i + 1}`,
    age: 30 + i,
    gender: i % 2 ? 'F' : 'M',
  }));

/** A daily train, three days out. */
const TRIP = () => ({
  trainNo: '12002',
  date: addDays(today(), 3),
  from: 'NDLS',
  to: 'BPL',
  cls: 'CC',
  quota: 'GN',
});
const trip = (n = 1, extra = {}) => ({ ...TRIP(), passengers: passengers(n), ...extra });

/** Resolve all calls started together, so they genuinely overlap on separate database connections. */
const together = (clients, fn) => Promise.all(clients.map(fn));

const allocationsOf = async (s, seat) =>
  (await s.db.query('SELECT count(*) FROM ~seat_allocations WHERE seat_id = $1', [seat])).row.count;

export const scenarios = [
  {
    id: 'T1',
    req: 'Concurrency',
    name: '40 passengers race for the same seat and exactly one wins',
    async run({ sandbox, log, check }) {
      for (const strategy of ['pessimistic', 'optimistic']) {
        const s = await sandbox({ config: { strategy }, raceDelayMs: 2 });
        const users = await s.users(40);
        log(`[${strategy}] 40 concurrent POST /api/holds for seat C1-12`);
        const results = await together(users, (u) => u.hold(trip(1, { seatIds: ['C1-12'] })));
        const counts = tally(results);
        log(`responses: ${JSON.stringify(counts)}; internal retries: ${s.engine.inventory.stats.retries}`);
        check(counts.OK === 1, `[${strategy}] exactly one hold succeeded`);
        check(counts.SEAT_UNAVAILABLE === 39, `[${strategy}] the other 39 got 409 SEAT_UNAVAILABLE`);
        check(
          (await allocationsOf(s, 'C1-12')) === 1,
          `[${strategy}] the database has one allocation for C1-12`,
        );
        const winner = results.findIndex((r) => r.ok);
        const hold = results[winner].data;
        const payment = (await users[winner].pay(hold.id)).data;
        await users[winner].gateway(payment.id, 'success');
        const booking = (await users[winner].confirm(hold.id, payment.id)).data;
        check(
          booking.status === 'CONFIRMED' && booking.pax[0].seat === 'C1-12',
          `[${strategy}] winner confirmed on C1-12`,
        );
      }
    },
  },
  {
    id: 'T2',
    req: 'Inventory consistency',
    name: 'Auto-allocation under load never oversells a class',
    async run({ sandbox, log, check }) {
      const s = await sandbox({ seatLimit: 10 });
      const users = await s.users(25);
      log('10 seats on sale; 25 users each request 2 seats at the same moment');
      const results = await together(users, (u) => u.hold(trip(2)));
      log(`responses: ${JSON.stringify(tally(results))}`);
      const winners = users.filter((_, i) => results[i].ok);
      const holds = results.filter((r) => r.ok).map((r) => r.data);
      const seats = holds.flatMap((h) => h.pax.map((p) => p.seat));
      check(holds.length === 5, 'exactly 5 holds (10 seats) granted');
      check(new Set(seats).size === 10, 'all 10 seats used, none held twice');
      log('All 5 winners pay and confirm at once');
      const bookings = await together(winners, async (u, i) => {
        const p = (await u.pay(holds[i].id)).data;
        await u.gateway(p.id, 'success');
        return (await u.confirm(holds[i].id, p.id)).data;
      });
      check(new Set(bookings.map((b) => b.pnr)).size === 5, '5 distinct PNRs');
      check(
        new Set(bookings.flatMap((b) => b.pax.map((p) => p.seat))).size === 10,
        '10 distinct confirmed seats',
      );
      const now = await users[0].availability(TRIP());
      check(now.status === 'WL', `sold-out class now shows ${now.status}${now.count}`);
    },
  },
  {
    id: 'T3',
    req: 'Hold expiry',
    name: 'An expired hold frees its seat and cannot be confirmed late',
    async run({ sandbox, log, check }) {
      const s = await sandbox({ config: { holdTtlSec: 1 } });
      const [a, b] = await s.users(2);
      const { hold, paymentId } = await a.holdAndPay(trip(1, { seatIds: ['C1-5'] }));
      log(`A holds C1-5 for 1 s and pays (${paymentId} captured)`);
      const early = await b.hold(trip(1, { seatIds: ['C1-5'] }));
      check(early.code === 'SEAT_UNAVAILABLE', 'B cannot take C1-5 while A holds it');
      await sleep(1100);
      log('1.1 s later, with no background worker running, A tries to confirm');
      const late = await a.confirm(hold.id, paymentId, 'late');
      check(
        late.status === 410 && late.code === 'HOLD_EXPIRED',
        'late confirmation rejected with 410 HOLD_EXPIRED',
      );
      const payment = await a.payment(paymentId);
      check(payment.status === 'REFUNDED', `A's payment refunded automatically (${payment.refundReason})`);
      check((await a.bookings()).length === 0, 'no booking was created');
      const retry = await b.hold(trip(1, { seatIds: ['C1-5'] }));
      check(retry.ok && retry.data.pax[0].seat === 'C1-5', 'B can now hold C1-5');
      check((await a.getHold(hold.id)).status === 'EXPIRED', "A's hold is recorded as EXPIRED");
      await sleep(1100);
      const report = await s.engine.sweep();
      check(report.expired === 1, `background sweep expires B's abandoned hold: ${JSON.stringify(report)}`);
      check((await allocationsOf(s, 'C1-5')) === 0, 'C1-5 is free again');
    },
  },
  {
    id: 'T4',
    req: 'Duplicate requests',
    name: 'Repeated confirmations create one booking and one charge',
    async run({ sandbox, log, check }) {
      const s = await sandbox();
      const [a] = await s.users(1);
      const { hold, paymentId } = await a.holdAndPay(trip(3));
      const ten = Array(10).fill(a);
      log('10 concurrent POST /api/bookings with the same Idempotency-Key');
      const same = await together(ten, (u) => u.confirm(hold.id, paymentId, 'confirm-1'));
      const pnrs = new Set(same.map((r) => r.data?.pnr));
      log(`PNRs: ${[...pnrs]}; replayed responses: ${same.filter((r) => r.data?._replayed).length}`);
      check(same.every((r) => r.ok) && pnrs.size === 1, 'all 10 succeed with the same PNR');
      check(same.filter((r) => r.data._replayed).length === 9, 'one request did the work, nine were replays');
      const different = await together(ten, (u, i) => u.confirm(hold.id, paymentId, `other-${i}`));
      check(
        different.every((r) => pnrs.has(r.data?.pnr)),
        '10 more with different keys still return that PNR',
      );
      check((await a.bookings()).length === 1, 'the user has exactly one booking');
      const holds = await together(ten, (u) => u.hold(trip(1), 'double-click'));
      check(new Set(holds.map((r) => r.data?.id)).size === 1, '10 identical hold requests create one hold');
      const payments = await together(ten, (u, i) => u.pay(holds[0].data.id, `pay-${i}`));
      check(
        new Set(payments.map((r) => r.data?.id)).size === 1,
        '10 payment requests create one payment (no double charge)',
      );
      const reused = await a.hold(trip(2), 'double-click');
      check(reused.code === 'IDEMPOTENCY_MISMATCH', 'reusing a key for a different request is rejected');
    },
  },
  {
    id: 'T5',
    req: 'Retries and timeouts',
    name: 'Gateway timeout, polling, then a single confirmed booking',
    async run({ sandbox, log, check }) {
      const s = await sandbox();
      const [a] = await s.users(1);
      const hold = (await a.hold(trip(1))).data;
      const payment = (await a.pay(hold.id)).data;
      const timedOut = await a.gateway(payment.id, 'timeout');
      check(timedOut.status === 504, 'gateway call answers 504 GATEWAY_TIMEOUT');
      const tooEarly = await a.confirm(hold.id, payment.id, 'c');
      check(tooEarly.code === 'PAYMENT_PENDING', 'confirmation refused while the payment is pending');
      let status;
      for (let i = 0; i < 12 && status !== 'CAPTURED'; i++) {
        await sleep(250);
        status = (await a.payment(payment.id)).status;
      }
      log(`payment after polling: ${status}`);
      const retried = await a.confirm(hold.id, payment.id, 'c');
      check(retried.data?.status === 'CONFIRMED', 'retrying with the same key now confirms the booking');
      const hold2 = (await a.hold(trip(1))).data;
      const declined = (await a.pay(hold2.id, 'p1')).data;
      check((await a.gateway(declined.id, 'failure')).status === 402, 'declined payment answers 402');
      check((await a.getHold(hold2.id)).status === 'HELD', 'seats stay held after a decline');
      const second = (await a.pay(hold2.id, 'p2')).data;
      await a.gateway(second.id, 'success');
      check((await a.confirm(hold2.id, second.id)).ok, 'a second payment attempt succeeds');
    },
  },
  {
    id: 'T6',
    req: 'Interrupted operations',
    name: 'Client vanishes or the server crashes mid-booking, and nothing is half-done',
    async run({ sandbox, log, check }) {
      const s = await sandbox({ config: { reconcileGraceSec: 0 } });
      const [a] = await s.users(1);
      const first = await a.holdAndPay(trip(2));
      log('Payment captured, but the client never confirms. Running the background sweep');
      const report = await s.engine.sweep();
      const [recovered] = await a.bookings();
      check(
        report.recovered === 1 && recovered?.via === 'reconciler',
        'the server completes the booking itself',
      );
      check((await a.payment(first.paymentId)).pnr === recovered.pnr, 'the payment is linked to that PNR');

      class CrashingEngine extends Engine {
        async insertBooking(t, ...args) {
          await super.insertBooking(t, ...args);
          await t.query('SELECT pg_terminate_backend(pg_backend_pid())'); // connection dies before COMMIT
        }
      }
      const c = await sandbox({ engineClass: CrashingEngine, config: { holdTtlSec: 2 } });
      const [b] = await c.users(1);
      const second = await b.holdAndPay(trip(2));
      log('Database connection is killed after the booking rows are written but before COMMIT');
      const error = console.error;
      console.error = () => {};
      const crashed = await b
        .confirm(second.hold.id, second.paymentId, 'crash')
        .finally(() => (console.error = error));
      check(crashed.status === 500, 'the client sees a 500');
      check((await b.bookings()).length === 0, 'no partial booking exists');
      check((await b.getHold(second.hold.id)).status === 'HELD', 'the hold and its seats are intact');
      const recoveredEngine = new Engine(c.db, { config: { holdTtlSec: 2 } });
      const user = { id: b.id };
      const again = await recoveredEngine.confirmBooking(
        user,
        { holdId: second.hold.id, paymentId: second.paymentId },
        'crash',
      );
      check(
        again.status === 'CONFIRMED' && !again._replayed,
        'retrying with the same key completes the booking',
      );

      const third = await b.holdAndPay(trip(1));
      await sleep(2100);
      const late = await c.engine.sweep();
      check(late.expired === 1, 'a paid hold that expired unattended is closed');
      check((await b.payment(third.paymentId)).status === 'REFUNDED', 'and its payment is refunded');
    },
  },
  {
    id: 'T7',
    req: 'Cancellation',
    name: 'Cancellation releases inventory exactly once',
    async run({ sandbox, log, check }) {
      const s = await sandbox();
      const [a] = await s.users(1);
      const free = async () => (await a.availability(TRIP())).count;
      const before = await free();
      const b = await a.book(trip(3));
      check((await free()) === before - 3, `availability ${before} -> ${before - 3} after booking 3 seats`);
      const partial = await a.cancel(b.pnr, [1], 'cx-1');
      check(
        partial.data?.booking.status === 'PARTIALLY CANCELLED',
        `one passenger cancelled, refund ₹${partial.data?.refund.amount}`,
      );
      check((await free()) === before - 2, 'exactly one seat released');
      const replay = await a.cancel(b.pnr, [1], 'cx-1');
      check(
        replay.data?._replayed && replay.data.refund.amount === partial.data.refund.amount,
        'retry replays the same refund',
      );
      check(
        (await a.cancel(b.pnr, [1], 'cx-2')).code === 'ALREADY_CANCELLED',
        'cancelling them again is rejected',
      );
      log('8 concurrent "cancel everyone" requests with different keys');
      const all = await together(Array(8).fill(a), (u, i) => u.cancel(b.pnr, undefined, `all-${i}`));
      log(`responses: ${JSON.stringify(tally(all))}`);
      check(tally(all).OK === 1, 'only one of them cancels and refunds');
      check((await free()) === before, 'availability is exactly what it was at the start');
      const final = await a.booking(b.pnr);
      check(final.status === 'CANCELLED' && final.refunds.length === 2, 'two refund records in total');
      const seat = b.pax[0].seat;
      const rebook = await a.hold(trip(1, { seatIds: [seat] }));
      check(rebook.ok, `released seat ${seat} can be booked again`);
    },
  },
  {
    id: 'T8',
    req: 'Waitlist (extension)',
    name: 'Waitlisted passengers are confirmed automatically, in order',
    async run({ sandbox, log, check }) {
      const s = await sandbox({ seatLimit: 4 });
      const [a, b, c, d] = await s.users(4);
      const full = await a.book(trip(4));
      check((await b.hold(trip(2))).code === 'INSUFFICIENT_SEATS', 'train full: B is offered the waitlist');
      const wb = await b.book(trip(2, { allowWaitlist: true }));
      const wc = await c.book(trip(1, { allowWaitlist: true }));
      const show = (x) => x.pax.map((p) => p.current).join(', ');
      log(`B: ${show(wb)}; C: ${show(wc)}`);
      check(
        show(wb) === 'WL 1, WL 2' && show(wc) === 'WL 3',
        'queue positions are WL 1-2 for B and WL 3 for C',
      );
      await a.cancel(full.pnr, [0]);
      const partly = await b.booking(wb.pnr);
      check(partly.status === 'PARTIALLY CONFIRMED', `one berth freed: B becomes ${show(partly)}`);
      const jumper = await d.hold(trip(1));
      check(
        jumper.code === 'INSUFFICIENT_SEATS',
        'a newcomer cannot take the freed berth ahead of the queue',
      );
      await a.cancel(full.pnr, [1]);
      check((await b.booking(wb.pnr)).status === 'CONFIRMED', 'next berth completes B');
      check(show(await c.booking(wc.pnr)) === 'WL 1', 'C moves up to WL 1');
      await a.cancel(full.pnr);
      check((await c.booking(wc.pnr)).status === 'CONFIRMED', 'C is confirmed after the next cancellation');
    },
  },
  {
    id: 'T9',
    req: 'Authorization',
    name: 'Passengers and administrators are confined to their permissions',
    async run({ sandbox, log, check }) {
      const s = await sandbox();
      const [a, b] = await s.users(2);
      const [admin] = await s.users(1, 'admin');
      const anon = s.client(null);
      const forged = s.client('deadbeef'.repeat(8));
      const mine = await a.book(trip(1));
      const { hold, paymentId } = await a.holdAndPay(trip(1));
      const expect = async (label, promise, code) => {
        const r = await promise;
        log(`${label}: ${r.status} ${r.code}`);
        check(r.code === code, `${label} gives ${code}`);
      };
      await expect('no session, list bookings', anon.call('GET', '/api/bookings'), 'UNAUTHORIZED');
      await expect('forged token, list bookings', forged.call('GET', '/api/bookings'), 'UNAUTHORIZED');
      await expect("B reads A's booking", b.call('GET', `/api/bookings/${mine.pnr}`), 'FORBIDDEN');
      await expect("B cancels A's booking", b.cancel(mine.pnr), 'FORBIDDEN');
      await expect("B reads A's hold", b.call('GET', `/api/holds/${hold.id}`), 'FORBIDDEN');
      await expect("B releases A's hold", b.call('DELETE', `/api/holds/${hold.id}`), 'FORBIDDEN');
      await expect("B pays for A's hold", b.pay(hold.id), 'FORBIDDEN');
      await expect("B reads A's payment", b.call('GET', `/api/payments/${paymentId}`), 'FORBIDDEN');
      await expect("B confirms A's hold", b.confirm(hold.id, paymentId), 'FORBIDDEN');
      for (const [method, path] of [
        ['GET', '/api/admin/stats'],
        ['GET', '/api/admin/users'],
        ['PUT', '/api/admin/config'],
        ['POST', '/api/admin/reset'],
        ['POST', '/api/lab/tests/T1'],
      ])
        await expect(
          `passenger ${method} ${path}`,
          a.call(method, path, method === 'GET' ? undefined : {}),
          'FORBIDDEN',
        );
      await expect(
        'passenger promotes themself',
        a.call('PATCH', `/api/admin/users/${a.id}`, { role: 'admin' }),
        'FORBIDDEN',
      );
      const signup = await anon.call('POST', '/api/auth/register', {
        name: 'Sneaky User',
        email: 'sneaky@lab.test',
        password: 'Passw0rd99',
        role: 'admin',
      });
      check(signup.data?.user.role === 'passenger', 'registering with role=admin still creates a passenger');
      await expect(
        'wrong password',
        anon.call('POST', '/api/auth/login', { email: 'sneaky@lab.test', password: 'nope12345' }),
        'INVALID_CREDENTIALS',
      );
      await expect('admin reads stats', admin.call('GET', '/api/admin/stats'), 'OK');
      await expect("admin cancels A's booking", admin.cancel(mine.pnr), 'OK');
      await expect(
        'admin selects an unsafe strategy',
        admin.call('PUT', '/api/admin/config', { strategy: 'none' }),
        'VALIDATION',
      );
      const enquiry = await anon.call('GET', `/api/pnr/${mine.pnr}`);
      check(
        !JSON.stringify(enquiry.data).includes('Passenger'),
        `public PNR enquiry masks names ("${enquiry.data?.pax[0].name}")`,
      );
      await expect(
        'admin disables B',
        admin.call('PATCH', `/api/admin/users/${b.id}`, { disabled: true }),
        'OK',
      );
      await expect("B's open session after being disabled", b.call('GET', '/api/bookings'), 'UNAUTHORIZED');
      await a.call('POST', '/api/auth/logout', {});
      await expect("A's token after signing out", a.call('GET', '/api/bookings'), 'UNAUTHORIZED');
    },
  },
  {
    id: 'T10',
    req: 'Rate limiting (extension)',
    name: 'Booking limits and per-user rate limits',
    async run({ sandbox, log, check }) {
      const s = await sandbox({ config: { rateLimitPerMin: 6, maxActiveHolds: 2 } });
      const [a, b] = await s.users(2);
      const secondsLeft = 60 - new Date().getSeconds();
      if (secondsLeft < 4) await sleep(secondsLeft * 1000 + 100); // keep the burst inside one window
      check(
        (await a.hold(trip(7))).code === 'BOOKING_LIMIT',
        '7 passengers on one ticket rejected (maximum 6)',
      );
      const burst = await together(Array(10).fill(a), (u) => u.hold(trip(1)));
      const counts = tally(burst);
      log(`10 simultaneous holds from one user: ${JSON.stringify(counts)}`);
      check(counts.OK === 2, 'exactly 2 pending bookings allowed, even in parallel');
      check(
        counts.BOOKING_LIMIT === 3 && counts.RATE_LIMITED === 5,
        '3 over the hold limit, 5 rate limited (429)',
      );
      check((await b.hold(trip(1))).ok, 'other users are not affected');
    },
  },
  {
    id: 'T11',
    req: 'Database guarantee',
    name: 'PostgreSQL itself refuses a double booking; berths resell by segment',
    async run({ sandbox, log, check }) {
      const s = await sandbox({ seatLimit: 1 });
      const [a, b, c] = await s.users(3);
      const first = await a.book(trip(1, { to: 'GWL' }));
      const { seat } = first.pax[0];
      log(
        `A books ${seat} New Delhi -> Gwalior. Trying to insert an overlapping row with raw SQL, bypassing the app`,
      );
      const error = await s.db
        .query(
          `INSERT INTO ~seat_allocations (inv_id, seat_id, segment, kind, pnr, pax_idx)
           SELECT inv_id, seat_id, int4range(1, 3), 'BOOKED', pnr, 99 FROM ~seat_allocations LIMIT 1`,
        )
        .then(
          () => null,
          (e) => e,
        );
      check(error?.constraint === 'no_double_booking', `rejected by the database: ${error?.message}`);
      const onward = await b.book(trip(1, { from: 'GWL' }));
      check(onward.pax[0].seat === seat, `B gets the same berth ${seat} from Gwalior, where A alights`);
      check(
        (await c.hold(trip(1, { from: 'AGC', to: 'VGLJ' }))).code === 'INSUFFICIENT_SEATS',
        'C, who overlaps both, does not',
      );
    },
  },
  {
    id: 'T12',
    req: 'Waitlist (extension)',
    name: 'At charting, passengers still waitlisted are refunded in full',
    async run({ sandbox, log, check }) {
      const s = await sandbox({ seatLimit: 1 });
      const [a, b] = await s.users(2);
      await a.book(trip(1));
      const waiting = await b.book(trip(1, { allowWaitlist: true }));
      check((await s.engine.sweep()).charted === 0, 'nothing happens days before departure');
      await s.db.query("UPDATE ~bookings SET departs_at = now() + interval '3 hours'");
      log('Departure moved to 3 hours from now; chart is prepared 4 hours before');
      check((await s.engine.sweep()).charted === 1, 'sweep closes the waitlist');
      const closed = await b.booking(waiting.pnr);
      check(
        closed.status === 'CANCELLED' && closed.refundTotal === closed.fare.total,
        `full refund of ₹${closed.refundTotal}`,
      );
      check((await s.engine.sweep()).charted === 0, 'a second sweep does nothing');
    },
  },
  {
    id: 'T13',
    req: 'Inventory consistency',
    name: 'Random mixed load leaves no inconsistency',
    async run({ sandbox, log, check }) {
      const run = async (strategy) => {
        const s = await sandbox({ config: { strategy, reconcileGraceSec: 0 }, seatLimit: 10 });
        const users = await s.users(12);
        const stops = TRAIN_BY_NO['12002'].stops.map((x) => x.code);
        const pick = (n) => Math.floor(Math.random() * n);
        const counts = {};
        const note = (r) => ((counts[r.code] = (counts[r.code] ?? 0) + 1), r);
        await together(users, async (u) => {
          for (let i = 0; i < 4; i++) {
            const f = pick(stops.length - 1);
            const to = stops[f + 1 + pick(stops.length - 1 - f)];
            const hold = note(await u.hold(trip(1 + pick(3), { from: stops[f], to, allowWaitlist: true })));
            if (!hold.ok) continue;
            const dice = Math.random();
            if (dice < 0.15) {
              note(await u.call('DELETE', `/api/holds/${hold.data.id}`));
              continue;
            }
            const payment = note(await u.pay(hold.data.id)).data;
            note(await u.gateway(payment.id, 'success'));
            if (dice < 0.3) continue; // client vanishes; the sweep must finish the booking
            const [booking] = await Promise.all(
              [1, 2].map(async () => note(await u.confirm(hold.data.id, payment.id))),
            );
            if (dice > 0.5 && booking.ok)
              await Promise.all([1, 2].map(async () => note(await u.cancel(booking.data.pnr))));
          }
        });
        await s.engine.sweep();
        log(`[${strategy}] ${JSON.stringify(counts)}`);
        check(!counts.INTERNAL && !counts.CONFLICT_RETRY, `[${strategy}] no request failed unexpectedly`);
      };
      await Promise.all([run('pessimistic'), run('optimistic')]);
      log('The consistency audit below covers both databases.');
    },
  },
];

if (!findRun(TRAIN_BY_NO['12002'], 'NDLS', 'BPL', today()).runs)
  throw new Error('Scenario train must run daily');
