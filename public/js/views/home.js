/** Home: search form, popular routes, quick PNR check. */
import { $, esc, ic } from '../util.js';
import { api } from '../api.js';
import { S, go, onCleanup, statusBadge } from '../ui.js';
import { pendingHolds, searchForm } from '../components.js';
import { today, addDays, fmtDate } from '../../shared/time.js';
import { STATIONS } from '../../shared/reference.js';

/** "Today", "Tomorrow" or "In 5 days", counted in calendar days. */
export function daysAway(date, now = today()) {
  const n = Math.round((Date.parse(date) - Date.parse(now)) / 86400e3);
  return n <= 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`;
}

/** Unpaid seats and the next journey of whoever is signed in. */
async function showTrips(el) {
  if (!S.user) return $('#mine', el).replaceChildren();
  pendingHolds($('#pend', el)).catch(() => {});
  const upcoming = (await api.myBookings().catch(() => []))
    .filter((b) => !b.departed && b.status !== 'CANCELLED')
    .sort((a, b) => a.j.depMs - b.j.depMs);
  const box = $('#trip', el);
  if (!box || !el.isConnected || !upcoming.length) return;
  const [b] = upcoming;
  const seats = b.pax.filter((p) => p.status !== 'CAN').map((p) => p.seat ?? p.current);
  box.innerHTML = `<a class="card trip" href="#/ticket/${b.pnr}"><span class="trip-when">${ic('train', 20)}<b>${daysAway(b.j.date)}</b></span>
    <span><b>${esc(STATIONS[b.from])} → ${esc(STATIONS[b.to])}</b><br><span class="small muted">${b.trainNo} ${esc(b.trainName)} · ${fmtDate(b.j.date)} · departs ${b.j.depT} · ${b.cls} · ${esc(seats.join(', '))}</span></span>
    <span class="spacer"></span>${statusBadge(b.status)}<span class="trip-go">View ticket ›</span></a>${upcoming.length > 1 ? `<p class="small" style="margin:8px 0 0"><a href="#/bookings">See all ${upcoming.length} upcoming trips</a></p>` : ''}`;
}

export default async function home(el) {
  const ls = S.lastSearch || { from: 'NDLS', to: 'BPL' };
  el.innerHTML = `<div id="mine"><div id="pend"></div><div id="trip"></div></div><section class="hero"><div class="hero-grid">
    <form class="card book-card" id="sf" novalidate><h1>${ic('ticket', 22)} Book Ticket</h1></form>
    <div class="hero-side"><h2>Reserve your seat with confidence.</h2>
      <p>Search trains, check live availability across classes, and confirm in minutes. Your seats are held while you pay, and a seat is never sold twice.</p>
      <div class="pills" id="pop"></div>
      <form class="qpnr" id="qp"><input class="input" inputmode="numeric" maxlength="10" placeholder="Enter 10-digit PNR" aria-label="PNR number"><button class="btn accent">Check PNR</button></form>
    </div></div></section>
    <section class="feat">
      <div class="card"><div class="ic">${ic('clock')}</div><h4>Seats held while you pay</h4><p>Selected seats are reserved for you with a visible countdown, then released automatically.</p></div>
      <div class="card"><div class="ic">${ic('shield')}</div><h4>Never double-booked</h4><p>The database itself refuses to give one berth to two passengers, however many people book at once.</p></div>
      <div class="card"><div class="ic">${ic('users')}</div><h4>Automatic waitlist</h4><p>Waitlisted tickets are confirmed in order as soon as a cancellation frees a berth.</p></div>
      <div class="card"><div class="ic">${ic('refund')}</div><h4>Instant refunds</h4><p>Cancel all or some passengers; refunds follow the published deduction rules.</p></div>
    </section>`;
  searchForm($('#sf', el), ls, (q) => go('results', q));
  // The page appears before the server has said who is signed in; the event says when it has.
  const onSession = () => {
    if (S.user && !$('#pend', el)) $('#mine', el).innerHTML = '<div id="pend"></div><div id="trip"></div>';
    showTrips(el);
  };
  document.addEventListener('session', onSession);
  onCleanup(() => document.removeEventListener('session', onSession));
  if (S.user) onSession();
  const pop = [
    ['NDLS', 'BPL'],
    ['BCT', 'NDLS'],
    ['NDLS', 'BSB'],
    ['BCT', 'GNC'],
    ['MAS', 'SBC'],
    ['HWH', 'MAS'],
    ['CSMT', 'PUNE'],
  ];
  $('#pop', el).innerHTML = pop
    .map(
      ([a, b]) => `<button class="pill" data-a="${a}" data-b="${b}">${STATIONS[a]} → ${STATIONS[b]}</button>`,
    )
    .join('');
  $('#pop', el).onclick = (e) => {
    const b = e.target.closest('.pill');
    if (b)
      go('results', { from: b.dataset.a, to: b.dataset.b, date: addDays(today(), 1), cls: '', quota: 'GN' });
  };
  $('#qp', el).onsubmit = (e) => {
    e.preventDefault();
    go('pnr', { pnr: $('input', e.target).value.trim() });
  };
}
