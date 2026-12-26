/** Public PNR enquiry. */
import { $, esc, ic } from '../util.js';
import { api } from '../api.js';
import { statusBadge } from '../ui.js';
import { fmtDate } from '../../shared/time.js';
import { STATIONS, QUOTAS } from '../../shared/reference.js';

export default async function pnr(el, r) {
  el.innerHTML = `<div style="max-width:820px;margin:0 auto"><div class="section-title"><h1>PNR Status</h1></div>
  <form class="card pad row" id="pf" style="margin-bottom:16px"><input class="input" id="pin" inputmode="numeric" maxlength="14" placeholder="Enter 10-digit PNR number" value="${esc(r.q.pnr || '')}" aria-label="PNR"><button class="btn primary">${ic('search', 16)} Get status</button></form><div id="pr"></div></div>`;
  let turn = 0;
  const run = async (pnr) => {
    const mine = ++turn;
    if (!/^\d{10}$/.test(pnr)) {
      $('#pr').innerHTML =
        '<div class="alert err">A PNR has 10 digits. You can find it at the top of the ticket.</div>';
      return;
    }
    $('#pr').innerHTML = '<div class="skel" style="height:180px"></div>';
    try {
      const s = await api.pnrStatus(pnr);
      if (mine !== turn || !el.isConnected) return;
      $('#pr').innerHTML =
        `<div class="card"><div class="card-h"><span class="tno">${s.trainNo}</span><h3>${esc(s.trainName)}</h3><span class="spacer"></span>${statusBadge(s.status)}</div>
      <div class="card-b"><div class="grid4" style="margin-bottom:16px"><div><div class="lbl">From</div><b>${esc(STATIONS[s.from])}</b><div class="small muted">${s.j.depT} · ${fmtDate(s.j.date)}</div></div><div><div class="lbl">To</div><b>${esc(STATIONS[s.to])}</b><div class="small muted">${s.j.arrT} · ${fmtDate(s.j.arrDate)}</div></div><div><div class="lbl">Class / Quota</div><b>${s.cls}</b> <span class="small muted">${QUOTAS[s.quota]}</span></div><div><div class="lbl">Chart</div><b>${s.chart}</b></div></div>
      <div class="tscroll"><table class="t"><thead><tr><th>#</th><th>Passenger</th><th>Booking status</th><th>Current status</th></tr></thead><tbody>${s.pax.map((p) => `<tr><td>${p.n}</td><td>${esc(p.name)}</td><td class="mono small">${esc(p.bookedAs)}</td><td><b>${esc(p.current)}</b></td></tr>`).join('')}</tbody></table></div>
      <p class="tiny muted" style="margin:12px 0 0">Passenger names are masked on the public enquiry page. Sign in as the booking owner to view the full ticket.</p></div></div>`;
    } catch (e) {
      if (mine !== turn || !el.isConnected) return;
      $('#pr').innerHTML = `<div class="alert err">${esc(e.message)}</div>`;
    }
  };
  $('#pf').onsubmit = (e) => {
    e.preventDefault();
    const v = $('#pin').value.replace(/\D/g, '');
    history.replaceState(null, '', '#/pnr?pnr=' + v);
    run(v);
  };
  if (r.q.pnr) run(r.q.pnr);
}
