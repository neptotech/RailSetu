/** REST client. Every call resolves with data or throws an ApiError carrying the server's code. */
export class ApiError extends Error {
  constructor(code, message, status = 0, data = undefined) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

/** Recent requests from this tab, newest first (shown in the Test Lab). */
export const requestLog = [];

let clockOffset = 0;
/** Current time by the server's clock, so hold countdowns are right even if the device clock is not. */
export const serverNow = () => Date.now() + clockOffset;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TRANSIENT = new Set([0, 502, 503]);

async function send(method, path, body, key) {
  const started = performance.now();
  let status = 0;
  let error;
  try {
    const headers = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (key) headers['idempotency-key'] = key;
    const response = await fetch(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    });
    status = response.status;
    const time = Number(response.headers.get('x-server-time'));
    if (time) clockOffset = time - Date.now();
    const data = await response.json().catch(() => null);
    if (response.ok) return data;
    const e = data?.error;
    error = new ApiError(
      e?.code ?? 'UNAVAILABLE',
      e?.message ?? 'The service is not responding. Please try again.',
      status,
      e?.data,
    );
  } catch {
    error = new ApiError('OFFLINE', 'Could not reach the server. Check your connection and try again.');
  } finally {
    requestLog.unshift({
      name: `${method} ${path.split('?')[0]}`,
      status,
      code: error?.code,
      ms: Math.round(performance.now() - started),
      t: Date.now(),
    });
    requestLog.length = Math.min(requestLog.length, 100);
  }
  throw error;
}

/** Lost responses are retried only when that is safe: reads, and writes with an idempotency key. */
async function call(method, path, body, key) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(method, path, body, key);
    } catch (e) {
      const safe = method === 'GET' || key;
      if (!safe || !TRANSIENT.has(e.status) || attempt >= 2) throw e;
      await sleep(400 * 2 ** attempt);
    }
  }
}

const get = (path, query = {}) => {
  const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== ''));
  return call('GET', q.size ? `${path}?${q}` : path);
};
const post = (path, body = {}, key) => call('POST', path, body, key);

export const api = {
  config: () => get('/api/config'),
  register: (body) => post('/api/auth/register', body),
  login: (body) => post('/api/auth/login', body),
  logout: () => post('/api/auth/logout'),
  me: () => get('/api/auth/me'),

  search: ({ from, to, date, cls, quota, flex }) =>
    get('/api/trains/search', { from, to, date, cls, quota, flex }),
  schedule: (trainNo) => get(`/api/trains/${encodeURIComponent(trainNo)}`),
  availability: ({ trainNo, ...query }) =>
    get(`/api/trains/${encodeURIComponent(trainNo)}/availability`, query),
  seatMap: ({ trainNo, ...query }) => get(`/api/trains/${encodeURIComponent(trainNo)}/seatmap`, query),
  pnrStatus: (pnr) => get(`/api/pnr/${encodeURIComponent(pnr)}`),

  createHold: (body, key) => post('/api/holds', body, key),
  getHold: (id) => get(`/api/holds/${encodeURIComponent(id)}`),
  releaseHold: (id) => call('DELETE', `/api/holds/${encodeURIComponent(id)}`),
  createPayment: (body, key) => post('/api/payments', body, key),
  gateway: (id, outcome) => post(`/api/payments/${encodeURIComponent(id)}/simulate`, { outcome }),
  getPayment: (id) => get(`/api/payments/${encodeURIComponent(id)}`),
  confirmBooking: (body, key) => post('/api/bookings', body, key),
  myBookings: () => get('/api/bookings'),
  getBooking: (pnr) => get(`/api/bookings/${encodeURIComponent(pnr)}`),
  refundQuote: (pnr, pax) =>
    get(`/api/bookings/${encodeURIComponent(pnr)}/refund-quote`, { pax: pax.join(',') }),
  cancelBooking: (pnr, paxIdx, key) =>
    post(`/api/bookings/${encodeURIComponent(pnr)}/cancel`, { paxIdx }, key),
  myActivity: () => get('/api/me/activity'),

  admin: {
    stats: () => get('/api/admin/stats'),
    bookings: () => get('/api/admin/bookings'),
    holds: () => get('/api/admin/holds'),
    expireHold: (id) => post(`/api/admin/holds/${encodeURIComponent(id)}/expire`),
    occupancy: (date) => get('/api/admin/occupancy', { date }),
    users: () => get('/api/admin/users'),
    updateUser: (id, patch) => call('PATCH', `/api/admin/users/${encodeURIComponent(id)}`, patch),
    config: () => get('/api/admin/config'),
    updateConfig: (patch) => call('PUT', '/api/admin/config', patch),
    audit: () => get('/api/admin/audit'),
    consistency: () => get('/api/admin/consistency'),
    sweep: () => post('/api/admin/sweep'),
    reset: () => post('/api/admin/reset'),
  },
  lab: {
    tests: () => get('/api/lab/tests'),
    run: (id) => post(`/api/lab/tests/${encodeURIComponent(id)}`),
    compare: (users) => post('/api/lab/compare', { users }),
  },
};

const POLL_MS = 4000;

/**
 * Call onChange whenever seats change on any of these train runs, whoever caused it.
 * Polls a tiny endpoint, and only while the tab is visible. Returns a stop function.
 */
export function watchRuns(runs, onChange) {
  const keys = [...new Set(runs.map((r) => `${r.trainNo}:${r.runDate}`))].slice(0, 100).join(',');
  if (!keys) return () => {};
  let last = null;
  let stopped = false;
  let timer;
  const poll = async () => {
    if (!document.hidden) {
      try {
        const tokens = JSON.stringify(await send('GET', `/api/live?runs=${keys}`));
        if (stopped) return;
        if (last !== null && tokens !== last) {
          document.dispatchEvent(new Event('live-update'));
          onChange();
        }
        last = tokens;
      } catch {
        // Missed polls are harmless; the next one catches up.
      }
    }
    if (!stopped) timer = setTimeout(poll, POLL_MS);
  };
  poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
