# MAP-05 P6-C, correction C1: typecheck, C5 controls, coverage (2026-12-30)

**Status: complete locally, uncommitted; returned for independent certification.** `SAME_SESSION_VERIFY`. Map contract v1.52.

[Patch](p6c-c1.patch) (on top of the [first patch](../p6c.patch)), [fingerprints](fingerprints.sha256) (all P6-C files), [RED](red.txt), [GREEN](green.txt), [typecheck](typecheck.txt).

## Typecheck

The compiler gave 25 diagnostics with the pre-P6-C contents of the patched files and 25 now; lists by file and code identical: True. **None is attributable to P6-C.** The list behind the recorded 19 was not found, so the six cannot be matched one by one. Inference: five are in `OverviewFT2Page.tsx` and one in `OverviewMapContext.tsx`, both uncommitted work of earlier packages. Nothing was corrected.

## C5

Reading: the Suppliers purchase-order list's Filter and Sort menus are the precedent. No shared component existed for them, so `FilterSortControls` was extracted into `@lasyncro/shared/ui` and used by Stock and by that list. `FilterChipGroup` and `CompactSelect` (Suppliers' supplier list) were not used: Stock has combined filter groups. The list's state, URL, paging and plan rules stay where they were.

## Coverage added

Coach progression on the real Order Flow page; the Ops Console chord, focus return and tooltip on the real trigger; the Sidenav chord and tooltip on the real layout; touch-only suppression on both.

## Results

RED: 3 of 3 failed. GREEN: 12 suites, 304 of 308; three failures were the new Sidenav tests inheriting the operator role (then 28 of 28). The fourth, `po-create-gh1262` T32, failed once in the combined run; alone it passed 23 of 23 with and without the change. The first run's three `countCompletionExit` failures stand as recorded.

Not run: the other Suppliers, Overview and floor-planning suites.

## Consolidated browser acceptance, open

Real interception of Cmd/Ctrl+Shift+O and +B per browser (both can be bookmark shortcuts; no substitute chosen), logo on first paint, signed-in navigation, metric grid layout, and the look of the Stock and order-list menus.
