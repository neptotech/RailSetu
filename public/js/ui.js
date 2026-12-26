/** Shared UI state and widgets: toasts, dialogs, badges, navigation. */
import { $, esc, ic } from './util.js';
import { STATIONS } from './../shared/reference.js';

/** Session state. The session itself lives in an HttpOnly cookie that scripts cannot read. */
export const S = {
  user: null,
  config: { maxPax: 6, holdTtlSec: 300, reconcileGraceSec: 20, demo: [] },
  lastSearch: JSON.parse(localStorage.getItem('rs_last') || 'null'),
};
let cleanups = [];
/** Register work to undo when the user leaves the current view (timers, polling). */
export const onCleanup = (f) => cleanups.push(f);
export function runCleanups() {
  for (const f of cleanups) f();
  cleanups = [];
}

export function toast(msg, type = 'info', title) {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.innerHTML = (title ? `<b>${esc(title)}</b>` : '') + esc(msg);
  $('#toasts').appendChild(el);
  setTimeout(
    () => {
      el.style.opacity = '0';
      el.style.transition = 'opacity .3s';
      setTimeout(() => el.remove(), 300);
    },
    type === 'err' ? 6000 : 3800,
  );
}
let openModal = null;
/** Close whatever dialog is open, e.g. because the user went to another page. */
export const closeModal = () => openModal?.();
export function modal({ title, body, foot, wide, onClose }) {
  closeModal();
  const root = $('#modalRoot');
  const opener = document.activeElement;
  root.innerHTML = `<div class="modal-bg"><div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="modal-h"><h3>${esc(title)}</h3><span class="spacer"></span><button class="icon-btn" data-x aria-label="Close">${ic('x', 16)}</button></div><div class="modal-b">${body}</div>${foot ? `<div class="modal-f">${foot}</div>` : ''}</div></div>`;
  const close = () => {
    if (openModal !== close) return;
    openModal = null;
    root.innerHTML = '';
    document.removeEventListener('keydown', kd);
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    onClose && onClose();
  };
  openModal = close;
  const kd = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', kd);
  $('[data-x]', root).onclick = close;
  $('.modal-bg', root).addEventListener('mousedown', (e) => {
    if (e.target.classList.contains('modal-bg')) close();
  });
  const el = $('.modal', root);
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
  return { el, close };
}
export function confirmDialog(title, text, okLabel = 'Confirm', danger) {
  return new Promise((res) => {
    const m = modal({
      title,
      body: `<p>${text}</p>`,
      foot: `<button class="btn" data-n>Keep</button><button class="btn ${danger ? 'danger' : 'primary'}" data-y>${esc(okLabel)}</button>`,
      onClose: () => res(false),
    });
    $('[data-n]', m.el).onclick = () => {
      m.close();
    };
    $('[data-y]', m.el).onclick = () => {
      res(true);
      m.close();
    };
  });
}
export async function busy(btn, fn) {
  const html = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span>${btn.dataset.busy || 'Please wait…'}`;
  try {
    return await fn();
  } finally {
    if (btn.isConnected) {
      btn.disabled = false;
      btn.innerHTML = html;
    }
  }
}
export function handleErr(e) {
  if (e && e.code === 'UNAUTHORIZED') {
    setSession(null);
    toast(e.message, 'warn', 'Signed out');
    go('login', { next: location.hash.slice(1) }, true);
    return;
  }
  toast(
    (e && e.message) || 'Something went wrong',
    'err',
    e && e.code
      ? e.code
          .replace(/_/g, ' ')
          .toLowerCase()
          .replace(/^./, (c) => c.toUpperCase())
      : 'Error',
  );
}
/** Go to a page. With replace, the current page is dropped from history so Back does not return to it. */
export function go(path, q, replace = false) {
  const hash = '#/' + path + (q ? '?' + new URLSearchParams(q) : '');
  if (replace) location.replace(hash);
  else location.hash = hash;
}
export function setSession(user) {
  S.user = user;
  document.dispatchEvent(new Event('session'));
}
export function requireLogin() {
  if (!S.user) {
    go('login', { next: location.hash.slice(1) }, true);
    return false;
  }
  return true;
}
export const statusBadge = (s) => {
  const m =
    {
      CONFIRMED: 'b-ok',
      WAITLISTED: 'b-warn',
      'PARTIALLY CONFIRMED': 'b-warn',
      CANCELLED: 'b-err',
      'PARTIALLY CANCELLED': 'b-info',
      HELD: 'b-warn',
      CONSUMED: 'b-ok',
      EXPIRED: 'b-mute',
      RELEASED: 'b-mute',
      CAPTURED: 'b-ok',
      FAILED: 'b-err',
      REFUNDED: 'b-info',
      PENDING: 'b-warn',
      INITIATED: 'b-mute',
    }[s] || 'b-mute';
  return `<span class="badge ${m}">${esc(s)}</span>`;
};
/** Availability in the format printed on Indian Railways charts, e.g. AVAILABLE-0042 or GNWL3/WL3. */
export const availHTML = (a) =>
  a.status === 'AVL'
    ? `<span class="av-ok">AVAILABLE-${String(a.count).padStart(4, '0')}</span>`
    : a.status === 'WL'
      ? `<span class="av-wl">GNWL${a.count}/WL${a.count}</span>`
      : a.status === 'REGRET'
        ? `<span class="av-no">REGRET</span>`
        : `<span class="av-na">${esc(a.note || 'N/A')}</span>`;
export const stn = (c) => `${esc(STATIONS[c] || c)} <span class="muted mono">(${c})</span>`;
/** Where to go after signing in. Only views inside this app are accepted. */
export const safeNext = (next) => (/^\/?[a-z]/.test(next || '') ? next.replace(/^\//, '') : '');
