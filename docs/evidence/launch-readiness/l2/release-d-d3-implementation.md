# Release D, D3: one Suppliers workspace — implementation (2026-12-28)

**State: implemented, SAME_SESSION_VERIFY only. Independent review outstanding. Uncommitted; not deployed.** Hashes: `release-d-d3-fingerprint.sha256`. Audit: `release-d-d3-audit.md`.

## Built

- Purchasing > Suppliers detail pane: one **Performance** section (open and received orders, On time, Fill, Defects, average delivery, return rate with counts, suspect batches, expandable returns by delivery).
- List: **Return rate** sort (unknown last), **Suspect batch** marker, a line for returns with no known or a removed supplier.
- Suspect rule unchanged from the old screen: at least 15% and at least 1.5× the average of known batch rates.
- Unknown figures read "Not enough data". Without the plan the section names the plan; returns are not requested.
- `/returns/suppliers` redirects; the Returns menu entry and tab are removed; the Overview link points to Suppliers; `ReturnsSuppliersPage.tsx` deleted.
- Plans (`purchasing.sourcing`, `returns.analysis`), roles, APIs and metric definitions unchanged.

## Verification (suite, why it was run)

| Run | Result |
|---|---|
| New `performance-d3` and `useSupplierReturns-d3`, before implementation (presentation, entitlement) | RED: 6 failed, hook suite could not load |
| Frontend: `suppliers-portal`, `commercial-access`, both D3 suites (edited screen, its page, plan gates) | 40 suites, 508 passed |
| Contract: returns commercial access; replenishment, items and orders navigation (menu and route registry) | 4 suites, 101 passed |
| Module build (`suppliers-portal`) | passed |
| Web `tsc -p tsconfig.json` | 19 errors, same count as the D2/D6 baseline, none naming a D3 file except the existing unused `useRef` in `SuppliersPortalPage.tsx` |
| Layout: scratch preview of the module with fixtures, 1440 and 375 px, locked and allowed | no horizontal overflow; screenshots viewed |

Not verified: the running application with real API data (no runtime rebuild was authorized); dark mode; the full app shell.

## Test changes the ratified redirect required

The old page's tests were ported, not dropped: denied analysis acquires nothing, the plan decides independently of legacy tier, unknown suppliers are never rated. Assertions that the Returns menu entry and tab exist now assert they do not. The blurred upgrade preview of the old page is replaced by one line of text.

## Open points

1. Upgrade copy for `returns.analysis` elsewhere still says "Supplier Ratings" (`capabilityPresentation.ts`); renaming it is a product wording decision.
2. Existing limit: the API returns 50 deliveries, highest rate first, so with more than 50 the suspect average is taken over those. The screen says when the limit is reached.
3. An admin whose `returns:read` is revoked sees "Return data could not be loaded".
4. The D2 product-table test and D2/D6 certified backend files are untouched.
