/** Admin console. */
import { $, $$, esc, inr, ic } from '../util.js';
import { api, serverNow } from '../api.js';
import {
  S,
  toast,
  confirmDialog,
  busy,
  handleErr,
  go,
  setSession,
  requireLogin,
  statusBadge,
} from '../ui.js';
import { cancelFlow } from '../components.js';
import { today, addDays, fmtDate, fmtDateTime, duration, mmss } from '../../shared/time.js';

const STALE = new Error('superseded');

export default async function admin(el) {
  if (!requireLogin()) return;
  if (S.user.role !== 'admin') {
    el.innerHTML = `<div class="card empty">${ic('shield', 40)}<h3>Administrator access required</h3><p>Your account (${esc(S.user.email)}) is a passenger account. The server rejects admin API calls from it with <code>403 FORBIDDEN</code>.</p></div>`;
    return;
  }
  let tab = sessionStorage.getItem('rs_at') || 'ov';
  el.innerHTML = `<div class="section-title"><h1>Admin console</h1><span class="badge b-info">Administrator</span><span class="spacer"></span><button class="btn sm" id="swp">${ic('refund', 15)} Run recovery sweep</button></div>
  <div class="tabs" id="at">${[
    ['ov', 'Overview'],
    ['bk', 'Bookings'],
    ['hd', 'Seat holds'],
    ['oc', 'Occupancy'],
    ['us', 'Users'],
    ['cf', 'Configuration'],
    ['au', 'Audit log'],
  ]
    .map(([k, l]) => `<button data-t="${k}">${l}</button>`)
    .join('')}</div><div id="ab"></div>`;
  $('#swp').onclick = (e) =>
    busy(e.currentTarget, async () => {
      try {
        const r = await api.admin.sweep();
        toast(
          `Expired ${r.expired} holds · recovered ${r.recovered} bookings · refunded ${r.refunded} payments · closed ${r.charted} waitlists`,
          'ok',
          'Sweep complete',
        );
        if (el.isConnected) draw();
      } catch (err) {
        handleErr(err);
      }
    });
  let turn = 0;
  const draw = async () => {
    const mine = ++turn;
    /** Resolve only while this tab is still the one on screen. */
    const load = async (request) => {
      const data = await request;
      if (mine !== turn || !el.isConnected) throw STALE;
      return data;
    };
    $$('#at button').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    const ab = $('#ab');
    ab.onclick = null;
    try {
      if (tab === 'ov') {
        const s = await load(api.admin.stats());
        const au = (await load(api.admin.audit())).slice(0, 10);
        ab.innerHTML = `<div class="kpis">${[
          ['Bookings', s.bookings, `${s.users} registered users`],
          ['Confirmed passengers', s.cnf, `${s.wl} waitlisted · ${s.can} cancelled`],
          ['Net revenue', inr(s.net), `${inr(s.gross)} gross · ${inr(s.refunds)} refunded`],
          ['Active holds', s.activeHolds, `${s.heldSeats} seats held right now`],
        ]
          .map(([a, b, c]) => `<div class="card kpi"><small>${a}</small><b>${b}</b><span>${c}</span></div>`)
          .join('')}</div>
      <div class="grid2"><div class="card"><div class="card-h"><h3>Payments by status</h3></div><div class="card-b">${
        Object.entries(s.payments)
          .map(
            ([k, v]) =>
              `<div class="row" style="margin-bottom:8px">${statusBadge(k)}<span class="spacer"></span><b>${v}</b></div>`,
          )
          .join('') || '<span class="muted">No payments yet</span>'
      }</div></div>
      <div class="card"><div class="card-h"><h3>Recent activity</h3></div><div class="card-b">${au.map((a) => `<div class="small" style="margin-bottom:6px"><span class="mono muted">${fmtDateTime(a.t)}</span> <b>${esc(a.action)}</b> <span class="muted">${esc(a.actor)}</span><div class="tiny muted">${esc(a.detail)}</div></div>`).join('')}</div></div></div>`;
      }
      if (tab === 'ov') {
        const audit = await load(api.admin.consistency());
        ab.insertAdjacentHTML(
          'beforeend',
          `<div class="card" style="margin-top:16px"><div class="card-h"><h3>Data consistency audit</h3><span class="spacer"></span><span class="badge ${audit.ok ? 'b-ok' : 'b-err'}">${audit.ok ? 'All invariants hold' : 'Violations found'}</span></div>
          <div class="tscroll"><table class="t"><thead><tr><th>Checked directly against the database</th><th>Violations</th></tr></thead><tbody>${audit.checks.map((c) => `<tr><td class="small">${esc(c.name)}</td><td><b class="${c.violations ? 'av-no' : 'av-ok'}">${c.violations}</b></td></tr>`).join('')}</tbody></table></div></div>`,
        );
      }
      if (tab === 'bk') {
        const list = await load(api.admin.bookings());
        ab.innerHTML = `<div class="card"><div class="card-h"><input class="input" id="bq" placeholder="Search PNR, train, name, email…" style="max-width:320px"><span class="spacer"></span><span class="small muted">${list.length} bookings</span></div><div class="tscroll"><table class="t"><thead><tr><th>PNR</th><th>Passenger account</th><th>Journey</th><th>Pax</th><th>Fare</th><th>Status</th><th></th></tr></thead><tbody id="bqb"></tbody></table></div></div>`;
        const fill = (f) => {
          $('#bqb').innerHTML =
            list
              .filter(
                (b) =>
                  !f ||
                  [b.pnr, b.trainNo, b.trainName, b.email, b.from, b.to, ...b.pax.map((p) => p.name)]
                    .join(' ')
                    .toLowerCase()
                    .includes(f),
              )
              .map(
                (b) =>
                  `<tr><td class="mono">${b.pnr}</td><td class="small">${esc(b.email)}</td><td class="small">${b.trainNo} ${b.from}→${b.to}<div class="tiny muted">${fmtDate(b.j.date)} · ${b.cls}</div></td><td class="small">${b.pax.map((p) => esc(p.current)).join('<br>')}</td><td>${inr(b.fare.total)}${b.refundTotal ? `<div class="tiny muted">−${inr(b.refundTotal)}</div>` : ''}</td><td>${statusBadge(b.status)}</td><td><div class="row" style="gap:6px"><a class="btn sm" href="#/ticket/${b.pnr}">View</a>${!b.departed && b.status !== 'CANCELLED' ? `<button class="btn sm danger" data-c="${b.pnr}">Cancel</button>` : ''}</div></td></tr>`,
              )
              .join('') || '<tr><td colspan="7" class="muted">No bookings</td></tr>';
        };
        fill('');
        $('#bq').oninput = (e) => fill(e.target.value.trim().toLowerCase());
        $('#bqb').onclick = async (e) => {
          const c = e.target.closest('[data-c]');
          if (c)
            try {
              cancelFlow(await api.getBooking(c.dataset.c), draw);
            } catch (err) {
              handleErr(err);
            }
        };
      }
      if (tab === 'hd') {
        const hs = await load(api.admin.holds());
        ab.innerHTML = `<div class="card"><div class="card-h"><h3>Seat holds</h3><span class="spacer"></span><span class="small muted">TTL ${S.config.holdTtlSec}s</span></div><div class="tscroll"><table class="t"><thead><tr><th>Hold</th><th>Train / class</th><th>Seats</th><th>Created</th><th>Status</th><th></th></tr></thead><tbody>${
          hs
            .map((h) => {
              const st = h.status === 'HELD' && h.exp <= serverNow() ? 'EXPIRED' : h.status;
              return `<tr><td class="mono small">${h.id}</td><td class="small">${h.trainNo} ${h.from}→${h.to}<div class="tiny muted">${fmtDate(h.date)} · ${h.cls}</div></td><td class="mono small">${h.wl ? 'WL' : h.pax.map((p) => p.seat).join(', ')}</td><td class="small">${fmtDateTime(h.createdAt)}</td><td>${statusBadge(st)}${st === 'HELD' ? `<div class="tiny muted">${mmss(Math.round((h.exp - serverNow()) / 1000))} left</div>` : ''}</td><td>${st === 'HELD' ? `<button class="btn sm danger" data-x="${h.id}">Force expire</button>` : ''}</td></tr>`;
            })
            .join('') || '<tr><td colspan="6" class="muted">No holds</td></tr>'
        }</tbody></table></div></div>`;
        ab.onclick = async (e) => {
          const x = e.target.closest('[data-x]');
          if (x) {
            try {
              await api.admin.expireHold(x.dataset.x);
              toast('Hold expired and seats released', 'ok');
              draw();
            } catch (err) {
              handleErr(err);
            }
          }
        };
      }
      if (tab === 'oc') {
        const d = sessionStorage.getItem('rs_od') || addDays(today(), 1);
        const rows = await load(api.admin.occupancy(d));
        ab.innerHTML = `<div class="card"><div class="card-h"><h3>Occupancy by train run</h3><span class="spacer"></span><input type="date" class="input" id="od" value="${d}" style="width:auto"></div><div class="tscroll"><table class="t"><thead><tr><th>Train (run date)</th><th>Class</th><th>Booked</th><th>Held</th><th>WL</th><th style="width:30%">Load</th></tr></thead><tbody>${rows.flatMap((t) => t.classes.map((c, i) => `<tr>${i === 0 ? `<td rowspan="${t.classes.length}"><span class="tno">${t.trainNo}</span> <b class="small">${esc(t.name)}</b><div class="tiny muted">${t.from} → ${t.to}</div></td>` : ''}<td>${c.cls}</td><td>${c.booked}/${c.total}</td><td>${c.held}</td><td>${c.wl}</td><td><div class="bar ${c.booked / c.total > 0.8 ? 'w' : ''}"><i style="width:${Math.round(((c.booked + c.held) / c.total) * 100)}%"></i></div></td></tr>`)).join('')}</tbody></table></div><p class="tiny muted" style="padding:0 20px">A berth counts as booked if any segment of the run is sold.</p></div>`;
        $('#od').onchange = (e) => {
          sessionStorage.setItem('rs_od', e.target.value);
          draw();
        };
      }
      if (tab === 'us') {
        const us = await load(api.admin.users());
        ab.innerHTML = `<div class="card"><div class="tscroll"><table class="t"><thead><tr><th>User</th><th>Role</th><th>Bookings</th><th>Joined</th><th>Status</th><th></th></tr></thead><tbody>${us.map((u) => `<tr><td><b>${esc(u.name)}</b><div class="small muted">${esc(u.email)}</div></td><td>${u.role === 'admin' ? '<span class="badge b-info">Admin</span>' : '<span class="badge b-mute">Passenger</span>'}</td><td>${u.bookings}</td><td class="small">${fmtDateTime(u.createdAt)}</td><td>${u.disabled ? '<span class="badge b-err">Disabled</span>' : '<span class="badge b-ok">Active</span>'}</td><td>${u.id !== S.user.id ? `<button class="btn sm" data-u="${u.id}" data-dis="${u.disabled ? 0 : 1}">${u.disabled ? 'Enable' : 'Disable'}</button>` : '<span class="tiny muted">You</span>'}</td></tr>`).join('')}</tbody></table></div></div>`;
        ab.onclick = async (e) => {
          const b = e.target.closest('[data-u]');
          if (b) {
            const off = b.dataset.dis === '1';
            if (
              off &&
              !(await confirmDialog(
                'Disable this account?',
                'They are signed out and cannot sign in or book until you enable the account again. Their tickets stay valid.',
                'Disable account',
                true,
              ))
            )
              return;
            try {
              await api.admin.updateUser(b.dataset.u, { disabled: off });
              toast('User updated', 'ok');
              draw();
            } catch (err) {
              handleErr(err);
            }
          }
        };
      }
      if (tab === 'cf') {
        const c = await load(api.admin.config());
        const f = (k, l, h, u = '') =>
          `<div class="field"><label for="c_${k}">${l}</label><input class="input" type="number" id="c_${k}" value="${c[k]}">${h ? `<span class="tiny muted">${h}</span>` : ''}</div>`;
        ab.innerHTML = `<div class="card"><div class="card-h"><h3>System configuration</h3></div><div class="card-b"><div class="grid3">
        ${f('holdTtlSec', 'Seat hold duration (s)', '10–1800. Holds are released automatically after this.')}
        <div class="field"><label for="c_strategy">Concurrency strategy</label><select class="input" id="c_strategy"><option value="pessimistic" ${c.strategy === 'pessimistic' ? 'selected' : ''}>Pessimistic (row lock)</option><option value="optimistic" ${c.strategy === 'optimistic' ? 'selected' : ''}>Optimistic (version CAS + retry)</option></select><span class="tiny muted">The unsafe mode exists only in the Test Lab sandbox.</span></div>
        ${f('maxPax', 'Max passengers per ticket', 'Booking limit (1–6).')}
        ${f('rateLimitPerMin', 'Hold requests per user / min', 'Rate limit; excess requests get 429.')}
        ${f('maxActiveHolds', 'Max concurrent holds per user', 'Prevents seat hoarding.')}
        ${f('wlLimit', 'Waitlist limit per class', 'Beyond this, status is REGRET.')}
        ${f('reconcileGraceSec', 'Reconciler grace (s)', 'Wait before finishing an interrupted booking.')}
      </div><div class="row" style="margin-top:18px"><button class="btn primary" id="csave">Save configuration</button></div>
      <div class="divider"></div><h4>Danger zone</h4><p class="small muted">Delete all bookings, holds, payments and accounts in the database and recreate the demo accounts.</p><button class="btn danger" id="creset">Reset demo data</button></div></div>`;
        $('#csave').onclick = (e) =>
          busy(e.currentTarget, async () => {
            const p = { strategy: $('#c_strategy').value };
            for (const k of [
              'holdTtlSec',
              'maxPax',
              'rateLimitPerMin',
              'maxActiveHolds',
              'wlLimit',
              'reconcileGraceSec',
            ])
              p[k] = $('#c_' + k).value;
            try {
              await api.admin.updateConfig(p);
              const { user, ...config } = await api.config();
              S.config = config;
              toast('Configuration saved', 'ok');
            } catch (err) {
              handleErr(err);
            }
          });
        $('#creset').onclick = async () => {
          if (
            !(await confirmDialog(
              'Reset all demo data?',
              'All bookings, holds, payments and accounts will be deleted for every user. This cannot be undone.',
              'Reset everything',
              true,
            ))
          )
            return;
          try {
            await api.admin.reset();
          } catch (err) {
            return handleErr(err);
          }
          setSession(null);
          toast('Demo data reset. Sign in again.', 'ok');
          go('login');
        };
      }
      if (tab === 'au') {
        const a = await load(api.admin.audit());
        ab.innerHTML = `<div class="card"><div class="tscroll"><table class="t"><thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Detail</th></tr></thead><tbody>${a.map((x) => `<tr><td class="mono small">${fmtDateTime(x.t)}</td><td class="small">${esc(x.actor)}</td><td><b class="small">${esc(x.action)}</b></td><td class="small muted">${esc(x.detail)}</td></tr>`).join('')}</tbody></table></div></div>`;
      }
    } catch (e) {
      if (e !== STALE && el.isConnected) handleErr(e);
    }
  };
  $('#at').onclick = (e) => {
    const b = e.target.closest('[data-t]');
    if (b) {
      tab = b.dataset.t;
      sessionStorage.setItem('rs_at', tab);
      draw();
    }
  };
  await draw();
}
