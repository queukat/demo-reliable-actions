const randomUUID = () => globalThis.crypto.randomUUID();

export const CASES = {
  timeout: { title: 'Lost confirmation', subject: 'Return one desk lamp', order: 'ORD-1042', fault: true, draftQuantity: 1 },
  correction: { title: 'Wrong AI draft', subject: 'Only one lamp, not two', order: 'ORD-1086', fault: false, draftQuantity: 2 },
};
export const PRICE = 4800;
const POLICY = { id: 'POL-30', windowDays: 30, asOf: '2026-12-12' };
const ORDERS = Object.fromEntries(Object.values(CASES).map(item => [item.order, {
  id: item.order, item: 'Desk lamp', quantity: 2, unitPrice: PRICE, deliveredAt: '2026-12-06',
}]));
export class Problem extends Error {
  constructor(message, status = 409) { super(message); this.status = status; }
}
export const money = cents => `£${(cents / 100).toFixed(2)}`;
const event = (run, type, text, source) => run.events.push({ id: randomUUID(), type, text, source, at: new Date().toISOString() });

export function newRun(caseId) {
  const config = CASES[caseId];
  if (!config) throw new Problem('Unknown example.', 404);
  const id = randomUUID();
  return {
    id, caseId, status: 'ready', version: 0, quantity: config.draftQuantity,
    approved: false, amount: null, receipt: null, faultTriggered: false,
    deliveries: 1, lookupCount: 0, policyChecks: 0, gatewayCalls: 0,
    orderCheckpoint: null, policyResult: null,
    messageId: `EMAIL-${config.order.slice(4)}`, orderId: config.order,
    paymentKey: `refund:${id}`, notificationKey: `receipt:${id}`, events: [],
    steps: { extract: 'pending', order: 'pending', policy: 'pending', review: 'pending', refund: 'pending', notify: 'pending' },
  };
}

function checkPolicy(run) {
  const order = run.orderCheckpoint;
  const ageDays = (Date.parse(POLICY.asOf) - Date.parse(order.deliveredAt)) / 86400000;
  return {
    source: POLICY.id, asOf: POLICY.asOf, ageDays,
    eligible: Number.isInteger(run.quantity) && run.quantity > 0 && run.quantity <= order.quantity
      && ageDays >= 0 && ageDays <= POLICY.windowDays,
    // This sample's annotated source says one. A live extraction pipeline would
    // attach the source span and validate its structured output before approval.
    sourceMatches: run.quantity === 1,
  };
}

export class Workflow {
  constructor(store) { this.store = store; }

  async snapshot(session) {
    for (const caseId of Object.keys(CASES)) {
      if (!await this.store.getRun(session, caseId)) await this.store.saveRun(session, newRun(caseId));
    }
    const runs = {};
    for (const caseId of Object.keys(CASES)) runs[caseId] = await this.store.getRun(session, caseId);
    return { runs, refunds: await this.store.listRefunds(session), messages: await this.store.listMessages(session), storage: this.store.description || 'SQLite · saved on this server' };
  }

  async deliver(session, messageId, expectedRunId) {
    const caseId = Object.keys(CASES).find(id => `EMAIL-${CASES[id].order.slice(4)}` === messageId);
    if (!caseId) throw new Problem('Unknown sample email.', 404);
    const run = await this.store.getRun(session, caseId);
    if (!run || run.id !== expectedRunId) throw new Problem('This example was reset. Check the saved state before replaying.');
    const incoming = await this.store.getIncoming(session, messageId);
    if (run.status === 'ready') return this.command(session, caseId, 'start', run.id);
    if (!incoming) await this.store.acceptIncoming(session, run);
    if (incoming && incoming.runId !== run.id) throw new Problem('This email belongs to a different run.');
    run.deliveries++;
    event(run, 'duplicate', run.status === 'completed'
      ? `Delivery ${run.deliveries} matched the existing message ID. Completed request reused; refund and outbox unchanged.`
      : `Delivery ${run.deliveries} matched the existing message ID. Attached to the in-progress request; no second workflow started.`, run.messageId);
    run.version++;
    await this.store.saveRun(session, run);
    return this.snapshot(session);
  }

