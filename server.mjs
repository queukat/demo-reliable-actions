import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Workflow, Problem, newRun, CASES } from './service.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
export class SqliteStore {
  constructor(filename) {
    if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS runs (session TEXT NOT NULL, case_id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(session,case_id));
      CREATE TABLE IF NOT EXISTS incoming (session TEXT NOT NULL, message_id TEXT NOT NULL, run_id TEXT NOT NULL, PRIMARY KEY(session,message_id));
      CREATE TABLE IF NOT EXISTS refunds (session TEXT NOT NULL, run_id TEXT NOT NULL, payment_key TEXT NOT NULL, receipt_id TEXT NOT NULL, amount INTEGER NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(session,payment_key));
      CREATE TABLE IF NOT EXISTS outbox (session TEXT NOT NULL, run_id TEXT NOT NULL, message_key TEXT NOT NULL, receipt_id TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(session,message_key));`);
  }
  async getRun(session, caseId) { const row = this.db.prepare('SELECT data FROM runs WHERE session=? AND case_id=?').get(session, caseId); return row ? JSON.parse(row.data) : null; }
  async saveRun(session, run) { this.db.prepare('INSERT INTO runs VALUES (?,?,?) ON CONFLICT(session,case_id) DO UPDATE SET data=excluded.data').run(session, run.caseId, JSON.stringify(run)); }
  async getIncoming(session, messageId) { return this.db.prepare('SELECT run_id AS runId FROM incoming WHERE session=? AND message_id=?').get(session, messageId); }
  async acceptIncoming(session, run) {
    const previous = await this.getIncoming(session, run.messageId);
    if (previous && previous.runId !== run.id) throw new Problem('Message already belongs to another run.');
    this.db.prepare('INSERT OR IGNORE INTO incoming VALUES (?,?,?)').run(session, run.messageId, run.id);
  }
  async refund(session, run) {
    const existing = this.db.prepare('SELECT * FROM refunds WHERE session=? AND payment_key=?').get(session, run.paymentKey);
    if (existing) return { receipt: { id: existing.receipt_id, runId: existing.run_id, amount: existing.amount, key: existing.payment_key, at: existing.created_at }, reused: true };
    const receipt = { id: `RF-${randomUUID().slice(0,8).toUpperCase()}`, runId: run.id, amount: run.amount, key: run.paymentKey, at: new Date().toISOString() };
    this.db.prepare('INSERT INTO refunds VALUES (?,?,?,?,?,?)').run(session, run.id, run.paymentKey, receipt.id, receipt.amount, receipt.at);
    return { receipt, reused: false };
  }
  async enqueue(session, run, receipt) {
    const body = `Your refund of £${(receipt.amount / 100).toFixed(2)} for 1 × Desk lamp (${run.orderId}) is recorded. Reference ${receipt.id}.`;
    this.db.prepare('INSERT OR IGNORE INTO outbox VALUES (?,?,?,?,?,?)').run(session, run.id, run.notificationKey, receipt.id, body, new Date().toISOString());
  }
  async listRefunds(session) { return this.db.prepare('SELECT run_id AS runId,payment_key AS key,receipt_id AS id,amount,created_at AS at FROM refunds WHERE session=? ORDER BY created_at').all(session); }
  async listMessages(session) { return this.db.prepare('SELECT run_id AS runId,message_key AS key,receipt_id AS receiptId,body,created_at AS at FROM outbox WHERE session=? ORDER BY created_at').all(session); }
  async resetRun(session, previous, next) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM refunds WHERE session=? AND run_id=?').run(session, previous.id);
      this.db.prepare('DELETE FROM outbox WHERE session=? AND run_id=?').run(session, previous.id);
      this.db.prepare('DELETE FROM incoming WHERE session=? AND run_id=?').run(session, previous.id);
      await this.saveRun(session, next);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  async resetAll(session) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('DELETE FROM refunds WHERE session=?').run(session);
      this.db.prepare('DELETE FROM outbox WHERE session=?').run(session);
      this.db.prepare('DELETE FROM incoming WHERE session=?').run(session);
      for (const id of Object.keys(CASES)) await this.saveRun(session, newRun(id));
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  close() { this.db.close(); }
}

export function createApp(filename) {
  const store = new SqliteStore(filename);
  const workflow = new Workflow(store);
  // Serialize commands in this local, single-process demo. SQL uniqueness is an
  // additional guard at the effect boundary, not a substitute for command ordering.
  let queue = Promise.resolve();
  const ordered = fn => { const result = queue.then(fn); queue = result.catch(() => {}); return result; };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
    try {
      if (url.pathname.startsWith('/api/')) {
        if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new Problem('Origin not allowed.', 403);
        let session = /(?:^|;\s*)relay_session=([a-f0-9-]{36})(?:;|$)/.exec(req.headers.cookie || '')?.[1];
        if (!session) { session = randomUUID(); res.setHeader('Set-Cookie', `relay_session=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`); }
        if (req.method === 'GET' && url.pathname === '/api/state') return json(200, await ordered(() => workflow.snapshot(session)));
        if (req.method !== 'POST') throw new Problem('Method not allowed.', 405);
        if (!req.headers['content-type']?.startsWith('application/json')) throw new Problem('JSON required.', 415);
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 8192) throw new Problem('Request too large.', 413); }
        let input;
        try { input = JSON.parse(body); } catch { throw new Problem('Invalid JSON.', 400); }
        if (!input || typeof input !== 'object') throw new Problem('Invalid request.', 400);
        if (url.pathname === '/api/reset-all') {
          return json(200, await ordered(async () => {
            for (const id of Object.keys(CASES)) {
              const current = await store.getRun(session, id);
              if (!current || input.runIds?.[id] !== current.id) throw new Problem('An example was reset in another tab. Check the saved state before resetting both.');
            }
            await store.resetAll(session);
            return workflow.snapshot(session);
          }));
        }
        if (url.pathname === '/api/deliver') return json(200, await ordered(() => workflow.deliver(session, input.messageId, input.runId)));
        if (url.pathname !== '/api/command') throw new Problem('Unknown endpoint.', 404);
        return json(200, await ordered(() => workflow.command(session, input.caseId, input.action, input.runId)));
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new Problem('Method not allowed.', 405);
      const files = { '/': 'index.html', '/index.html': 'index.html', '/styles.css': 'styles.css', '/app.js': 'app.js', '/README.md': 'README.md', '/service.mjs': 'service.mjs', '/server.mjs': 'server.mjs', '/server.test.mjs': 'server.test.mjs' };
      const file = files[url.pathname];
      if (!file) { res.writeHead(404); return res.end('Not found'); }
      const mime = file.endsWith('.css') ? 'text/css' : /\.(js|mjs)$/.test(file) ? 'text/javascript' : file.endsWith('.md') ? 'text/plain' : 'text/html';
      res.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'" });
      res.end(req.method === 'HEAD' ? '' : fs.readFileSync(path.join(ROOT, file)));
    } catch (error) {
      if (!(error instanceof Problem)) console.error(error);
      json(error.status || 500, { error: error instanceof Problem ? error.message : 'Could not save the action. Reload to check its result before retrying.' });
    }
  });
  return { server, store, workflow };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const filename = process.env.RELAY_DB || path.join(ROOT, '..', '.ukjobs', 'demo-reliable-actions.sqlite');
  const { server } = createApp(filename);
  const port = Number(process.env.PORT || 8789);
  server.listen(port, '127.0.0.1', () => console.log(`Relay demo: http://127.0.0.1:${port} · SQLite: ${filename}`));
}
