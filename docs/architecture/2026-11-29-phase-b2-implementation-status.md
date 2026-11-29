# Encontre+ Access Orchestrator — Phase B2 implementation status

**Date:** 2026-11-29  
**Status:** code prepared and CI green; production rollout intentionally not performed.

## Implemented in this phase

### WhatsApp session coordinator (Railway PR #8)
- All HTTP paths that mutate WhatsApp membership, send a WhatsApp message, or change session state execute through one FIFO coordinator in the Railway process.
- One mutation runs at a time. The default minimum interval is 30 seconds after the previous mutation completes.
- Manual pause state, circuit-breaker state, reason, cooldown deadline, and last mutation timestamp are persisted under `AUTH_DIR/access-orchestrator.json`, which is on the existing persistent Railway volume.
- Structured HTTP 429 and rate-limit responses open a six-hour circuit by default. The coordinator does not try to bypass WhatsApp limits.
- The service exposes authenticated status and pause/resume endpoints.
- The existing single Railway replica and Baileys socket are reused; no second session or volume is created.

### Queue visibility and operations (frontend PR #55)
- Superadmin access page now shows exact server-side counts for queued, processing, confirmed additions, pending additions, failed additions, and pending/completed/failed removals.
- The operation list is paginated and includes attempt count, latest activity, next retry, external reference, and last error.
- Superadmin can pause or resume the WhatsApp executor. Registrations continue to be accepted while execution is paused.
- The existing `access_operations` table remains the durable business queue; no duplicate queue table was introduced.

### Removal protection and audit
- Both Netlify removal paths re-check renewal payments before executing a removal.
- Payments in `initiated`, `pending`, or `under_review` hold the removal and restore the membership display state to joined when it was only marked removal_pending.
- No checkout TTL is invented because the current provider contract does not expose an authoritative payment-expiry field.
- Add and removal attempts are written to `audit_logs`; the operation row continues to expose cumulative attempts and the latest error.

### Rate-load reduction
- The scheduled removal worker now attempts at most one removal per cycle.
- Participant snapshots in the reconciliation function are read sequentially rather than launching up to 20 concurrent WhatsApp metadata requests.

## Not yet implemented — requires the official Supabase baseline

The following items are intentionally deferred. The Supabase remote migration history has 22 entries while the repository has 18 migration files, including eight timestamp mismatches and four remote migrations without local files. The official `supabase db pull --remote --dry-run` has not yet been executed in an authenticated CLI checkout.

1. A database-backed singleton lease/mutex that remains authoritative across process restarts and protects against more than one executor.
2. A single Railway polling worker that claims add, remove, and verify operations from `access_operations`; the existing SQL add dispatcher and Netlify removal workers are still present and have not been retired.
3. A protected WhatsApp numbers table with permanent/temporary scope, reason, actor, and expiry.
4. A dedicated per-attempt table and full attempt timeline (the current phase writes attempt audit events to `audit_logs`).
5. A first-class verify-operation worker and atomic claim/lease/recovery functions.
6. Reconciliation of all current triggers and direct worker dispatches before switching production to the single worker.

No Supabase DDL, migration, RLS policy, production row, cron schedule, Netlify variable, Railway variable, deployment, WhatsApp session, or volume was changed in this phase.

## Validation

- Frontend CI: syntax validation, build, and tests passed.
- Railway CI: coordinator tests, TypeScript typecheck, and build passed.
- A live WhatsApp add/remove test has not been run. It must be performed with a controlled test number after review and deployment.
