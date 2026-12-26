/** Reusable pieces used by several views. */
import { $, $$, esc, rid, inr, ic } from './util.js';
import { api, serverNow } from './api.js';
import { S, toast, modal, busy, handleErr, onCleanup, stn } from './ui.js';
import { today, addDays, fmtDate, hhmm, mmss } from './../shared/time.js';
import { ARP_DAYS, STATIONS, CLASSES, QUOTAS, directFrom } from './../shared/reference.js';

/* station picker */
export function stationPicker(wrap, { label, code, placeholder, direct }) {
  wrap.classList.add('field');
  wrap.innerHTML = `<label>${label}</label><div class="sp-box"><input class="input" autocomplete="off" spellcheck="false" placeholder="${placeholder}" aria-label="${label}"><div class="sp-list" role="listbox" hidden></div></div>`;
  const inp = $('input', wrap),
    list = $('.sp-list', wrap);
  let cur = code || '',
    hi = 0,
    items = [],
    edited = false;
  const show = () => {
    inp.value = cur ? `${STATIONS[cur]} (${cur})` : '';
  };
  show();
  const paint = () => {
    const reach = direct?.();
    list.innerHTML = items.length
      ? items
          .map(
            ([c, n], i) =>
              `<div class="sp-item ${i === hi ? 'hi' : ''}" data-c="${c}" role="option"><b>${c}</b><span>${esc(n)}</span>${reach && !reach.has(c) ? '<small>no direct train</small>' : ''}</div>`,
          )
          .join('')
      : '<div class="sp-empty">No matching station</div>';
    const h = $('.hi', list);
    h && h.scrollIntoView({ block: 'nearest' });
  };
  const open = (typed) => {
    const reach = direct?.();
    const q = typed ? inp.value.trim().toLowerCase() : '';
    const qq = q.replace(/\s*\(.*\)$/, '');
    items = Object.entries(STATIONS)
      .filter(([c, n]) => !qq || c.toLowerCase().startsWith(qq) || n.toLowerCase().includes(qq))
      .sort(
        (a, b) =>
          (b[0].toLowerCase() === qq) - (a[0].toLowerCase() === qq) ||
          (reach ? reach.has(b[0]) - reach.has(a[0]) : 0) ||
          b[1].toLowerCase().startsWith(qq) - a[1].toLowerCase().startsWith(qq) ||
          a[1].localeCompare(b[1]),
      );
    hi = 0;
    paint();
    list.hidden = false;
  };
  const pick = (c) => {
    cur = c;
    edited = false;
    show();
    list.hidden = true;
  };
  inp.addEventListener('focus', () => {
    inp.select();
    open(false);
  });
  inp.addEventListener('input', () => {
    edited = true;
    open(true);
  });
  inp.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') {
      hi = Math.min(hi + 1, items.length - 1);
      paint();
      e.preventDefault();
    } else if (e.key === 'ArrowUp') {
      hi = Math.max(hi - 1, 0);
      paint();
      e.preventDefault();
    } else if (e.key === 'Enter') {
      if (items[hi]) {
        pick(items[hi][0]);
        e.preventDefault();
      }
    } else if (e.key === 'Escape') {
      edited = false;
      list.hidden = true;
      show();
    }
  });
  list.addEventListener('mousedown', (e) => {
    const it = e.target.closest('.sp-item');
    if (it) {
      e.preventDefault();
      pick(it.dataset.c);
    }
  });
  // Runs before the click that took the focus away, so "type and press Search" uses what was typed:
  // the highlighted match, or nothing if there is none. It never falls back to the old station.
  const commit = () => {
    if (edited) cur = (inp.value.trim() && items[hi]?.[0]) || '';
    edited = false;
    list.hidden = true;
    show();
  };
  inp.addEventListener('blur', commit);
  return {
    get value() {
      if (edited) commit();
      return cur;
    },
    set value(c) {
      cur = c;
      show();
    },
    focus() {
      inp.focus();
    },
  };
}

