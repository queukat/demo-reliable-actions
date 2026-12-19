import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from './server.mjs';

async function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'relay-test-'));
  const filename = path.join(dir, 'state.sqlite');
  let app = createApp(filename);
  let base;
  let cookie = '';
  async function start() {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${app.server.address().port}`;
  }
  async function stop() { await new Promise(resolve => app.server.close(resolve)); app.store.close(); }
  await start();
  t.after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });
  async function request(endpoint, body, custom = {}) {
    const response = await fetch(base + endpoint, {
      method: body ? 'POST' : 'GET',
      headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}), ...custom },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return { status: response.status, body: await response.json() };
  }
  return {
    request,
    state: async () => (await request('/api/state')).body,
    command: (snapshot, caseId, action) => action === 'duplicate'
      ? request('/api/deliver', { messageId: snapshot.runs[caseId].messageId, runId: snapshot.runs[caseId].id })
      : request('/api/command', { caseId, action, runId: snapshot.runs[caseId].id }),
    resetAll: snapshot => request('/api/reset-all', { runIds: Object.fromEntries(Object.entries(snapshot.runs).map(([id, run]) => [id, run.id])) }),
    get store() { return app.store; },
    async restart() { await stop(); app = createApp(filename); await start(); },
  };
}

test('lost gateway reply survives a server restart and resumes with exactly one mock refund and outbox entry', async t => {
  const f = await fixture(t);
  let state = await f.state();
  state = (await f.command(state, 'timeout', 'start')).body;
  assert.equal(state.runs.timeout.status, 'review');
  assert.equal(state.refunds.length, 0);
  state = (await f.command(state, 'timeout', 'approve')).body;
  assert.equal(state.runs.timeout.status, 'uncertain');
  assert.equal(state.refunds.length, 1);
  assert.equal(state.messages.length, 0);
  const receiptId = state.refunds[0].id;
  await f.restart();
  state = await f.state();
  assert.equal(state.runs.timeout.status, 'uncertain');
  state = (await f.command(state, 'timeout', 'resume')).body;
  assert.equal(state.runs.timeout.status, 'completed');
  assert.equal(state.refunds.length, 1);
  assert.equal(state.refunds[0].id, receiptId);
  assert.equal(state.messages.length, 1);
  assert.equal(state.runs.timeout.lookupCount, 1);
  assert.equal(state.runs.timeout.gatewayCalls, 2);
  assert.equal(state.runs.timeout.steps.notify, 'done');
});

test('wrong AI quantity cannot be approved; correction recomputes only the dependent policy and amount', async t => {
  const f = await fixture(t);
  let state = await f.state();
  state = (await f.command(state, 'correction', 'start')).body;
  assert.equal(state.runs.correction.amount, 9600);
  assert.equal(state.runs.correction.policyResult.sourceMatches, false);
  assert.equal((await f.command(state, 'correction', 'approve')).status, 409);
  assert.equal((await f.state()).refunds.length, 0);
  state = (await f.command(state, 'correction', 'correct')).body;
  assert.equal(state.runs.correction.amount, 4800);
  assert.equal(state.runs.correction.quantity, 1);
  assert.equal(state.runs.correction.lookupCount, 1);
  assert.equal(state.runs.correction.policyChecks, 2);
  state = (await f.command(state, 'correction', 'approve')).body;
  assert.equal(state.refunds[0].amount, 4800);
  assert.equal(state.runs.correction.approved, true);
});

test('concurrent retries and duplicate email deliveries never create another mock refund or receipt', async t => {
  const f = await fixture(t);
  let state = await f.state();
  state = (await f.command(state, 'timeout', 'start')).body;
  state = (await f.command(state, 'timeout', 'approve')).body;
  await Promise.all([f.command(state, 'timeout', 'resume'), f.command(state, 'timeout', 'resume')]);
  state = await f.state();
  await Promise.all([f.command(state, 'timeout', 'duplicate'), f.command(state, 'timeout', 'duplicate')]);
  state = await f.state();
  assert.equal(state.refunds.length, 1);
  assert.equal(state.messages.length, 1);
  assert.equal(state.runs.timeout.deliveries, 3);
  assert.equal(state.runs.timeout.lookupCount, 1);
  assert.equal(state.runs.timeout.events.filter(item => item.type === 'duplicate').length, 2);
});

test('a crash after mock gateway commit but before saving its outcome is recoverable', async t => {
  const f = await fixture(t);
  let state = await f.state();
  state = (await f.command(state, 'timeout', 'start')).body;
  const save = f.store.saveRun.bind(f.store);
  let failed = false;
  f.store.saveRun = async (session, run) => {
    if (run.faultTriggered && !failed) { failed = true; throw new Error('Injected checkpoint failure for test'); }
    return save(session, run);
  };
  assert.equal((await f.command(state, 'timeout', 'approve')).status, 500);
  await f.restart();
  state = await f.state();
  assert.equal(state.refunds.length, 1);
  assert.equal(state.runs.timeout.approved, true);
  state = (await f.command(state, 'timeout', 'resume')).body;
  assert.equal(state.refunds.length, 1);
  assert.equal(state.messages.length, 1);
  assert.equal(state.runs.timeout.status, 'completed');
});

test('reset removes the selected run, its ledger, outbox and history, preserving the other run; stale tabs are rejected', async t => {
  const f = await fixture(t);
  let state = await f.state();
  state = (await f.command(state, 'timeout', 'start')).body;
  state = (await f.command(state, 'timeout', 'approve')).body;
  state = (await f.command(state, 'timeout', 'resume')).body;
  state = (await f.command(state, 'correction', 'start')).body;
  state = (await f.command(state, 'correction', 'correct')).body;
  state = (await f.command(state, 'correction', 'approve')).body;
  const stale = state;
  state = (await f.command(state, 'timeout', 'reset')).body;
  assert.equal(state.runs.timeout.status, 'ready');
  assert.deepEqual(state.runs.timeout.events, []);
  assert.equal(state.runs.timeout.lookupCount, 0);
  assert.equal(state.runs.correction.status, 'completed');
  assert.equal(state.refunds.length, 1);
  assert.equal(state.messages.length, 1);
  assert.equal((await f.command(stale, 'timeout', 'duplicate')).status, 409);
  assert.equal((await f.resetAll(stale)).status, 409);
  assert.equal((await f.state()).refunds.length, 1);
  state = (await f.resetAll(state)).body;
  assert.equal(state.refunds.length, 0);
  assert.equal(state.messages.length, 0);
  assert.ok(Object.values(state.runs).every(run => run.events.length === 0 && run.status === 'ready'));
});

test('sessions are isolated and cross-origin mutations are rejected', async t => {
  const f = await fixture(t);
  let state = await f.state();
  state = (await f.command(state, 'timeout', 'start')).body;
  state = (await f.command(state, 'timeout', 'approve')).body;
  const other = (await f.request('/api/state', null, { Cookie: 'relay_session=00000000-0000-4000-8000-000000000000' })).body;
  assert.equal(other.refunds.length, 0);
  assert.equal(other.runs.timeout.status, 'ready');
  const blocked = await f.request('/api/command', { caseId: 'timeout', action: 'reset', runId: state.runs.timeout.id }, { Origin: 'https://other.example' });
  assert.equal(blocked.status, 403);
  assert.equal((await f.state()).refunds.length, 1);
});

test('incoming message ID resolves the same in-progress workflow before a refund is confirmed', async t => {
  const f = await fixture(t);
  let state = await f.state();
  state = (await f.command(state, 'timeout', 'start')).body;
  state = (await f.command(state, 'timeout', 'approve')).body;
  const runId = state.runs.timeout.id;
  const gatewayCalls = state.runs.timeout.gatewayCalls;
  state = (await f.command(state, 'timeout', 'duplicate')).body;
  assert.equal(state.runs.timeout.id, runId);
  assert.equal(state.runs.timeout.status, 'uncertain');
  assert.equal(state.runs.timeout.gatewayCalls, gatewayCalls);
  assert.equal(state.runs.timeout.deliveries, 2);
  assert.equal(state.refunds.length, 1);
  assert.equal(state.messages.length, 0);
  const rejected = await f.request('/api/deliver', { messageId: 'UNKNOWN', runId });
  assert.equal(rejected.status, 404);
  state = (await f.command(state, 'timeout', 'resume')).body;
  assert.equal(state.refunds.length, 1);
  assert.equal(state.messages.length, 1);
});

test('an existing run without an incoming mapping is linked on replay instead of silently ignored', async t => {
  const f = await fixture(t);
  let state = await f.state();
  state = (await f.command(state, 'timeout', 'start')).body;
  state = (await f.command(state, 'timeout', 'approve')).body;
  state = (await f.command(state, 'timeout', 'resume')).body;
  f.store.db.exec('DELETE FROM incoming');
  state = (await f.command(state, 'timeout', 'duplicate')).body;
  assert.equal(state.runs.timeout.deliveries, 2);
  assert.equal(state.runs.timeout.status, 'completed');
  assert.equal(state.refunds.length, 1);
  assert.equal(state.messages.length, 1);
  const mapping = f.store.db.prepare('SELECT run_id FROM incoming').get();
  assert.equal(mapping.run_id, state.runs.timeout.id);
});
