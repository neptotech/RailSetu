/** HTTP layer: a Request -> Response function used by both Netlify and the local server. */
import { Admin } from './admin.js';
import { ApiError, forbidden, invalid } from './errors.js';
import { routes } from './routes.js';

const COOKIE = 'rs_session';
const MAX_BODY = 64 * 1024;
const SWEEP_EVERY_MS = 5000;

const table = routes.map(([method, path, access, handler]) => ({
  method,
  access,
  handler,
  pattern: new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`),
}));

function match(method, pathname) {
  const candidates = table.filter((r) => r.pattern.test(pathname));
  if (!candidates.length) throw new ApiError('NOT_FOUND', 'No such endpoint', 404);
  const route = candidates.find((r) => r.method === method);
  if (!route) throw new ApiError('METHOD_NOT_ALLOWED', `${method} is not supported here`, 405);
  return { route, params: { ...pathname.match(route.pattern).groups } };
}

async function readBody(request) {
  if (request.method === 'GET' || request.method === 'DELETE') return {};
  const text = await request.text();
  if (text.length > MAX_BODY) throw new ApiError('TOO_LARGE', 'Request body is too large', 413);
  if (!text) return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw invalid('Request body must be valid JSON');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw invalid('Request body must be an object');
  return body;
}

function readToken(request) {
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  if (bearer) return bearer;
  const cookie = request.headers.get('cookie')?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))?.[1];
  // Cookies are sent automatically, so refuse them on writes started by another site (CSRF).
  // SameSite=Lax already blocks this in current browsers; this is a second layer.
  const site = request.headers.get('sec-fetch-site');
  if (cookie && request.method !== 'GET' && site && !['same-origin', 'none'].includes(site))
    throw forbidden('Cross-site request refused');
  return cookie ?? null;
}

/** @returns {(request: Request, context?: {ip?: string, waitUntil?: Function}) => Promise<Response>} */
export function createHandler(engine) {
  const admin = new Admin(engine);
  let lastSweep = 0;

  return async function handle(request, { ip = 'unknown', waitUntil } = {}) {
    const url = new URL(request.url);
    const headers = new Headers({
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    const setSession = (token) => {
      const secure = url.protocol === 'https:' ? '; Secure' : '';
      const life = token ? `Max-Age=${12 * 3600}` : 'Max-Age=0';
      headers.append(
        'set-cookie',
        `${COOKIE}=${token ?? ''}; Path=/api; HttpOnly; SameSite=Lax; ${life}${secure}`,
      );
    };
    const reply = (status, data) => {
      headers.set('x-server-time', String(Date.now())); // lets the browser show exact hold countdowns
      return new Response(JSON.stringify(data ?? null), { status, headers });
    };

    try {
      const { route, params } = match(request.method, url.pathname);
      const token = readToken(request);
      const user = route.access === 'public' ? null : await engine.auth.authenticate(token);
      if (route.access === 'admin' && user.role !== 'admin') throw forbidden('Administrator access required');
      const result = await route.handler({
        engine,
        admin,
        user,
        token,
        params,
        ip,
        setSession,
        query: Object.fromEntries(url.searchParams),
        body: await readBody(request),
        key: request.headers.get('idempotency-key'),
      });
      return reply(200, result);
    } catch (e) {
      if (e instanceof ApiError) {
        if (e.data?.retryAfter) headers.set('retry-after', String(e.data.retryAfter));
        return reply(e.status, { error: { code: e.code, message: e.message, data: e.data } });
      }
      console.error(`${request.method} ${url.pathname}`, e); // details stay in the server log
      return reply(500, { error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
    } finally {
      // Serverless platforms have no always-on worker, so traffic itself keeps clean-up prompt.
      if (waitUntil && Date.now() - lastSweep > SWEEP_EVERY_MS) {
        lastSweep = Date.now();
        waitUntil(engine.sweep().catch((e) => console.error('sweep failed:', e)));
      }
    }
  };
}
