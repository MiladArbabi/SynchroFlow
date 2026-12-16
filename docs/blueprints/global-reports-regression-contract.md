> **L1 release status — 2026-12-16:** CERT-01 and CERT-02 complete.
> PR #1368 merged and production SHA `112fa890c9c264627d28e9ae706dee8cf003ae2e`
> deployed successfully. Earlier pending-release statements are historical.
> See the authoritative certification record at
> `docs/evidence/launch-readiness/l1/certification.md`.
> Deferred verification obligations remain binding.

# Global Reports (L1.2) — Regression Contract

Decision contract: `global-reports-decision-contract.md`. Status: **RED established, not implemented, not certified.**

## Decision → verification map

| Decision | Verification | Type |
|---|---|---|
| RP-D01, RP-D09 | `TopnavbarContent.global-reports-l12`: Reports button on /overview, /orders/flow, /inventory, /returns, /warehouse/operations, /suppliers-portal/receive; admin parity | RED |
| RP-D02, RP-D03 | same suite: opens the real `ExportDrawer`; path, query, hash, state unchanged; underlying screen mounted once; local state kept | RED |
| RP-D04, RP-D12 | same suite: drawer lists exactly `QUICK_REPORTS` titles, in order (see OD-1) | RED |
| RP-D05 | same suite: "Go to Reports →" closes and routes to /settings/reports. Existing: `ExportDrawer.reports-footer` | RED + existing |
| RP-D06 | Existing contextual export suites: `ProductsFT2Page.*`, `OrdersOutboundPage.*`, `ExportDrawer.reports-footer` (scoped `reportIds`); ReturnsOverviewPage via browser acceptance | Existing GREEN. Outbound and Returns entries superseded by RP-D14/D15 (Attempt 3); Inventory only. |
| RP-D07 | `OverviewFT2Page.mapInspection` "L1.2 RP-D07": no `onExport`, no page-owned drawer | RED |
| RP-D08 | same TopNav suite: `exports.core` and `exports.column_selection` decisions consulted; denied core locks every report with its required tier. Authority: `export-commercial-access` (unit + contract) | RED + existing |
| RP-D10 | Existing: `AppLayout.warehouseFocus`, `AppLayout.responsive-wsux01-s5` (TopNav absent under focus), plus the adjacency case pinning the launcher inside TopNav | Existing GREEN + RED |
| RP-D11 | Existing: `AppLayout.role-shell` (operators have no TopNav). Launcher adds no gate; admin parity case | Existing GREEN + RED |
| RP-D13 | same suite: close button restores the originating screen; reopen after navigation; launcher adjacent to Ops Console; Ops Console retained. Visual, theme and responsive behavior → browser acceptance. Keyboard dismissal → OD-2 | RED + browser |
| Lifecycle | same suite: no launcher in FT0/FT1/FT1_READY | GREEN CONTROL |

## Superseded at IMPLEMENT (do not weaken before)

- `OverviewModuleFT2.test.tsx:48` ("renders Export → only when supplied") and `OverviewFT2Page.mapInspection` "header Export opens the canonical ExportDrawer…". Both assert the Overview Export that RP-D07 removes.

## RED evidence — Attempt 1 (2026-12-14)

- New suite: 15 RED, all "Unable to find … role "button" and name "Reports"" (launcher absent). 3 GREEN controls pass.
- RP-D07: 1 RED, `Received: [Function onExport]`.
- Harness validity: a temporary probe (deleted) drove the same helpers against the real `ExportDrawer` through a stand-in launcher: 2/2 pass. The downstream assertions are therefore sound; the REDs are behavioral, not setup.
- Unrelated failures in the selection: 4 tests in `OverviewFT2Page.mapInspection` and `.architecture.contract` expect legacy `/problem-center` and `/floor-planning`. They are L1.1-induced, outside every L1.1 selection, and recorded for owner decision. They are not L1.2 RED.

## Attempt 2 — implementation and targeted verification (not certified)

**Changes** (L1.2-only: `TopnavbarContent.tsx`, `ExportDrawer.tsx`, `ColumnPicker.tsx`; shared with L1.1: `OverviewFT2Page.tsx`, `OverviewModuleFT2.tsx`):
- TopNav Reports `IconButton` (FileText, Ops Console trigger styling, Tooltip, `aria-haspopup="dialog"`, `aria-expanded`) beside `OpsConsoleButton` in the FT2 group.
- Local `reportsOpen` state; `<Portal><ExportDrawer reportIds={GLOBAL_REPORT_IDS}/></Portal>`.
- OD-2 accessibility in ExportDrawer/ColumnPicker; OD-3 Overview removal.

**Tests:**
- `TopnavbarContent.global-reports-l12`: D04 reconciled to OD-1 (four, Finances absent, active registry asserted); close by accessible name; +5 OD-2 cases (dialog name/modal/portal/focus inside; no aria-modal when closed; Escape → close + focus restored + origin kept; nested picker Escape order).
- RETIRED: `OverviewModuleFT2.test` "renders Export → … fires onExport", replaced by a "no Export action" regression; `OverviewFT2Page.mapInspection` "header Export opens the canonical ExportDrawer…". Superseded by RP-D07/OD-3, the mapInspection RP-D07 case and the launcher suite.
- L1.1 fixture drift found in this selection: `OverviewModuleFT2.action-ownership` and `.ov-v1-operations-pulse` (`/wms` → `/warehouse/operations`).
- Harness: `theme-control-placement-1158` stubs ExportDrawer (its `decide` mock returns undefined; it tests theme placement only).

