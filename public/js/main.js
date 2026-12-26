/** Entry point: header, session and hash router. */
import { $, $$, esc, ic } from './util.js';
import { api } from './api.js';
import { S, closeModal, go, handleErr, runCleanups, setSession, toast } from './ui.js';
import { clearDraft } from './draft.js';
import { fmtClock } from '../shared/time.js';
import home from './views/home.js';
import results from './views/results.js';
import book from './views/book.js';
import pay from './views/pay.js';
import ticket from './views/ticket.js';
import bookings from './views/bookings.js';
import pnr from './views/pnr.js';
import { login, register } from './views/auth.js';
import admin from './views/admin.js';
import lab from './views/lab.js';
import docs from './views/docs.js';

/** name -> [view, page title, highlighted navigation item] */
const VIEWS = {
  '': [home, 'Book Ticket', ''],
  results: [results, 'Search results', ''],
  book: [book, 'Passenger details', ''],
  pay: [pay, 'Review & pay', ''],
  ticket: [ticket, 'Ticket', 'bookings'],
  bookings: [bookings, 'My Bookings', 'bookings'],
  pnr: [pnr, 'PNR Status', 'pnr'],
  login: [login, 'Sign in', ''],
  register: [register, 'Create account', ''],
  admin: [admin, 'Admin', 'admin'],
  lab: [lab, 'Test Lab', 'lab'],
  docs: [docs, 'API Docs', 'docs'],
};

/** Views that need neither the user nor the settings, so they can appear before the server answers. */
const INSTANT = new Set(['', 'results', 'docs', 'pnr']);
let started = false;

async function render() {
  runCleanups();
  closeModal();
  const [path, search] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, ...params] = path.split('/');
  const [view, title, nav] = Object.hasOwn(VIEWS, name) ? VIEWS[name] : [null, 'Page not found', null];
  $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.r === nav));
  $('#nav').classList.remove('open');
  document.title = `${title} · RailSetu`;
  window.scrollTo(0, 0);

  // A fresh container per visit: a slow response for a page the user left updates nothing visible.
  const el = document.createElement('div');
  $('#app').replaceChildren(el);
  if (!view) {
    el.innerHTML =
      '<div class="card empty"><h3>Page not found</h3><a class="btn" href="#/">Go home</a></div>';
    return;
  }
  if (!started && !INSTANT.has(name)) {
    el.innerHTML = '<div class="skel" style="height:260px"></div>';
    await startup;
    if (!el.isConnected) return; // the user has moved on
  }
  try {
    await view(el, { params, q: Object.fromEntries(new URLSearchParams(search)) });
  } catch (e) {
    if (!el.isConnected) return;
    console.error(e);
    handleErr(e);
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  $('#themeBtn').innerHTML = ic(theme === 'dark' ? 'sun' : 'moon');
  $('meta[name=theme-color]').content = theme === 'dark' ? '#0d121b' : '#1d3b6f';
}

function renderAccount() {
  const el = $('#acct');
  $('#navAdmin').classList.toggle('hidden', S.user?.role !== 'admin');
  if (!S.user) {
    el.innerHTML = '<a class="btn sm primary" href="#/login">Sign in</a>';
    return;
  }
  const { name, email, role } = S.user;
  const initials = name
    .split(' ')
    .map((w) => w[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  el.innerHTML = `<button class="acct-btn" id="acctBtn" aria-haspopup="true" aria-label="Account menu"><span class="avatar">${esc(initials)}</span><span class="nm">${esc(name.split(' ')[0])}</span></button>`;
  $('#acctBtn').onclick = (e) => {
    e.stopPropagation();
    if ($('.menu', el)) return $('.menu', el).remove();
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.innerHTML = `<div class="mhead"><b>${esc(name)}</b><div class="small muted">${esc(email)}</div><span class="badge ${role === 'admin' ? 'b-info' : 'b-mute'}" style="margin-top:6px">${role === 'admin' ? 'Administrator' : 'Passenger'}</span></div>
      <a href="#/bookings">${ic('ticket', 16)}My bookings</a>${role === 'admin' ? `<a href="#/admin">${ic('shield', 16)}Admin console</a>` : ''}<button id="signOut">${ic('logout', 16)}Sign out</button>`;
    el.appendChild(menu);
    $('#signOut', menu).onclick = async () => {
      try {
        await api.logout();
        clearDraft();
        setSession(null);
        toast('You have been signed out', 'ok');
        go('');
      } catch (err) {
        handleErr(err); // still signed in, so say so rather than pretend
      }
    };
    setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }));
  };
}

applyTheme(document.documentElement.dataset.theme);
$('#themeBtn').onclick = () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('rs_theme', theme);
  applyTheme(theme);
};
$('#menuBtn').innerHTML = ic('menu');
$('#menuBtn').onclick = () => $('#nav').classList.toggle('open');
document.addEventListener('click', (e) => {
  // Also covers a link to the page already shown, which does not trigger a render.
  if (!e.target.closest('#menuBtn')) $('#nav').classList.remove('open');
});
const tick = () => {
  $('#clock').textContent = `${fmtClock(Date.now(), { dateStyle: 'medium', timeStyle: 'medium' })} IST`;
};
tick();
setInterval(tick, 1000);
document.addEventListener('session', renderAccount);
document.addEventListener('live-update', () => {
  const live = $('#live');
  live.classList.remove('pulse');
  void live.offsetWidth; // restart the animation
  live.classList.add('pulse');
});

/** Also wakes the free database, which sleeps when idle, while the visitor is still reading the page. */
async function loadSession() {
  try {
    const { user, ...config } = await api.config();
    S.config = config;
    setSession(user);
  } catch {
    setSession(null);
    toast(
      'The booking service is not reachable. Search and booking will not work yet.',
      'err',
      'Service unavailable',
    );
  }
  started = true;
}
const startup = loadSession();
window.addEventListener('hashchange', render);
await render();
