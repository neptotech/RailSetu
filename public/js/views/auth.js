/** Sign in and registration. */
import { $, $$ } from '../util.js';
import { api } from '../api.js';
import { S, toast, busy, handleErr, go, setSession, safeNext } from '../ui.js';

export async function login(el, r) {
  // "switch" lets someone who is signed in as a passenger sign in with another account.
  if (S.user && !r.q.switch) {
    go(safeNext(r.q.next), null, true);
    return;
  }
  el.innerHTML = `<div class="auth"><div class="card"><h1>Sign in</h1><p class="muted small">Access bookings, cancellations and your ticket history.</p>
    <form id="lf" novalidate><div class="field"><label for="le">Email</label><input class="input" id="le" type="email" autocomplete="username" required></div>
    <div class="field"><label for="lp">Password</label><input class="input" id="lp" type="password" autocomplete="current-password" required></div>
    <button class="btn primary lg" data-busy="Signing in…">Sign in</button></form>
    <div class="divider"></div><div class="small muted">Demo accounts</div>
    <div class="demo">${S.config.demo.map((d, i) => `<button class="btn sm" data-d="${i}">${d.role === 'admin' ? 'Administrator' : 'Passenger'} demo</button>`).join('')}</div>
    <p class="small" style="margin:16px 0 0">New here? <a href="#/register${r.q.next ? '?next=' + encodeURIComponent(r.q.next) : ''}">Create an account</a></p></div></div>`;
  $$('[data-d]', el).forEach(
    (b) =>
      (b.onclick = () => {
        const { email, password } = S.config.demo[b.dataset.d];
        $('#le').value = email;
        $('#lp').value = password;
        $('#lf').requestSubmit();
      }),
  );
  $('#le').focus();
  $('#lf').onsubmit = (e) => {
    e.preventDefault();
    const missing = [$('#le'), $('#lp')].find((i) => !i.value.trim());
    if (missing) {
      toast('Enter your email and password', 'warn');
      missing.focus();
      return;
    }
    busy($('button', e.target), async () => {
      try {
        const res = await api.login({ email: $('#le').value, password: $('#lp').value });
        setSession(res.user);
        toast(`Welcome, ${res.user.name.split(' ')[0]}`, 'ok');
        go(r.q.next ? safeNext(r.q.next) : res.user.role === 'admin' ? 'admin' : '', null, true);
      } catch (err) {
        handleErr(err);
      }
    });
  };
}
export async function register(el, r) {
  if (S.user) {
    go(safeNext(r.q.next), null, true);
    return;
  }
  el.innerHTML = `<div class="auth"><div class="card"><h1>Create account</h1><p class="muted small">Passenger accounts can search, book and cancel tickets.</p>
    <form id="rf" novalidate><div class="field"><label for="rn">Full name</label><input class="input" id="rn" autocomplete="name"></div>
    <div class="field"><label for="re">Email</label><input class="input" id="re" type="email" autocomplete="email"></div>
    <div class="field"><label for="rph">Mobile (optional)</label><input class="input" id="rph" inputmode="numeric" maxlength="10"></div>
    <div class="field"><label for="rp">Password</label><input class="input" id="rp" type="password" autocomplete="new-password"><span class="tiny muted">At least 8 characters with letters and numbers.</span></div>
    <button class="btn primary lg" data-busy="Creating account…">Create account</button></form>
    <p class="small" style="margin:16px 0 0">Already registered? <a href="#/login${r.q.next ? '?next=' + encodeURIComponent(r.q.next) : ''}">Sign in</a></p></div></div>`;
  $('#rf').onsubmit = (e) => {
    e.preventDefault();
    busy($('button', e.target), async () => {
      try {
        const res = await api.register({
          name: $('#rn').value,
          email: $('#re').value,
          password: $('#rp').value,
          phone: $('#rph').value,
        });
        setSession(res.user);
        toast('Account created', 'ok');
        go(safeNext(r.q.next), null, true);
      } catch (err) {
        handleErr(err);
      }
    });
  };
}
