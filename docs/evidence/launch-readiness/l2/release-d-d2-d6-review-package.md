# Release D, D2 and D6: independent review package

- Date: 2026-12-28. Branch `feat/release-d`, base `d01d75493` (deployed main). Uncommitted, nothing staged.
- Tier HIGH (inventory truth, supplier figures, data migration). **Independent review (REVIEW-01) is outstanding.** All evidence below is `SAME_SESSION_VERIFY`, class SIMULATED_TEST.
- Decisions and definitions: "Release D" sections of [milestone-ledger.md](milestone-ledger.md).

## Contract to review against

**D2.** A return counts for a supplier only when every unit of the order line was scanned at picking and all came from that supplier; otherwise unknown, never shared out, never rated.

| Figure | Rule |
|---|---|
| Returned | Units checked in at the returns desk from a customer return. A refund alone and an undelivered parcel do not count |
| Refunded, revenue lost | Refund lines, whether or not the item came back |
| Return rate | Returned / received and accepted. None when nothing came back, never 0% |
| On time, average delivery days | Purchase orders with status `received` and both dates. None left: unknown |
| Defects | Defective units, resolved or not, not superseded / accepted + rejected + held units of finished lines. Cancelled deliveries are left out |

**D6.** Until the opening count has reached an item, its stock is unknown. Count comes first. Arrived stock, the Problem Bin, stock on the way that covers the need, and a started draft or plan keep their place before it. Order stays available to owners and admins without a number. Operators get no owner action. After the count, or without an opening count, behaviour is unchanged.

## Files

| Area | Files |
|---|---|
| Returns figures | `apps/backend/src/api/returns/returns.correlation.controller.ts` |
| On time, Defects | `services/suppliers/supplierRating.service.ts`, `services/inventory/stockProtectionBufferEvidence.ts` |
| Migration | `apps/backend/migrations/20270119120000_0295_supplier_performance_recalculation.ts` |
| Unknown stock | `services/inventory/openingCountState.ts` (new), `stockNextStep.ts`, `stockSupply.service.ts`, `stockProtectionMonitoring.ts`, `api/suppliers/sourcingRecommendations.controller.ts` |
| Web | `ReturnsSuppliersPage.tsx`, `ReturnsOverviewPage.tsx`, `returns/useReturnsCorrelation.ts`, `returns/returnsCopy.ts` (new), `orders/StockShortage.tsx`, `orders/OrderDetailModalBody.tsx`, `orders/useOrderDetail.ts`, `products/ItemStockSection.tsx`, `products/ItemSuppliersSection.tsx`, `products/StockWorkspace.tsx` |
| Phone | `intelligence/IntelligenceScreen.tsx`, `intelligence/types.ts`, `intelligence/views/ReturnsView.tsx` |
| Help, blueprints | Four Help pages (returns, suppliers twice, inventory); `ReturnsResolutionModule.md`, `ReceiveJobProcess.md` |
| New tests | `returns-supplier-attribution-d2`, `supplier-performance-d2` (integration), `returns-supplier-figures-d2` (phone) |

Not part of this work, though uncommitted in the same folder: three files in `docs/agent_directives`, `local-development-runtime.md`, `scripts/acceptance-runtime-freshness.mjs` and the two `runtime-freshness-01` tests.

## Evidence

"Before" is the first Release D implementation, not deployed main.

| Check | Before | After |
|---|---|---|
| Returns and supplier performance, real route and service, PostgreSQL with forced row security | 22 of 24 failed | 24 passed |
| Uncounted stock, real routes | 3 of 10 failed | full stock suite 78 passed |
| Next-step rule | 7 of 59 failed | passed |
| Web screens | 3 of 122 failed | 177 passed in 11 suites, in two runs |
| Phone returns view | 2 of 2 failed | 2 passed |
| Receiving, sourcing, stock protection, plan and role gates, 17 suites | | 286 passed, after the two corrections below |
| CI routing, plan-access, stock-protection contracts | | 992 passed |
| Types: backend, web, phone | | 0, 19 (baseline 19, 0 in changed files), 0 |

- Of the 22 "before" failures, 14 show wrong figures, 7 fail only because the `refunded` field did not exist yet, and 1 is the migration test, which first failed on a fixture mistake: it has no real "before". 2 of the 24 were already green.
- **Migration 0295**, tested as the migration role on two shops: result equals the service; a supplier without the needed records keeps its figure; purchase orders, delivery lines and defects unchanged; forced row security restored on all five tables.
- **Volume:** 20,000 returns in one shop beside 20,000 in another: 0.8 s; 2,000: 0.11 s, against 0.49 s before with the same supplier totals. The first implementation did not finish 20,000 in two minutes. Measured with 60 items and 4 suppliers, on a laptop. The measuring script is not in the repository.
- **Isolation, plans and roles:** one shop never sees another's returns; the plan gate for returns analysis and the purchasing permissions are unchanged and pass.

## Expectations changed to the ratified contract

| Test | From | To |
|---|---|---|
| `stock-next-step-inv01`, `inventory-shortage-next-step-inv01`, `stock-shortage-inv01`, `item-stock-panel-inv02`, `stock-workspace-inv03` | Order N on an uncounted item (written with the first implementation) | Order without a number |
| `receive-grouped-close-gh1241-s3c-m4` E | Defects 50% | 33.33%: 1 of 3 delivered |
| Same, F | Defects 100% | 50%: 1 of 2 delivered |

## Questions for the reviewer

1. **Migration locks.** 0295 lifts forced row security on five tables inside one transaction, which locks them until it commits. Is that acceptable at release, with production's current size?
2. **Older deliveries.** If an old delivery recorded a defective unit both as accepted and as a defect, or did not record it as rejected, its Defects figure can be too high. Is there such data in production?
3. **Average delivery days** now uses the same orders as On time. The owner did not decide this separately.
4. **Supplier ranking** treats an unknown On time as 0. More suppliers are now unknown, so they can rank lower. Not changed.
5. **More returned than received** is not capped and can give a rate above 100%.
6. **Stock alerts:** an uncounted item no longer raises "Reorder needed"; "Reorder details missing" can still appear. Is that right?

## Limits

- No browser, phone or live acceptance. Most past returns will read "Supplier unknown", because their units were not scanned one by one.
- The sourcing worklist has no screen. Its totals and order still use the raw shortage; only the figures per item are hidden.
- The development database lacks 0295; `npm run dev` will report it as MISSING until the owner migrates it.
