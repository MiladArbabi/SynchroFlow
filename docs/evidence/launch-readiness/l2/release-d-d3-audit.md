# Release D, D3: one Suppliers workspace — audit (2026-12-28)

Read-only audit. Nothing implemented. Ratified D3: "One Suppliers workspace with ratings and preserved permissions". The redirect and removal of the Returns menu item are workshop **proposals**, not ratified.

## Today

| | Purchasing > Suppliers | Returns > Supplier Ratings |
|---|---|---|
| Route | `/suppliers-portal/suppliers` | `/returns/suppliers` |
| Screen | `PurchasingSuppliersView` in `SuppliersPortalModuleFT2.tsx` | `ReturnsSuppliersPage.tsx` |
| Content | List and detail: contacts, minimum order, lead time, preferred items, open and received orders, On time and Fill badges, Defect rate | Supplier scorecard (returned, refunded, received, items, return rate), per-batch rates, suspect-batch alert, unknown-supplier row |
| Data | `GET /api/v1/suppliers` | `GET /api/v1/modules/returns/correlation` |
| Plan | `purchasing.core` (every plan); performance figures are blanked below `purchasing.sourcing` (Growth) | `returns.analysis` (Growth) |
| Role | `suppliers:read` owner, admin | `returns:read` owner, admin, operator. On the web operators are confined to Warehouse, so none sees either screen |

Gaps: an unknown On time or Fill badge is hidden; average delivery days is never shown; badges colour a verdict; below Growth a blanked figure looks like an unknown one.

Also to reconcile: the Returns menu and tab entry, the link in `ReturnsOverviewPage.tsx`, `capabilityPresentation.ts`, Help (`manage-suppliers`, `use-supplier-ratings-for-returns`, `monitor-returns-and-aging`), and the tests `returns-commercial-access` (contract and UI), `capability-presentation-owner`, `commercial-gate`.

## Settled by the brief

Plans and roles stay as they are, APIs included. Below Growth the screen says performance is a Growth feature and asks for no returns data; it never says a figure is unknown when it is only restricted.

## Open decisions

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | Layout of performance | One compact Performance section in the supplier's detail pane; per-batch returns collapsed beneath it; list gains a "Return rate" sort and a marker for suspect batches; one line at the foot of the list for returns with unknown supplier | A second tab, "Performance", keeping the comparison table |
| 2 | Old address and menu | Redirect `/returns/suppliers` to Suppliers; remove the Returns menu and tab entry; repoint the Overview link | Keep the menu entry as a shortcut |
| 3 | Unknown wording and badges | "Not enough data"; plain numbers, no colour verdict | Keep colours; show "—" |
| 4 | Counts behind On time, Fill, Defects | Leave out: existing APIs do not return them (return rate has its counts) | Extend `GET /api/v1/suppliers` |

## Verification planned

Targeted UI tests for the detail pane (known, unknown, restricted plan), the redirect and navigation; the listed commercial-access tests; no backend change under the recommendations, so D2/D6 evidence is reused untouched.
