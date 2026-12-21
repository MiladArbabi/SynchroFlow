# C1 reversible hold — implement / verify, 2026-12-20

Status: IMPLEMENT / VERIFY; not certified, released or deployed. Branch `feat/launch-readiness-l2`, HEAD `f0377f2f63a6d949039be87fcd0c350b11ffb5ed`. The existing Admin-uninstall/privacy RED remains an explicit release blocker. This does not implement Partner-based uninstall fencing, change privacy functions, close C2, or settle L2.9.

## Implementation

- Uninstall ingress attempts T2 without waiting, locks the tenant shops row `FOR NO KEY UPDATE`, records the receipt and verification, and acknowledges only after commit. A failed T2 try is carried through as `ORDER_UNPROVEN`; the generic webhook handler's queue/replay path performs its own nonblocking try before taking the row. Existing ingress lock timeout yields retryable HTTP failure. Verification and reconnect-proof settlement take T2 then the shop row before changing hold state.
- The ordinary credential resolver and rotation claim check the hold under T2 and shop-row locks. An owned refresh completing during the hold retains the encrypted replacement pair, clears its lease, and returns REAUTH_REQUIRED; stale completion cannot overwrite newer authority. The ordinary consumer revalidates before returning READY. Verification-specific provider reads remain separately pinned.
- Sync claims reject an unresolved hold without a cycle-start event. Status writes and full-sync product, opening inventory, order and delivery-commitment application take T2 -> shop row and check the pinned installation, generation and hold. Opening inventory and order provider reads were moved outside guarded apply transactions. Post-sync refund backfill checks authority before event inserts. Product reconciliation and order-update apply/recovery use the same hold guard; order receipt recovery and router processing acquire authority locks before their receipt/order locks.
- Disconnect local fencing now takes T2 before locking its attempt row. Its canonical pinned fence and billing path remain in place. The fallback architecture guard remains unconditional and unchanged.

## Verification

- Accepted C1 and affected GH-979, durable sync dispatch, and order-update recovery: 5 suites / 122 tests passed. This run used the then-current 7-case serialization suite; later tests below add coverage.
- Final `c1-shop-row-serialization.test.ts`: 11/11 passed. Includes restricted sf_app/RLS isolation, row-lock timeout and same-ID retry, ORDER_UNPROVEN, duplicate isolation, catalog/opening/orders provider-call overlap, retained replacement credentials, stale completion after uninstall and after newer proof-backed reconnect, and privacy-erasure lock contention / same-ID retry.
- GH-979 including the added real PostgreSQL overlap test: 74/74 passed. The added test holds T2, waits until the Disconnect fence is blocked, and proves its attempt row is not held while it waits.
- C1 hold + serialization + GH-1076 M3 privacy: 3 suites / 19 tests passed before the final two opening/order cases were added; those cases were subsequently included in the 11/11 run.
- Credential, connection state, privacy lifecycle, M3, full-sync/opening, reconnect and F1 neighbors: 112 passed / 2 failed across 9 suites. One was the established F1 A2/L2.9 trial failure. The reconnect-executor session-count assertion failed in that shared run (one executor session remained); a fresh run of the executor and C1 serialization suites passed 18/18. The shared-run failure's cause is not established.
- Separate F1 and Admin-uninstall/privacy run: 19 passed / 2 failed; the failures are the known F1 A2/L2.9 case and C1 `SHOP_AUTHORITY_NOT_FENCED` respectively.
- Backend TypeScript application and migration builds passed inside the isolated harness; `git diff --check` passed for tracked changes. The accepted 4-case RED test remains unmodified. All disposable integration runs reported `TEST_DB_DROPPED` and `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`; runtime role `sf_app` was verified nonsuperuser and no BYPASSRLS. No live Shopify call was made.

## Limits and follow-up

