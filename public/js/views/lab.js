/** Test Lab: runs the evidence scenarios on the real server and database. */
import { $, esc, ic } from '../util.js';
import { api, requestLog } from '../api.js';
import { S, busy, handleErr, toast } from '../ui.js';
import { today } from '../../shared/time.js';

const STRATEGIES = {
  none: 'Read, then write, with no protection. Lab only.',
  pessimistic: 'Lock the train’s inventory row first; others queue. Default.',
  optimistic: 'No lock while reading; check the version before writing and retry if it changed.',
  constraint: 'No lock or version; rely only on the database constraint. Lab only.',
};

export default async function lab(el) {
  const tests = await api.lab.tests();
  const isAdmin = S.user?.role === 'admin';
  const results = {};
  let comparison = null;

  el.innerHTML = `<div class="section-title"><h1>Test Lab</h1><span class="badge b-info">Reproducible evidence</span></div>
  <p class="muted" style="max-width:820px">Each scenario creates its own empty copy of the database, sends concurrent requests through the real API, checks the outcome, then audits every invariant. Live bookings are never touched. <code>npm test</code> runs the same scenarios.</p>
  ${isAdmin ? '' : `<div class="alert info" style="margin:16px 0"><div>Running tests puts load on the database, so it needs an administrator account. <a href="#/login?next=lab&switch=1">Sign in as administrator</a> to run them.</div></div>`}
  <div class="row wrap-ok" style="margin:16px 0"><button class="btn primary" id="runAll" data-busy="Running tests…">${ic('play', 15)} Run all tests</button><button class="btn" id="dl" disabled>${ic('dl', 15)} Download evidence (JSON)</button><span id="sum" class="small muted"></span></div>
  <div class="card" id="tests">${tests
    .map(
      (
        t,
      ) => `<div class="test" data-id="${t.id}"><div class="test-h"><span class="dot" data-dot>${t.id.slice(1)}</span>
      <div><b>${esc(t.name)}</b><span class="req-tag">${esc(t.req)}</span></div><span class="small muted" data-ms></span><button class="btn sm" data-run>Run</button></div>
      <div class="test-log"><pre data-log>Not run yet.</pre></div></div>`,
    )
    .join('')}</div>
  <div class="card" style="margin-top:20px"><div class="card-h"><h3>Concurrency strategy comparison</h3><span class="req-tag">Extension</span><span class="spacer"></span><label class="small muted" for="cn">Users</label><input type="number" id="cn" class="input" value="40" min="5" max="150" style="width:90px"><button class="btn sm primary" id="cmpBtn" data-busy="Racing…">${ic('play', 14)} Run</button></div>
    <div class="card-b"><p class="small muted">All users ask for the same seat at once, then all ask for any seat. Only one person should ever be told the same seat is theirs.</p><div id="cmp" class="muted small">Not run yet.</div></div></div>
  <div class="card" style="margin-top:20px"><div class="card-h"><h3>Request log</h3><span class="small muted">this tab</span><span class="spacer"></span><button class="btn sm" id="rl">Refresh</button></div><div class="tscroll" id="rlog"></div></div>`;

  const row = (id) => $(`.test[data-id="${id}"]`, el);
  async function runTest(id) {
    const dot = $('[data-dot]', row(id));
    dot.className = 'dot run';
    dot.textContent = '';
    try {
      const r = (results[id] = await api.lab.run(id));
      dot.className = `dot ${r.pass ? 'pass' : 'fail'}`;
      dot.textContent = r.pass ? '✓' : '✗';
      $('[data-ms]', row(id)).textContent = `${r.ms} ms`;
      $('[data-log]', row(id)).textContent = r.log.join('\n');
    } catch (e) {
      dot.className = 'dot fail';
      dot.textContent = '!';
      $('[data-log]', row(id)).textContent = `Could not run: ${e.message}`;
      throw e;
    }
    const done = Object.values(results);
    $('#sum').textContent = `${done.filter((r) => r.pass).length} of ${done.length} passed`;
    $('#dl').disabled = false;
  }

  el.querySelectorAll('#runAll, #cmpBtn, [data-run]').forEach((b) => (b.disabled = !isAdmin));
  $('#tests').onclick = (e) => {
    const test = e.target.closest('.test');
    const button = e.target.closest('[data-run]');
    if (button)
      busy(button, async () => {
        await runTest(test.dataset.id).catch(handleErr);
        test.classList.add('open');
      });
    else if (e.target.closest('.test-h')) test.classList.toggle('open');
  };
  $('#runAll').onclick = (e) =>
    busy(e.currentTarget, async () => {
      try {
        for (const t of tests) {
          if (!el.isConnected) return;
          await runTest(t.id);
        }
        const failed = Object.values(results).filter((r) => !r.pass).length;
        toast(
          failed ? `${failed} failed` : 'All scenarios passed',
          failed ? 'err' : 'ok',
          'Test run complete',
        );
      } catch (err) {
        handleErr(err);
      }
    });
  $('#cmpBtn').onclick = (e) =>
    busy(e.currentTarget, async () => {
      try {
        comparison = await api.lab.compare(Number($('#cn').value));
        $('#cmp').innerHTML =
          `<div class="tscroll"><table class="t"><thead><tr><th>Strategy</th><th>Result</th><th>Told “seat is yours”</th><th>Same seat: time</th><th>Any seat: served</th><th>Any seat: time</th><th>Retries</th></tr></thead><tbody>${comparison
            .map(
              (c) => `<tr><td><b>${c.strategy}</b><div class="tiny muted">${STRATEGIES[c.strategy]}</div></td>
            <td><span class="badge ${c.safe ? 'b-ok">Safe' : 'b-err">Double-booked'}</span></td>
            <td><b class="${c.oversold ? 'av-no' : 'av-ok'}">${c.granted}</b> of ${c.users}</td><td>${c.ms} ms</td>
            <td>${c.anySeat.granted} of ${c.users}</td><td>${c.anySeat.ms} ms</td><td>${c.retries + c.anySeat.retries}</td></tr>`,
            )
            .join('')}</tbody></table></div>`;
        $('#dl').disabled = false;
      } catch (err) {
        handleErr(err);
      }
    });
  $('#dl').onclick = () => {
    const report = {
      system: 'RailSetu',
      server: location.origin,
      generatedAt: new Date().toISOString(),
      tests: Object.values(results),
      strategyComparison: comparison,
    };
    const link = document.createElement('a');
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }),
    );
    link.download = `railsetu-evidence-${today()}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  const drawLog = () => {
    $('#rlog').innerHTML =
      `<table class="t"><thead><tr><th>Endpoint</th><th>Status</th><th>Time taken</th></tr></thead><tbody>${requestLog
        .slice(0, 40)
        .map(
          (r) =>
            `<tr><td class="mono small">${esc(r.name)}</td><td><span class="badge ${r.status >= 200 && r.status < 300 ? 'b-ok' : r.status >= 500 || !r.status ? 'b-err' : 'b-warn'}">${r.status || 'offline'}${r.code ? ` ${esc(r.code)}` : ''}</span></td><td class="small">${r.ms} ms</td></tr>`,
        )
        .join('')}</tbody></table>`;
  };
  $('#rl').onclick = drawLog;
  drawLog();
}
