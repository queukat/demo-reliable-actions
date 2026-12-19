# Relay — AI proposes. You approve.

A guided customer-return demo. AI proposes structured fields and an action. Code validates the order, quantity and return policy. A person approves the refund.

## Try it

- **Lost confirmation.** Run the sample AI step and approve the £48 refund. The mock gateway records it, then its reply is deliberately lost. Resume to recover the existing refund without creating another.
- **Wrong AI draft.** Compare the proposed two lamps with “only one” in the email. Correct the quantity, review the recalculated £48, and approve. The original proposal stays visible beside your correction.
- **Repeated email.** Deliver the same message again. Its ID resolves to the existing workflow. Refund and receipt counts stay at one.

Each example has its own history and reset. Refreshing preserves progress. The records are synthetic, so resetting an example also clears its mock refund and receipt.

## What runs

The public version uses Cloudflare Pages and a D1 database. A secure HttpOnly cookie isolates each visitor. Per-visitor leases coordinate requests; transactional ownership checks fence expired writers. Payment and notification keys are unique.

The gateway effect commits separately from the workflow checkpoint. Recovery reconciles that same payment key. Receipts go to a durable demo outbox, never a real email provider.

AI extraction uses a fixed sample output, including one deliberately incorrect quantity. The source quantity is annotated in the sample. There is no live LLM, NLP verification or payments integration. Validation, recalculation, persistence and recovery execute in code.

## Run locally

Node 22.15+:

```sh
node --experimental-sqlite server.mjs
node --experimental-sqlite --test server.test.mjs pages.test.mjs
```

The local server uses SQLite. The hosted API uses the same workflow with the D1 adapter. Neither version claims universal exactly-once delivery for arbitrary external services; a real payment provider needs its own idempotency and reconciliation contract.
