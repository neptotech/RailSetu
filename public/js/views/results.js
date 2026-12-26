/** Search results with filters and live availability. */
import { $, $$, esc, inr, ic } from '../util.js';
import { api, watchRuns } from '../api.js';
import { onCleanup, handleErr, modal, go, availHTML, stn } from '../ui.js';
import { searchForm, showSchedule } from '../components.js';
import { today, addDays, fmtDate, duration, isDate } from '../../shared/time.js';
import { ARP_DAYS, STATIONS, CLASSES, QUOTAS, TTYPES, TRAIN_BY_NO, findRun } from '../../shared/reference.js';

export default async function results(el, r) {
  const q = {
    from: '',
    to: '',
    date: addDays(today(), 1),
    cls: '',
    quota: 'GN',
    flex: '',
    ...Object.fromEntries(Object.entries(r.q).filter(([, v]) => v !== '')),
  };
  const td = today();
  // Links can be old or edited by hand.
  const dateOk = isDate(q.date) && q.date >= td && q.date <= addDays(td, ARP_DAYS);
  if (!dateOk) q.date = addDays(td, 1);
  if (!Object.hasOwn(CLASSES, q.cls)) q.cls = '';
  if (!Object.hasOwn(QUOTAS, q.quota)) q.quota = 'GN';
  if (q.flex !== '1' || q.quota === 'TQ') q.flex = '';
  const F = { cls: new Set(), types: new Set(), dep: new Set(), avail: false, sort: 'dep' };
  el.innerHTML = `<div class="card res-head" id="rh"></div><div class="datestrip" id="ds"></div>
  ${dateOk ? '' : `<div class="alert info small" style="margin-bottom:14px">That date can't be booked any more, so these are tomorrow's trains.</div>`}
  <div class="res-grid"><aside class="card filters" id="flt"></aside><div><div class="row wrap-ok" style="margin-bottom:12px"><button class="btn sm" id="fopen" aria-expanded="false">Filters</button><span id="cnt" class="muted small"></span><span class="spacer"></span><label class="small muted" for="srt">Sort by</label><select id="srt" class="input" style="width:auto;padding:6px 30px 6px 10px;font-size:.85rem"><option value="dep">Departure</option><option value="arr">Arrival</option><option value="dur">Duration</option><option value="fare">Lowest fare</option></select></div><div id="list"></div></div></div>`;
  const head = () => {
    $('#rh').innerHTML =
      `<div class="res-route">${stn(q.from)} ${ic('arrow', 18)} ${stn(q.to)}</div><div class="res-meta"><span>${ic('calendar', 15)} ${fmtDate(q.date)}${q.flex ? ' (±3 days)' : ''}</span><span>${q.cls ? CLASSES[q.cls].name : 'All classes'}</span><span>${QUOTAS[q.quota]} quota</span></div><span class="spacer"></span><button class="btn sm" id="mod">Modify search</button>`;
    $('#mod').onclick = () => {
      const m = modal({ title: 'Modify search', body: '<form id="mf" novalidate></form>' });
      searchForm($('#mf', m.el), q, (nq) => {
        m.close();
        go('results', nq);
      });
    };
  };
  head();
  const strip = $('#ds');
  strip.innerHTML = [-3, -2, -1, 0, 1, 2, 3]
    .map((d) => {
      const dt = addDays(q.date, d);
      const dis = q.quota === 'TQ' ? dt !== addDays(td, 1) : dt < td || dt > addDays(td, ARP_DAYS);
      return `<button data-d="${dt}" class="${d === 0 ? 'on' : ''}" ${dis ? 'disabled' : ''}><b>${fmtDate(dt, { day: '2-digit', month: 'short' })}</b><small>${fmtDate(dt, { weekday: 'long' })}</small><em></em></button>`;
    })
    .join('');
  const chosen = $('.on', strip); // on a phone the strip scrolls, so centre the chosen day
  strip.scrollLeft = chosen.offsetLeft - strip.offsetLeft - (strip.clientWidth - chosen.offsetWidth) / 2;
  strip.onclick = (e) => {
    const b = e.target.closest('button');
    if (b && !b.disabled) go('results', { ...q, date: b.dataset.d });
  };
  $('#list').innerHTML = [1, 2, 3]
    .map(() => `<div class="skel" style="height:150px;margin-bottom:14px"></div>`)
    .join('');
  let data;
  try {
    data = await api.search(q);
  } catch (e) {
    if (!el.isConnected) return;
    $('#list').innerHTML =
      `<div class="card empty"><h3>Can't search</h3><p>${esc(e.message)}</p><button class="btn" id="again">Try again</button></div>`;
    $('#again').onclick = () => results(el, r);
    $('#fopen').classList.add('hidden');
    $('#flt').classList.add('hidden');
    return;
  }
  if (!el.isConnected) return; // a newer search has replaced this one
  $('#fopen').onclick = (e) =>
    e.currentTarget.setAttribute('aria-expanded', $('#flt').classList.toggle('open'));
  const allCls = [...new Set(data.flatMap((t) => t.classes.map((c) => c.cls)))];
  const allTypes = [...new Set(data.map((t) => t.type))];
  $('#flt').innerHTML =
    `<h4>Journey class</h4>${allCls.map((c) => `<label class="check"><input type="checkbox" data-f="cls" value="${c}"> ${CLASSES[c].name} (${c})</label>`).join('') || '<span class="muted small">—</span>'}
    <h4>Train type</h4>${allTypes.map((t) => `<label class="check"><input type="checkbox" data-f="types" value="${t}"> ${TTYPES[t]}</label>`).join('')}
    <h4>Departure time</h4><div class="tbuckets">${[
      ['0', '00–06'],
      ['1', '06–12'],
      ['2', '12–18'],
      ['3', '18–24'],
    ]
      .map(([k, l]) => `<button type="button" data-b="${k}">${l}</button>`)
      .join('')}</div>
    <h4>Availability</h4><label class="check"><input type="checkbox" id="favl"> Show available only</label>
    <div class="divider"></div><button class="btn sm ghost block" id="fclr">Reset filters</button>`;
  $('#flt').addEventListener('change', (e) => {
    const i = e.target;
    if (i.dataset.f) {
      i.checked ? F[i.dataset.f].add(i.value) : F[i.dataset.f].delete(i.value);
    }
    if (i.id === 'favl') F.avail = i.checked;
    paint();
  });
  $('#flt').addEventListener('click', (e) => {
    const b = e.target.closest('[data-b]');
    if (b) {
      F.dep.has(b.dataset.b) ? F.dep.delete(b.dataset.b) : F.dep.add(b.dataset.b);
      b.classList.toggle('on');
      paint();
    }
    if (e.target.id === 'fclr') {
      F.cls.clear();
      F.types.clear();
      F.dep.clear();
      F.avail = false;
      $$('input', $('#flt')).forEach((i) => (i.checked = false));
      $$('[data-b]', $('#flt')).forEach((b) => b.classList.remove('on'));
      paint();
    }
  });
  $('#srt').onchange = (e) => {
    F.sort = e.target.value;
    paint();
  };
  /** What the trains of one day offer, for its button in the date strip. */
  const dayStatus = (trains) => {
    const has = (s) => trains.some((t) => t.runs && t.classes.some((c) => c.avail.status === s));
    if (has('AVL')) return ['Available', 'av-ok'];
    if (has('WL')) return ['Waitlist', 'av-wl'];
    if (has('REGRET')) return ['Full', 'av-no'];
    return trains.some((t) => t.runs) ? ['Departed', 'av-na'] : ['No trains', 'av-na'];
  };
  const labelDay = (date, trains) => {
    const label = $(`[data-d="${date}"]:not(:disabled) em`, strip);
    if (label) [label.textContent, label.className] = dayStatus(trains.filter((t) => t.date === date));
  };
  const labelStrip = (trains) => $$('button', strip).forEach((b) => labelDay(b.dataset.d, trains));
  const bookable = (c) => c.avail.status === 'AVL' || c.avail.status === 'WL';
  /** The next date after q.date on which a train that skips it does run, within the booking period. */
  const nextRun = (t) =>
    q.quota !== 'TQ' &&
    [1, 2, 3, 4, 5, 6, 7]
      .map((d) => addDays(q.date, d))
      .find((d) => d <= addDays(td, ARP_DAYS) && findRun(TRAIN_BY_NO[t.trainNo], q.from, q.to, d).runs);
  function paint() {
    let list = data.filter(
      (t) =>
        (!F.types.size || F.types.has(t.type)) &&
        (!F.dep.size || F.dep.has(String(Math.floor(parseInt(t.depT) / 6)))),
    );
    list = list
      .map((t) => ({
        ...t,
        vis: t.classes.filter(
          (c) => (!F.cls.size || F.cls.has(c.cls)) && (!F.avail || c.avail.status === 'AVL'),
        ),
      }))
      .filter((t) => t.vis.length);
    const key = {
      dep: (t) => t.depMs,
      arr: (t) => t.arrMs,
      dur: (t) => t.durMin,
      fare: (t) => Math.min(...t.vis.map((c) => c.fare.total)),
    }[F.sort];
    // Trains that can be booked come first, then departed or full ones, then those not running.
    const rank = (t) => (t.vis.some(bookable) ? 2 : 0) + (t.runs ? 1 : 0);
    list.sort((a, b) => rank(b) - rank(a) || key(a) - key(b));
    const found = list.filter((t) => t.runs).length;
    $('#cnt').textContent =
      `${found} ${q.flex ? 'departure' : 'train'}${found === 1 ? '' : 's'} found${q.flex ? ' within 3 days of your date' : ''}${data.length !== list.length ? ` · ${data.length - list.length} hidden by filters` : ''}`;
    if (!list.length) {
      $('#list').innerHTML =
        `<div class="card empty">${ic('train', 40)}<h3>No trains match</h3><p>${data.length ? 'Try clearing some filters.' : q.cls ? `No direct train on this route has ${CLASSES[q.cls].name}.` : 'No direct trains run between these stations in our sample timetable. Try a popular route such as New Delhi → Bhopal.'}</p>${!data.length && q.cls ? '<button class="btn primary" id="anyCls">Show all classes</button>' : ''}</div>`;
      if ($('#anyCls')) $('#anyCls').onclick = () => go('results', { ...q, cls: '' });
      return;
    }
    const card = (
      t,
    ) => `<article class="card train" data-t="${t.trainNo}" data-d="${t.date}" ${!t.vis.some(bookable) ? 'style="opacity:.6"' : ''}>
      <div class="train-top"><span class="tno">${t.trainNo}</span><span class="tname">${esc(t.name)}</span><span class="ttype">${TTYPES[t.type].toUpperCase()}</span>
      <div class="rundays" title="Runs on (from origin)">${'MTWTFSS'
        .split('')
        .map((d, i) => `<span class="${t.days[i] === '1' ? 'y' : ''}">${d}</span>`)
        .join('')}</div></div>
      <div class="tline"><div class="tt"><b>${t.depT}</b><span>${esc(STATIONS[t.from])} · ${fmtDate(t.date, { weekday: 'short', day: '2-digit', month: 'short' })}</span></div>
        <div class="tdur">${duration(t.durMin)} · ${t.km} km</div>
        <div class="tt r"><b>${t.arrT}</b><span>${esc(STATIONS[t.to])} · ${fmtDate(t.arrDate, { weekday: 'short', day: '2-digit', month: 'short' })}</span></div></div>
      ${
        !t.runs
          ? `<div class="train-x"><span class="small muted">Does not run on ${fmtDate(q.date, { weekday: 'long' })} from ${esc(STATIONS[t.from])}.</span>${nextRun(t) ? `<button class="btn sm" data-next="${nextRun(t)}">See ${fmtDate(nextRun(t), { weekday: 'short', day: '2-digit', month: 'short' })}</button>` : ''}</div>`
          : `<div class="cls-row">${t.vis.map((c) => `<button class="cls" data-c="${c.cls}" ${bookable(c) ? '' : 'disabled'}><div class="c1"><span>${CLASSES[c.cls].name.replace('AC ', 'AC ')} (${c.cls})</span><span>${inr(c.fare.total)}</span></div><div class="c2">${availHTML(c.avail)}</div><div class="c3">${c.avail.status === 'AVL' ? 'Book now ›' : c.avail.status === 'WL' ? 'Join waitlist ›' : c.avail.status === 'REGRET' ? 'Waitlist full' : 'Not bookable'}</div></button>`).join('')}</div>`
      }
      <div class="train-foot"><button data-sch="${t.trainNo}">View schedule</button>${t.runs ? `<span class="muted">Run date ${fmtDate(t.runDate, { day: '2-digit', month: 'short' })} · ${t.days === '1111111' ? 'Daily' : 'Select days'}</span>` : ''}</div>
    </article>`;
    $('#list').innerHTML = q.flex ? byDay(list, card) : list.map(card).join('');
  }
  /** One section per day: the chosen day first, then the others in date order. */
  function byDay(list, card) {
    const others = [...new Set(list.map((t) => t.date))].filter((d) => d !== q.date).sort();
    return [q.date, ...others]
      .map((d) => {
        const trains = list.filter((t) => t.date === d);
        const note = d === q.date ? 'Your date · ' : '';
        return `<h3 class="day-h">${fmtDate(d, { weekday: 'long', day: '2-digit', month: 'short' })}<small>${note}${trains.length || 'No'} train${trains.length === 1 ? '' : 's'}</small></h3>${trains.map(card).join('')}`;
      })
      .join('');
  }
  $('#list').addEventListener('click', (e) => {
    const sch = e.target.closest('[data-sch]');
    if (sch) {
      showSchedule(sch.dataset.sch, q.from, q.to).catch(handleErr);
      return;
    }
    const next = e.target.closest('[data-next]');
    if (next) return go('results', { ...q, date: next.dataset.next });
    const cls = e.target.closest('.cls');
    if (!cls) return;
    const { t: train, d: date } = cls.closest('.train').dataset;
    go('book', { train, date, from: q.from, to: q.to, cls: cls.dataset.c, quota: q.quota });
  });
  paint();
  if (q.flex) labelStrip(data);
  else {
    labelDay(q.date, data);
    // The other days arrive after the results, so they never slow the search down.
    if (q.quota !== 'TQ')
      api
        .search({ ...q, flex: '1' })
        .then((week) => el.isConnected && labelStrip(week))
        .catch(() => {});
  }
  // Refresh when anyone's booking, hold or cancellation changes seats on these trains.
  onCleanup(
    watchRuns(data, async () => {
      try {
        data = await api.search(q);
        if (!el.isConnected) return;
        paint();
        if (q.flex) labelStrip(data);
        else labelDay(q.date, data);
      } catch {
        // Keep showing the last known availability.
      }
    }),
  );
}
