/**
 * Date helpers shared by browser and server.
 *
 * Railway dates are always Indian Standard Time, wherever the code runs: Netlify functions
 * use UTC and a visitor's browser may be anywhere. Dates travel as "YYYY-MM-DD" strings and
 * instants as epoch milliseconds.
 */
const IST = 'Asia/Kolkata';
const IST_OFFSET_MS = 5.5 * 3600e3;
const DAY_MS = 86400e3;

export const pad = (n) => String(n).padStart(2, '0');

const utc = (date) => Date.parse(`${date}T00:00:00Z`);
const toISO = (ms) => new Date(ms).toISOString().slice(0, 10);

/** True only for real calendar dates ("2026-02-30" is rejected). */
export const isDate = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(utc(s)) && toISO(utc(s)) === s;

export const today = (now = Date.now()) => toISO(now + IST_OFFSET_MS);
export const addDays = (date, n) => toISO(utc(date) + n * DAY_MS);
/** 0 = Monday ... 6 = Sunday */
export const weekday = (date) => (new Date(utc(date)).getUTCDay() + 6) % 7;
/** Epoch milliseconds of midnight IST at the start of the date. */
export const istMidnight = (date) => utc(date) - IST_OFFSET_MS;

export const fmtDate = (
  date,
  options = { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' },
) => new Date(utc(date)).toLocaleDateString('en-IN', { ...options, timeZone: 'UTC' });

export const fmtDateTime = (ms) =>
  new Date(ms).toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: IST,
  });

export const fmtClock = (ms, options = {}) =>
  new Date(ms).toLocaleString('en-IN', { hour12: false, timeZone: IST, ...options });

/** Minutes since midnight -> "HH:MM" */
export const hhmm = (min) => `${pad(Math.floor((min % 1440) / 60))}:${pad(min % 60)}`;
export const duration = (min) => `${Math.floor(min / 60)}h ${pad(min % 60)}m`;
export const mmss = (sec) => `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
