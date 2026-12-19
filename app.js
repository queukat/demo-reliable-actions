(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = cents => `£${(cents / 100).toFixed(2)}`;
  const statusNames = { ready: 'Not started', needs_correction: 'Correct draft', review: 'Review', uncertain: 'Check outcome', completed: 'Completed' };
  const stepNames = [
    ['extract', 'ai', 'AI · extract'], ['order', 'box', 'Tool · order'], ['policy', 'shield', 'Code · policy'],
    ['review', 'person', 'You · approve'], ['refund', 'card', 'Tool · refund'], ['notify', 'mail', 'Tool · receipt'],
  ];
  const eventIcons = { source: 'mail', read: 'box', draft: 'edit', blocked: 'alert', check: 'shield', human: 'person', timeout: 'clock', recovered: 'retry', paid: 'card', complete: 'check', duplicate: 'retry' };
  let data;
  let selected = 'timeout';
  let busy = true;
  let uncertainRequest = false;
  let errorText = '';
  let loadedAt = '';

  async function request(endpoint, body) {
    const response = await fetch(endpoint, {
      method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Could not read saved state.');
    return payload;
  }

  function guide(run) {
    if (uncertainRequest) return { title: 'Check the saved result', copy: 'The connection was interrupted. Read the saved state before attempting another action.', button: 'Check saved state', action: 'reload', warning: true };
    if (run.status === 'ready') return { title: selected === 'timeout' ? 'Let AI read the request' : 'Can you catch the AI mistake?', copy: 'See what AI extracts from the email. Code then looks up the order and checks the proposed return.', button: 'Run sample AI step', action: 'start' };
    if (run.status === 'needs_correction') return { title: 'AI picked two. The email says one.', copy: 'AI confused the purchased quantity with the return quantity. Code flags the mismatch. Correct it before approval.', button: 'Use 1 lamp · recalculate to £48.00', action: 'correct', warning: true };
    if (run.status === 'review') return { title: selected === 'correction' ? 'Your correction is now verified.' : 'AI proposes a one-lamp return.', copy: selected === 'correction' ? 'Your quantity correction changed the refund to £48.00. Code rechecked the policy and reused the order lookup.' : 'Code verified the order, price and return policy. It calculated £48.00. You decide whether to record the refund.', button: 'Approve £48.00 refund', action: 'approve' };
    if (run.status === 'uncertain') {
      const refundExists = data.refunds.some(item => item.runId === run.id);
      const receiptExists = data.messages.some(item => item.runId === run.id);
      return {
        title: run.faultTriggered ? 'The confirmation got lost' : 'Finish the saved request',
        copy: refundExists
          ? receiptExists ? 'The refund and receipt are already recorded. Reconcile saved progress to finish this request.' : 'The gateway has recorded £48.00. Check the existing refund, then continue from the saved step.'
          : 'Your approval is saved. No refund is recorded yet. Check the gateway and continue safely.',
        button: 'Check refund and resume', action: 'resume', warning: true,
      };
    }
    if (run.deliveries > 1) return { title: 'Same email. Still one refund.', copy: `This request has arrived ${run.deliveries} times. The recorded refund and receipt are reused. Try the other example when you're ready.`, button: selected === 'timeout' ? 'Try the wrong AI draft' : 'Try the lost confirmation', action: 'other' };
    return { title: run.caseId === 'timeout' ? 'Recovered. Only one refund.' : 'Corrected, approved and recorded.', copy: 'A £48.00 refund is recorded and one receipt is queued. Now try delivering the very same email again.', button: 'Deliver the same email again', action: 'duplicate' };
  }

  function render() {
    $('error').hidden = !errorText;
    $('error').textContent = errorText;
    $('reset-case').disabled = busy || !data || uncertainRequest;
    $('reset-all').disabled = busy || !data || uncertainRequest;
    $('duplicate').disabled = busy || uncertainRequest;
    $('next-action').disabled = busy;
    document.querySelectorAll('[data-case]').forEach(button => { button.disabled = busy; });
    if (!data) {
      if (!busy) {
        $('guide-title').textContent = 'Connect to the local demo';
        $('guide-copy').textContent = 'Start the demo server, then check the saved state. This prototype needs its SQLite backend.';
        $('next-action').innerHTML = `<span>Check connection</span>${icon('retry')}`;
      }
      return;
    }
    const run = data.runs[selected];
    const refunds = data.refunds.filter(item => item.runId === run.id);
    const messages = data.messages.filter(item => item.runId === run.id);
    for (const button of document.querySelectorAll('[data-case]')) {
      const active = button.dataset.case === selected;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active);
      const state = data.runs[button.dataset.case].status;
      const badge = $(`status-${button.dataset.case}`);
      badge.textContent = statusNames[state];
      badge.className = `case-state ${state === 'completed' ? 'done' : ['uncertain', 'needs_correction'].includes(state) ? 'paused' : ''}`;
    }
    $('request-title').textContent = selected === 'timeout' ? 'Return one desk lamp' : 'Only one lamp, not two';
    $('message-meta').textContent = `${run.messageId} · ${run.orderId}`;
    $('email-text').innerHTML = selected === 'timeout'
      ? `Hi, I'd like to return <strong>one lamp</strong> from order ${escape(run.orderId)}. I bought two and I'm keeping the other. Could you refund one?`
      : `Hi, about order ${escape(run.orderId)}: I bought two desk lamps, but I'm returning <strong>only one</strong>. Please refund one lamp. I'm keeping the second one.`;
    const aiHasRun = run.steps.extract === 'done';
    const originalQuantity = run.caseId === 'correction' ? 2 : 1;
    const mismatch = run.status === 'needs_correction';
    const corrected = aiHasRun && originalQuantity !== run.quantity;
    $('ai-card').className = `ai-card${mismatch ? ' mismatch' : ''}`;
    $('ai-output').innerHTML = aiHasRun
      ? `<p class="ai-intent">Proposed action <strong>Prepare a refund for review</strong></p><div class="ai-fields"><div><span>Order extracted</span><strong>${escape(run.orderId)}</strong><small>From “${escape(run.orderId)}”</small></div><div><span>Return quantity extracted</span><strong>${originalQuantity} ${originalQuantity === 1 ? 'lamp' : 'lamps'}${mismatch ? ' <em>Mismatch</em>' : ''}</strong><small>Email says “${run.caseId === 'correction' ? 'only one' : 'one lamp'}”</small></div></div>${corrected ? '<p class="ai-correction">' + icon('person') + '<strong>Your correction: 1 lamp.</strong> Original AI proposal kept above.</p>' : ''}<p class="ai-boundary">${icon('shield')} ${mismatch ? 'Code blocked approval. The proposed quantity disagrees with the sample email.' : corrected ? 'Code uses your corrected quantity to calculate and check the refund.' : 'AI proposes fields and a next step. Code calculates the amount; you authorize the refund.'}</p>`
      : '<p class="ai-placeholder">Run the sample AI step to see the order, return quantity and proposed action.</p>';
    const next = guide(run);
    $('guide').className = `guide${next.warning ? ' warning' : ''}`;
    $('guide-kicker').textContent = run.status === 'completed' ? 'Try one more thing' : 'Your next step';
    $('guide-title').textContent = next.title;
    $('guide-copy').textContent = next.copy;
    $('next-action').innerHTML = `<span>${busy ? 'Saving the result…' : escape(next.button)}</span>${icon(busy ? 'clock' : next.action === 'resume' || next.action === 'duplicate' ? 'retry' : 'arrow')}`;
    $('run-status').textContent = run.status === 'ready' ? 'Ready' : run.status === 'uncertain' ? 'Needs confirmation' : statusNames[run.status];
    $('run-status').className = `status ${run.status === 'completed' ? 'good' : ['uncertain', 'needs_correction'].includes(run.status) ? 'warning' : ''}`;
    $('amount-label').textContent = run.status === 'completed' ? 'Refund recorded' : run.status === 'uncertain' ? 'Approved refund · confirmation pending' : 'Amount calculated by code';
    $('amount').innerHTML = `${run.amount === null ? '—' : money(run.amount)}<small>${run.amount === null ? 'Waiting for the check' : `${run.quantity} ${run.quantity === 1 ? 'lamp' : 'lamps'} × £48.00 each`}</small>`;
    $('decision-icon').innerHTML = icon(run.status === 'completed' ? 'check' : ['uncertain', 'needs_correction'].includes(run.status) ? 'alert' : 'card');
    const note = run.status === 'needs_correction' ? 'Mismatch: the email says one lamp; the AI draft says two. Approval is blocked.'
      : run.status === 'uncertain' ? 'Earlier steps and approval are saved. The refund step needs reconciliation.'
      : run.status === 'completed' ? run.deliveries > 1 ? 'Duplicate delivery detected. The completed request was reused.' : 'One refund and one receipt, linked to the original request.'
      : run.status === 'review' && selected === 'correction' ? 'Quantity corrected: 2 to 1. Amount updated: £96.00 to £48.00.'
      : run.status === 'ready' ? 'The amount appears after AI extraction and code checks.' : 'Order and return policy checked against the sample data.';
    $('decision-note').textContent = note;
    $('decision-note').className = `decision-note ${['uncertain', 'needs_correction'].includes(run.status) ? 'warn' : ''}`;
    $('steps').innerHTML = stepNames.map(([key, glyph, title]) => {
      const state = run.steps[key];
      let label = { pending: 'Waiting', done: 'Saved', current: 'Your decision', blocked: 'Quantity mismatch', uncertain: 'Check outcome' }[state];
      if (state === 'done' && key === 'extract') label = 'Sample output saved';
      if (state === 'done' && key === 'order') label = run.policyChecks > 1 || run.gatewayCalls > 1 ? 'Saved · reused' : 'Saved';
      if (state === 'done' && key === 'notify') label = 'In demo outbox';
      if (state === 'pending' && key === 'notify' && messages.length) label = 'Queued · checkpoint pending';
      if (state === 'done' && key === 'refund') label = run.faultTriggered ? 'Existing refund found' : 'Recorded';
      return `<li class="${state}"><span class="step-icon">${icon(state === 'done' ? 'check' : state === 'uncertain' || state === 'blocked' ? 'alert' : glyph)}</span><span><strong>${title}</strong><small>${label}</small></span></li>`;
    }).join('');
    const outcome = run.status === 'completed'
      ? { title: 'Your £48.00 refund is recorded', text: 'One receipt is ready in the demo outbox. Repeated deliveries will reuse this result.' }
      : run.status === 'uncertain'
      ? messages.length
        ? { title: 'Receipt queued; completion pending', text: 'The refund and receipt exist. Reconcile the workflow checkpoint to finish this request.' }
        : refunds.length
          ? { title: 'Hold the receipt until confirmed', text: 'A refund exists. The workflow still needs confirmation before queuing a receipt.' }
          : { title: 'Approval saved; refund not recorded', text: 'Check the gateway before continuing. Nothing is queued for the customer yet.' }
      : { title: run.status === 'ready' ? 'Waiting for the check' : 'Waiting for your approval', text: 'No refund recorded. No receipt queued.' };
    $('outcome').className = `outcome ${run.status}`;
    $('outcome').innerHTML = `<span class="small-label">Customer outcome</span><h3>${escape(outcome.title)}</h3><p>${escape(outcome.text)}</p>`;
    $('save-note').innerHTML = `${icon('save')}<span>${escape(loadedAt ? `Saved state checked at ${loadedAt}. Refreshing keeps your progress.` : 'Changes are saved on this server.')}</span>`;
    $('refund-count').textContent = refunds.length;
    $('message-count').textContent = messages.length;
    $('delivery-count').textContent = run.deliveries;
    $('record-scope').textContent = `${run.orderId} · current example`;
    $('ledger-content').innerHTML = refunds.length
      ? refunds.map(receipt => `<div class="ledger-row"><span><strong>${money(receipt.amount)}</strong><small>${escape(receipt.id)} · ${escape(run.orderId)}</small></span><span class="status good">Recorded</span></div><p class="record-note">${run.status === 'uncertain' ? 'The gateway record exists. Recovery will check and reuse it.' : 'One payment key, one recorded refund. Recovery reuses this record.'}</p>`).join('')
      : `<p class="empty-record">${run.approved ? 'Approval is saved. No refund is recorded yet.' : 'No refund yet. Approval is required first.'}</p>`;
    $('outbox-content').innerHTML = messages.length
      ? messages.map(message => `<p class="outbox-message">${escape(message.body)}</p><p class="record-note">Queued once · linked to ${escape(message.receiptId)} · not sent</p>`).join('')
      : `<p class="empty-record">${run.status === 'uncertain' ? 'Nothing queued. The workflow must reconcile the gateway first.' : 'Nothing queued. A receipt follows a confirmed refund.'}</p>`;
    $('replay').hidden = run.status !== 'completed';
    $('event-count').textContent = `${run.events.length} events`;
    $('history').innerHTML = run.events.length ? run.events.map(item => `<li><span class="history-icon">${icon(eventIcons[item.type] || 'check')}</span><div><p>${escape(item.text)}</p><small>${escape(item.source)}</small></div><time datetime="${escape(item.at)}">${escape(new Date(item.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }))}</time></li>`).join('') : '<li><span></span><p>No actions yet. Start with the customer request.</p></li>';
    $('engineering-facts').innerHTML = [
      ['Order lookups', run.lookupCount], ['Policy checks', run.policyChecks], ['Gateway calls', run.gatewayCalls],
      ['Refund records', refunds.length], ['Outbox records', messages.length], ['Workflow revision', run.version],
    ].map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join('');
  }

  async function load() {
    busy = true;
    render();
    try {
      data = await request('/api/state');
      uncertainRequest = false;
      errorText = '';
      loadedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch (error) { errorText = error.message; uncertainRequest = true; }
    busy = false;
    render();
  }

  async function act(action) {
    if (busy) return;
    if (action === 'reload' || !data) return load();
    if (action === 'other') {
      selected = selected === 'timeout' ? 'correction' : 'timeout';
      render();
      $('announcement').textContent = `Switched example. ${guide(data.runs[selected]).title}`;
      return;
    }
    busy = true;
    errorText = '';
    render();
    try {
      const endpoint = action === 'reset-all' ? '/api/reset-all' : action === 'duplicate' ? '/api/deliver' : '/api/command';
      const body = action === 'reset-all'
        ? { runIds: Object.fromEntries(Object.entries(data.runs).map(([id, run]) => [id, run.id])) }
        : action === 'duplicate'
          ? { messageId: data.runs[selected].messageId, runId: data.runs[selected].id }
          : { caseId: selected, action, runId: data.runs[selected].id };
      data = await request(endpoint, body);
      uncertainRequest = false;
      loadedAt = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      $('announcement').textContent = guide(data.runs[selected]).title;
    } catch (error) { errorText = `${error.message} Check the saved state before continuing.`; uncertainRequest = true; }
    busy = false;
    render();
  }

  $('next-action').addEventListener('click', () => act(data ? guide(data.runs[selected]).action : 'reload'));
  $('reset-case').addEventListener('click', () => act('reset'));
  $('reset-all').addEventListener('click', () => act('reset-all'));
  $('duplicate').addEventListener('click', () => act('duplicate'));
  document.querySelectorAll('[data-case]').forEach(button => button.addEventListener('click', () => { selected = button.dataset.case; errorText = ''; render(); }));
  load();
})();
