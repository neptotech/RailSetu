/** Reservation slip. */
import { $, esc, inr, ic } from '../util.js';
import { api, watchRuns } from '../api.js';
import { qrSVG } from '../qr.js';
import { modal, onCleanup, requireLogin, statusBadge, toast } from '../ui.js';
import { stepsHTML, cancelFlow } from '../components.js';
import { googleCalendarUrl, icsFile } from '../../shared/calendar.js';
import { fmtDate, fmtDateTime, duration } from '../../shared/time.js';
import { CHART_HOURS, STATIONS, CLASSES, QUOTAS } from '../../shared/reference.js';

function addToCalendar(b) {
  const m = modal({
    title: 'Add to calendar',
    body: `<p class="small muted" style="margin-top:0">Train ${b.trainNo} · ${fmtDate(b.j.date)} · ${b.j.depT}, with a reminder 3 hours before in the calendar file.</p>
      <div class="cal-opts"><a class="btn primary" target="_blank" rel="noopener noreferrer" href="${esc(googleCalendarUrl(b))}">Google Calendar</a>
      <button class="btn" id="ics">Apple, Outlook or other (.ics file)</button></div>
      <p class="tiny muted" style="margin-bottom:0">Google receives the train, stations, times and PNR. Passenger names are not included.</p>`,
  });
  $('a', m.el).onclick = () => setTimeout(m.close);
  $('#ics', m.el).onclick = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([icsFile(b)], { type: 'text/calendar' }));
    link.download = `railsetu-${b.pnr}.ics`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    m.close();
    toast('Calendar file saved. Open it to add the journey.', 'ok');
  };
}