export function searchForm(el, init = {}, onSubmit) {
  const td = today();
  el.innerHTML = `<div class="ft"><div id="sfFrom"></div><button type="button" class="swap" id="sfSwap" aria-label="Swap stations">${ic('swap', 16)}</button><div id="sfTo"></div></div>
  <div class="grid2"><div class="field"><label for="sfDate">Journey date</label><input type="date" id="sfDate" class="input" min="${td}" max="${addDays(td, ARP_DAYS)}" value="${init.date && init.date >= td ? init.date : addDays(td, 1)}"></div>
  <div class="field"><label for="sfCls">Class</label><select id="sfCls" class="input"><option value="">All Classes</option>${Object.entries(
    CLASSES,
  )
    .map(([k, v]) => `<option value="${k}" ${init.cls === k ? 'selected' : ''}>${v.name} (${k})</option>`)
    .join('')}</select></div></div>
  <div class="grid2"><div class="field"><label for="sfQuota">Quota</label><select id="sfQuota" class="input">${Object.entries(
    QUOTAS,
  )
    .map(([k, v]) => `<option value="${k}" ${init.quota === k ? 'selected' : ''}>${v}</option>`)
    .join('')}</select></div>
  <div class="field" style="justify-content:flex-end"><label class="check" style="padding-bottom:10px"><input type="checkbox" id="sfFlex" ${init.flex === '1' ? 'checked' : ''}> Flexible with date (±3 days)</label></div></div>
  <p class="small muted hidden" id="sfTq" style="margin:0">Tatkal is sold only for tomorrow's trains, so the date is set to tomorrow.</p>
  <button class="btn accent lg block" type="submit">${ic('search', 18)} Search Trains</button>`;
  const f = stationPicker($('#sfFrom', el), {
    label: 'From',
    code: init.from || '',
    placeholder: 'Station name or code',
  });
  const t = stationPicker($('#sfTo', el), {
    label: 'To',
    direct: () => (f.value ? directFrom(f.value) : null),
    code: init.to || '',
    placeholder: 'Station name or code',
  });
  $('#sfSwap', el).onclick = () => {
    const a = f.value;
    f.value = t.value;
    t.value = a;
  };
  const onQuota = () => {
    const tatkal = $('#sfQuota', el).value === 'TQ';
    $('#sfTq', el).classList.toggle('hidden', !tatkal);
    $('#sfDate', el).disabled = $('#sfFlex', el).disabled = tatkal;
    if (!tatkal) return;
    $('#sfDate', el).value = addDays(td, 1);
    $('#sfFlex', el).checked = false;
  };
  $('#sfQuota', el).onchange = onQuota;
  onQuota();
  el.onsubmit = (e) => {
    e.preventDefault();
    const q = {
      from: f.value,
      to: t.value,
      date: $('#sfDate', el).value,
      cls: $('#sfCls', el).value,
      quota: $('#sfQuota', el).value,
      flex: $('#sfFlex', el).checked ? '1' : '',
    };
    if (!q.from) {
      toast('Choose a From station', 'warn');
      f.focus();
      return;
    }
    if (!q.to) {
      toast('Choose a To station', 'warn');
      t.focus();
      return;
    }
    if (q.from === q.to) {
      toast('From and To stations must be different', 'warn');
      return;
    }
    if (!(q.date >= td && q.date <= addDays(td, ARP_DAYS))) {
      toast(`Choose a journey date within the next ${ARP_DAYS} days`, 'warn');
      $('#sfDate', el).focus();
      return;
    }
    localStorage.setItem('rs_last', JSON.stringify(q));
    S.lastSearch = q;
    onSubmit(q);
  };
  return { from: f, to: t };
}

export async function showSchedule(no, from, to) {
  const t = await api.schedule(no);
  modal({
    title: `${t.no} · ${t.name}`,
    wide: true,
    body: `<div class="tscroll"><table class="t"><thead><tr><th>#</th><th>Station</th><th>Arrives</th><th>Departs</th><th>Day</th><th>Distance</th></tr></thead><tbody>${t.stops.map((s, i) => `<tr ${s.code === from || s.code === to ? 'style="background:var(--primary-soft)"' : ''}><td>${i + 1}</td><td>${stn(s.code)}</td><td>${s.arr == null ? 'Source' : hhmm(s.arr)}</td><td>${s.dep == null ? 'Destination' : hhmm(s.dep)}</td><td>${s.day + 1}</td><td>${s.km} km</td></tr>`).join('')}</tbody></table></div><p class="small muted" style="margin-top:10px">Runs: ${'Mon Tue Wed Thu Fri Sat Sun'
      .split(' ')
      .filter((d, i) => t.days[i] === '1')
      .join(', ')} · Classes: ${t.cls.join(', ')} · Sample timetable for demonstration.</p>`,
  });
}

export function stepsHTML(n) {
  return `<div class="steps">${['Passengers', 'Review & pay', 'Ticket'].map((s, i) => `<div class="step ${i < n ? 'done' : i === n ? 'on' : ''}"><i>${i < n ? '✓' : i + 1}</i>${s}</div>`).join('')}</div>`;
}
export function fareTable(fare, count) {
  const f = fare;
  return `<table class="fare-tbl"><tr><td>Base fare</td><td>${inr(f.base)}</td></tr><tr><td>Reservation charge</td><td>${inr(f.reservation)}</td></tr>${f.superfast ? `<tr><td>Superfast charge</td><td>${inr(f.superfast)}</td></tr>` : ''}${f.catering ? `<tr><td>Catering</td><td>${inr(f.catering)}</td></tr>` : ''}${f.tatkal ? `<tr><td>Tatkal charge</td><td>${inr(f.tatkal)}</td></tr>` : ''}${f.gst ? `<tr><td>GST (5%)</td><td>${inr(f.gst)}</td></tr>` : ''}<tr><td class="muted">Per passenger</td><td class="muted">${inr(f.total)}</td></tr><tr class="tot"><td>Total · ${count} passenger${count > 1 ? 's' : ''}</td><td>${inr(f.total * count)}</td></tr></table>`;
}

