# C1 reversible hold: implementation investigation, 2026-12-20

Status: BLOCKED BEFORE PRODUCT IMPLEMENTATION. HIGH-risk authority/concurrency boundary. Base HEAD `f0377f2f63a6d949039be87fcd0c350b11ffb5ed`. The accepted RED tests and earlier F1 / D05 / GH-979 / GH-1076 evidence are retained; no test was rerun for this investigation.

## Findings

- `recordShopifyUninstallVerification` uses `pg_try_advisory_xact_lock` on the credential rotation lock. If the lock is held, it commits an `UNRESOLVED / ORDER_UNPROVEN` verification without acquiring that lock. `gh979-shopify-disconnect.test.ts` exercises that branch with a live held lock and state-bound reconnect recovery. Consequently, taking the existing lock and reading the hold once before a write cannot by itself serialize the write's commit with an overlapping receipt commit.
- `performInitialSync` uses separate product, opening-balance and order transactions; the order transaction and opening balance logic can include provider calls. Delivery commitments use another transaction. `performNonPCDSync` has direct status writes and a transaction that fetches provider pages and applies them. Product reconciliation and order update handlers have separate apply paths. A status-service-only change would leave equivalent writes outside the proposed hold check.
- `resolveShopifyAdminCredentialForConsumer` can begin refresh before consulting the unresolved verification and returns successful refreshed credentials directly. A provider may have rotated credentials before the application learns that a hold arrived; discarding the returned pair without a recovery contract risks losing usable authority.
- The accepted RED is `tests/integration/shopify/c1-uninstall-hold-regression.test.ts`: previous disposable PostgreSQL runs produced four failures (refresh, claim, status, overlapping refresh); the existing Admin uninstall/privacy test remains RED. Prior runs reported restricted `sf_app` and zero-orphan cleanup. These results are inherited, not new GREEN evidence.

## Safe continuation

Define and test a serialization/linearization strategy for receipts and local apply commits that retains bounded ingress and `ORDER_UNPROVEN` recovery; inventory and cover each writer, including the fallback path. Keep provider requests outside any newly introduced long-held coordination lock. Define how to preserve or safely recover a refresh pair issued during a hold, without exposing it as usable authority. Run deterministic overlap tests before claiming the hold is complete. These issues are not evidence that such a design is impossible; the current rotation lock alone is insufficient to prove it.

No product code, migration, staged entry, commit, push, deployment, or live provider action was made in this investigation. C1 privacy erasure, C2 and L2.9 remain open.