  async command(session, caseId, action, expectedRunId) {
    if (!CASES[caseId]) throw new Problem('Unknown example.', 404);
    const run = await this.store.getRun(session, caseId);
    if (!run) throw new Problem('Reload the demo before continuing.');
    if (run.id !== expectedRunId) throw new Problem('This example was reset in another tab. Reload to use the current run.');
    if (action === 'reset') {
      await this.store.resetRun(session, run, newRun(caseId));
      return this.snapshot(session);
    }
    if (action === 'start') {
      if (run.status !== 'ready') return this.snapshot(session);
      await this.store.acceptIncoming(session, run);
      run.lookupCount++;
      run.policyChecks++;
      run.orderCheckpoint = structuredClone(ORDERS[run.orderId]);
      run.amount = run.quantity * run.orderCheckpoint.unitPrice;
      run.policyResult = checkPolicy(run);
      run.status = !run.policyResult.sourceMatches || !run.policyResult.eligible ? 'needs_correction' : 'review';
      run.steps = { ...run.steps, extract: 'done', order: 'done', policy: run.status === 'needs_correction' ? 'blocked' : 'done', review: 'current' };
      event(run, 'source', `Received ${run.messageId}. Customer asks to return one lamp.`, run.messageId);
      event(run, 'read', `Looked up ${run.orderId}: 2 × Desk lamp at ${money(PRICE)} each. Result saved.`, `${run.orderId} · Orders API`);
      event(run, 'draft', `Fixture AI draft proposes ${run.quantity} item${run.quantity === 1 ? '' : 's'} (${money(run.amount)}).`, `${run.messageId} · fixture output`);
      event(run, run.status === 'needs_correction' ? 'blocked' : 'check', run.status === 'needs_correction' ? 'Draft says two; customer says one. Approval blocked until corrected.' : 'One item is eligible under the 30-day return policy. Waiting for a person.', 'POL-30 · email evidence');
    } else if (action === 'correct') {
      if (run.status !== 'needs_correction') throw new Problem('This draft does not need a quantity correction.');
      const previous = run.amount;
      run.quantity = 1;
      run.amount = PRICE;
      run.policyChecks++;
      run.policyResult = checkPolicy(run);
      run.status = 'review';
      run.steps.policy = 'done';
      event(run, 'human', `Reviewer corrected quantity from 2 to 1. Refund recalculated from ${money(previous)} to ${money(run.amount)}.`, `${run.messageId} · reviewer correction`);
      event(run, 'check', 'Rechecked eligibility for the corrected quantity. Saved order lookup reused.', 'POL-30 · order checkpoint');
    } else if (action === 'approve' || action === 'resume') {
      if (run.status === 'completed') return this.snapshot(session);
      if (action === 'approve' && run.status !== 'review') throw new Problem('Review and correct the draft before approving.');
      if (action === 'resume' && run.status !== 'uncertain') throw new Problem('There is no interrupted refund to resume.');
      if (action === 'approve') {
        run.approved = true;
        run.steps.review = 'done';
        event(run, 'human', `Reviewer approved ${money(run.amount)} for 1 × Desk lamp.`, `${run.messageId} · human approval`);
        // Approval is durable before the gateway is called. A process restart can resume it.
        run.status = 'uncertain';
        run.steps.refund = 'uncertain';
        run.version++;
        await this.store.saveRun(session, run);
      }
      if (!run.approved || run.amount !== PRICE || run.quantity !== 1 || !run.policyResult?.eligible || !run.policyResult?.sourceMatches) throw new Problem('A valid human approval is required.');
      run.gatewayCalls++;
      // The mock gateway commits independently from the workflow checkpoint.
      // UNIQUE(session, payment_key) protects the effect even if the response is lost.
      const { receipt, reused } = await this.store.refund(session, run);
      if (CASES[caseId].fault && !run.faultTriggered && !reused) {
        run.faultTriggered = true;
        run.status = 'uncertain';
        event(run, 'timeout', 'Gateway response lost. Refund outcome is unknown to the workflow. Approval and earlier steps are saved.', 'Gateway timeout · injected after commit');
      } else {
        run.receipt = receipt;
        run.steps.refund = 'done';
        event(run, reused ? 'recovered' : 'paid', reused ? `Same payment key returned ${receipt.id}. Existing refund reused; no new refund created.` : `Recorded ${money(receipt.amount)} refund ${receipt.id}.`, `${receipt.id} · ${run.paymentKey}`);
        // A durable outbox stands in for an email provider. No real email is sent.
        await this.store.enqueue(session, run, receipt);
        run.steps.notify = 'done';
        run.status = 'completed';
        event(run, 'complete', 'Refund receipt added to the demo outbox once. Request completed.', `${run.notificationKey} · demo outbox`);
      }
    } else throw new Problem('Unknown action.', 400);
    run.version++;
    await this.store.saveRun(session, run);
    return this.snapshot(session);
  }
}
