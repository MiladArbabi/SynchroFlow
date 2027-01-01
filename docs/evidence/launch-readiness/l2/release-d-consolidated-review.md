# Release D, D2 and D6: consolidated review package (2026-12-28)

State: implemented and tested, uncommitted, on `feat/release-d` at `d01d75493`. **NOT certified.** The implementing session also reviewed, so an independent delta review is outstanding.

## Open for the owner

| # | Item |
|---|---|
| O1 | **Closed (2026-12-28).** The owner supplied UX-01–UX-20 and the map entitlement clarification; recorded in the milestone ledger, "Release D: UX correction register". No entry is started. |
| O2 | Approve or change the 60-second migration limit |
| O3 | Returns above 100%: decide whether to change any of the causes below |

## Corrections in this round

| Item | Change | Before | After |
|---|---|---|---|
| Unknown supplier performance | Unknown On time or Fill counts as the average of the suppliers compared, in item supplier recommendations. It stays unknown on screen. With no known figure at all, all count alike. | Ranked last | Ranked between |
| Desk returns without a refund (gap in the earlier S1 correction) | Overview totals, product table, condition figures and product facts include them | 0 returned | 1 returned |
| Phone demand, nothing counted | "No counted stock to monitor yet", no all-clear card | "0 SKUs monitored · all healthy" | Changed |

The average is a choice made here, not a ratified formula. Unknown Defects still counts as none, as before.

The returns CSV stays a list of refunds: a return with no refund has no row in it.

Average delivery days: ratified by the owner (brief of 2026-12-28); unchanged.

## Return rates above 100% (investigated, not changed)

| Figure | Cause | Nature |
|---|---|---|
| Supplier return rate | A unit returned, resold and returned again counts twice against one delivery | Follows the definition |
| Supplier return rate | The returns desk accepts `quantity_received` above the refunded or ordered quantity; only negatives are refused (`returnJobs.controller.ts`) | Input not validated |
| Product refund rate | Counts refunds over orders, so two partial refunds on one order give 200% | Formula |
| Restock rate | Capped at 100 in code, which would hide restocks of undelivered parcels (not counted as returned) | Masked mismatch |

Source findings; none reproduced by a test.

## Overdue incomplete deliveries

Identifiable, by source reading (no test run for it): the web Inbound order list shows "Nd overdue" for every order that is not received or cancelled, partially received included (`OrdersInboundPage.tsx`, `DeliverySignal`); the phone marks them "Overdue". In the Inbound priority list only shipped orders are labelled overdue; a late part-received order reads "Receiving in progress".

## Preserved

- S1 corrections and their tests.
- B1 and S2 stay withdrawn: uncounted items have no forecast. The guard test is unchanged.
- Migration 0295 and its conditions: [deployment-conditions.md](release-d-review-01/deployment-conditions.md).
- First-round dispositions: [release-d-review-01](release-d-review-01/README.md).

## Evidence (SIMULATED_TEST, SAME_SESSION_VERIFY), in `release-d-review-01/`

| File | Content |
|---|---|
| `06-red-reconcile.log` | Old code: the two new tests failed for the expected reasons, 13 passed |
| `07-phone-red.log`, `08-phone-green.log`, `09-phone-types.log` | 1 of 2 failed before; 4 of 4 after; types clean |
| `10-green-integration.log` | 79 of 79 in 5 suites, including migration validation |
| `10-migration-validation.test.ts.txt` | The temporary validation test; not part of the test tree |
| `11-backend-types.log` | Backend types |
| `source-fingerprint.sha256` | Hashes of the changed files |

The `zz-0295-validation` suite existed only in the isolated copy. Web code did not change in this round; web results from the first round stand. No browser, phone or live acceptance. `orders-outbound-export.contract.test.ts` still has not run locally (CI).
