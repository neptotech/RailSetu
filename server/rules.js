/** Booking rules that need no database: request validation, booking windows, refund amounts. */
import {
  ARP_DAYS,
  CHART_HOURS,
  QUOTAS,
  TRAIN_BY_NO,
  classSeats,
  findRun,
  seniorAge,
  validName,
} from '../public/shared/reference.js';
import { addDays, fmtDate, isDate, today } from '../public/shared/time.js';
import { ApiError, invalid, notFound } from './errors.js';

const HOUR = 3600e3;

export function resolveRun({ trainNo, date, from, to, cls }) {
  const train = TRAIN_BY_NO[trainNo];
  if (!train) throw notFound('Train');
  if (!isDate(date)) throw invalid('Invalid journey date');
  const run = findRun(train, from, to, date);
  if (!run) throw invalid('This train does not run between the selected stations');
  if (!run.runs) throw invalid(`${train.no} does not run on ${fmtDate(date)}`);
  if (cls !== undefined && !train.cls.includes(cls)) throw invalid('Class not available on this train');
  return run;
}

/** Why a journey cannot be booked right now, or null if it can. */
export function bookingBlock({ depMs, date }, quota) {
  const now = today();
  if (depMs <= Date.now()) return 'Departed';
  if (date > addDays(now, ARP_DAYS)) return `Opens ${ARP_DAYS} days before`;
  if (quota === 'TQ' && date !== addDays(now, 1)) return 'Tatkal opens 1 day before';
  return null;
}

export const chartPrepared = (depMs) => depMs - Date.now() < CHART_HOURS * HOUR;

export function validateQuota(quota = 'GN') {
  if (!Object.hasOwn(QUOTAS, quota)) throw invalid('Invalid quota');
  return quota;
}

export function validatePassengers(input, quota, cls, maxPax) {
  if (!Array.isArray(input) || !input.length) throw invalid('Add at least one passenger');
  if (input.length > maxPax)
    throw new ApiError('BOOKING_LIMIT', `A maximum of ${maxPax} passengers is allowed per ticket`, 422);
  const berths = classSeats(cls).pat;
  return input.map((p, i) => {
    const who = `Passenger ${i + 1}`;
    const name = String(p?.name ?? '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 40);
    const age = Number(p?.age);
    const gender = p?.gender;
    if (!validName(name)) throw invalid(`${who}: enter a name`);
    if (!Number.isInteger(age) || age < 5 || age > 120)
      throw invalid(`${who}: age must be 5-120 (children under 5 travel free without a berth)`);
    if (!['M', 'F', 'T'].includes(gender)) throw invalid(`${who}: select gender`);
    if (quota === 'LD' && gender !== 'F') throw invalid('Ladies quota: all passengers must be female');
    if (quota === 'SS' && age < seniorAge(gender)) throw invalid('Sr. Citizen quota: men 60+, women 45+');
    return { name, age, gender, pref: berths.includes(p.pref) ? p.pref : 'NP' };
  });
}

const CLERKAGE = { '1A': 240, EC: 240, '2A': 200, '3A': 180, CC: 180, SL: 120, '2S': 60 };

/** Refund for one passenger, by status and time left before departure. */
export function refundFor(status, cls, farePerPassenger, departsAt) {
  const hours = (departsAt - Date.now()) / HOUR;
  const flat = CLERKAGE[cls];
  let deduction;
  if (status === 'WL') deduction = 60;
  else if (hours > 48) deduction = flat;
  else if (hours > 12) deduction = Math.max(flat, farePerPassenger * 0.25);
  else if (hours > 4) deduction = Math.max(flat, farePerPassenger * 0.5);
  else deduction = farePerPassenger;
  deduction = Math.min(farePerPassenger, Math.round(deduction));
  return { fare: farePerPassenger, deduction, refund: farePerPassenger - deduction };
}