export default async function ticket(el, r) {
  if (!requireLogin()) return;
  const pnr = r.params[0];
  let booking;
  const draw = async () => {
    let b;
    try {
      b = booking = await api.getBooking(pnr);
    } catch (e) {
      if (booking || !el.isConnected) return; // a failed refresh keeps the ticket on screen
      el.innerHTML = `<div class="card empty"><h3>${esc(e.message)}</h3><a class="btn" href="#/bookings">My bookings</a></div>`;
      return;
    }
    const pay = await api.getPayment(b.paymentId).catch(() => null);
    if (!el.isConnected) return;
    const waiting = b.pax.filter((p) => p.status === 'WL').length;
    const fresh = r.q.new && b.status !== 'CANCELLED';
    el.innerHTML = `${fresh ? `<div class="no-print">${stepsHTML(3)}</div><div class="alert ${waiting ? 'warn' : 'ok'} no-print ticket" style="margin-bottom:14px"><div><b>${waiting ? 'Booked on the waitlist' : 'Booking confirmed'}</b> · PNR <b class="mono">${b.pnr}</b><br><span class="small">${waiting ? `${waiting} passenger${waiting > 1 ? 's are' : ' is'} waiting for a berth. It is confirmed by itself if one frees up, or refunded in full when the chart is prepared.` : `${b.pax.map((p) => `${esc(p.name)}: ${esc(p.seat ?? '')}`).join(' · ')}`}</span></div></div>` : ''}
    ${b.via === 'reconciler' ? `<div class="alert info no-print ticket" style="margin-bottom:14px">This booking was completed automatically by the server after your session was interrupted.</div>` : ''}
    <div class="card ticket" id="tk">
      <div class="tk-head"><svg width="34" height="34" viewBox="0 0 40 40"><rect width="40" height="40" rx="10" fill="var(--primary)"/><path d="M14 31L18 9M26 31L22 9" stroke="var(--on-primary)" stroke-width="2.4" stroke-linecap="round"/><path d="M8 31Q20 24 32 31" stroke="var(--accent)" stroke-width="2.6" fill="none" stroke-linecap="round"/></svg>
        <div><h2>Electronic Reservation Slip</h2><div class="small muted">RailSetu · ${statusBadge(b.status)}</div></div>
        <div class="tk-pnr"><small>PNR</small><b>${b.pnr}</b><button class="btn sm ghost no-print" id="copy">Copy</button></div></div>
      <div class="tk-route"><div><b>${esc(STATIONS[b.from])}</b><span class="mono small muted">${b.from}</span><div class="small">Departs <b>${b.j.depT}</b> · ${fmtDate(b.j.date)}</div></div>
        <div style="text-align:center"><span class="tno">${b.trainNo}</span><div class="small" style="margin-top:4px"><b>${esc(b.trainName)}</b></div><div class="tiny muted">${duration(b.j.durMin)} · ${b.j.km} km</div></div>
        <div class="r"><b>${esc(STATIONS[b.to])}</b><span class="mono small muted">${b.to}</span><div class="small">Arrives <b>${b.j.arrT}</b> · ${fmtDate(b.j.arrDate)}</div></div></div>
      <div class="tk-meta"><div><small>Class</small><b>${CLASSES[b.cls].name} (${b.cls})</b></div><div><small>Quota</small><b>${QUOTAS[b.quota]}</b></div><div><small>Booked on</small><b>${fmtDateTime(b.createdAt)}</b></div><div><small>Total fare</small><b>${inr(b.fare.total)}</b></div></div>
      <div class="tk-sec"><div class="tscroll"><table class="t"><thead><tr><th>#</th><th>Passenger</th><th>Age</th><th>Gender</th><th>Booking status</th><th>Current status</th></tr></thead><tbody>
      ${b.pax.map((p, i) => `<tr ${p.status === 'CAN' ? 'style="opacity:.55"' : ''}><td>${i + 1}</td><td><b>${esc(p.name)}</b></td><td>${p.age}</td><td>${p.gender}</td><td class="mono small">${esc(p.bookedAs)}</td><td>${p.status === 'CNF' ? `<span class="badge b-ok">${esc(p.current)}</span>` : p.status === 'WL' ? `<span class="badge b-warn">${esc(p.current)}</span>` : '<span class="badge b-err">CANCELLED</span>'}</td></tr>`).join('')}
      </tbody></table></div></div>
      <div class="tk-sec" style="display:flex;gap:20px;align-items:flex-start;border-top:1px solid var(--border)">${qrSVG(`${location.origin}/#/pnr?pnr=${b.pnr}`)}
        <div style="flex:1"><dl class="kv"><dt>Payment</dt><dd>${pay ? `${pay.method} · <span class="mono">${pay.id}</span> ${statusBadge(pay.status)}` : '—'}</dd><dt>Fare</dt><dd>${inr(b.fare.per.total)} × ${b.fare.count}</dd>${b.refundTotal ? `<dt>Refunded</dt><dd>${inr(b.refundTotal)}</dd>` : ''}<dt>Chart</dt><dd>${b.j.depMs - Date.now() < CHART_HOURS * 3600e3 ? 'Prepared' : 'Not prepared'}</dd></dl></div></div>
      ${b.history.length ? `<div class="tk-sec no-print" style="border-top:1px solid var(--border)"><h4>Timeline</h4>${b.history.map((x) => `<div class="small"><span class="muted mono">${fmtDateTime(x.t)}</span> · ${esc(x.ev)}</div>`).join('')}</div>` : ''}
      <div class="tk-foot">Carry a valid photo ID during the journey. Waitlisted tickets that remain waitlisted after chart preparation are cancelled with an automatic refund. This is a demonstration ticket and is not valid for travel.</div>
    </div>
    <div class="row no-print ticket" style="margin-top:16px;justify-content:center;flex-wrap:wrap"><button class="btn" id="prn">${ic('print', 16)} Print / Save PDF</button>${!b.departed && b.status !== 'CANCELLED' ? `<button class="btn" id="cal">${ic('calendar', 16)} Add to calendar</button>` : ''}<a class="btn" href="#/bookings">My bookings</a>${!b.departed && b.status !== 'CANCELLED' ? `<button class="btn danger" id="cxl">Cancel ticket</button>` : ''}<a class="btn primary" href="#/">Book another</a></div>`;
    $('#prn').onclick = () => print();
    $('#copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(b.pnr);
        toast('PNR copied', 'ok');
      } catch {
        toast('Copying is blocked by the browser. Select the number instead.', 'warn');
      }
    };
    if ($('#cal')) $('#cal').onclick = () => addToCalendar(b);
    const c = $('#cxl');
    if (c) c.onclick = () => cancelFlow(b, draw);
  };
  await draw();
  if (booking) onCleanup(watchRuns([booking], draw)); // e.g. a waitlisted berth is confirmed
}
