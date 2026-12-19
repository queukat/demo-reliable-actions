import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import worker from './pages-worker.mjs';
import { D1Store } from './d1-store.mjs';
import { Workflow } from './service.mjs';

// D1's prepared-statement/batch interface over real SQLite for isolated tests.
class Binding {
  constructor() {
    this.raw = new DatabaseSync(':memory:');
    this.raw.exec(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  }
  withSession(mode) { assert.equal(mode, 'first-primary'); return this; }
  prepare(sql) {
    const raw = this.raw;
    function statement(params = []) {
      return {
        bind(...values) { return statement(values); },
        async first() { return raw.prepare(sql).get(...params) || null; },
        async all() { return { results: raw.prepare(sql).all(...params) }; },
        async run() { return { meta: { changes: Number(raw.prepare(sql).run(...params).changes) } }; },
        execute() { return { meta: { changes: Number(raw.prepare(sql).run(...params).changes) } }; },
      };
    }
    return statement();
  }
  async batch(statements) {
    this.raw.exec('BEGIN');
    try { const result = statements.map(item => item.execute()); this.raw.exec('COMMIT'); return result; }
    catch (error) { this.raw.exec('ROLLBACK'); throw error; }
  }
}
function setup(t) {
  const db = new Binding();
  t.after(() => db.raw.close());
  const env = { DB: db, ASSETS: { fetch: () => new Response('asset') } };
  function client() {
    let cookie = '';
    async function request(route, body, extra = {}) {
      const response = await worker.fetch(new Request(`https://relay.test${route}`, {
        method: body ? 'POST' : 'GET', headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json', Origin: 'https://relay.test' } : {}), ...extra },
        body: body ? JSON.stringify(body) : undefined,
      }), env);
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      return { status: response.status, body: await response.json(), cookie: setCookie };
    }
    return {
      request,
      state: async () => (await request('/api/state')).body,
      command: (state, id, action) => request('/api/command', { caseId: id, action, runId: state.runs[id].id }),
      replay: (state, id) => request('/api/deliver', { messageId: state.runs[id].messageId, runId: state.runs[id].id }),
      reset: state => request('/api/reset-all', { runIds: Object.fromEntries(Object.entries(state.runs).map(([id, run]) => [id, run.id])) }),
    };
  }
  return { db, env, client };
}

test('Pages API keeps one D1 refund through lost confirmation, a new request and repeated delivery', async t => {
  const { client } = setup(t);
  const c = client();
  const initial = await c.request('/api/state');
  assert.match(initial.cookie, /__Host-relay_session=/);
  assert.match(initial.cookie, /HttpOnly/);
  assert.match(initial.cookie, /Secure/);
  let state = (await c.command(initial.body, 'timeout', 'start')).body;
  state = (await c.command(state, 'timeout', 'approve')).body;
  assert.equal(state.refunds.length, 1);
  assert.equal(state.messages.length, 0);
  const receipt = state.refunds[0].id;
  state = await c.state();
  state = (await c.command(state, 'timeout', 'resume')).body;
  state = (await c.replay(state, 'timeout')).body;
  assert.equal(state.refunds.length, 1);
  assert.equal(state.refunds[0].id, receipt);
  assert.equal(state.messages.length, 1);
  assert.equal(state.runs.timeout.deliveries, 2);
  assert.match(state.storage, /Cloudflare D1/);
});

test('Pages isolates visitors, blocks wrong quantities and rejects stale global resets', async t => {
  const { client } = setup(t);
  const a = client(), b = client();
  let state = await a.state();
  state = (await a.command(state, 'correction', 'start')).body;
  assert.equal((await a.command(state, 'correction', 'approve')).status, 409);
  state = (await a.command(state, 'correction', 'correct')).body;
  state = (await a.command(state, 'correction', 'approve')).body;
  assert.equal(state.refunds[0].amount, 4800);
  assert.equal((await b.state()).refunds.length, 0);
  const stale = state;
  state = (await a.command(state, 'timeout', 'reset')).body;
  assert.equal((await a.reset(stale)).status, 409);
  assert.equal((await a.state()).refunds.length, 1);
  state = (await a.reset(state)).body;
  assert.equal(state.refunds.length, 0);
  assert.equal(state.messages.length, 0);
});

test('expired D1 lease cannot write or reset records after another request takes ownership', async t => {
  const { db } = setup(t);
  const old = new D1Store(db), replacement = new D1Store(db);
  let unblock;
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const hold = new Promise(resolve => { unblock = resolve; });
  let saved;
  const active = old.withLease('visitor', async () => {
    const flow = new Workflow(old);
    saved = await flow.snapshot('visitor');
    saved = await flow.command('visitor', 'timeout', 'start', saved.runs.timeout.id);
    saved = await flow.command('visitor', 'timeout', 'approve', saved.runs.timeout.id);
    started();
    await hold;
  });
  await ready;
  await assert.rejects(() => replacement.withLease('visitor', async () => {}), /Another action/);
  db.raw.exec("UPDATE leases SET expires_at=unixepoch('now')-1");
  await replacement.withLease('visitor', async () => {
    await assert.rejects(() => old.saveRun('visitor', saved.runs.timeout), /CHECK constraint/);
    await assert.rejects(() => old.resetAll('visitor'), /CHECK constraint/);
    assert.equal((await replacement.listRefunds('visitor')).length, 1);
    assert.equal((await replacement.getRun('visitor','timeout')).id, saved.runs.timeout.id);
  });
  unblock();
  await assert.rejects(active, /Saved progress changed/);
});

test('Pages rejects foreign origins and oversized bodies before changing workflow state', async t => {
  const { client } = setup(t);
  const c = client();
  let state = await c.state();
  const input = { caseId: 'timeout', action: 'start', runId: state.runs.timeout.id };
  assert.equal((await c.request('/api/command', input, { Origin: 'https://foreign.test' })).status, 403);
  assert.equal((await c.request('/api/command', { ...input, filler: 'x'.repeat(9000) })).status, 413);
  state = await c.state();
  assert.equal(state.runs.timeout.status, 'ready');
  assert.equal(state.refunds.length, 0);
});

test('a lease that expires during a multi-table snapshot cannot return a mixed successful response', async t => {
  const { db } = setup(t);
  const old = new D1Store(db), replacement = new D1Store(db);
  await old.withLease('visitor', async () => {
    const flow = new Workflow(old);
    let state = await flow.snapshot('visitor');
    state = await flow.command('visitor','timeout','start',state.runs.timeout.id);
    state = await flow.command('visitor','timeout','approve',state.runs.timeout.id);
    await flow.command('visitor','timeout','resume',state.runs.timeout.id);
  });
  const list = old.listRefunds.bind(old);
  old.listRefunds = async session => {
    db.raw.exec("UPDATE leases SET expires_at=unixepoch('now')-1");
    await replacement.withLease(session, () => replacement.resetAll(session));
    return list(session);
  };
  await assert.rejects(() => old.withLease('visitor', () => new Workflow(old).snapshot('visitor')), /Saved progress changed/);
  assert.equal((await replacement.getRun('visitor','timeout')).status, 'ready');
});
