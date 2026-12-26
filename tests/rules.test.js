/** Pure rules: no database needed. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLASSES,
  STATIONS,
  TRAINS,
  TRAIN_BY_NO,
  classSeats,
  directFrom,
  fareFor,
  findRun,
} from '../public/shared/reference.js';
import { googleCalendarUrl, icsFile } from '../public/shared/calendar.js';
import { addDays, isDate, istMidnight, today, weekday } from '../public/shared/time.js';
import { bookingBlock, refundFor, resolveRun, validatePassengers } from '../server/rules.js';

const HOUR = 3600e3;
const rejects = (fn, pattern) => assert.throws(fn, (e) => pattern.test(e.message));

describe('dates are IST wherever the server runs', () => {
  it('changes day at midnight IST, not UTC', () => {
    assert.equal(today(Date.parse('2027-01-05T18:29:59Z')), '2027-01-05');
    assert.equal(today(Date.parse('2027-01-05T18:30:00Z')), '2027-01-06');
    assert.equal(istMidnight('2027-01-06'), Date.parse('2027-01-05T18:30:00Z'));
  });
  it('validates and does arithmetic across month ends', () => {
    assert.equal(isDate('2027-02-29'), false);
    assert.equal(isDate('2028-02-29'), true);
    assert.equal(isDate("2027-01-01' OR 1=1"), false);
    assert.equal(addDays('2027-02-28', 1), '2027-03-01');
    assert.equal(weekday('2027-01-04'), 0); // Monday
  });
});

describe('timetable', () => {
  it('is well formed', () => {
    for (const t of TRAINS) {
      assert.ok(
        t.cls.every((c) => CLASSES[c]),
        t.no,
      );
      let last = -1;
      for (const s of t.stops) {
        assert.ok(STATIONS[s.code], `${t.no} ${s.code}`);
        for (const time of [s.arr, s.dep].filter((x) => x !== null)) {
          assert.ok(time >= last, `${t.no} runs backwards at ${s.code}`);
          last = time;
        }
      }
    }
    assert.equal(new Set(TRAINS.map((t) => t.no)).size, TRAINS.length);
  });
  it('finds the run date for passengers who board after midnight', () => {
    const run = findRun(TRAIN_BY_NO['12627'], 'BPL', 'NDLS', '2027-01-10');
    const boarding = run.train.stops[run.fromIdx].dep;
    assert.equal(run.runDate, addDays('2027-01-10', -Math.floor(boarding / 1440)));
    assert.equal(run.journey.date, '2027-01-10');
    assert.notEqual(run.runDate, '2027-01-10');
  });
  it('rejects wrong direction, class and running day', () => {
    const q = { trainNo: '22436', date: '2027-01-07', from: 'NDLS', to: 'BSB', cls: 'CC' }; // Thursday: no service
    rejects(() => resolveRun(q), /does not run on/);
    rejects(() => resolveRun({ ...q, date: '2027-01-08', from: 'BSB', to: 'NDLS' }), /between the selected/);
    rejects(() => resolveRun({ ...q, date: '2027-01-08', cls: 'SL' }), /Class not available/);
    assert.ok(resolveRun({ ...q, date: '2027-01-08' }));
  });
  it('has unique seat ids', () => {
    for (const cls of Object.keys(CLASSES))
      assert.equal(classSeats(cls).byId.size, classSeats(cls).seats.length);
  });
});

describe('fares and refunds', () => {
  it('fare components add up', () => {
    for (const t of TRAINS)
      for (const cls of t.cls) {
        const { total, ...parts } = fareFor(t, cls, 700, 'TQ');
        assert.equal(
          total,
          Object.values(parts).reduce((a, b) => a + b),
        );
      }
  });
  it('refund shrinks as departure approaches and is never negative', () => {
    const at = (h, status = 'CNF') => refundFor(status, 'CC', 1000, Date.now() + h * HOUR).refund;
    assert.deepEqual([at(72), at(24), at(6), at(2)], [820, 750, 500, 0]);
    assert.equal(at(2, 'WL'), 940);
    assert.equal(refundFor('CNF', '1A', 100, Date.now() + 72 * HOUR).refund, 0);
  });
});

describe('booking rules', () => {
  const ok = { name: 'Asha Rao', age: 30, gender: 'F' };
  const check = (p, quota = 'GN') => validatePassengers([{ ...ok, ...p }], quota, 'SL', 6);
  it('validates passengers', () => {
    assert.equal(check({ name: '  Asha   Rao ' })[0].name, 'Asha Rao');
    assert.equal(check({ pref: 'WS' })[0].pref, 'NP'); // no window seats in sleeper
    for (const bad of [{ name: 'A' }, { age: 4 }, { age: 121 }, { age: 30.5 }, { age: 'x' }, { gender: 'X' }])
      assert.throws(() => check(bad));
    rejects(() => validatePassengers([], 'GN', 'SL', 6), /at least one/);
  });
  it('enforces quotas', () => {
    rejects(() => check({ gender: 'M' }, 'LD'), /female/);
    rejects(() => check({ age: 44 }, 'SS'), /45/);
    assert.ok(check({ age: 45 }, 'SS'));
  });
  it('enforces the booking window', () => {
    const journey = (days) => ({ date: addDays(today(), days), depMs: Date.now() + days * 24 * HOUR });
    assert.equal(bookingBlock(journey(1), 'GN'), null);
    assert.equal(bookingBlock({ ...journey(0), depMs: Date.now() - 1 }, 'GN'), 'Departed');
    assert.match(bookingBlock(journey(61), 'GN'), /60 days/);
    assert.match(bookingBlock(journey(3), 'TQ'), /Tatkal/);
    assert.equal(bookingBlock(journey(1), 'TQ'), null);
  });
});

it('a passenger name needs letters, in any script', () => {
  const named = (name) => () => validatePassengers([{ name, age: 30, gender: 'F' }], 'GN', 'SL', 6);
  for (const name of ['12', '--', 'A1', '  ']) assert.throws(named(name), /enter a name/);
  for (const name of ['Asha Rao', 'आशा राव', "D'Souza"]) assert.doesNotThrow(named(name));
});

it('stations reachable without a change follow the direction of travel', () => {
  assert.ok(directFrom('NDLS').has('BPL'));
  for (const train of TRAINS)
    for (const [i, stop] of train.stops.entries())
      for (const later of train.stops.slice(i + 1)) assert.ok(directFrom(stop.code).has(later.code));
  assert.ok(!directFrom('CSMT').has('JAT'));
});

it('a calendar entry carries the exact journey times and no passenger names', () => {
  const run = findRun(TRAIN_BY_NO['12138'], 'NDLS', 'BPL', '2027-01-05');
  const booking = {
    pnr: '1234567890',
    trainNo: '12138',
    trainName: 'Punjab Mail',
    from: 'NDLS',
    to: 'BPL',
    cls: '3A',
    j: run.journey,
    pax: [{ name: 'Asha Rao' }],
  };
  const ics = icsFile(booking);
  // 05:15 IST is 23:45 UTC the day before.
  assert.match(ics, /\r\nDTSTART:20270104T234500Z\r\n/);
  assert.ok(ics.split('\r\n').every((line) => Buffer.byteLength(line) <= 75));
  const url = new URL(googleCalendarUrl(booking));
  assert.equal(url.host, 'calendar.google.com');
  assert.ok(url.searchParams.get('dates').startsWith('20270104T234500Z/'));
  for (const out of [ics.replace(/\r\n /g, ''), decodeURIComponent(url.search)]) {
    assert.ok(out.includes('1234567890'));
    assert.ok(!out.includes('Asha'));
  }
});
