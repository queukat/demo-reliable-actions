# Relay — Reliable AI Workflows & Idempotent Recovery

[![Live Demo](https://img.shields.io/badge/Live%20Demo-yar--relay.pages.dev-F38020?style=flat-square&logo=cloudflarepages&logoColor=white)](https://yar-relay.pages.dev/)
[![Backend](https://img.shields.io/badge/Cloudflare-Pages%20%2B%20D1-F38020?style=flat-square&logo=cloudflare&logoColor=white)](pages-worker.mjs)
[![Node.js](https://img.shields.io/badge/Node.js-22.15%2B%20SQLite-339933?style=flat-square&logo=node.js&logoColor=white)](server.mjs)
[![Tests](https://img.shields.io/badge/Tests-13%20passing-2EA043?style=flat-square&logo=node.js&logoColor=white)](server.test.mjs)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-0969DA?style=flat-square)](#run-locally)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-purple?style=flat-square)](LICENSE)

A production-pattern prototype for reliable, human-approved AI actions. **AI proposes** structured fields, **deterministic code validates** order totals and return policies, and **execution is protected** by idempotency keys, per-visitor leases, fencing checks, and a transactional outbox.

**[Try the Live Demo](https://yar-relay.pages.dev/)**

## Why This Exists

When AI agents trigger real-world side effects (refunds, notifications, ledger writes), two failure modes break production systems:
1. **Unchecked extraction errors:** An LLM misreads a quantity (*"2 lamps"* instead of *"only one"*), causing an oversized refund if not caught by deterministic code and human review.
2. **Partial failures & duplicate execution:** A payment gateway commits a refund, then the network drops before the workflow saves its checkpoint—or the same webhook/email is delivered twice. Naive retries issue duplicate refunds and duplicate customer receipts.

This prototype demonstrates how to isolate AI extraction from policy enforcement, protect state transitions with idempotency keys and D1/SQLite leases, and recover cleanly from mid-flight crashes.

## Architecture & Key Features

```mermaid
flowchart LR
    AI["AI Proposal (Sample)"] --> Policy["Deterministic Policy & Total Check"]
    Policy -->|"Wrong quantity"| Block["Block Approval Until Corrected"]
    Policy -->|"Valid order & window"| Approve["Human Approval"]
    Approve --> Exec["Idempotent Gateway + Outbox"]
    Exec --> Store["D1 or SQLite WAL (Lease + Fencing Check)"]
    Store -->|"Lost reply / Retry"| Reconcile["Reconcile Same Key (1 Refund, 1 Receipt)"]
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

## License

Licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE).
