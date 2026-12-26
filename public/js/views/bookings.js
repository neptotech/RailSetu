/** My bookings, pending holds and payments. */
import { $, $$, esc, inr, ic } from '../util.js';
import { api, watchRuns } from '../api.js';
import { onCleanup, handleErr, requireLogin, statusBadge } from '../ui.js';
import { cancelFlow, pendingHolds } from '../components.js';
import { fmtDate, fmtDateTime } from '../../shared/time.js';
import { STATIONS } from '../../shared/reference.js';

export default async function bookings(el) {
  if (!requireLogin()) return;
  let tab = sessionStorage.getItem('rs_bt') || 'up';
  el.innerHTML = `<div class="section-title"><h1>My Bookings</h1><span class="spacer"></span><a class="btn primary sm" href="#/">${ic('ticket', 16)} Book a ticket</a></div><div id="pend"></div>
    <div class="tabs" id="bt"><button data-t="up">Upcoming</button><button data-t="past">Completed</button><button data-t="can">Cancelled</button><button data-t="pend">Pending &amp; payments</button></div><div id="bl"></div>`;
  let turn = 0;
  const draw = async () => {
    const mine = ++turn; // ignore answers for a tab the user has already left
    const current = () => el.isConnected && mine === turn;
    $$('#bt button').forEach((b) => b.classList.toggle('on', b.dataset.t === tab));
    if (tab === 'pend') return drawPending(current);
    let list;
    try {
      list = await api.myBookings();
    } catch (e) {
      if (current()) handleErr(e);
      return;
    }
    if (!current()) return;
    const f = {
      up: (b) => !b.departed && b.status !== 'CANCELLED',
      past: (b) => b.departed && b.status !== 'CANCELLED',
      can: (b) => b.status === 'CANCELLED',
    }[tab];
    list = list.filter(f);
    if (tab === 'up') list.sort((a, b) => a.j.depMs - b.j.depMs); // next journey first
    if (!list.length) {
      $('#bl').innerHTML =
        `<div class="card empty">${ic('ticket', 40)}<h3>No ${{ up: 'upcoming', past: 'completed', can: 'cancelled' }[tab]} bookings</h3><p>${tab === 'up' ? 'Your confirmed and waitlisted tickets will appear here.' : ''}</p></div>`;
      return;
    }
    $('#bl').innerHTML = list
      .map(
        (
          b,
        ) => `<div class="card bk"><div class="bk-l"><div class="row wrap-ok" style="gap:8px"><span class="tno">${b.trainNo}</span><b>${esc(b.trainName)}</b>${statusBadge(b.status)}</div>
      <div>${esc(STATIONS[b.from])} → ${esc(STATIONS[b.to])} <span class="muted">· ${fmtDate(b.j.date)} · ${b.j.depT} · ${b.cls}</span></div>
      <div class="small muted">PNR <span class="mono">${b.pnr}</span> · ${b.pax.map((p) => `${esc(p.name.split(' ')[0])} (${esc(p.current)})`).join(', ')}${b.refundTotal ? ` · refunded ${inr(b.refundTotal)}` : ''}</div></div>
      <div class="bk-r"><a class="btn sm" href="#/ticket/${b.pnr}">View ticket</a>${!b.departed && b.status !== 'CANCELLED' ? `<button class="btn sm danger" data-c="${b.pnr}">Cancel</button>` : ''}</div></div>`,
      )
      .join('');
    $('#bl').onclick = async (e) => {
      const c = e.target.closest('[data-c]');
      if (c) {
        try {
          cancelFlow(await api.getBooking(c.dataset.c), draw);
        } catch (err) {
          handleErr(err);
        }
      }
    };
  };
  const drawPending = async (current) => {
    let act;
    try {
      act = await api.myActivity();
    } catch (e) {
      if (current()) handleErr(e);
      return;
    }
    if (!current()) return;
    const { holds, payments: pays } = act;
    $('#bl').innerHTML =
      `<div class="grid2"><div class="card"><div class="card-h"><h3>Seat holds</h3></div><div class="tscroll"><table class="t"><thead><tr><th>Hold</th><th>Train</th><th>Status</th><th></th></tr></thead><tbody>${
        holds
          .map((h) => {
            const st = h.status;
            return `<tr><td class="mono small">${h.id}</td><td>${h.trainNo} · ${h.cls} ×${h.pax.length}</td><td>${statusBadge(st)}${st === 'HELD' ? `<div class="tiny muted">until ${fmtDateTime(h.exp).split(', ').pop()}</div>` : ''}</td><td>${st === 'HELD' ? `<a class="btn sm" href="#/pay/${h.id}">Resume</a>` : h.pnr ? `<a class="btn sm ghost" href="#/ticket/${h.pnr}">Ticket</a>` : ''}</td></tr>`;
          })
          .join('') || '<tr><td colspan="4" class="muted">No holds yet</td></tr>'
      }</tbody></table></div></div>
      <div class="card"><div class="card-h"><h3>Payments</h3></div><div class="tscroll"><table class="t"><thead><tr><th>Payment</th><th>Amount</th><th>Status</th></tr></thead><tbody>${pays.map((p) => `<tr><td class="mono small">${p.id}<div class="tiny muted">${fmtDateTime(p.createdAt)}</div></td><td>${inr(p.amount)}</td><td>${statusBadge(p.status)}${p.pnr ? `<div class="tiny">PNR ${p.pnr}</div>` : ''}${p.refundReason ? `<div class="tiny muted">${esc(p.refundReason)}</div>` : ''}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No payments yet</td></tr>'}</tbody></table></div></div></div>`;
  };
  $('#bt').onclick = (e) => {
    const b = e.target.closest('[data-t]');
    if (b) {
      tab = b.dataset.t;
      sessionStorage.setItem('rs_bt', tab);
      draw();
    }
  };
  pendingHolds($('#pend'), draw).catch(() => {}); // a reminder; the last tab has the full list
  await draw();
  const upcoming = (await api.myBookings().catch(() => [])).filter(
    (b) => !b.departed && b.status !== 'CANCELLED',
  );
  if (el.isConnected) onCleanup(watchRuns(upcoming, draw));
}
