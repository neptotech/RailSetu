/** Two real server processes sharing one database, exercised over real HTTP. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { after, before, it } from 'node:test';
import { API_DOCS, ERROR_DOCS } from '../public/shared/api-docs.js';
import { TRAINS } from '../public/shared/reference.js';
import { addDays, today } from '../public/shared/time.js';
import { createPool } from '../server/db.js';
import { fetchSafe, tally } from '../server/lab/client.js';
import { createSandbox } from '../server/lab/sandbox.js';
import { routes } from '../server/routes.js';
import { DEMO } from '../server/seed.js';

const pool = createPool();
const servers = [];
let sandbox;
let bases;

const startServer = () =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server/dev-server.js'], {
      env: { ...process.env, PORT: '0', DB_SCHEMA: sandbox.schema, ADMIN_PASSWORD: '' },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    servers.push(child);
    child.stdout.on('data', (d) => {
      const url = String(d).match(/http:\S+/)?.[0];
      if (url) resolve(url);
    });
    child.on('exit', (code) => reject(new Error(`server exited with ${code}`)));
  });

before(async () => {
  sandbox = await createSandbox(pool);
  bases = await Promise.all([startServer(), startServer()]);
});
after(async () => {
  for (const s of servers) s.kill();
  await sandbox?.destroy();
  await pool.end();
});

const post = (path, body, headers = {}) =>
  fetch(bases[0] + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const login = (extra = {}) =>
  post('/api/auth/login', { email: DEMO.passenger.email, password: DEMO.passenger.password, ...extra });

it('two server processes never sell the same seat twice', async () => {
  const users = await sandbox.users(30);
  const clients = users.map((u, i) => fetchSafe(fetch, u.token, bases[i % 2]));
  const request = {
    trainNo: '12002',
    date: addDays(today(), 4),
    from: 'NDLS',
    to: 'BPL',
    cls: 'CC',
    passengers: [{ name: 'Racer One', age: 30, gender: 'M' }],
    seatIds: ['C1-1'],
  };
  const results = await Promise.all(clients.map((c) => c.hold(request)));
  assert.deepEqual(tally(results), { OK: 1, SEAT_UNAVAILABLE: 29 });
});

it('session cookie is HttpOnly and SameSite, and the token stays out of the response', async () => {
  const response = await login();
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /rs_session=[\w-]{40,}; Path=\/api; HttpOnly; SameSite=Lax/);
  const text = await response.text();
  const token = cookie.match(/rs_session=([\w-]+)/)[1];
  assert.ok(!text.includes(token));
  assert.ok(!/hash|scrypt/.test(text));
  const stored = await sandbox.db.query('SELECT 1 FROM ~sessions WHERE token_hash = $1', [token]);
  assert.equal(stored.count, 0, 'raw tokens must not be stored');
  const me = await fetch(`${bases[1]}/api/auth/me`, { headers: { cookie: `rs_session=${token}` } });
  assert.equal((await me.json()).email, DEMO.passenger.email, 'the session works on the other server');
});

it('refuses cookie-authenticated writes from another site', async () => {
  const cookie = (await login()).headers.get('set-cookie').split(';')[0];
  const forged = await post('/api/holds', {}, { cookie, 'sec-fetch-site': 'cross-site' });
  assert.equal(forged.status, 403);
  const own = await post('/api/holds', {}, { cookie, 'sec-fetch-site': 'same-origin' });
  assert.equal(own.status, 404, 'allowed through, then fails on the missing train');
});

it('answers malformed requests with clear errors', async () => {
  assert.equal((await post('/api/auth/login', '{oops')).status, 422);
  assert.equal((await post('/api/auth/login', '[]')).status, 422);
  assert.equal((await post('/api/auth/login', `"${'x'.repeat(70_000)}"`)).status, 413);
  assert.equal((await fetch(`${bases[0]}/api/nope`)).status, 404);
  assert.equal((await fetch(`${bases[0]}/api/holds`)).status, 405);
  for (const q of ['from=NDLS&to=NDLS', 'from=constructor&to=BPL', "from=NDLS&to=BPL&date=2027-01-01'--"])
    assert.equal((await fetch(`${bases[0]}/api/trains/search?${q}`)).status, 422, q);
  const seatmap = await fetch(`${bases[0]}/api/trains/12002/seatmap?date=${today()}&from=NDLS&to=BPL`);
  assert.equal(seatmap.status, 422);
});

it('serves the site with a strict content security policy and nothing outside public/', async () => {
  const page = await fetch(bases[0]);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
  for (const path of ['/..%2f.env', '/%2e%2e/package.json', '/.env'])
    assert.ok([403, 404].includes((await fetch(bases[0] + path)).status), path);
});

it('documents every endpoint with the access level the router enforces', () => {
  const documented = new Map(API_DOCS.map(([, method, path, access]) => [`${method} ${path}`, access]));
  assert.deepEqual([...documented.keys()].sort(), routes.map(([m, p]) => `${m} ${p}`).sort());
  for (const [method, path, access] of routes) {
    const text = documented.get(`${method} ${path}`);
    assert.equal(text === 'Public', access === 'public', path);
    assert.equal(text === 'Admin', access === 'admin', path);
  }
  assert.equal(new Set(ERROR_DOCS.map((e) => e[0])).size, ERROR_DOCS.length);
});

it('flexible search returns every train that runs within three days of the date', async () => {
  const search = async (from, to, date, flex) => {
    const res = await fetch(`${bases[0]}/api/trains/search?${new URLSearchParams({ from, to, date, flex })}`);
    assert.equal(res.status, 200);
    return res.json();
  };
  const key = (t) => `${t.trainNo}:${t.date}`;
  const partTime = TRAINS.filter((t) => t.days !== '1111111');
  assert.ok(partTime.length);
  let extra = 0;
  for (const t of partTime) {
    const [from, to] = [t.stops[0].code, t.stops.at(-1).code];
    // Day 1 checks that the window never reaches into the past.
    for (const offset of [1, 10]) {
      const date = addDays(today(), offset);
      const window = [-3, -2, -1, 0, 1, 2, 3].map((d) => addDays(date, d)).filter((d) => d >= today());
      const single = await Promise.all(window.map((d) => search(from, to, d, '')));
      const expected = single.flat().filter((x) => x.runs);
      const flexible = await search(from, to, date, '1');
      assert.deepEqual(flexible.map(key).sort(), expected.map(key).sort());
      extra += flexible.filter((x) => x.date !== date).length;
    }
  }
  assert.ok(extra > 0);
});
