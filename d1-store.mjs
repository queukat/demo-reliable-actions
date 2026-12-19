import { Problem, CASES, newRun } from './service.mjs';

export class D1Store {
  constructor(db) {
    this.db = db;
    this.description = 'Cloudflare D1 · separate state for each visitor';
  }
  async withLease(session, operation) {
    const token = crypto.randomUUID();
    const acquired = await this.db.prepare(`INSERT INTO leases(session,token,expires_at)
      VALUES (?,?,unixepoch('now')+60)
      ON CONFLICT(session) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
      WHERE leases.expires_at<=unixepoch('now') RETURNING token`).bind(session, token).first();
    if (!acquired) throw new Problem('Another action is saving. Check the saved state in a moment.');
    this.owner = { session, token };
    try {
      const result = await operation();
      // snapshot() reads several tables. If ownership expired during those
      // reads, another request may have reset them; never return that mixture.
      const stillOwner = await this.db.prepare("SELECT token FROM leases WHERE session=? AND token=? AND expires_at>unixepoch('now')").bind(session, token).first();
      if (!stillOwner) throw new Problem('Saved progress changed while this request was running. Check the saved state again.');
      return result;
    }
    finally {
      // Never release a replacement lease acquired after this request expired.
      await this.db.prepare('DELETE FROM leases WHERE session=? AND token=?').bind(session, token).run();
      this.owner = null;
    }
  }
  guard(session) {
    if (!this.owner || this.owner.session !== session) throw new Problem('This action no longer owns the request. Reload to check saved progress.');
    return this.db.prepare(`INSERT INTO fence_checks(id,ok)
      VALUES (1,CASE WHEN EXISTS(SELECT 1 FROM leases WHERE session=? AND token=? AND expires_at>unixepoch('now')) THEN 1 ELSE 0 END)
      ON CONFLICT(id) DO UPDATE SET ok=excluded.ok`).bind(session, this.owner.token);
  }
  async write(session, statements) {
    // D1 executes a batch as one SQLite transaction. Ownership is checked at
    // the transaction boundary; no lease replacement can interleave its writes.
    return this.db.batch([this.guard(session), ...statements]);
  }
  async getRun(session, caseId) {
    const row = await this.db.prepare('SELECT data FROM runs WHERE session=? AND case_id=?').bind(session, caseId).first();
    return row ? JSON.parse(row.data) : null;
  }
  runStatement(session, run) {
    return this.db.prepare('INSERT INTO runs VALUES (?,?,?) ON CONFLICT(session,case_id) DO UPDATE SET data=excluded.data').bind(session, run.caseId, JSON.stringify(run));
  }
  async saveRun(session, run) { await this.write(session, [this.runStatement(session, run)]); }
  async getIncoming(session, messageId) {
    return this.db.prepare('SELECT run_id AS runId FROM incoming WHERE session=? AND message_id=?').bind(session, messageId).first();
  }
  async acceptIncoming(session, run) {
    const previous = await this.getIncoming(session, run.messageId);
    if (previous && previous.runId !== run.id) throw new Problem('Message already belongs to another run.');
    await this.write(session, [this.db.prepare('INSERT OR IGNORE INTO incoming VALUES (?,?,?)').bind(session, run.messageId, run.id)]);
  }
  async refund(session, run) {
    const previous = await this.db.prepare('SELECT * FROM refunds WHERE session=? AND payment_key=?').bind(session, run.paymentKey).first();
    if (previous) return { receipt: { id: previous.receipt_id, runId: previous.run_id, amount: previous.amount, key: previous.payment_key, at: previous.created_at }, reused: true };
    const receipt = { id: `RF-${crypto.randomUUID().slice(0,8).toUpperCase()}`, runId: run.id, amount: run.amount, key: run.paymentKey, at: new Date().toISOString() };
    // Committed separately from saveRun, retaining the local failure boundary.
    await this.write(session, [this.db.prepare('INSERT INTO refunds VALUES (?,?,?,?,?,?)').bind(session, run.id, run.paymentKey, receipt.id, receipt.amount, receipt.at)]);
    return { receipt, reused: false };
  }
  async enqueue(session, run, receipt) {
    const body = `Your refund of £${(receipt.amount / 100).toFixed(2)} for 1 × Desk lamp (${run.orderId}) is recorded. Reference ${receipt.id}.`;
    await this.write(session, [this.db.prepare('INSERT OR IGNORE INTO outbox VALUES (?,?,?,?,?,?)').bind(session, run.id, run.notificationKey, receipt.id, body, new Date().toISOString())]);
  }
  async listRefunds(session) {
    return (await this.db.prepare('SELECT run_id AS runId,payment_key AS key,receipt_id AS id,amount,created_at AS at FROM refunds WHERE session=? ORDER BY created_at').bind(session).all()).results;
  }
  async listMessages(session) {
    return (await this.db.prepare('SELECT run_id AS runId,message_key AS key,receipt_id AS receiptId,body,created_at AS at FROM outbox WHERE session=? ORDER BY created_at').bind(session).all()).results;
  }
  async resetRun(session, previous, next) {
    await this.write(session, [
      this.db.prepare('DELETE FROM refunds WHERE session=? AND run_id=?').bind(session, previous.id),
      this.db.prepare('DELETE FROM outbox WHERE session=? AND run_id=?').bind(session, previous.id),
      this.db.prepare('DELETE FROM incoming WHERE session=? AND run_id=?').bind(session, previous.id),
      this.runStatement(session, next),
    ]);
  }
  async resetAll(session) {
    await this.write(session, [
      this.db.prepare('DELETE FROM refunds WHERE session=?').bind(session),
      this.db.prepare('DELETE FROM outbox WHERE session=?').bind(session),
      this.db.prepare('DELETE FROM incoming WHERE session=?').bind(session),
      ...Object.keys(CASES).map(id => this.runStatement(session, newRun(id))),
    ]);
  }
}
