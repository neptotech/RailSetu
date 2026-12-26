/** Netlify Function serving the whole REST API. */
import { Database, createPool } from '../../server/db.js';
import { Engine } from '../../server/engine.js';
import { createHandler } from '../../server/http.js';

let handle; // reused while the function instance stays warm

export default (request, context) => {
  handle ??= createHandler(new Engine(new Database(createPool())));
  return handle(request, { ip: context.ip, waitUntil: (p) => context.waitUntil(p) });
};

export const config = { path: '/api/*' };
