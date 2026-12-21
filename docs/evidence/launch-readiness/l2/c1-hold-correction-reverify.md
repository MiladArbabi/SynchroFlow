# C1 hold correction / re-verify — 2026-12-20

Scope: correction of the findings in `c1-hold-implement-verify.md`; accepted 122/122 evidence remains as recorded there. No provider authority, C2, or L2.9 implementation is claimed.

## Targeted RED and correction

- Before correction, `c1-correction-regression.test.ts` reproduced four failures: after a claimed intent was interrupted and live verification settled, sync remained `SYNCING_PRODUCTS`; each signed `products/create`, `products/update`, and `products/delete` delivery returned 200 while held.
- Product routes now take the existing T2 and shop-row locks before claiming the receipt, check unresolved verification, persist the existing failed receipt and return a retryable failure. Same-ID delivery after settlement is reclaimed and applied, and a processed duplicate is ignored. This is scoped to the three product topics and existing synchronous/ingress routing; it is not a universal webhook architecture claim.
- A valid `CURRENT_AUTHORITY_VERIFIED` settlement that removes the last relevant hold detects an in-progress, consumed current intent. Under the existing locks it marks the integration failed and writes a new durable recovery intent. Worker executions carry their intent ID, so a newer intent fences the interrupted cycle even if its provider call was already dispatched. Existing reconnect and other verification outcomes retain their prior paths. No authority to erase or automatically fence an uninstall is added.
- The final strengthened tests verify product mutation absence during the hold and actual creation/update/deletion after same-ID retry; the sync case verifies the new intent is claimable and the old cycle cannot write status.

## Verification

- Initial focused correction run: 4/4 passed; final strengthened correction and executor session-scope run: 5/5 passed, 2 suites.
- Shared neighboring run: 171/171 passed, 10 suites, including C1 accepted regressions and serialization, GH-979 Disconnect, GH-1076 privacy, credential architecture, connection state, reconnect fresh sync and reconnect executor. The executor session-count test passed in this run.
- F1/D05 re-verification shared run: 149 passed, 1 failed across 6 suites. `shopify-launch-identity-red`, `oauth-callback-provider-mocked`, opening completeness, reconnect executor, and reconnect fresh-sync passed. The sole failure is the existing F1 A2/L2.9 RED: expected growth/trialing, observed starter/canceled. Three asynchronous refund-backfill log attempts after test teardown were also observed in the opening suite; they did not fail that suite and are not proven related to the executor assertion.
- The earlier shared-run reconnect executor failure was not reproduced in either current shared run. A controlled test opens a separate real executor-role session with the same application name, closes the module-owned pool, and proves that independent session still appears in the global `pg_stat_activity` count while readiness from the closed module is rejected. This establishes that the existing global count can conflate ownership; it does not establish which process owned the session in the earlier failure. No assertion was weakened.
- Targeted F1/D05 tests above cover the changed integration-status and lifecycle-adjacent call paths, but do not renew the earlier frozen fingerprints or constitute wholesale recertification.
- Backend TypeScript application and migration builds passed in the isolated integration harness; `git diff --check` passed. Each disposable run dropped its test database and reported `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`. The restricted `sf_app` role passed the harness RLS gate. No production migration, provider mutation or deployment occurred.

## Memory assessment

`fly.toml` configures 1 GB per shared-CPU machine. Read-only deployed Fly inventory showed two started machines, each with a 1,024 MB guest limit. Order sync buffers every page of 50 rich order edges before guarded application; the query requests up to 20 line items per order, and total order count is not capped by this code.

A local Node `--expose-gc` synthetic object-retention experiment using the queried fields measured 10,000 orders at +16.01 MiB heap / +31.09 MiB RSS with one line item each, and +137.78 MiB heap / +158.14 MiB RSS with 20 line items each. The shapes and strings are illustrative, not merchant data; values exclude the rest of the application, transient parse/GC peaks, other workloads, and provider variability. There is no demonstrated safe production order count or measured machine headroom. Large shops and concurrent jobs remain an OOM risk requiring production telemetry and capacity/load decisions; no speculative optimization was made.

## Remaining limits

- Shopify Admin uninstall still does not establish the local privacy fence; the separate `SHOP_AUTHORITY_NOT_FENCED` RED remains a release blocker.
- Same-ID provider redelivery is tested; the separate generic manual replay controller reconstructs an envelope without `shopDomain`, while these product handlers require it. That pre-existing manual replay limitation is not fixed or certified here; restoring it safely requires deciding how a receipt is bound to an installation period. The current correction does not make old receipts destructive authority.
- The earlier shared-run executor session owner is unknown. The tests demonstrate the assertion's scope ambiguity, not the cause of the earlier failure.
- Recovery coverage exercises live-verification settlement for a claimed intent and the new/old authority checks. It does not prove all combinations of multiple simultaneous verifications, disconnected workers, or every possible transaction starvation path.
- An already-dispatched provider request cannot be recalled. No provider freshness/completeness or installation-period guarantees are inferred.

## New content fingerprints (SHA-256)

- `apps/backend/src/api/webhooks/webhookRouter.ts`: `90c5845b03c34ef64616eb515698a1e3996b3dcce7db58bceb5c00f00854da77`
- `apps/backend/src/services/shopify/shopifyIntegrationStatus.service.ts`: `dbcf965b5a48c6cdb2bcbbf16a217f0ae96acffb051a85dff9ef06bf560d04e1`
- `apps/backend/src/services/shopify/shopifyUninstallVerification.repository.ts`: `632d7d7c00fa1d0fad53fa5537dba63413f4f1d60e7c627898c4c9086ea88a32`
- `apps/backend/src/sync.worker.ts`: `38e24a878a5091743f3a612a2388f9d5fc24b5afeb2ef27aaa7600f9192edaeb`
- `tests/integration/shopify/c1-correction-regression.test.ts`: `ab89ef24fcce4dc74bed677b9187d9c6fac7616bba0a4d47e3781eb7b596fbd3`
- `tests/integration/lifecycle/c1-executor-session-scope.test.ts`: `7f068c4db4bfb8320dc14a6a4a161df60beaf04b93e2a1998ca1393c783a41ba`

Existing WIP and the empty index were preserved. No staging, commit, push or live mutation occurred.
