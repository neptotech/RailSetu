/** Review and simulated payment. */
import { $, $$, sleep, esc, rid, inr, ic } from '../util.js';
import { api, ApiError, serverNow } from '../api.js';
import { S, onCleanup, toast, confirmDialog, busy, handleErr, go, requireLogin } from '../ui.js';
import { stepsHTML, fareTable } from '../components.js';
import { clearDraft, saveDraft } from '../draft.js';
import { fmtDate, duration, mmss } from '../../shared/time.js';
import { STATIONS, CLASSES, QUOTAS, BERTHS, classSeats } from '../../shared/reference.js';

export default async function pay(el, r) {
  if (!requireLogin()) return;
  const id = r.params[0];
  let h;
  try {
    h = await api.getHold(id);
  } catch (e) {
    handleErr(e);
    el.innerHTML = `<div class="card empty"><h3>Reservation not found</h3><a class="btn" href="#/">New search</a></div>`;
    return;
  }
  if (!el.isConnected) return;
  // Replacing this page in history keeps Back from landing on a payment that is already done.
  const showTicket = (pnr) => {
    clearDraft();
    go('ticket/' + pnr, { new: 1 }, true);
  };
  if (h.status === 'CONSUMED') {
    go('ticket/' + h.pnr, null, true);
    return;
  }
  // keys persist per hold, so a refresh/retry reuses the same idempotency keys
  const K = (k) => {
    const sk = `rs_idem_${id}_${k}`;
    let v = sessionStorage.getItem(sk);
    if (!v) {
      v = k + '-' + rid(8);
      sessionStorage.setItem(sk, v);
    }
    return v;
  };
  let outcome = 'success',
    method = 'UPI';
  el.innerHTML = `${stepsHTML(1)}<div class="bk-grid"><div>
    <div class="timer" id="tmr">${ic('clock')}<span>${h.wl ? 'Waitlist place reserved for you' : 'Seats held for you'}</span><span class="spacer"></span><b id="tleft">--:--</b></div>
    <div class="card" style="margin-bottom:16px"><div class="card-h"><h3>Review passengers</h3><span class="spacer"></span><button class="btn sm ghost" id="editBtn">Edit details</button>${h.wl ? '<span class="badge b-warn" id="heldTag">Waitlist booking</span>' : '<span class="badge b-ok" id="heldTag">Seats held</span>'}</div>
      <div class="tscroll"><table class="t"><thead><tr><th>#</th><th>Name</th><th>Age</th><th>Gender</th><th>${h.wl ? 'Status' : 'Held seat'}</th></tr></thead><tbody>${h.pax.map((p, i) => `<tr><td>${i + 1}</td><td>${esc(p.name)}</td><td>${p.age}</td><td>${{ M: 'Male', F: 'Female', T: 'Transgender' }[p.gender]}</td><td>${p.seat ? `<b class="mono">${p.seat}</b> <span class="muted small">${BERTHS[classSeats(h.cls).seats.find((s) => s.id === p.seat).berth]}</span>` : '<span class="av-wl">Waitlist</span>'}</td></tr>`).join('')}</tbody></table></div></div>
    <div class="card" id="payCard"><div class="card-h"><h3>Payment</h3><span class="badge b-mute">Simulated gateway</span></div><div class="card-b">
      <div class="lbl" style="margin-bottom:8px">Payment method</div>
      <div class="methods" id="meth">${['UPI', 'Card', 'Net Banking', 'Wallet'].map((m) => `<button data-m="${m}" class="${m === method ? 'on' : ''}">${m}</button>`).join('')}</div>
      <div class="alert info small" style="margin-bottom:14px">No real payment is taken and no card or bank details are collected.</div>
      <details class="simulate"><summary><b>Test a payment problem</b> <span class="muted small" id="outName">Payment succeeds</span></summary>
      <p class="small muted" style="margin:8px 0">Choose how the simulated gateway should respond.</p>
      <div class="opts" id="outs">${[
        ['success', 'Payment succeeds', 'Normal path: payment captured, booking confirmed.'],
        [
          'failure',
          'Bank declines',
          'Payment fails; seats stay held so you can retry before the timer ends.',
        ],
        [
          'timeout',
          'Gateway times out, then succeeds',
          'Client polls payment status and retries confirmation with the same idempotency key.',
        ],
        [
          'duplicate',
          'Succeeds + duplicate confirm requests',
          'Sends 3 confirmation requests at once (double-click / retry storm). Exactly one booking is created.',
        ],
        [
          'interrupted',
          'Connection lost after payment',
          'Payment is captured but the browser never confirms. The server reconciler completes or refunds it.',
        ],
      ]
        .map(
          ([k, t, d]) =>
            `<label class="opt ${k === outcome ? 'on' : ''}"><input type="radio" name="out" value="${k}" ${k === outcome ? 'checked' : ''}><div><b>${t}</b><span>${d}</span></div></label>`,
        )
        .join('')}</div></details>
      <button class="btn accent lg block" id="payBtn" style="margin-top:16px" data-busy="Processing…">Pay ${inr(h.fare.total)}</button>
      <button class="btn ghost block" id="relBtn" style="margin-top:8px">Cancel and release seats</button>
      <div class="progress-log hidden" id="plog"></div>
    </div></div>
  </div>
  <aside class="sticky"><div class="card jsum">
    <div class="row"><span class="tno">${h.trainNo}</span><b>${esc(h.trainName)}</b></div>
    <div class="route"><div><b>${h.j.depT}</b><span class="small">${esc(STATIONS[h.from])}</span><div class="tiny muted">${fmtDate(h.j.date)}</div></div><span class="muted small">${duration(h.j.durMin)}</span><div class="r"><b>${h.j.arrT}</b><span class="small">${esc(STATIONS[h.to])}</span><div class="tiny muted">${fmtDate(h.j.arrDate)}</div></div></div>
    <div class="row small" style="gap:8px;margin-bottom:12px"><span class="badge b-info">${h.cls} · ${CLASSES[h.cls].name}</span><span class="badge b-mute">${QUOTAS[h.quota]}</span></div>
    ${fareTable(h.fare.per, h.fare.count)}
    <p class="tiny muted" style="margin:12px 0 0">Hold reference <span class="mono">${h.id}</span></p>
  </div></aside></div>`;
  let expired = false;
  let payLocked = false; // keep the button off once paying again would be wrong
  /** After the timer ends, show what the server decided (a booking may have just completed). */
  const refreshLapsed = async () => {
    try {
      const latest = await api.getHold(id);
      if (el.isConnected && latest.status === 'CONSUMED') showTicket(latest.pnr);
    } catch {
      // The expiry message is already on screen.
    }
  };
  // The passengers are kept, so holding seats again takes one more press.
  const bookPath = { train: h.trainNo, date: h.date, from: h.from, to: h.to, cls: h.cls, quota: h.quota };
  const again = `<a class="btn sm primary" href="#/book?${new URLSearchParams(bookPath)}">Hold seats again</a>`;
  const keepPassengers = () =>
    saveDraft({
      pax: h.pax.map(({ name, age, gender, pref }) => ({ name, age, gender, pref: pref ?? 'NP' })),
      phone: h.contactPhone ?? '',
    });
  const markEnded = () => {
    $('#heldTag').className = 'badge b-mute';
    $('#heldTag').textContent = 'No longer held';
  };
  const closeActions = () => {
    $('#payBtn').disabled = true;
    $('#relBtn').classList.add('hidden');
    $('#editBtn').classList.add('hidden');
  };
  /** The hold is over: say so, offer to hold seats again, and check what the server decided. */
  const lapse = () => {
    if (expired) return;
    expired = true;
    $('#tmr').innerHTML =
      `${ic('clock')}<span>Your hold expired and the seats were released.</span><span class="spacer"></span>${again}`;
    $('#tmr').classList.add('low');
    closeActions();
    markEnded();
    setTimeout(refreshLapsed, 1000);
  };
  const tick = () => {
    if (expired) return;
    const s = Math.max(0, Math.round((h.exp - serverNow()) / 1000));
    $('#tleft').textContent = mmss(s);
    $('#tmr').classList.toggle('low', s < 60);
    if (s <= 0) lapse();
  };
  keepPassengers();
  if (h.status !== 'HELD') {
    expired = true;
    $('#tmr').innerHTML =
      `${ic('clock')}<span>${h.status === 'RELEASED' ? 'You released these seats.' : 'This hold expired and the seats were released.'}</span><span class="spacer"></span>${again}`;
    $('#tmr').classList.add('low');
    closeActions();
    markEnded();
  } else {
    tick();
    const iv = setInterval(tick, 500);
    onCleanup(() => clearInterval(iv));
  }
  $('#meth').onclick = (e) => {
    const b = e.target.closest('[data-m]');
    if (b) {
      method = b.dataset.m;
      $$('#meth button').forEach((x) => x.classList.toggle('on', x === b));
    }
  };
  $('#outs').onchange = (e) => {
    outcome = e.target.value;
    $$('#outs .opt').forEach((o) => o.classList.toggle('on', $('input', o).checked));
    $('#outName').textContent = $('#outs .on b').textContent;
  };
  const log = (m, c = '') => {
    const p = $('#plog');
    p.classList.remove('hidden');
    p.insertAdjacentHTML(
      'beforeend',
      `<div class="${c}">${new Date().toLocaleTimeString('en-IN', { hour12: false })}  ${esc(m)}</div>`,
    );
    p.scrollTop = p.scrollHeight;
  };
  $('#editBtn').onclick = async () => {
    const ok = await confirmDialog(
      'Edit passenger details?',
      h.wl
        ? 'Your place is given up while you edit, and requested again when you continue.'
        : 'Your held seats are released while you edit, and new ones are held when you continue.',
      'Edit details',
    );
    if (!ok) return;
    try {
      await api.releaseHold(id);
      go('book', bookPath, true);
    } catch (e) {
      handleErr(e);
    }
  };
  $('#relBtn').onclick = async () => {
    if (
      !(await confirmDialog(
        'Release seats?',
        'Your held seats will be released for other passengers.',
        'Release seats',
        true,
      ))
    )
      return;
    try {
      await api.releaseHold(id);
      toast('Seats released', 'ok');
      go('results', { from: h.from, to: h.to, date: h.date, cls: '', quota: h.quota }, true);
    } catch (e) {
      handleErr(e);
    }
  };
  $('#payBtn').onclick = async (e) => {
    $('#toasts').replaceChildren(); // an earlier failure no longer applies
    await busy(e.currentTarget, async () => {
      try {
        log(`POST /payments  method=${method}`);
        // a failed attempt gets a fresh payment; the same attempt keeps its key
        let attempt = Number(sessionStorage.getItem(`rs_att_${id}`) || 0);
        let pay = await api.createPayment(
          { holdId: id, method },
          K(`pay-${method.replace(' ', '')}-${attempt}`),
        );
        if (pay.status === 'FAILED') {
          attempt++;
          sessionStorage.setItem(`rs_att_${id}`, attempt);
          pay = await api.createPayment(
            { holdId: id, method },
            K(`pay-${method.replace(' ', '')}-${attempt}`),
          );
        }
        log(`payment ${pay.id} created · ${inr(pay.amount)}`);
        try {
          log(`gateway → ${outcome === 'duplicate' ? 'success' : outcome}`);
          if (pay.status === 'INITIATED')
            pay = await api.gateway(pay.id, outcome === 'duplicate' ? 'success' : outcome);
          else if (pay.status === 'PENDING') pay = await api.getPayment(pay.id);
        } catch (err) {
          if (err.code === 'GATEWAY_TIMEOUT') {
            log('gateway timed out — polling payment status', 'e');
            for (let i = 0; i < 8; i++) {
              await sleep(500);
              pay = await api.getPayment(pay.id);
              log(`GET /payments/${pay.id} → ${pay.status}`);
              if (pay.status !== 'PENDING') break;
            }
          } else {
            if (err.code === 'PAYMENT_FAILED') {
              attempt++;
              sessionStorage.setItem(`rs_att_${id}`, attempt);
            }
            throw err;
          }
        }
        if (pay.status !== 'CAPTURED')
          throw new ApiError('PAYMENT_PENDING', 'Payment is still pending. Please try again in a moment.');
        log(`payment captured`, 'o');
        if (outcome === 'interrupted') {
          log('connection lost before confirmation (simulated)', 'e');
          const g = S.config.reconcileGraceSec;
          $('#payCard .card-b').insertAdjacentHTML(
            'beforeend',
            `<div class="alert warn" style="margin-top:14px"><div><b>We lost the connection after your payment.</b><br>Don't pay again. The server finishes interrupted bookings by itself after about ${g} seconds (or refunds the amount if the hold has expired). Check <a href="#/bookings">My Bookings</a> shortly.</div></div>`,
          );
          payLocked = true;
          closeActions();
          // Do nothing but watch: the server has to finish this on its own.
          const watch = setInterval(async () => {
            const latest = await api.getHold(id).catch(() => null);
            if (!el.isConnected || !latest || latest.status === 'HELD') return;
            clearInterval(watch);
            if (latest.pnr) {
              toast(`The server completed your booking (PNR ${latest.pnr})`, 'ok', 'Recovered');
              showTicket(latest.pnr);
            } else toast('The hold ended first, so your payment is being refunded.', 'warn', 'Not booked');
          }, 3000);
          onCleanup(() => clearInterval(watch));
          return;
        }
        const confirmOnce = async () => {
          for (let i = 0; i < 6; i++) {
            try {
              return await api.confirmBooking({ holdId: id, paymentId: pay.id }, K('confirm-' + pay.id));
            } catch (err) {
              if (['PAYMENT_PENDING', 'CONFLICT_RETRY'].includes(err.code)) {
                log(`${err.code} — retrying with same key`, 'e');
                await sleep(300 * (i + 1));
                continue;
              }
              throw err;
            }
          }
          throw new ApiError('PAYMENT_PENDING', 'Still processing, check My Bookings');
        };
        let b;
        if (outcome === 'duplicate') {
          log('POST /bookings ×3 concurrently (same Idempotency-Key)');
          const rs = await Promise.all([confirmOnce(), confirmOnce(), confirmOnce()]);
          log(`responses: ${rs.map((x) => x.pnr + (x._replayed ? ' (replayed)' : '')).join(', ')}`, 'o');
          log(`distinct PNRs created: ${new Set(rs.map((x) => x.pnr)).size}`, 'o');
          b = rs[0];
          toast(`3 confirmation requests → 1 booking (PNR ${b.pnr})`, 'ok', 'Idempotency check passed');
          await sleep(900);
        } else {
          log('POST /bookings');
          b = await confirmOnce();
        }
        log(`booking confirmed · PNR ${b.pnr}`, 'o');
        if (el.isConnected) showTicket(b.pnr);
        else toast(`Booking confirmed, PNR ${b.pnr}`, 'ok');
      } catch (err) {
        log(`${err.code || 'ERROR'}: ${err.message}`, 'e');
        if (err.code === 'HOLD_EXPIRED') lapse();
        handleErr(err);
      }
    });
    if (el.isConnected && (expired || payLocked)) $('#payBtn').disabled = true;
  };
}
