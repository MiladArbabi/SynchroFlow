# C1 serialization regression contract and RED — 2026-12-20

Status: RED; no product implementation or migration. Branch `feat/launch-readiness-l2`, HEAD `f0377f2f63a6d949039be87fcd0c350b11ffb5ed`. The owner approved the existing tenant `shops` row and T2 rotation lock design, subject to these regression contracts. This record reuses the accepted four-case RED, F1 and GH-979 evidence; it does not certify the proposed implementation.

## Disposable PostgreSQL and targeted results

Harness: `scripts/ci/local-integration.sh tests/integration/shopify/c1-shop-row-serialization.test.ts` (final source). Shopify calls are mocked; test PostgreSQL is disposable. `sf_app` was verified nonsuperuser, no BYPASSRLS. Final: 3 failed / 4 passed (7). `TEST_DB_DROPPED` and `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved` reported.

Passing:
1. As `sf_app`, a tenant can take `FOR NO KEY UPDATE` on its own shop; another tenant and missing tenant context return no rows. A second tenant locks its own row concurrently.
2. A T2-only competing transaction permits receipt ingress to commit `UNRESOLVED / ORDER_UNPROVEN` without observed installation ID.
3. Duplicate receipt gives one verification and a second tenant remains able to resolve its credential.
4. A provider refresh response delayed across canonical uninstall cannot overwrite the fenced generation or return usable authority.

RED:
1. Writer-first: a transaction holds its tenant shop row. While it holds the row, the real webhook returns 200 instead of the expected bounded 500. Assertions after this first failure, including post-timeout absence and same-ID retry, were not reached; do not claim those behaviors proved.
2. Real full-sync provider fetch is gated, a real signed uninstall webhook commits, then a synthetic catalog response resumes. Product count is 1 instead of 0; sync reached COMPLETED. The result-code assertion after the product-count assertion was not reached.
3. Real consumer refresh is gated while a webhook commits. The synthetic replacement access and refresh pair is retained encrypted and its lease cleared (checked before the failure); the consumer nevertheless returns READY instead of REAUTH_REQUIRED. The later verification-state assertion was not reached. The synthetic tokens were compared in memory via booleans and were not printed.

The prior combined run of the new suite plus `c1-uninstall-hold-regression.test.ts` reported 5 failed / 2 passed: the same writer-first RED, four accepted hold REDs, and the role and ORDER_UNPROVEN passes. This was before the additional tests above. Final new-test SHA-256: `54279073c4f4c0e8daf54cfeca0cd95406a1b600cada7f35624ce3319114e75b`. Accepted test SHA-256: `dd1b0f6e9caff219b5ece0d574be69fb8286b28db49cdbf736b848a207c1e81b`.

`tests/unit/backend/shopify/gh1068-t2-pcd-fallback-fence.test.ts` under Jest project `backend-legacy`: 1/1 PASS. Correction to the previous blocker: fallback direct writes in `shopify-fallback.service.ts` are currently unreachable, following an unconditional `SHOPIFY_FALLBACK_SYNC_DISABLED_ARCHITECTURE_GUARD` throw. Preserve the guard; a future re-enablement needs separately authorized full hold protection. An initial invocation selected nonexistent Jest project `backend` and ran no tests; the corrected invocation passed.

## Concrete lock graph and implementation boundaries

- Ingress: request-local connection and tenant context; ledger receipt insertion; nonblocking `pg_try_advisory_xact_lock` T2. On contention the existing repository inserts `ORDER_UNPROVEN` without T2. Lock timeout is 250 ms and acknowledgement follows commit. Current code does not lock the shops row.
- Reconnect finalizer: T2 -> shop row `FOR UPDATE` -> installation row -> credential row -> integration row, then credential/installation/integration and sync intent writes. This is a protected SECURITY DEFINER boundary; do not alter its pinned ACL/function contract casually.
- Credential refresh: short T2 rotation claim -> provider request outside transaction -> T2 finalization. A hold can commit during provider I/O; owned replacement pair may be issued even when it must not be made usable. Preserve the current lease and generation fences.
- Sync claim/status: T2 -> authority reads -> integration and domain-event writes. Full sync uses distinct product, opening-balance and order transactions, including provider calls in some transactions; delivery-commitment writes use another tenant transaction. Product reconciliation takes T2 before its product apply. These must be inventoried and changed at actual commit boundaries; a status-only patch is insufficient.
- Order-update recovery locks webhook receipts -> order row (prepare) -> T2 in `applyOrderUpdate`; router processing also locks a receipt before handler execution. Review these paths and their counterpart lock orders before adding shop-row waits. Do not assert the graph globally acyclic from this source inventory alone.
- Disconnect claim takes its own disconnect advisory lock -> attempt row; record-intent takes T2 -> attempt update; local-fence path locks the attempt row -> canonical `handleAppUninstalled` -> T2 -> installation/credential/integration updates. This existing attempt-row/T2 inversion is a potential cycle under overlap, not a reproduced deadlock. Tests and a concrete safe order are required before extending it with a shop-row lock.
- Verification settlement: `settleShopifyUninstallVerification` currently updates owned verification/ledger without T2 or shops-row lock; proof-backed `settleShopifyUninstallRecovery` uses T2 -> verification row(s) -> ledger. The owner OAuth recovery issuer binds eligible receipts in a database function; changed locking must preserve the issuer's snapshot binding, claim-token lease and GH-979 proof contract.
- Privacy: `execute_shopify_shop_redaction` locks its request row, checks epoch and credential fence, then acquires the exclusive privacy-erasure advisory lock and deletes scoped rows; generic write triggers take the shared privacy lock. Privacy excludes the protected shops, installation, credential and integration tables from deletion. Check concrete trigger/FK/row ordering against T2 -> shops row -> business writes; never weaken privacy guards. This inventory does not prove a deadlock or its absence.

## Remaining regression obligations

Before claiming serialization: test a guarded writer committing first and a receipt succeeding after release; receipt-first guarded claim and each in-flight apply; ingress timeout/no persisted receipt and exact-ID retry; T2 plus shop-row contention without lock inversion; multiple simultaneous receipts; lock waits versus protected reconnect and Disconnect; privacy execution versus guarded inserts; and no starvation/acknowledged hold before commit. Test all active full-sync writes and product/order reconciliation, with provider I/O outside newly introduced guard locks. The accepted RED covers receipt committed before claim/status, and this suite covers receipt committed while catalog fetch is in flight. It does not yet prove every business writer, the successful timeout/retry path, or a full deadlock-free graph.

Reuse GH-979's existing state-bound ORDER_UNPROVEN recovery and stale verification-worker cases; rerun relevant cases after any product changes. Add explicit recovery after a retained replacement pair, late stale refresh after a *newer reconnect* (this suite covers canonical uninstall, not reconnect), and deterministic overlap against privacy and Disconnect. Maintain F1/D05/GH-1076, C2 separation and the Admin-uninstall/privacy RED. No Partner-based fence, privacy bypass, or commercial policy change is authorized by this RED.
