# Relay — Reliable AI Workflows & Idempotent Recovery

[![Live Demo](https://img.shields.io/badge/Live%20Demo-yar--relay.pages.dev-F38020?style=flat-square&logo=cloudflarepages&logoColor=white)](https://yar-relay.pages.dev/)
[![Backend](https://img.shields.io/badge/Cloudflare-Pages%20%2B%20D1-F38020?style=flat-square&logo=cloudflare&logoColor=white)](pages-worker.mjs)
[![Node.js](https://img.shields.io/badge/Node.js-22.15%2B%20SQLite-339933?style=flat-square&logo=node.js&logoColor=white)](server.mjs)
[![Tests](https://img.shields.io/badge/Tests-13%20passing-2EA043?style=flat-square&logo=node.js&logoColor=white)](server.test.mjs)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-0969DA?style=flat-square)](#run-locally)

A production-pattern prototype for reliable, human-approved AI actions. **AI proposes** structured fields, **deterministic code validates** order totals and return policies, and **execution is protected** by idempotency keys, per-visitor leases, fencing checks, and a transactional outbox.

**[Try the Live Demo](https://yar-relay.pages.dev/)**

## Architecture & Key Features

```
AI Proposal (Sample) ──▶ Code Policy & Total Check ──▶ Human Approval ──▶ Idempotent Gateway + Outbox
                                  │                                              │
                         Blocks wrong quantity                        Separate commit + D1/SQLite
                         until human corrects                         lease & fencing protection
```

- **Strict AI / Code / Human Boundary:** Fixed sample AI extraction proposes intent, order ID, and quantity alongside verbatim source phrases. Deterministic code verifies the order, unit price, and 30-day return window; humans must explicitly approve before side effects run.
- **Crash & Lost-Confirmation Recovery:** Simulates a payment gateway commit whose response is lost before the workflow checkpoint saves. Resuming reconciles using the same idempotency key without double-refunding or re-reading stale order state.
- **Dual Runtime (Cloudflare D1 + Local Node SQLite):** The shared workflow core (`service.mjs`) runs identically on Cloudflare Pages Workers + D1 (`pages-worker.mjs`, `d1-store.mjs`) and on a local Node.js 22.15+ HTTP server with built-in SQLite WAL (`server.mjs`).
- **Concurrency, Isolation & Fencing:**
  - Secure `HttpOnly` cookie isolates each visitor session.
  - Per-visitor leases coordinate concurrent requests; transactional ownership checks fence expired writers.
  - Unique payment and notification keys in SQLite/D1 prevent duplicate refunds and outbox receipts.
  - Cross-origin mutations and oversized payloads are rejected before state changes.

## Walkthrough

1. **Lost confirmation:** Run the sample AI step and approve the £48.00 refund. The mock gateway commits the refund, then deliberately drops its reply. Refresh or resume via **Check refund and resume** — the same idempotency key recovers the existing refund and writes one outbox receipt.
2. **Wrong AI draft:** The sample AI proposes 2 lamps (£96.00) next to *"only one"* in the customer email. Server-side validation blocks approval. Click **Use 1 lamp** to recalculate £48.00, re-run policy checks, preserve the original AI draft beside your correction, and approve.
3. **Repeated email:** Deliver the same incoming message ID again. The workflow resolves to the existing run; refund and receipt counts stay at one.

## Run Locally

Requires **Node.js 22.15+** (uses built-in `node:sqlite`, zero `npm` dependencies).

```sh
node --experimental-sqlite server.mjs
```

Open `http://127.0.0.1:8789` in your browser. Override the database path or port with `RELAY_DB` and `PORT` environment variables.

## Verification

```sh
node --experimental-sqlite --test server.test.mjs pages.test.mjs
```

13 tests verify crash recovery after gateway commit before checkpointing, concurrent retries, duplicate incoming message IDs, server-side rejection of invalid AI quantities, visitor session isolation, CSRF/origin checks, stale reset rejection, and expired D1 lease fencing.

## Project Structure

- [`service.mjs`](service.mjs) — Shared deterministic workflow, policy validation, and recovery engine
- [`pages-worker.mjs`](pages-worker.mjs) — Cloudflare Pages Worker API + CSRF/origin/body guards
- [`d1-store.mjs`](d1-store.mjs) — Cloudflare D1 storage adapter with leases and fencing checks
- [`server.mjs`](server.mjs) — Local Node.js HTTP server + SQLite WAL adapter
- [`schema.sql`](schema.sql) — Relational schema for runs, gateway ledger, outbox, incoming IDs, and leases
- [`build-pages.mjs`](build-pages.mjs) — Allowlisted static/worker bundle builder for Cloudflare Pages
- [`server.test.mjs`](server.test.mjs) & [`pages.test.mjs`](pages.test.mjs) — Node.js test suites
- [`smoke-pages.mjs`](smoke-pages.mjs) — End-to-end smoke test against live Pages deployment
- [`wrangler.toml`](wrangler.toml) — Cloudflare Pages + D1 configuration
