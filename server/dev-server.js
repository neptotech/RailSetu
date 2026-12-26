/** Local server: serves public/ and the API from one process. No framework needed. */
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database, createPool } from './db.js';
import { Engine } from './engine.js';
import { createHandler } from './http.js';
import { seedAccounts } from './seed.js';

const root = fileURLToPath(new URL('../public', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
// Same policy as netlify.toml, so problems show up locally.
const csp =
  "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

const db = new Database(createPool(), process.env.DB_SCHEMA || 'public');
await waitForDatabase();
await db.createTables();
await seedAccounts(db);
const engine = new Engine(db);
const handle = createHandler(engine);
setInterval(() => engine.sweep().catch((e) => console.error('sweep failed:', e.message)), 5000).unref();

/** A database container that has just been started needs a few seconds before it accepts connections. */
async function waitForDatabase(attempts = 20) {
  for (let i = 1; ; i++) {
    try {
      return await db.query('SELECT 1');
    } catch (e) {
      if (i === attempts) throw e;
      if (i === 1) console.log('Waiting for the database…');
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function serveFile(path, res) {
  const file = join(root, normalize(path === '/' ? '/index.html' : path));
  if (!file.startsWith(root)) return res.writeHead(403).end();
  try {
    const data = await readFile(file);
    res.writeHead(200, {
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      'content-security-policy': csp,
      'cache-control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
    if (!url.pathname.startsWith('/api/')) return await serveFile(decodeURIComponent(url.pathname), res);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const hasBody = !['GET', 'HEAD'].includes(req.method);
    const request = new Request(url, {
      method: req.method,
      headers: req.headers,
      body: hasBody ? Buffer.concat(chunks) : undefined,
    });
    const response = await handle(request, { ip: req.socket.remoteAddress });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(await response.text());
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }
});
// Loopback only by default, because the demo accounts have public passwords.
server.listen(Number(process.env.PORT ?? 8888), process.env.HOST ?? 'localhost', () => {
  console.log(`RailSetu is running at http://localhost:${server.address().port}`);
});
