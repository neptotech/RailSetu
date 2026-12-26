/** Architecture notes and API reference. The long form is in the repository's docs/ folder. */
import { $, esc } from '../util.js';
import { API_DOCS, ERROR_DOCS } from '../../shared/api-docs.js';

const table = (head, rows) =>
  `<div class="tscroll card"><table class="t"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${r.map((c) => `<td class="small">${c}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;

const DATA_MODEL = [
  ['inventory', 'One row per train run and class. The unit of locking, with a version number.'],
  [
    'seat_allocations',
    'Who has which berth over which part of the route. An exclusion constraint rejects overlaps.',
  ],
  ['holds', 'HELD, then CONSUMED, EXPIRED or RELEASED. Snapshot of journey, passengers and fare.'],
  ['payments', 'INITIATED, PENDING, CAPTURED, FAILED or REFUNDED. At most one live payment per hold.'],
  [
    'bookings, booking_passengers',
    'PNR and per-passenger status: CNF, WL or CAN. One booking per hold and per payment.',
  ],
  ['refunds, booking_events', 'Refund records and the ticket timeline.'],
  ['idempotency_keys', 'Stored response for each request key, written in the same transaction as the work.'],
  ['users, sessions', 'scrypt password hashes. Only hashes of session tokens are stored.'],
  [
    'rate_limits, audit_log, settings',
    'Limits shared by all server instances, audit trail, runtime configuration.',
  ],
].map(([name, text]) => [`<span class="mono">${name}</span>`, text]);

const SECTIONS = [
  [
    'Architecture',
    `<div class="arch"><div><b>Browser</b>Static ES modules, no build step. Shows data and sends requests; decides nothing.</div>
    <div><b>HTTP layer</b>One route table with the access level of every endpoint. Sessions, roles, errors.</div>
    <div><b>Reservation engine</b>Holds, payments, bookings, cancellation, recovery.</div>
    <div><b>Inventory</b>Single path for every seat change, with interchangeable concurrency strategies.</div>
    <div><b>PostgreSQL</b>Transactions, row locks and constraints. The final authority on who has a seat.</div>
    <div><b>Hosting</b>Netlify Functions and Neon. The same code runs locally with Node.</div></div>`,
  ],
  ['Data model', table(['Table', 'Purpose'], DATA_MODEL)],
  [
    'Concurrency control',
    `<p>Every seat change is one database transaction that starts by locking a single row: this train, this date, this class. Requests for the same class queue for a few milliseconds; everything else runs in parallel.</p>
    <p>Behind that is a second, independent guarantee. PostgreSQL’s <code>no_double_booking</code> constraint rejects two overlapping allocations of a berth even if the application has a bug. Occupancy is stored per segment, so a berth vacated at Gwalior is sold again from Gwalior.</p>
    <p>An optimistic strategy can be chosen in Admin → Configuration. The <a href="#/lab">Test Lab</a> compares both with an unprotected version that double-books.</p>`,
  ],
  [
    'Reliability',
    `<ul><li><b>Expired holds</b> stop counting the moment they lapse, even if no background job has run.</li>
    <li><b>Duplicate requests</b> with the same Idempotency-Key wait for the first and get its answer.</li>
    <li><b>Timeouts</b> are safe to retry: a hold has one payment, and a payment has one booking.</li>
    <li><b>Crashes</b> leave nothing half-done, because each step is a single transaction.</li>
    <li><b>Paid but never confirmed</b>: the server completes the booking, or refunds it if the hold ended.</li>
    <li><b>Waitlist</b>: freed berths go to waiting passengers in order, in the same transaction that freed them. Anyone still waiting 4 hours before departure is refunded in full.</li></ul>`,
  ],
  [
    'Access control',
    `<p>Passengers see only their own holds, payments and bookings. Admin endpoints require the admin role, which is read from the database on every request, so disabling an account ends its sessions at once. The browser session is an HttpOnly cookie that page scripts cannot read. The public PNR enquiry masks names.</p>`,
  ],
  [
    'API reference',
    `<p class="small">JSON over HTTPS. Browsers use the session cookie. Other clients sign in with <code>returnToken: true</code> and send <code>Authorization: Bearer …</code>. Errors look like <code>{"error": {"code", "message", "data"}}</code>.</p>${[
      ...Map.groupBy(API_DOCS, (d) => d[0]),
    ]
      .map(
        ([group, rows]) =>
          `<h3 style="margin-top:18px">${group}</h3>${table(
            ['Method', 'Path', 'Access', 'Description'],
            rows.map(([, method, path, access, text, shape]) => [
              `<span class="ep ${method}">${method}</span>`,
              `<span class="mono">${path}</span>`,
              access,
              `<b>${esc(text)}</b><div class="mono tiny muted">${esc(shape)}</div>`,
            ]),
          )}`,
      )
      .join('')}`,
  ],
  [
    'Error codes',
    table(
      ['Code', 'HTTP', 'Meaning'],
      ERROR_DOCS.map(([code, status, text]) => [`<span class="mono">${code}</span>`, status, esc(text)]),
    ),
  ],
];

export default async function docs(el) {
  el.innerHTML = `<div class="docs"><nav class="toc" aria-label="Contents"><b class="small muted" style="padding:5px 10px">CONTENTS</b>${SECTIONS.map(([title], i) => `<a href="#/docs" data-s="${i}">${title}</a>`).join('')}</nav>
  <div>${SECTIONS.map(([title, body], i) => `<section class="doc-sec" id="s-${i}">${i ? `<h2>${title}</h2>` : `<h1>${title}</h1>`}${body}</section>`).join('')}</div></div>`;
  $('.toc', el).onclick = (e) => {
    const link = e.target.closest('[data-s]');
    if (!link) return;
    e.preventDefault();
    $(`#s-${link.dataset.s}`).scrollIntoView({ behavior: 'smooth' });
  };
}
