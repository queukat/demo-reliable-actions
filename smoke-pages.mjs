import assert from 'node:assert/strict';

const base = new URL(process.argv[2] || 'http://127.0.0.1:8791');
function client() {
  let cookie = '';
  async function request(route, body) {
    const response = await fetch(new URL(route, base), {
      method: body ? 'POST' : 'GET', headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json', Origin: base.origin } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    const payload = await response.json();
    return { status: response.status, body: payload };
  }
  return {
    request,
    state: async () => { const r = await request('/api/state'); assert.equal(r.status, 200, r.body.error); return r.body; },
    command: (state, id, action) => request('/api/command', { caseId: id, action, runId: state.runs[id].id }),
    replay: (state, id) => request('/api/deliver', { messageId: state.runs[id].messageId, runId: state.runs[id].id }),
    reset: state => request('/api/reset-all', { runIds: Object.fromEntries(Object.entries(state.runs).map(([id, run]) => [id, run.id])) }),
  };
}
const a = client(), b = client();
let state = await a.state();
state = (await a.command(state, 'timeout', 'start')).body;
assert.equal(state.runs.timeout.status, 'review');
state = (await a.command(state, 'timeout', 'approve')).body;
assert.equal(state.runs.timeout.status, 'uncertain');
assert.equal(state.refunds.length, 1);
assert.equal(state.messages.length, 0);
const receipt = state.refunds[0].id;
state = await a.state();
const concurrent = await Promise.all([a.command(state, 'timeout', 'resume'), a.command(state, 'timeout', 'resume')]);
assert.ok(concurrent.some(result => result.status === 200));
assert.ok(concurrent.every(result => [200,409].includes(result.status)));
state = await a.state();
assert.equal(state.runs.timeout.status, 'completed');
assert.equal(state.refunds.length, 1);
assert.equal(state.messages.length, 1);
assert.equal(state.refunds[0].id, receipt);
state = (await a.replay(state, 'timeout')).body;
assert.equal(state.runs.timeout.deliveries, 2);
assert.equal(state.refunds.length, 1);
state = (await a.command(state, 'correction', 'start')).body;
assert.equal((await a.command(state, 'correction', 'approve')).status, 409);
state = (await a.command(state, 'correction', 'correct')).body;
assert.equal(state.runs.correction.amount, 4800);
state = (await a.command(state, 'correction', 'approve')).body;
assert.equal(state.refunds.length, 2);
assert.equal(state.messages.length, 2);
assert.equal((await b.state()).refunds.length, 0);
const stale = state;
state = (await a.command(state, 'timeout', 'reset')).body;
assert.equal(state.refunds.length, 1);
assert.equal(state.runs.correction.status, 'completed');
assert.equal((await a.reset(stale)).status, 409);
state = (await a.reset(state)).body;
assert.equal(state.refunds.length, 0);
assert.equal(state.messages.length, 0);
const html = await (await fetch(base)).text();
assert.match(html, /AI proposes/);
const css = await fetch(new URL('/styles.css', base));
assert.equal(css.status, 200);
console.log(JSON.stringify({ url: base.origin, checkedAt: new Date().toISOString(), storage: state.storage, checks: ['lost confirmation','saved state','concurrent resume','same receipt reused','duplicate delivery','wrong quantity blocked','correction recalculated','separate visitors','isolated reset','stale reset rejected','global reset','HTML and CSS'], result: 'passed' }, null, 2));