- An already-dispatched provider request cannot be recalled. The protected local commits reject while the hold is unresolved. The new tests prove representative product, opening and order overlap; delivery-commitment and refund-backfill hold overlap were not independently exercised.
- Direct incoming product webhooks are distinct from the full-sync worker and are not universally blocked by this hold. Their synchronization semantics remain an authority gap; do not describe this change as a universal webhook fence.
- If a started sync aborts while held and verification later resolves as CURRENT_AUTHORITY_VERIFIED without a reconnect, its started intent can remain consumed and the integration may remain in an in-progress state. Proof-backed reconnect creates a new intent and is tested, but automatic recovery in that separate live-verification case is not established.
- The privacy-lock test proves one bounded contention/retry scenario, not the absence of every possible privacy/Disconnect/business-row deadlock or starvation. The full-sync refactor collects all order pages before the guarded transaction, preserving all-or-nothing apply but increasing peak memory with order volume; no load test was run.
- F1/D05 fingerprinted lifecycle and integration-status files now differ from their earlier freezes. The relevant neighbor tests above ran; no renewed certification is claimed. Owner review must assess the hold and these residual risks before release. Admin-uninstall still does not establish a privacy fence.

## Content fingerprints

- `apps/backend/src/api/shopify/handlers/appUninstalled.handler.ts` — `345086708414f861f6e6e73e9ba48021d7ecd28dad9cee27a68e7e728dea133a`
- `apps/backend/src/api/shopify/handlers/handleOrderUpdated.ts` — `b38fae7f76edf80d245a1c29171e404ec3a6c0eb6a4bea6228f14a81796ddb4d`
- `apps/backend/src/api/shopify/shopifyUninstallIngress.ts` — `0e9f0a1ea67ba655cf0e2ced491ed0e194b7ef08f3e8a2cd514a6b08dc75c7fb`
- `apps/backend/src/api/webhooks/webhookRouter.ts` — `34e3524b0965dbfc08dc27c5e72fd095a5344d293284661355ac8e3c4569b15f`
- `apps/backend/src/services/inventory/seedShopifyOpeningBalances.ts` — `75dd9ca2dd2c009eb35918db3f0b7107bd10ef3a46a0805d8836f97b8b7e55dd`
- `apps/backend/src/services/shopify.service.ts` — `71d6ba142d0c93164fcab5432423adc490b7f89174e40424ed8a7966e8699797`
- `apps/backend/src/services/shopify/orderUpdateReceipt.service.ts` — `c9fec480ce62492813c8c74a0550888bf14e25902360175ab34c6e54c8785ebb`
- `apps/backend/src/services/shopify/shopifyAdminCredentialConsumer.service.ts` — `905c9640a8a92f1c1f981c2aacb3b6d90888c4502e58cf91d5d9a117737093fa`
- `apps/backend/src/services/shopify/shopifyAdminCredentialLifecycle.service.ts` — `02b61b50718b9df356de4f770956115638ee4a9e9e682666a4c4dea3790ddac5`
- `apps/backend/src/services/shopify/shopifyAppDisconnect.service.ts` — `6c02ece794b65404321dec7998f9b68dfe16790dea869e0f9dbcaeb869cc7993`
- `apps/backend/src/services/shopify/shopifyIntegrationStatus.service.ts` — `0922eaf3a1728046120cab9ef83bec052b525c18c08d0477ff4722680c00ebed`
- `apps/backend/src/services/shopify/shopifyProductReconciliation.service.ts` — `ac5322c1b78a734f8071b040d45786041f49f9eb3d86db1c9a7b98004176a8ec`
- `apps/backend/src/services/shopify/shopifyRefundBackfill.service.ts` — `5826b8637a8ae3a9b1ce65ae7c9bd26f71857141b503f60e8c1324d39c11a9e2`
- `apps/backend/src/services/shopify/shopifyUninstallVerification.repository.ts` — `61e5098cdcb5eb74c24b141a3c4a574c9afb00f2c199c4aa4ee7513d0a3b7da0`
- `tests/integration/shopify/c1-uninstall-hold-regression.test.ts` — `dd1b0f6e9caff219b5ece0d574be69fb8286b28db49cdbf736b848a207c1e81b`
- `tests/integration/shopify/c1-shop-row-serialization.test.ts` — `625824892bd449ee310217ff1c95ed486e4fef1283c201a1b39f557d21287fd2`
- `tests/integration/shopify/gh979-shopify-disconnect.test.ts` — `8c15fb9e14f2ef1d706e3924e9565436920c9c7ae6e92ed5719cffb17d295f09`

No product migration, live mutation, staging, commit, push or deployment was performed. Existing WIP and the index were preserved.