**GREEN:**
- L1.2 suite 23/23 (15 Attempt-1 RED → GREEN, 1 OD-1 reconciled, 5 OD-2, 3 lifecycle controls). RP-D07 RED → GREEN.
- Neighbours, 58 frontend suites: 688/696 at first run. The 8 failures were 6 resolved above (fixture drift + harness) and 2 `OrdersOutboundPage.filter-model` timeouts under load. A rerun of those 4 suites passed 44/44 (filter-model unedited).
- Contracts 146/146 (5 suites). Runtimes: frontend 65 s, contracts 3 s, rerun ≈ 10 s.

**Integrity:** tsc 17 (baseline, none in changed files). `git diff --check` clean; `test:config` 0; unmerged 0; staged 0. No backend, API, permission or dependency change.

**Pending:** owner browser acceptance (visual, theme, responsive, focus ring, Escape inside the real Modal stack).

## Attempt 3: Workstream A, Reports CTA retirement (RP-D14..D17), not certified

| Decision | Verification | RED → GREEN |
|---|---|---|
| RP-D14 | `OrdersOutboundPage.truth-model` "RP-D14 … no Export action" (render). `OrdersOutboundPage.screen-architecture.contract` "RP-D14: mounts no page-level ExportDrawer or Export CTA" (replaces "keeps the shared ExportDrawer scoped to orders-outbound"). `overview-map-consolidation.contract` W1.2: Outbound `not.toContain('<ExportDrawer')`. | RED 1 → GREEN |
| RP-D15 | `returns-commercial-access` RET-E1 "RP-D15: renders no contextual Export CTA" (render) | RED 1 → GREEN |
| RP-D16 | Dead wiring removed:<br>• Outbound: ExportDrawer import, `exportDrawerOpen` state, `handleExportOutbound`, CTA, drawer mount, and an unused `tier` destructure.<br>• Returns: import, state, CTA, mount.<br>• Obsolete `jest.mock('components/ExportDrawer')` stubs removed from 4 suites. | GREEN |
| RP-D17 | Surviving authorities, unchanged:<br>• `TopnavbarContent.global-reports-l12` (23/23; 4 reports incl. `orders-outbound` and `returns`; locks; footer).<br>• `export-commercial-access` and `returns-commercial-access` contracts.<br>• `ExportDrawer.reports-footer`.<br>• `overview-map-consolidation` Inventory `<ExportDrawer` retained. | GREEN |

## Attempt 3: Workstream B, opening-inventory success lifecycle (UX-D01..D05), not certified

Suite: `tests/unit/ui/wms/OpeningInventoryCutoverCard.success-lifecycle-uxd.test.tsx`, 12 tests. It uses fake timers; there are no real-time waits.

Cases covered:

- displayed with a dismiss control before acknowledgement and expiry;
- dismiss retires the banner and records `shop:7:…` = milestone;
- the dismissal persists across remount;
- an older-milestone acknowledgement does not hide a newer sync;
- tenant isolation (shop 7 vs 8);
- expiry exactly at completion + 24h on first render;
- visible at 24h − 1s, then retires while mounted;
- `completed_at` fallback;
- no timestamp means no invented expiry;
- failed stays visible despite an acknowledgement and 48h;
- pending stays actionable despite an acknowledgement;
- dismissing never calls approve/sync.

RED: 11/12 failed before implementation; 10 behavioural, plus 1 pending control that failed only because the `openingInventorySyncAckKey` export was absent. Failed-state control: passes.

Updated: `OpeningInventoryCutoverCard.test` GRILL-04F.

- Time is pinned inside the fixture's 24h window.
- The "no buttons" assertion is narrowed to "only the dismiss control, no sync/checkbox", which keeps the no-sync-action guarantee.

## Attempt 3 GREEN evidence (2026-12-14)

- 9 frontend suites, 127 tests in total:
  - all 4 Outbound suites, returns-commercial-access, both card suites, WmsOperationsPage.openingInventoryCutover and the L1.2 launcher suite;
  - first run 125/127 (16.6 s): the 2 GRILL-04F failures were corrected as above;
  - card suite rerun 30/30 (3.4 s).
- Contracts (export, returns, overview-map-consolidation): 114/114 (3.1 s).
- tsc: 17, the accepted baseline; none in changed files.
- `git diff --check` clean; `test:config` 0; unmerged 0; staged 0.


## Final CERT-01 — Owner approved 2026-12-14
- Verdict: CERTIFIED.
- Review route: SAME_SESSION_VERIFY.
- RP-D01–RP-D17 and UX-D01–UX-D05 verified.
- OD-1–OD-3 resolved; OD-4 deferred.
- Owner browser acceptance complete.
- Attempt 2 and Attempt 3 regression evidence accepted.
- Legacy and Slice-E synchronization completion timestamp
  semantics verified directly against backend source.
- TypeScript: 17 accepted baseline diagnostics.
- Diff integrity and test ownership checks passed.
- Acknowledgement persistence is browser-profile scoped.
- Missing completion timestamp permits dismissal without expiry.
- Release deferred until L1.3 certification.
- No production certification claimed.
