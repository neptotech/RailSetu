/**
 * Every endpoint in one table: [method, path, access, handler].
 * access is "public", "user" (signed in) or "admin", and is enforced by the HTTP layer before the
 * handler runs. Ownership of individual holds, payments and bookings is checked by the engine.
 */
import { DEMO, adminIsPublic } from './seed.js';
import { rateLimit } from './rate-limit.js';
import { audit } from './inventory.js';
import { checkConsistency } from './consistency.js';
import { runScenario, compareStrategies, listScenarios } from './lab/index.js';

const signIn = async ({ engine, setSession, body }, user) => {
  const token = await engine.auth.startSession(user.id);
  setSession(token);
  // Browsers use the HttpOnly cookie. API clients may ask for the token to send as a Bearer header.
  return body.returnToken === true ? { user, token } : { user };
};

export const routes = [
  [
    'GET',
    '/api/health',
    'public',
    async ({ engine }) => {
      await engine.db.query('SELECT 1');
      return { ok: true };
    },
  ],
  [
    'GET',
    '/api/config',
    'public',
    async ({ engine, token }) => {
      const user = token ? await engine.auth.authenticate(token).catch(() => null) : null;
      const { maxPax, holdTtlSec, reconcileGraceSec } = await engine.config.get();
      const demo = [DEMO.passenger, ...(adminIsPublic() ? [DEMO.admin] : [])].map(
        ({ email, password, role }) => ({
          email,
          password,
          role: role ?? 'passenger',
        }),
      );
      return { maxPax, holdTtlSec, reconcileGraceSec, demo, user };
    },
  ],

  [
    'POST',
    '/api/auth/register',
    'public',
    async (ctx) => {
      await rateLimit(ctx.engine.db, `register:${ctx.ip}`, 10);
      const { name, email, password, phone } = ctx.body; // role is deliberately not accepted
      const user = await ctx.engine.auth.createUser({ name, email, password, phone });
      await audit(ctx.engine.db, user.email, 'REGISTER');
      return signIn(ctx, user);
    },
  ],
  [
    'POST',
    '/api/auth/login',
    'public',
    async (ctx) => {
      await rateLimit(ctx.engine.db, `login:${ctx.ip}`, 20);
      const user = await ctx.engine.auth.login(ctx.body.email, ctx.body.password);
      await audit(ctx.engine.db, user.email, 'LOGIN');
      return signIn(ctx, user);
    },
  ],
  [
    'POST',
    '/api/auth/logout',
    'public',
    async ({ engine, token, setSession }) => {
      await engine.auth.endSession(token);
      setSession(null);
      return { ok: true };
    },
  ],
  ['GET', '/api/auth/me', 'user', ({ user }) => user],

  ['GET', '/api/trains/search', 'public', ({ engine, query }) => engine.trains.search(query)],
  ['GET', '/api/trains/:no', 'public', ({ engine, params }) => engine.trains.schedule(params.no)],
  [
    'GET',
    '/api/trains/:no/availability',
    'public',
    ({ engine, params, query }) => engine.trains.availability({ ...query, trainNo: params.no }),
  ],
  [
    'GET',
    '/api/trains/:no/seatmap',
    'public',
    ({ engine, params, query }) => engine.trains.seatMap({ ...query, trainNo: params.no }),
  ],
  ['GET', '/api/live', 'public', ({ engine, query }) => engine.trains.live(query.runs)],
  [
    'GET',
    '/api/pnr/:pnr',
    'public',
    async ({ engine, params, ip }) => {
      await rateLimit(engine.db, `pnr:${ip}`, 30);
      return engine.pnrStatus(params.pnr);
    },
  ],

  [
    'POST',
    '/api/holds',
    'user',
    async ({ engine, user, body, key }) => {
      await rateLimit(engine.db, `hold:${user.id}`, (await engine.config.get()).rateLimitPerMin);
      return engine.createHold(user, body, key);
    },
  ],
  ['GET', '/api/holds/:id', 'user', ({ engine, user, params }) => engine.getHold(user, params.id)],
  ['DELETE', '/api/holds/:id', 'user', ({ engine, user, params }) => engine.releaseHold(user, params.id)],

  ['POST', '/api/payments', 'user', ({ engine, user, body, key }) => engine.createPayment(user, body, key)],
  ['GET', '/api/payments/:id', 'user', ({ engine, user, params }) => engine.getPayment(user, params.id)],
  [
    'POST',
    '/api/payments/:id/simulate',
    'user',
    ({ engine, user, params, body }) => engine.simulateGateway(user, params.id, body.outcome),
  ],

  ['POST', '/api/bookings', 'user', ({ engine, user, body, key }) => engine.confirmBooking(user, body, key)],
  ['GET', '/api/bookings', 'user', ({ engine, user }) => engine.myBookings(user)],
  ['GET', '/api/bookings/:pnr', 'user', ({ engine, user, params }) => engine.getBooking(user, params.pnr)],
  [
    'GET',
    '/api/bookings/:pnr/refund-quote',
    'user',
    ({ engine, user, params, query }) => engine.refundQuote(user, params.pnr, query.pax?.split(',')),
  ],
  [
    'POST',
    '/api/bookings/:pnr/cancel',
    'user',
    ({ engine, user, params, body, key }) => engine.cancelBooking(user, params.pnr, body.paxIdx, key),
  ],
  ['GET', '/api/me/activity', 'user', ({ engine, user }) => engine.activity(user)],

  ['GET', '/api/admin/stats', 'admin', ({ admin }) => admin.stats()],
  ['GET', '/api/admin/bookings', 'admin', ({ admin }) => admin.bookings()],
  ['GET', '/api/admin/holds', 'admin', ({ admin }) => admin.holds()],
  [
    'POST',
    '/api/admin/holds/:id/expire',
    'admin',
    ({ admin, user, params }) => admin.expireHold(user, params.id),
  ],
  ['GET', '/api/admin/occupancy', 'admin', ({ admin, query }) => admin.occupancy(query.date)],
  ['GET', '/api/admin/users', 'admin', ({ engine }) => engine.auth.listUsers()],
  [
    'PATCH',
    '/api/admin/users/:id',
    'admin',
    ({ admin, user, params, body }) => admin.updateUser(user, params.id, body),
  ],
  ['GET', '/api/admin/config', 'admin', ({ engine }) => engine.config.get()],
  ['PUT', '/api/admin/config', 'admin', ({ admin, user, body }) => admin.updateConfig(user, body)],
  ['GET', '/api/admin/audit', 'admin', ({ admin }) => admin.auditLog()],
  ['GET', '/api/admin/consistency', 'admin', ({ engine }) => checkConsistency(engine)],
  ['POST', '/api/admin/sweep', 'admin', ({ engine }) => engine.sweep()],
  ['POST', '/api/admin/reset', 'admin', ({ admin }) => admin.reset()],

  ['GET', '/api/lab/tests', 'public', () => listScenarios()],
  [
    'POST',
    '/api/lab/tests/:id',
    'admin',
    async ({ engine, user, params }) => {
      await rateLimit(engine.db, `lab:${user.id}`, 60);
      return runScenario(engine.db.pool, params.id);
    },
  ],
  [
    'POST',
    '/api/lab/compare',
    'admin',
    async ({ engine, user, body }) => {
      await rateLimit(engine.db, `lab:${user.id}`, 60);
      return compareStrategies(engine.db.pool, body.users);
    },
  ],
];