/**
 * Reservations the user has not paid for yet, each with its time left and a way to finish or drop it.
 * Without this, seats someone walked away from stay blocked, and count towards the limit, unseen.
 */
export async function pendingHolds(box, onRelease) {
  const { holds } = await api.myActivity();
  const live = () => holds.filter((h) => h.status === 'HELD' && h.exp > serverNow());
  const draw = () => {
    if (!box.isConnected) return;
    box.innerHTML = live()
      .map(
        (
          h,
        ) => `<div class="alert warn pend" data-h="${h.id}"><div><b>${h.wl ? 'Unpaid waitlist booking' : 'Seats held, not paid yet'}</b> · <b class="mono" data-left></b> left<br>
        <span class="small">${h.trainNo} ${esc(h.trainName)} · ${h.from} → ${h.to} · ${fmtDate(h.date)} · ${h.cls}${h.wl ? '' : ` · ${h.pax.map((p) => p.seat).join(', ')}`}</span></div>
        <span class="spacer"></span><a class="btn sm primary" href="#/pay/${h.id}">Continue to pay</a><button class="btn sm" data-drop>Release</button></div>`,
      )
      .join('');
    tick();
  };
  const tick = () => {
    const now = live();
    const rows = $$('[data-h]', box);
    if (rows.length !== now.length) return draw();
    for (const row of rows) {
      const h = now.find((x) => x.id === row.dataset.h);
      $('[data-left]', row).textContent = mmss(Math.max(0, Math.round((h.exp - serverNow()) / 1000)));
    }
  };
  box.onclick = (e) => {
    const button = e.target.closest('[data-drop]');
    if (!button) return;
    const { h: id } = button.closest('[data-h]').dataset;
    busy(button, async () => {
      try {
        await api.releaseHold(id);
        holds.find((h) => h.id === id).status = 'RELEASED';
        toast('Seats released', 'ok');
        draw();
        onRelease?.();
      } catch (err) {
        handleErr(err);
      }
    });
  };
  draw();
  const timer = setInterval(tick, 1000);
  onCleanup(() => clearInterval(timer));
}

export async function cancelFlow(b, after) {
  const live = b.pax.map((p, i) => ({ ...p, i })).filter((p) => p.status !== 'CAN');
  const m = modal({
    title: `Cancel ticket · PNR ${b.pnr}`,
    body: `<p class="small muted">Select passengers to cancel. Refunds follow the deduction rules shown.</p>
    <div id="cxp">${live.map((p) => `<label class="check" style="display:flex;padding:6px 0"><input type="checkbox" value="${p.i}" checked> ${esc(p.name)} <span class="muted small">· ${esc(p.current)}</span></label>`).join('')}</div>
    <div class="divider"></div><div id="rq" class="small"></div>
    <details class="small" style="margin-top:12px"><summary class="muted">Refund rules</summary><ul class="muted"><li>More than 48 h before departure: flat clerkage per class (₹60–₹240)</li><li>48–12 h: 25% of fare (min. flat charge)</li><li>12–4 h: 50% of fare (min. flat charge)</li><li>Under 4 h: no refund · Waitlisted: ₹60 clerkage</li></ul></details>`,
    foot: `<button class="btn" data-n>Keep ticket</button><button class="btn danger" data-y data-busy="Cancelling…">Cancel selected</button>`,
  });
  const idx = () => $$('#cxp input:checked', m.el).map((i) => +i.value);
  let asked = 0;
  const quote = async () => {
    const i = idx();
    const request = ++asked; // boxes can be ticked faster than quotes arrive
    $('[data-y]', m.el).disabled = !i.length;
    if (!i.length) {
      $('#rq', m.el).innerHTML = '<span class="muted">Select at least one passenger.</span>';
      return;
    }
    try {
      const q = await api.refundQuote(b.pnr, i);
      if (request !== asked) return;
      $('#rq', m.el).innerHTML =
        `<table class="fare-tbl">${q.map((x) => `<tr><td>${esc(b.pax[x.i].name)} <span class="muted">· fare ${inr(x.fare)} − ${inr(x.deduction)}</span></td><td>${inr(x.refund)}</td></tr>`).join('')}<tr class="tot"><td>Estimated refund</td><td>${inr(q.reduce((s, x) => s + x.refund, 0))}</td></tr></table>`;
    } catch (e) {
      handleErr(e);
    }
  };
  $('#cxp', m.el).onchange = quote;
  quote();
  $('[data-n]', m.el).onclick = m.close;
  const visit = rid(8);
  $('[data-y]', m.el).onclick = (e) =>
    busy(e.currentTarget, async () => {
      const i = idx();
      if (!i.length) return;
      try {
        const r = await api.cancelBooking(b.pnr, i, `cancel-${visit}-${i.join('.')}`);
        m.close();
        toast(
          r.refund.amount
            ? `Refund of ${inr(r.refund.amount)} initiated to the original payment method.`
            : 'No refund is due this close to departure.',
          'ok',
          'Cancelled',
        );
        after && after();
      } catch (err) {
        handleErr(err);
      }
    });
}
