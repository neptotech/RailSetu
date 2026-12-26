/** Passenger details and seat selection. */
import { $, $$, esc, rid, ic } from '../util.js';
import { api, watchRuns } from '../api.js';
import { S, onCleanup, toast, modal, busy, handleErr, go, requireLogin, availHTML } from '../ui.js';
import { stepsHTML, fareTable, pendingHolds } from '../components.js';
import { loadDraft, saveDraft } from '../draft.js';
import { fmtDate, duration, isDate } from '../../shared/time.js';
import {
  STATIONS,
  CLASSES,
  QUOTAS,
  BERTHS,
  TRAIN_BY_NO,
  classSeats,
  fareFor,
  findRun,
  seniorAge,
  validName,
} from '../../shared/reference.js';

export default async function book(el, r) {
  if (!requireLogin()) return;
  const q = r.q;
  const t = TRAIN_BY_NO[q.train];
  const run = t && isDate(q.date) ? findRun(t, q.from, q.to, q.date) : null;
  if (!run?.runs || !t.cls.includes(q.cls) || !QUOTAS[q.quota]) {
    el.innerHTML = `<div class="card empty"><h3>This journey is not available</h3><p>Please search again and pick a train from the results.</p><a class="btn" href="#/">New search</a></div>`;
    return;
  }
  const j = run.journey;
  const fare = fareFor(t, q.cls, j.km, q.quota);
  const maxPax = S.config.maxPax;
  const blank = (name = '') => ({
    name,
    age: '',
    gender: q.quota === 'LD' ? 'F' : 'M',
    pref: q.quota === 'SS' && classSeats(q.cls).pat.includes('LB') ? 'LB' : 'NP',
  });
  let selSeats = [];
  let showMap = false;
  const berthOpts = ['NP', 'LB', 'MB', 'UB', 'SL', 'SU', 'WS', 'AS'].filter(
    (b) => b === 'NP' || classSeats(q.cls).pat.includes(b),
  );
  // Details typed earlier survive going back, choosing another train or a page reload.
  const draft = loadDraft();
  const pax = (draft?.pax ?? [blank(S.user.name)]).slice(0, maxPax).map((p) => ({
    ...p,
    gender: q.quota === 'LD' ? 'F' : p.gender,
    pref: berthOpts.includes(p.pref) ? p.pref : 'NP',
  }));
  el.innerHTML = `${stepsHTML(0)}<div id="pend"></div><div class="bk-grid"><div>
    <div class="card" style="margin-bottom:16px"><div class="card-h"><h3>Passenger details</h3><span class="spacer"></span><span class="small muted">Max ${maxPax} per ticket</span></div><div class="card-b">${{ LD: '<p class="small muted" style="margin:0">Ladies quota: every passenger must be female.</p>', SS: '<p class="small muted" style="margin:0">Senior Citizen quota: men 60 or over, women 45 or over.</p>' }[q.quota] || ''}<div id="paxList"></div><div id="known" class="known"></div><button class="btn sm" id="addPax" style="margin-top:12px">+ Add passenger</button><p class="tiny muted" style="margin:10px 0 0">Children under 5 travel free without a berth, so they don't need to be added.</p></div></div>
    <div class="card" style="margin-bottom:16px"><div class="card-h"><h3>Seat selection</h3><span class="badge b-mute">Optional</span><span class="spacer"></span><label class="check small"><input type="checkbox" id="pickSeats"> Choose seats myself</label></div><div class="card-b" id="mapBox"><p class="muted small" style="margin:0">Leave this off and berths are allocated automatically, honouring berth preferences and keeping your group in one coach where possible.</p></div></div>
    <div class="card"><div class="card-h"><h3>Contact</h3></div><div class="card-b grid2"><div class="field"><label>Email</label><input class="input" value="${esc(S.user.email)}" disabled></div><div class="field"><label for="ph">Mobile</label><input class="input" id="ph" value="${esc(draft?.phone ?? S.user.phone ?? '')}" placeholder="10-digit mobile" inputmode="numeric" maxlength="10"></div></div></div>
  </div>
  <aside class="sticky"><div class="card jsum">
    <div class="row"><span class="tno">${t.no}</span><b>${esc(t.name)}</b></div>
    <div class="route"><div><b>${j.depT}</b><span class="small">${esc(STATIONS[q.from])}</span><div class="tiny muted">${fmtDate(j.date)}</div></div><span class="muted small">${duration(j.durMin)}</span><div class="r"><b>${j.arrT}</b><span class="small">${esc(STATIONS[q.to])}</span><div class="tiny muted">${fmtDate(j.arrDate)}</div></div></div>
    <div class="row small" style="gap:8px;margin-bottom:10px"><span class="badge b-info">${q.cls} · ${CLASSES[q.cls].name}</span><span class="badge b-mute">${QUOTAS[q.quota]}</span></div>
    <div id="liveAv" class="small" style="margin-bottom:12px"></div>
    <div id="fareBox"></div>
    <button class="btn accent lg block" id="go" style="margin-top:16px" data-busy="Holding seats…">Continue to payment</button>
    <p class="tiny muted" style="margin:10px 0 0">Seats are held for ${Math.round((S.config.holdTtlSec / 60) * 10) / 10} min while you pay. Unpaid holds are released automatically.</p>
  </div></aside></div>`;
  const keep = () => saveDraft({ pax, phone: $('#ph').value.trim() });
  $('#ph').oninput = keep;

  /* passengers from earlier bookings, offered as one-tap entries */
  let known = [];
  const same = (a, b) => a.name.trim().toLowerCase() === b.name.trim().toLowerCase();
  const paintKnown = () => {
    const rest = known.filter((k) => !pax.some((p) => same(p, k) && p.age !== ''));
    const room =
      pax.length < maxPax ||
      pax.some((p) => !p.name.trim() || (p.age === '' && known.some((k) => same(p, k))));
    $('#known').innerHTML =
      rest.length && room
        ? `<span class="small muted">Travelled before:</span>${rest
            .slice(0, 6)
            .map(
              (k) =>
                `<button type="button" class="chip" data-k="${known.indexOf(k)}">+ ${esc(k.name)} <span class="muted">${k.age} ${k.gender}</span></button>`,
            )
            .join('')}`
        : '';
  };
  $('#known').onclick = (e) => {
    const chip = e.target.closest('[data-k]');
    if (!chip) return;
    const k = known[chip.dataset.k];
    const row = pax.find((p) => same(p, k)) ?? pax.find((p) => !p.name.trim());
    if (row) Object.assign(row, k);
    else if (pax.length < maxPax) pax.push({ ...blank(), ...k });
    paintPax();
    if (showMap) drawMap();
  };
  const loadKnown = async () => {
    const bookings = await api.myBookings().catch(() => []);
    if (!el.isConnected) return;
    for (const { name, age, gender } of bookings.flatMap((b) => b.pax))
      if (!known.some((k) => same(k, { name })) && (q.quota !== 'LD' || gender === 'F'))
        known.push({ name, age, gender });
    paintKnown();
  };

  const paintPax = () => {
    $('#paxList').innerHTML = pax
      .map(
        (p, i) => `<div class="pax" data-i="${i}"><span class="n">${i + 1}</span>
      <div class="field nm"><label>Full name</label><input class="input" data-k="name" value="${esc(p.name)}" maxlength="40" placeholder="As on ID proof"></div>
      <div class="field"><label>Age</label><input class="input" data-k="age" type="number" min="5" max="120" inputmode="numeric" value="${esc(p.age)}"></div>
      <div class="field"><label>Gender</label><select class="input" data-k="gender">${q.quota === 'LD' ? '' : `<option value="M" ${p.gender === 'M' ? 'selected' : ''}>Male</option>`}<option value="F" ${p.gender === 'F' ? 'selected' : ''}>Female</option>${q.quota === 'LD' ? '' : `<option value="T" ${p.gender === 'T' ? 'selected' : ''}>Transgender</option>`}</select></div>
      <div class="field"><label>Berth preference</label><select class="input" data-k="pref">${berthOpts.map((b) => `<option value="${b}" ${p.pref === b ? 'selected' : ''}>${b === 'NP' ? 'No preference' : BERTHS[b]}</option>`).join('')}</select></div>
      <button class="icon-btn" data-rm title="Remove passenger" aria-label="Remove passenger ${i + 1}" ${pax.length < 2 ? 'disabled style="opacity:.3"' : ''} style="margin-bottom:3px">${ic('x', 14)}</button><div class="ferr" role="alert" hidden></div></div>`,
      )
      .join('');
    $('#addPax').disabled = pax.length >= maxPax;
    $('#fareBox').innerHTML = fareTable(fare, pax.length);
    paintKnown();
    keep();
  };
  $('#paxList').addEventListener('input', (e) => {
    const row = e.target.closest('.pax');
    if (row && e.target.dataset.k) {
      const v = e.target.value;
      pax[row.dataset.i][e.target.dataset.k] = e.target.dataset.k === 'age' && v !== '' ? Number(v) : v;
      e.target.classList.remove('err');
      $('.ferr', row).hidden = true;
      paintKnown();
      keep();
    }
  });
  $('#paxList').addEventListener('click', (e) => {
    if (e.target.closest('[data-rm]')) {
      const i = +e.target.closest('.pax').dataset.i;
      if (pax.length > 1) {
        pax.splice(i, 1);
        selSeats = selSeats.slice(0, pax.length);
        paintPax();
        if (showMap) loadMap();
      }
    }
  });
  $('#addPax').onclick = () => {
    if (pax.length < maxPax) {
      pax.push(blank());
      paintPax();
      if (showMap) drawMap();
      $$('.pax [data-k=name]').pop().focus();
    }
  };
  let map, coach;
  let drawn; // coach currently on screen
  let spot = ''; // berth type picked in the key; the others fade
  const SHORT = {
    LB: 'Lower',
    MB: 'Middle',
    UB: 'Upper',
    SL: 'Side L',
    SU: 'Side U',
    WS: 'Window',
    MS: 'Middle',
    AS: 'Aisle',
  };
  async function loadMap(flash = []) {
    try {
      map = await api.seatMap({ trainNo: t.no, date: q.date, from: q.from, to: q.to, cls: q.cls });
    } catch (e) {
      if (!el.isConnected || !showMap) return;
      $('#mapBox').innerHTML = esc(e.message);
      return;
    }
    if (!el.isConnected || !showMap) return;
    selSeats = selSeats.filter((id) =>
      map.coaches.some((c) => c.seats.some((s) => s.id === id && s.state === 'free')),
    );
    coach = coach || map.coaches.find((c) => c.free)?.id || map.coaches[0].id;
    drawMap(flash);
  }
  function drawMap(flash = []) {
    if (!map || !el.isConnected) return;
    const c = map.coaches.find((x) => x.id === coach);
    const berthy = ['1A', '2A', '3A', 'SL'].includes(q.cls);
    const cell = (s) =>
      `<button class="seat t-${s.berth} ${selSeats.includes(s.id) ? 'sel' : s.state} ${flash.includes(s.id) ? 'flash' : ''} ${spot && s.berth !== spot ? 'dim' : ''}" data-s="${s.id}" title="${s.id} · ${BERTHS[s.berth]} · ${s.state}" aria-label="${s.id}, ${BERTHS[s.berth]}, ${selSeats.includes(s.id) ? 'your selection' : s.state}" ${s.state !== 'free' && !selSeats.includes(s.id) ? 'disabled' : ''}>${s.no}<small>${SHORT[s.berth]}</small></button>`;
    let body = '';
    const pat = map.pat;
    if (berthy) {
      for (let i = 0; i < c.seats.length; i += pat.length) {
        const bay = c.seats.slice(i, i + pat.length);
        const side = bay.filter((s) => s.berth === 'SL' || s.berth === 'SU'),
          main = bay.filter((s) => !(s.berth === 'SL' || s.berth === 'SU'));
        const half = main.length / 2;
        const rows = [];
        for (let k = 0; k < half; k++) rows.push(main[k], main[k + half]);
        body += `<div class="bay"><div class="bay-n">Bay ${i / pat.length + 1}</div><div class="bay-main">${rows.map(cell).join('')}</div>${side.length ? `<div class="bay-side">${side.map(cell).join('')}</div>` : ''}</div>`;
      }
    } else {
      const aisle = pat.findIndex((b, k) => b === 'AS' && pat[k + 1] === 'AS') + 1;
      for (let i = 0; i < c.seats.length; i += pat.length) {
        const row = c.seats.slice(i, i + pat.length);
        body += `<div class="ccol">${row.map((s, k) => (k === aisle ? `<div class="aisle">${i === 0 ? 'Aisle' : ''}</div>` : '') + cell(s)).join('')}</div>`;
      }
    }
    // Redrawing must not scroll the coach back to its first bay.
    const scrolled = drawn === coach ? ($('.coach')?.scrollLeft ?? 0) : 0;
    drawn = coach;
    $('#mapBox').innerHTML =
      `<div class="coach-tabs">${map.coaches.map((x) => `<button data-c="${x.id}" class="${x.id === coach ? 'on' : ''}"><b>${x.id}</b> · ${x.free} free</button>`).join('')}</div>
      <div class="berth-key" role="group" aria-label="Show one berth type">${[...new Set(pat)]
        .map(
          (t) =>
            `<button type="button" data-t="${t}" class="t-${t} ${spot === t ? 'on' : ''}" aria-pressed="${spot === t}"><i></i><b>${BERTHS[t]}</b> ${c.seats.filter((s) => s.berth === t && s.state === 'free').length} free</button>`,
        )
        .join('')}</div>
      <div class="coach">${body}</div>
      <div class="legend"><span><i style="background:var(--primary);border-color:var(--primary)"></i>Your selection</span><span><i style="background:var(--held-soft);border-color:var(--held)"></i>Held by another passenger</span><span><i style="background:var(--bg2);border-style:dashed"></i>Booked</span></div>
      <p class="small" style="margin:10px 0 0">${selSeats.length}/${pax.length} selected${selSeats.length ? ': ' + selSeats.map((id, i) => `<b>${id}</b> for ${esc(pax[i].name.trim() || `passenger ${i + 1}`)}`).join(', ') : ''} <span class="muted">· seats update live as others book</span></p>`;
    $('.coach').scrollLeft = scrolled;
  }
  $('#mapBox').addEventListener('click', (e) => {
    const type = e.target.closest('[data-t]');
    if (type) {
      spot = spot === type.dataset.t ? '' : type.dataset.t;
      drawMap();
      return;
    }
    const cb = e.target.closest('[data-c]');
    if (cb) {
      coach = cb.dataset.c;
      drawMap();
      return;
    }
    const s = e.target.closest('[data-s]');
    if (!s || s.disabled) return;
    const id = s.dataset.s;
    if (selSeats.includes(id)) selSeats = selSeats.filter((x) => x !== id);
    else {
      // With every passenger seated, a new choice moves the last one instead of being refused.
      if (selSeats.length >= pax.length) selSeats.pop();
      selSeats.push(id);
    }
    drawMap();
  });
  $('#pickSeats').onchange = (e) => {
    showMap = e.target.checked;
    selSeats = [];
    if (showMap) loadMap();
    else
      $('#mapBox').innerHTML =
        '<p class="muted small" style="margin:0">Berths will be allocated automatically.</p>';
  };
  let waitlisted = false;
  const liveAv = async () => {
    try {
      const a = await api.availability({
        trainNo: t.no,
        date: q.date,
        from: q.from,
        to: q.to,
        cls: q.cls,
        quota: q.quota,
      });
      if (!el.isConnected) return;
      waitlisted = a[0].status === 'WL';
      $('#liveAv').innerHTML =
        `Current status: <b>${availHTML(a[0])}</b>${waitlisted ? '<div class="muted" style="margin-top:4px">No berths are free now. Your ticket is confirmed by itself if one frees up before the chart is prepared, or refunded in full if not.</div>' : ''}`;
      const open = !['NA', 'REGRET'].includes(a[0].status);
      if (!$('#go .spin')) {
        $('#go').disabled = !open;
        $('#go').textContent = !open
          ? 'Not available to book'
          : waitlisted
            ? 'Continue to waitlist'
            : 'Continue to payment';
      }
    } catch {
      // The status line is informational; the hold request is what decides.
    }
  };
  paintPax();
  liveAv();
  loadKnown();
  pendingHolds($('#pend'), liveAv).catch(() => {}); // a reminder only; booking works without it
  onCleanup(
    watchRuns([{ trainNo: t.no, runDate: run.runDate }], () => {
      liveAv();
      if (showMap) loadMap();
    }),
  );
  // The same details always go out with the same key, so a double click or a retry after a lost
  // response cannot create a second hold. Changed details are a new request with a new key.
  let lastRequest = '';
  let holdKey = '';
  /** Mark every problem next to its passenger and move to the first one. */
  function validate() {
    let first = null;
    const fail = (i, field, message) => {
      const row = $$('#paxList .pax')[i];
      const input = $(`[data-k=${field}]`, row);
      const note = $('.ferr', row);
      input.classList.add('err');
      note.textContent = note.hidden ? message : `${note.textContent} ${message}`;
      note.hidden = false;
      first ??= input;
    };
    $$('#paxList .ferr').forEach((n) => (n.hidden = true));
    for (const [i, p] of pax.entries()) {
      if (!validName(p.name)) fail(i, 'name', 'Enter the full name.');
      if (!Number.isInteger(p.age) || p.age < 5 || p.age > 120) fail(i, 'age', 'Enter an age from 5 to 120.');
      else if (q.quota === 'SS' && p.age < seniorAge(p.gender))
        fail(i, 'age', `This quota is for age ${seniorAge(p.gender)} and over.`);
    }
    const ph = $('#ph');
    const badPhone = ph.value.trim() && !/^\d{10}$/.test(ph.value.trim());
    ph.classList.toggle('err', Boolean(badPhone));
    if (badPhone) {
      toast('Enter a valid 10-digit mobile number', 'warn');
      first ??= ph;
    }
    first?.focus();
    return !first;
  }
  async function submit(allowWaitlist) {
    if (!validate()) return;
    const ph = $('#ph').value.trim();
    if (showMap && selSeats.length && selSeats.length !== pax.length) {
      toast(`Select ${pax.length} seat${pax.length > 1 ? 's' : ''} or turn off seat selection`, 'warn');
      return;
    }
    try {
      const request = {
        trainNo: t.no,
        date: q.date,
        from: q.from,
        to: q.to,
        cls: q.cls,
        quota: q.quota,
        passengers: pax,
        seatIds: showMap && selSeats.length ? selSeats : undefined,
        contactPhone: ph,
        allowWaitlist,
      };
      if (JSON.stringify(request) !== lastRequest) {
        lastRequest = JSON.stringify(request);
        holdKey = 'hold-' + rid(8);
      }
      const h = await api.createHold(request, holdKey);
      go('pay/' + h.id);
    } catch (e) {
      if (e.code === 'INSUFFICIENT_SEATS') {
        const m = modal({
          title: 'Not enough confirmed seats',
          body: `<p>${esc(e.message)}.</p><p>You can book a <b>waitlisted ticket</b> (current position about <b>WL ${e.data.wl}</b>). It is confirmed automatically if berths free up before departure; otherwise the fare is refunded.</p>`,
          foot: `<button class="btn" data-n>Change search</button><button class="btn accent" data-y>Book waitlist ticket</button>`,
        });
        $('[data-n]', m.el).onclick = () => {
          m.close();
          history.back();
        };
        $('[data-y]', m.el).onclick = () => {
          m.close();
          hold(true);
        };
      } else if (e.code === 'SEAT_UNAVAILABLE') {
        toast(e.message + '. Choose another seat.', 'err', 'Seat just taken');
        if (showMap) loadMap(e.data?.seats || []);
      } else {
        handleErr(e);
        if (e.code === 'BOOKING_LIMIT') pendingHolds($('#pend'), liveAv).catch(() => {});
      }
    }
  }
  const hold = async (allowWaitlist) => {
    await busy($('#go'), () => submit(allowWaitlist));
    if (el.isConnected) liveAv();
  };
  $('#go').onclick = () => hold(waitlisted); // the button already says so when it is the waitlist
}
