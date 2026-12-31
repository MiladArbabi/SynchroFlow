> **L1 release status — 2026-12-16:** CERT-01 and CERT-02 complete.
> PR #1368 merged and production SHA `112fa890c9c264627d28e9ae706dee8cf003ae2e`
> deployed successfully. Earlier pending-release statements are historical.
> See the authoritative certification record at
> `docs/evidence/launch-readiness/l1/certification.md`.
> Deferred verification obligations remain binding.

# SF-UX-MAP-CONSOLIDATION-001 — regression contract / RED

Status: proposed engineering regression contract for the owner-ratified [W1–W6 decisions](overview-isometric-map-decision-contract.md). Dispositions below implement those decisions; they do not amend them. Source baseline: `a727f02d662f4adac5387de0cb51cdf99b8e7295`. No production implementation is claimed.

## Existing behavior disposition

Source keys: `OV` = `apps/frontend/src/pages/ft2-pages/OverviewFT2Page.tsx`; `OR` = `.../OrdersFT2Page.tsx`; `IN` = `.../ProductsFT2Page.tsx`; `CAN` = `modules/shared/src/ui/IsometricCanvas.tsx`; `LA` = `apps/backend/src/services/wms/liveActivity.service.ts`; `FP` = `apps/backend/src/api/floor-planning/floor-planning.controller.ts`; `R` = corresponding backend routes. These exact paths are part of each row's source reference.

| Behavior ID | Baseline source / behavior | Disposition | Ratified resolution and implementation constraint |
|---|---|---|---|
| OV-01a | OV `mapContent`, `overview.live_map`, floor loading/error/setup/teaser | RETAIN | W1.1, W6.1–6.9; adapt no-floor to retain non-spatial intelligence. |
| OV-01b | OV `useFloorPlanning`/`hasOperationalFloor`; `LiveMapTeaser` | CONSOLIDATE | W1.1–1.2, W6.3–6.5; sole dashboard map entry. |
| OV-02a | OV `occupancyQuery.data.occupancy` positive-only overlay; FP `httpGetBinOccupancy` | REMOVE | W2.1, W2.9; signed inspection remains. Do not delete FP's legacy response used elsewhere. |
| OV-02b | OV on-hand pulse from `inventoryInspection` | CONSOLIDATE | W2.1–2.7; add available, reserved, products/variants and parent detail from canonical facts. |
| OV-02c | OV `liveActivity`, picker dots, stale grading, idle marker key; LA `pickerPositions` | REMOVE | W3.4–3.5; retain underlying service/alerts for other consumers. |
| OV-02d | OV `stowPending` and `receiveAtDock` by recorded location | RETAIN | W3.1–3.2, W3.8–3.9; units and custody labels remain exact. |
| OV-02e | OV `orderPool`, `allStations`, pack queue, staged/shipped counts | CONSOLIDATE | W3.3, W3.6–3.9, W4.4; distinguish orders, units, batches and tasks; no invented location. |
| OV-02f | OV `problemByLocation`/`problemSummary` | RETAIN | W4.1–4.2, W4.6–4.9; one underlying problem, verified location only. |
| OV-03a | OV `deriveLocationOperationalPresentation`, station presentations, pulse badges | CONSOLIDATE | W4.4–4.10, W5.2–5.5, W5.11–5.13; perspective-specific semantic indicators, normal work not critical. |
| OV-03b | OV location/station selection, Problem Center/Order Flow pinned actions | CONSOLIDATE | W5.6–5.8; detailed layer inspection and contextual existing workflow links. |
| OV-04a | OV marker key, subdued canvas, auto fit, hover focus, hidden controls/pan | CONSOLIDATE | W5.1–5.12; contextual perspective legend and accessible inspection. |
| OV-04b | OV source-specific loading, last-loaded, retry, problem summary and footer | RETAIN | W6.6–6.9; partial failures must not erase unaffected facts. Remove decorative idle pulse under W5.9/W3.5. |
| OR-01a | OR `mapContent`, `orders.live_map`, floor fetch and entry states | REMOVE | W1.2, W1.6, W6.12; no dashboard map UI or map-only acquisition in Orders. Keep unrelated Orders content. |
| OR-02a | OR located picker positions, stale/phase badges, `orderInspectableLocationCodes` | REMOVE | W3.4–3.5; last scan is not current operator location. Do not transpose into Overview. |
| OR-02b | OR active batch phase and picking/packing counts | CONSOLIDATE | W3.3, W3.6, W3.8–3.9; aggregate verified workload without invented location. |
| OR-03a | OR order-work hover/pin and `/orders/flow` action | CONSOLIDATE | W3.10, W5.6–5.8; retain contextual access, omit individual tracking. |
| OR-03b | OR activity failure/retry, batch footer, Floor Planning link | CONSOLIDATE | W6.7–6.9, W1.2; preserve recovery in Overview where fact remains; unrelated Orders routes stay. |
| IN-01a | IN `InventoryIntelligenceView` map slot, `inventory.live_map`, floor/occupancy hooks | REMOVE | W1.2, W1.6, W6.12; keep Inventory state rail, snapshot, Catalog, Costs, Data Quality and `inventory.core` route gate. |
| IN-02a | IN exact-location `inventoryInspection`, signed on hand/available/reserved, variants | CONSOLIDATE | W2.1–2.3, W2.5–2.8; preserve missing versus confirmed zero. |
| IN-02b | IN `parentInventoryInspection` and unknown descendant accounting | CONSOLIDATE | W2.4, W6.5; explicit ancestry, no double count or invented stock. |
| IN-03a | IN Phantom, Fully reserved, unknown state/badges | CONSOLIDATE | W2.5–2.8, W4.10; Phantom discrepancy, fully reserved normal. |
| IN-03b | IN hover/pinned variants, inspection eligibility, no mutation CTA | CONSOLIDATE | W1.4, W2.2–2.3, W5.6–5.8; selection persists and is read-only. |
| IN-03c | IN unknown-stock notice, qualified last-loaded data, retry, Floor Planning link | CONSOLIDATE | W6.3–6.9; preserve source-level recovery and uncertainty. |
| SH-01 | CAN `IsometricCanvas`, `LocationPulse`, operational presentation and selection | RETAIN | W1.3, W5.1, W5.13; page props may change, shared behavior remains for Floor Planning, Pick, Stow, Free Scan, Replacement Finder, display and batch detail. |
| SH-02 | `apps/frontend/src/components/LiveMapTeaser.tsx` and footer | DEFER | W1.6, W6.12; remove only obsolete page-specific usage after checking other consumers; no shared deletion inferred. |

## Boundaries and source availability

- Overview page `mapContent` is the only dashboard canvas owner (W1.1). Remove map composition from OR and the `/inventory` landing composition in IN (W1.2), while retaining Orders/Inventory module routes, tabs, state rails, data snapshots, order details, export, Catalog and all unrelated workflows. The exact module-level layout branches in `modules/order-nexus/src/ui/pages/OrdersModuleFT2.tsx` and `modules/products/src/ui/pages/ProductsModuleFT2.tsx` must be checked before deleting only map-specific props/fallbacks. No route deletion is ratified.
- Needs attention (W4.1–4.11, W5.2–5.3): `useProblemCenter` verified problem-bin location, existing Ops Console/alert severity, Inventory signed discrepancies. Non-spatial problems stay non-spatial. Stock (W2.1–2.11): FP `inventoryInspection` and IN `parentInventoryInspection`; replenishment must use existing actionable source, not a bin-inferred shortage. Operations (W3.1–3.11): LA `receiveAtDock`, `stowPressure.by_location`, `activeBatches`, `awaitingPackUnits`, `packedNotShipped`, `shippedToday`, plus `useOrderPool`. Layout (W5.2): FP `/layout` geometry only. All four are one canvas and mutually exclusive; available evidence is per-source and must be qualified.
- Commercial policy currently declares `overview.live_map` on Overview Growth+, `orders.live_map` on Order Nexus Growth+, and `inventory.live_map` on Products Growth+ (`packages/commercial-policy`, `tests/contract/commercial-policy-engine.contract.test.ts`). Overview `/wms/live-activity` requires `overview.live_map` + `wms:read`; Orders parallel route requires `orders.live_map` + `wms:read` (`apps/backend/src/api/wms/wms.routes.ts`). `/floor-planning/layout` and `/grid/occupancy` require `warehouse.floor_planning` + `floor-planning:read` (`apps/backend/src/api/floor-planning/floor-planning.routes.ts`). Preserve each purchased capability and tenant/action gate; do not broaden or delete endpoint authorization to make consolidation work. Prove permitted and denied role/tier/grant combinations at the real route boundary before implementation claims compatibility.
- Unsupported spatial intelligence: current picker scan is last confirmed location, not current position (W3.4); pack scans lack a location (LA); order-pool, packed/shipped totals and non-spatial exceptions lack per-bin attribution (W3.8, W4.3); `occupancy` is positive-only (FP); capacity percent is a rack-level proxy (OV); no verified per-bin shortage forecast (W2.10–2.11). DEFER these indicators, not the ratified perspectives. No new product decision is required to omit unsupported facts.

## Shortest sufficient verification contract

1. New focused static contract: only Overview owns a dashboard canvas; OR/IN contain no map-only hooks, canvas, teaser or page map prop; unrelated Orders/Inventory exports/routes/rails remain. This is intentionally RED on baseline (W1.1–1.3, W6.12).
2. New focused UI contract at Overview page/composition: four exclusive perspectives, Needs attention default, signed/missing/zero stock and variants/parent aggregation, accurate units versus orders/batches/tasks, no picker/idle markers, accessible hover/pin/keyboard/touch, partial failure and recovery. Implement after stable component seam exists; do not mock away the projection under test (W2–W6).
3. Reuse FP occupancy integration (`tests/integration/floor-planning/bin-occupancy-inventory-inspection.test.ts`), parent aggregation unit tests, commercial-policy engine and existing Overview/Orders route contracts for unchanged server facts. Extend real route tests only if a route or capability boundary changes; canonical disposable DB harness is mandatory for DB evidence (W2, W6.1–6.2).
4. Neighbours: shared canvas selection/pulse/destination-highlight tests and focused Floor Planning, Pick, Stow, Free Scan, Replacement Finder consumer tests. Reuse unchanged evidence; no blanket recertification (W1.3, W5.1).
5. Final HIGH-risk acceptance: exact-revision CI plus LIVE_BROWSER on eligible real roles/tiers, all perspectives, missing/partial floor, stale/failure/retry, navigation and responsive keyboard/touch behavior. No LIVE_BROWSER result is claimed at RED.

Existing Orders/Inventory map commercial-access and inspection tests encode the **old** UI and must not be weakened during RED. At implementation, replace only their superseded assertions with tests of retained commercial rights, removed map acquisition and unrelated page content; preserve independent route and authorization contracts. No DB test is necessary to demonstrate the first frontend RED.

## Implementation attempt 1 evidence — incomplete, not certified

The isolated worktree remains at baseline HEAD `a727f02d6` with unstaged implementation changes. The focused structural contract moved from 4 RED / 2 passing to 6 passing. New `overviewMapStock` unit cases pass (2/2); the targeted Overview map-inspection cases passed 16/16 after preserving problem qualifications. Existing broader frontend neighbours remain RED because many assert the superseded Orders/Inventory map UI or prior Overview single-perspective props. The initial focused neighbour run was 80 failed / 131 passed across 27 suites. Existing commercial-policy/route contracts had 252 passing and four obsolete Orders page-wiring assertions failing; no backend guard changed. Frontend typecheck reported 23 errors, including the pre-existing Products `canViewFinancials` compiled-type mismatch; no new error was emitted in the new Overview files. These results are not certification.

Implementation gaps remain: replace superseded tests with equally strong Overview/preservation assertions; add perspective interaction, partial failure, entitlement real-route and shared-consumer verification; verify the Inventory/Orders landing compositions and browser behavior; and ground the browser acceptance data in the selected environment. Do not treat the current partial source edits as a completed W1–W6 implementation.

## Attempt 2E — Inventory spatial regression reconciliation

Date: 2026-12-14

Baseline: a727f02d662f4adac5387de0cb51cdf99b8e7295

### Disposition

- Signed inspection truth: transferred to Overview Stock.
- Positive-only occupancy authority: retired.
- Exact stock knowledge: distinguished from parent aggregation.
- Compact hover and complete pinned details: transferred.
- Selection, replacement, deselection and close: transferred.
- Fully reserved: retained as normal, not warning.
- Confirmed zero, unknown and Phantom: distinguished.
- Read-only stock inspection: transferred.
- Complete long-SKU variant rendering: verified through real canvas.
- Parent and descendant aggregation: transferred without double counting.
- Unknown parent coverage: corrected.
- Signed descendant discrepancies: retained independently of net totals.
- Unpositioned descendants: included in parent coverage.
- Nested addresses: excluded from standalone unknown-stock count.
- Floor setup shortcut: retained in Overview.
- Inventory export scope: retained in Inventory.
- Inventory map rendering and acquisition: explicitly prohibited.

### Verification evidence

- OverviewFT2Page.stock-inspection.test.tsx: 8/8 PASS.
- overviewMapStock.test.ts: 5/5 PASS.
- ProductsFT2Page.map-inspection-wiring.test.tsx: 2/2 PASS.
- git diff --check: PASS.

The 24 previous Inventory map test failures were reconciled
against the ratified ownership transfer.

This is targeted implementation evidence, not final certification.
Compilation, consolidated commercial verification, remaining availability
scenarios, obsolete wiring cleanup and browser acceptance remain pending.


### Compilation regression gate — 2026-12-14

- Canonical workspace dependency build: PASS.
- Isolated baseline: a727f02d662f4adac5387de0cb51cdf99b8e7295.
- Baseline and current frontend TypeScript diagnostics: identical 17.
- Introduced TypeScript diagnostics: zero.
- Owner ratified existing diagnostics as non-blocking for this initiative.
- Generated artifact ownership: PASS.
- Diff integrity: PASS.

Regression equivalence established; clean compilation is not claimed.


## Attempts 2F–2G — commercial and authorization closure

Date: 2026-12-14

- Commercial, consolidation and availability: 221/221 PASS.
- Original integration selection: 80/82 PASS.
- GH-1222 D4/D5 failures reproduced on exact baseline.
- Existing Problem Center authorization and resolution: 107/107 PASS.
- GH-1222 reconciled against current per-member grant authority: 19/19 PASS.
- Combined original integration selection after reconciliation: 82/82 PASS by evidence reuse.
- Authorized operators retain routine problem resolution.
- Management-only loss decisions remain protected.
- No production authorization changes.
- RLS release gate and disposable database cleanup: PASS.

Resume locked map consolidation roadmap.
No further Problem Center scope expansion.

## Attempt 2K — navigation and stock inspection correction

- RED: focused typed stock projection assertion failed (1 failed, 5 passed) because `LocationPulse` had no table payload.
- GREEN: targeted navigation, lifecycle, commercial, Overview stock and shared canvas selection passed (12 suites, 97 tests).
- Frontend TypeScript diagnostic count remains the owner-accepted 17; no diagnostic points to the changed files. Diff integrity passed.
- FT2 Orders main screens are SideNav children (Order Flow and Outbound). Duplicate page tab bars and the retired Orders Overview child are removed. FT2 legacy redirects and FT1 route branch remain.
- Pinned stock inspection now supplies typed numeric columns and an accessible generic table; compact hover remains bounded. Unknown uses null, signed and zero values remain distinct, and the table retains every supplied row.
- Live expanded, compact, mobile and viewport visual acceptance remains to be performed before certification. This is implementation and targeted verification evidence only.

### Attempt 2K correction / re-verify

- Browser finding: pinned table's `td:first-of-type` selector styled the first numeric body cell as the SKU column, while the heading retained numeric-column geometry. The fixed table now uses a shared four-column `colgroup`, right-aligned numeric cells and headings, tabular numerals, compact spacing, and horizontal containment for long SKUs. Exact-location inspection has a visible authoritative Total row; partial parent sums and unknown cells retain their qualifications.
- Newly targeted RED: 2 failed / 7 passed across navigation and stock projection tests. GREEN after correction: 23/23 across 3 focused suites.
- FT2 main-screen tab bars removed across Orders legacy pages, Inventory, Warehouse, Returns and Purchasing. Page-level capability gates, route guards and the SideNav registry remain. Inventory Intelligence route/disposition is unchanged.
- Browser host was unavailable and no local app server responded at the checked ports. Computed column positions and viewport containment therefore remain unverified in a live browser. Do not claim visual acceptance or certification from the DOM/style tests.
- Expanded affected run after correction: 19 suites / 206 tests passed, including SideNav role navigation, lifecycle, commercial, Overview stock and shared canvas neighbours. Frontend TypeScript remains at the owner-accepted 17 diagnostics; diff integrity passed.
- At this point in the correction, `ProblemCenterAccess.test.tsx` remained RED because its owner/admin assertions still targeted the removed page bar. An automatic approval review rejected a weaker no-navigation replacement. The following continuation preserves the access assertions and resolves the conflict. The Replenishment component-destination assertion was also pending reconciliation at this point.

### Attempt 2K continuation — access and Replenishment closure

- The operator AppLayout intentionally mounts no SideNav. Its WMS page retains the grant-aware Warehouse route bar only for operators, outside execution focus. The Problem Center link is absent while access is unresolved or denied, appears after an authorized grant and disappears after revocation. Owner/admin WMS pages have no duplicate bar; the real SideNav shows their Warehouse children. Direct Problem Center page authorization remains independent of navigation visibility.
- Original `ProblemCenterAccess.test.tsx` assertions: (1) unresolved/denied/grant/revocation of operator navigation retained; (2) owner SideNav Problem Center visibility, canonical click destination and no duplicate bar; (3) admin same; (4) Starter operator route and hidden denied Problem Center link retained; execution-focus navigation suppression retained. Separate real-page role/access and previously verified backend authorization evidence remain applicable. No permission or backend code changed.
- Problem Center and Warehouse focused closure: 6 suites / 50 tests passed. Replenishment baseline `a727f02d6` contained in-module planning CTA literals; consolidation removed that UI. The surviving SideNav retains `/inventory/replenishment` with `demand.forecasting`, the route host retains `/demand/*` compatibility, and alerts retain their canonical deep link. The obsolete module-CTA assertion was transferred to resolved Growth-tier SideNav output; corrected contract passed 9/9.
- Final directly affected selection: 13 suites / 148 tests passed. The previous 23/23, 206/206 and unrelated certified evidence were reused. Browser acceptance remains owner-owned. This is implementation/verification evidence, not certification.

### Attempt 2M.6 — Warehouse browser URL normalization

- Canonical browser destinations and compatibility mapping are centralized in `warehouseBrowserRoutes.ts`. The frontend route host retains aliases and resolves unknown legacy WMS descendants through the existing root fallback. API mount paths, backend-generated notification payloads and mobile source remain unchanged.
- Initial route-normalization RED: 6 failed / 1 passed (provided baseline). Extended RED before implementation: 8 failed / 1 passed. Canonical route registration, redirects, operator restrictions, Problem Center access, execution focus, navigation and independent Analytics Display were included.
- Focused route-normalization suite: 11/11 PASS. Route-host page and redirect suite: 19/19 PASS. Final affected routing, navigation, lifecycle, commercial, Problem Center, execution-focus, display-token and operational-handoff selection: 389/389 PASS across 21 suites. Frontend TypeScript remains at the owner-accepted 17 diagnostics; diff integrity passed. Existing unrelated evidence reused; no certification claimed.
- Retained legacy references are classified as follows: (1) frontend route-host and public-display compatibility aliases, plus normalization and ProtectedRoute checks for persisted links; (2) unchanged `/api/v1/wms/...` API endpoints and mount paths; (3) backend-generated notification destinations and mobile contracts, unchanged and resolved by the frontend on arrival; (4) historical comments and documentation; (5) no unexpected active frontend browser link remained in the targeted scan. The old `/wms/batch/:id` frontend link was replaced with the existing executable Operations `batchId` query handoff instead of discarding its batch context.
- The canonical `/warehouse/analytics/display` remains a separate public token-bound route. Legacy display links redirect with token query, hash and state. No-token display rendering was verified without changing its `/api/v1/wms/analytics/display` data endpoint.
- Owner browser acceptance remains required for authenticated owner/admin/operator roles, Starter fallback, grants and revocation, focus-session continuation, display tokens, mobile/compact navigation and old deep links.


### Attempt 2M.8 — authenticated shell persistence (not certified)

**Audit findings**

| Route | Root cause | Evidence | Disposition |
|---|---|---|---|
| `/warehouse/problem-center` (and legacy `/problem-center` → canonical) | `ProtectedRoute` (wraps `AuthenticatedAppShell`) replaced its children with a status box while the PC grant was unresolved, and with `<Navigate>` on denial, which unmounted every shell provider | RED: shell probe unmounted on Operations → Problem Center for owner/admin/operator; the guard queried PC access | Fixed: `ProblemCenterAccessBoundary` around the PC route inside `LifecycleRouteHost`; guard keeps auth and operator role admission only |
| Overview, Orders, Inventory, Warehouse, Returns, Purchasing, Settings, Team | No page-specific boundary above the shell. `ShopLifecycleGate`/`EntitlementBoundary`/`LifecycleGuardedApp` block only on boot (`isBooting`, `hasResolved` only go false → true). Lazy `Suspense` lives inside `LifecycleRouteHost`, below `AppLayout`. No route-keyed providers | Source audit | Legitimate; no change |
| Operator on a non-admitted path | `ProtectedRoute` role redirect (`<Navigate>`) | Source audit | Legitimate denial boundary (deny path only, not ordinary navigation); unchanged |
| Upgrade/PostTrial → `/settings/billing` | `window.location.href` full document load | Source audit | Commercial conversion path, outside ordinary navigation; not changed (scope) |

**Evidence**
- RED: `ProblemCenterAccessBoundary.shell-persistence.test.tsx`, 10/10 failed (4 behavioural shell-unmount/guard-query failures, 6 missing boundary).
- GREEN: 11 suites, 154/154 tests (new suite, ProtectedRoute role admission, LifecycleRouteHost phase authority, ProblemCenterAccess, warehouse route normalization, AppLayout role-shell/warehouseFocus, WmsFT2Page warehouseFocus, replenishment routing, WmsAnalytics availability, inventory live-map commercial access).
- Adjusted contracts: I1 denial moved from ProtectedRoute to the boundary suite; normalization source contract now pins the boundary wiring; LifecycleRouteHost test mocks granted access.
- 5 suites (commercial-readiness-gh1209, stow-floor-commercial-access, AppLayout.responsive-wsux01-s5, pack-problem-center-integration-001, ProblemCenterPage.pack-unified) were already failing. None of them imports a changed module.
- tsc: 17 diagnostics (baseline). `git diff --check` clean. 389/389 Warehouse migration evidence reused.
- Browser acceptance pending.

### Attempt 2M.9 — failure provenance (correction to 2M.8)

The baseline a727f02 was exported in isolation with `git archive`, with baseline-relative workspace links. Result: 79/79 passed; current: 60/79. All 19 failures were INITIATIVE-INDUCED, not pre-existing. 2M.8's "pre-existing" meant only "not caused by 2M.8".

### Attempt 2M.10 — regression closure and document-reload audit (not certified)

**Internal document-navigation audit** (authenticated `apps/frontend/src`, `modules/*/src`; raw anchors, `component="a"`, `window.location.*`, `window.open`)

| Location | Destination | Disposition |
|---|---|---|
| `PackCycleDetail.tsx:494` (Problem Center) | `/warehouse/operations?warehouseFocus=count` | CONFIRMED defect, fixed: `component={RouterLink} to` |
| `DemandModuleFT2.tsx:120` (Replenishment) | `/suppliers-portal/sourcing?…` (dynamic) | CONFIRMED defect, fixed: `component={RouterLink} to` |
| `UpgradePrompt` (×6), `PostTrialInterstitial` (×2), `AddSeatsModal`, `BillingSettings` (Connect Shopify ×2) | `/settings/billing`, `/settings/connections` | Internal same-tab reloads in commercial/billing flows. Intent undocumented. NOT changed, owner decision needed |
| `FulfillmentQueuePage`, `ReleaseQueuePage`, `BlockedOrdersPage` | `/warehouse/operations?batchId=…`, `/orders/pool`, `/fulfillment` | Unmounted (no importers); not changed |
| `CashFlowModuleFT2`, `FinancesModuleFT2` | `/orders…`, `/inventory/items`, `/settings/carriers`, `/finances` | Routes disabled in FT2; not changed |
| `axiosConfig` `/login`, Shopify OAuth `location.assign`, `window.open`, external/PDF/download anchors | external, auth or download | Legitimate; preserved |

**RED → GREEN**
- RED (raw anchors): `pack-problem-center-integration-001` recount link and `replenishment-screen` "Review sourcing": `fireEvent.click(link)` returned `true` (default not prevented, so the document would load); expected `false` plus an in-app location change. 2 failed / 43.
- GREEN: both default-prevented; the router location becomes the exact destination with query preserved.

**Fixture/test corrections (2M.6 canonical contract)**
- gh1209: start route `/warehouse/operations`. Location assertions are now exact (`textContent toBe`) instead of substring: locked click stays `/warehouse/operations`; PC and Floor Planning go to `/warehouse/problem-center` and `/warehouse/floor-planning`.
- AppLayout s5: focus cases moved to `/warehouse/operations`; added legacy case: a `/wms` focus URL is not itself a focus route (normalized upstream).
- pack-PC-integration: router-wrapped harness; canonical recount href plus in-app navigation assertion.
- pack-unified: Where route `/warehouse/operations`; exact `?packBatchId=` destination.
- stow-floor: authenticated-owner `useAuth` mock (same shape as routing suites). Mount moved to canonical `/warehouse/*`, entering via the index route: a second legacy-fixture cause, previously masked by the auth crash.
- replenishment-screen: added the in-app navigation regression.

**Verification**
- Five suites: 80/80 (79 original + 1 legacy case).
- Targeted frontend: 19 suites, 236/236 (includes the 2M.8 selection, PC suites, replenishment, focus, routing, authorization).
- Contract: 5 suites, 75/75.
- tsc 17 (baseline). `git diff --check` clean. `test:config` (generated artifacts + Jest ownership) exit 0, UNOWNED=0, MULTI_OWNED=0.
- Flake: `ProblemCenterPage.shortage-entry-1337` failed once under parallel load (message not captured). It passed 6/6 ×2 in isolation and in a full rerun.
- Browser acceptance pending.

## Attempt 2N — initiative certification evidence (REVIEW/VERIFY outcome, CERT-01)

Review route: `SAME_SESSION_VERIFY` (REVIEW-ROUTE-01).

**State:** branch `feat/launch-readiness`; HEAD = baseline `a727f02d6` = locally known `origin/main` (not re-fetched); 0 commits ahead. The entire initiative is uncommitted: 83 modified, 6 deleted, 13 untracked; 0 unmerged.

**Scope reconciliation:** every changed path maps to W1–W6 (65 resolutions incl. W1.7), Warehouse URL normalization (2M.6), shell continuity (2M.8) or regression closure (2M.10). No backend, API, DB, permission or dependency change; `apps/backend` and `packages` diff is empty. Test-only `tests/integration/wms/warehouse-role-boundaries-gh1222.test.ts` targets the existing `problemCenterAccess.service`, covered by 2F–2G GH-1222 19/19 and integration 82/82.

**Evidence applicability:** after the last full targeted run, only this document changed. No source, test or fixture has changed since the 2M.10 evidence, so all recorded evidence applies to the final tree.

**Evidence (per selection, not summed — selections overlap):**
- W1–W6 targeted: per earlier sections.
- Commercial/consolidation 221/221; integration 82/82; Problem Center authorization 107/107; GH-1222 19/19.
- Warehouse URL normalization 389/389; 2M.8 shell 154/154.
- 2M.10: five suites 80/80 (baseline 79/79); targeted frontend 236/236 (19 suites); contract 75/75 (5 suites).
- Shell persistence: RED 10/10 → GREEN. Document reload: RED 2 → GREEN.

**Owner browser acceptance:** 9/9 PASS, as reported by the owner. The consolidated 2M.8/2M.10 checklist listed 10 items (a–j). Which 9 were run has not been recorded; the owner confirms this at approval.

**Final integrity (2N):** `git diff --check` clean; untracked text files (13) free of trailing whitespace and conflict markers; `test:config` (generated artifacts + Jest ownership) exit 0, UNOWNED=0, MULTI_OWNED=0; tsc 17 (accepted baseline, reused from 2M.10 — no source change since).

**Not yet satisfied (RELEASE stage, not certification):** commit and PR CI (change-aware selection); exact-SHA comprehensive release certification (CI/CD D07); fresh main sync / ship lineage (FLOW-01, SHIP-03); production certification level `LIVE_BROWSER` (CERT-02). Tested is not certified; certified is not shipped.

## L1.1 / L1.2 targeted regression consolidation — 2026-12-14 (test-only)

Trigger: L1.2 RED exposed L1.1 legacy-URL expectations outside every L1.1 selection, so the 2N evidence was incomplete for these suites. The aborted 92-suite legacy sweep was not repeated.

**Method:**
1. Static classification of 237 legacy-literal test lines (53 assertions, 115 mount/drive, 69 other).
2. One run of the 19 asserting suites.
3. Line-scoped corrections taken from failure stack lines; no blanket replacement.

**Before:** 19 suites / 522 tests, 47 failed in 17 suites (1 = intentional L1.2 RP-D07 RED).

**UPDATE (meaningful behavior, obsolete expectation; 18 files, ~60 lines).** Legacy → canonical with identical identifiers, query and focus. Guarantees unchanged: exact job / receive / return / count / batch identity, exactly-once navigation, execution focus, alert destination-loss protection.
- Overview: `mapInspection` ×3, architecture contract, `ops-console-wiring`, `operationalPresentation-wiring`.
- Suppliers Receive: inline-start-s3 ×6, receive-resume-gh1245 ×3, next-step, assignment-s2, split-view-s4.
- `ReceiveDispatchAssignment` (vacuous negative restored).
- Orders: `OrderDetailModal.redesign-1053`, `OrderDetailModalBody.returned-undelivered` ×2.
- `PickFocusHandoff` ×2; `global-return-launcher-s8`.
- Ops Console: `ops-console-surface` ×19, incl. the frozen alert table (renamed by 2M.6) and a vacuous `not.toHaveBeenCalledWith('/wms')`; `ops-console-now-v1-alert-deep-link`.
- `alert-deep-link-reconciliation-conflict` ×2.
- Fixture mounts: RC03 and `FreeScanPage.rc06b` mounted `WmsFT2Page` at `/wms/*`, a path production never mounts (legacy → `LegacyWarehouseRedirect`). Now `/warehouse/*`, with `/wms` → `/warehouse/operations` and `/wms/free-scan` → `/warehouse/free-scan`.

**RETIRE (2 assertion groups; no suites or tests deleted):** RC03 page tab-bar font-weight checks (owner `Operations` 600; Starter `Free Scan` 600 / `Operations` 400). Superseded by L1.1's removal of the duplicate owner Warehouse bar (SideNav-only). Surviving coverage: RC03 SideNav `Mui-selected` and TopNav breadcrumb in the same tests; `ProblemCenterAccess` "no duplicate Warehouse bar".

**RETAIN:**
- `ops-console-model` (route-agnostic; `/wms` is a stub value) and `warehouse-role-navigation-gh1222`.
- Legacy-compatibility suites `warehouse-route-normalization`, `ProtectedRoute.role-admission` and `LifecycleRouteHost.phase-route-authority` (legacy `/wms…` redirects with query, hash and state). Unchanged.
- Backend `sla-treatment` (backend still emits legacy deep links; frontend redirects).
- Architecture-contract renderer negatives (`not.toContain('/problem-center')` still excludes canonical substrings).

**CONSOLIDATE:** none proven.

**RETIRE candidates (owner decision, not deleted):** 6 `OrdersModuleFT2.*` suites plus the `OperationalContextShell` contract reference. They test a component no longer mounted anywhere since `OrdersFT2Page` was deleted (W1.7). Deletion needs a per-guarantee successor map and a decision on the dead component itself.

**After:** 22 suites / 548 tests (+ FreeScanPage.rc06b, 2 alert-deep-link). 546 passed, 2 failed:
- L1.2 RP-D07 RED (intentional).
- `warehouse-role-navigation-gh1222` B1 intermittent under parallel load: passed 14/14 in the first run and 3/3 isolated reruns; unedited.

`ReceiveDispatchAssignment` also timed out once under load (12/12 ×2 isolated). Runtimes: 62 s before, 50 s after.

**Integrity:** 19 test files changed; 0 non-test files; L1.1 implementation and L1.2 RED byte-identical. `git diff --check` clean; `test:config` exit 0.

**Genuine application defects found:** none. One suspected breadcrumb defect was a misreading of baseline source and is withdrawn.

**Outstanding:** the 115 mount/drive-only lines in about 55 suites were not executed (statically, mostly harmless mount paths); WmsFT2Page legacy mounts were exhaustively checked (2 found, fixed).

### L1.2 Attempt 2 impact on L1.1 (2026-12-14)

- Shared files changed by L1.2: `OverviewFT2Page.tsx` and `OverviewModuleFT2.tsx` (Overview Export removal only, RP-D07/OD-3). Map, inspection and pulse code is untouched.
- Two further L1.1 legacy-fixture drifts surfaced: `OverviewModuleFT2.action-ownership` (approved-route allowlist) and `OverviewModuleFT2.ov-v1-operations-pulse` (Fulfillment/Inbound context). `/wms` → `/warehouse/operations`. Neither was in the earlier consolidation selection.
- Overview map regressions rerun green within the L1.2 neighbour selection: 14 Overview suites, including mapInspection and its architecture contract, plus overview-map-consolidation and the overview-live-map contracts.

## SF-UX-ISOMETRIC-MAP-INTEGRITY-001 — cross-consumer map integrity (2026-12-15)

Baseline HEAD `a727f02d6` (production v882). Decisions MI-D01–MI-D07 are owner-ratified. The guarantees below are binding; earlier assertions that contradict them are retired as listed.

| ID | Guarantee | Regression |
|---|---|---|
| MI-01 | First entry with a placed floor and an unmapped Shopify location renders the live map. The location step accompanies it with its canonical CTA and the Location → Map → Count labels. | `OverviewFT2Page.ops-console-wiring` "unmapped location accompanies an existing floor…" |
| MI-02 | First entry with a placed floor on the Count step shows the canonical opening-count action beside the map. No banner appears once first entry is complete. Without a placed floor the onboarding card is unchanged. | same suite: "opening count accompanies…", "no prerequisite banner…", "unmapped empty floor…" |
| MI-03 | Count setup draws every active placed bin regardless of suggestions. A non-suggested bin is selectable only from a known non-zero truth record outside Problem/quarantine zones, which mirrors `createRecountTask` scope=locations. | `CountSetupDialog.map-integrity-mi` MI-03 |
| MI-04 | Canonical first entry (readiness) shows opening-count guidance in Count setup and suppresses the false "No bins currently need reconciliation". Ordinary reconciliation gets no guidance. A locked step explains its prerequisite without an action. | `CountSetupDialog.map-integrity-mi` MI-04; `CountSetupWithContext.mi-d04` |
| MI-05 | An unresolved grid draws no Count map and claims no empty state. Pick and legacy Problem Bin draw a map only from placed geometry, and Pick only when its target is placed; otherwise the label fallback appears. | `CountSetupDialog.map-integrity-mi` MI-05; `PickSessionPage.location-truth-01` MI-D05; `ProblemBinScanFlow.rc01` MI-D05 |
| MI-06 | Unknown stock (no inspection, or no record) is never selectable or shown as zero. | `CountSetupDialog.map-integrity-mi` MI-06; existing IN-03 Overview/Floor Planning suites reused |
| MI-07 | A successful count commit or opening cutover invalidates Warehouse, location (occupancy, variant bins, bin detail, live activity), stock (catalog, Overview) and readiness authorities through `operationRefreshKeys.ts`. A refused commit invalidates none of them. Suggested bins stay highlighted until selection. | `WmsOperationsPage.openingInventoryCutover` MI-D07; `CountSetupDialog.map-integrity-mi` MI-07 |

- **Retired assertion:** GH-1179 "unmapped location precedes floor setup even when a floor already exists" (it asserted the onboarding card over a placed floor). It is superseded by MI-01; its step-order, CTA-route and no-optional-milestone guarantees are kept in MI-01.
- **Fixture updates (no guarantee weakened):** the Free Scan provider l13-2b/l13-2c, GH-1222 management-CTA and GH-1191 count-exit suites now stub `useWarehouseGridOccupancy` (unknown stock) and a non-first-entry checklist. The new Count host reads those authorities. The Overview ops-console suite's checklist mock now exports `FIRST_ENTRY_COUNT_KEY`.
- **Unchanged and verified correct:** Floor Planning "Verified stock count unavailable" before opening inventory; the entitlement teaser that skips the geometry fetch; Stow and Free Stow placement and destination checks; Find Replacement, Batch and Display sources.

### MI-03A — Suggested-bin eligibility

Preview and suggested count-line selection exclude zero-stock
rows, inactive locations and locations outside the selected warehouse.
Valid negative-stock, unlocated-sale and dormant-stock detection
remain intact. Existing creation-time eligibility safeguards remain
authoritative.

#### MI-03A verification — 2026-12-15

- RED: 4 passed, 1 failed; all three invalid suggestion
  conditions reproduced.
- GREEN: 5/5 passed, Jest 2.688s, runner 70s.
- Shared suggestion query corrected for zero stock,
  inactive locations and warehouse ownership.
- Valid suggestion criteria and creation-time safeguards preserved.
- Backend build and disposable RLS gate passed.
- Database cleanup: zero orphans.
- Implementation verified; owner browser acceptance pending.

### MI-D08–MI-D27 — decision traceability (correction, 2026-12-15)

The MI-D08–MI-D27 audit matrix numbered decisions one by one (for example
"D12 independent states" or "D19 covered by D16/D18"). That numbering was the
audit's own and is **not** authoritative. It is withdrawn. The owner-ratified
meanings are kept below as ratified, by range. A per-ID meaning applies only
where the owner ratified it per ID.

| Ratified range | Ratified meaning | Package |
|---|---|---|
| MI-D08–D12 | Stock product search by name/SKU/barcode; warehouse-wide location highlighting and selected-location filtering; meaningful product identification; compact hover preview versus persistent inspection; independent visual states; scroll-efficient panels. | later package |
| MI-D13–D19 | Optional individually addressable shelf levels; exact-location geometry and workflow targeting; existing hierarchy reuse; correct aggregation and unknown-stock semantics; no automatic inventory redistribution. | later package (migration and identity questions need separate owner approval) |
| MI-D20 | Restore Global Search in the persistent TopNav; remove the redundant Ops Console placement. | Package 1 |
| MI-D21 | Preserve canonical entity destinations, permissions, keyboard shortcuts, route state and scanner ownership. | Package 1 |
| MI-D22–D26 | Canonical hierarchical addresses (e.g. A-01-PICK-02-B-02); optional hierarchy; consistent operational instructions and printed labels; unambiguous scan resolution; backward compatibility. | later package |
| MI-D27 | Compact Global Search category pills (All, Products, Orders, Locations, Batches) filtered at the backend source; bounded results; no bulk database downloads. | Package 1 |

### Package 1 — MI-D20 / MI-D21 / MI-D27 guarantees (2026-12-15)

| ID | Guarantee | Regression |
|---|---|---|
| MI-D20 | There is exactly one Global Search instance and it lives in TopNav (rendered by `OpsConsoleButton`). Ops Console renders no search input. Cmd/Ctrl+K focuses it without opening Ops Console. | `ops-console-surface` "Ctrl+K (non-macOS) focuses TopNav search…", "Global Search is one TopNav instance…", "fresh (#1160)…"; `ops-console-global-search` "…renders no second search in Ops Console" |
| MI-D21 | Order, Batch and Variant results open the canonical in-place inspection (`useEntityInspection`) and keep the route. A Location result opens the existing Floor Planning inspection for that exact location. Location discovery uses that destination's gates (FT2, `warehouse.floor_planning`, `floor-planning:read`). Search is suspended (disabled, cleared, no request) and Cmd/Ctrl+K stands down while Free Scan or Warehouse execution owns the scanner. Cmd/Ctrl+K also stands down while a modal is open. | `ops-console-global-search` (destinations, Batch→Order handoff, MI-D21 suspension); `ops-console-surface` "Cmd/Ctrl+K stands down…"; `FloorPlanningModuleFT2.search-location-mi-d21`; `global-search-categories-mi-d27` permission case |
| MI-D27 | Pills filter at the backend source through the single `type` contract, before the six-result cap. The cache identity carries shop, user, session generation and category. Location results use existing identities (code and barcode), are tenant-scoped and exclude warehouse roots. Batches stay active-only. | `global-search-categories-mi-d27` (4); `useGlobalSearch.mi-d27` (4); `ops-console-global-search` MI-D27 pills |

- **Retired assertions (superseded placement, MI-D20):**
  - "Ctrl+K while closed opens the console with search focused" and "Cmd+K on macOS opens into search": Cmd/Ctrl+K now focuses TopNav search and the console stays closed.
  - Ops Console search-panel assertions ("…without closing the console", "ops-console remains behind the modal", "Search stays visible but passive" inside the rail).
  - The exact TopNav source pattern `<OpsConsoleButton alerts={allInbox} />` is relaxed to allow the `searchLocationsAllowed` prop.
  - Each surviving guarantee (keyboard, Escape, idle caret, bounded results, destinations, focus-on-request only, Spotlight withdrawal) is re-asserted against the TopNav instance.
- **RED (expected TDD):**
  - Backend: 3 of 4 new cases failed (category ignored, no location source, no permission gate). The active-batch case passed and protects existing behaviour.
  - UI: 9 failures, plus the retargeted suite could not load because `GlobalSearch` was absent.
  - Floor Planning: 1 of 2 failed; the unknown-code case is a protecting guard.
- **GREEN:**
  - Disposable integration 8/8, zero orphans.
  - Targeted UI 199/199.
  - Neighbouring suites 270/270, plus Floor Planning UI 220/220.
  - Backend `tsc` 0 errors.
  - Frontend: none of the remaining errors is in a touched file except one at `FloorPlanningPage.tsx`. That one comes from the stale git-ignored `modules/floor-planning/dist` declaration; the module source typechecks clean.
- Owner browser acceptance pending.

### Package 1 — Final automated verification (2026-12-15)

- MI-D20, MI-D21, MI-D27: implementation and automated verification complete.
- MI-D21 final corrections: delayed selection, hidden location visibility and permission-aware accessibility.
- Targeted RED: 3 expected failures, 25 passing.
- Targeted GREEN: 28/28 PASS, 4.674s.
- Ops Console surface: 158/158 PASS, 10.897s.
- Floor Planning build: PASS; stale declaration diagnostic resolved.
- Frontend tsc --noEmit -p apps/frontend/tsconfig.json: 17 accepted baseline diagnostics; no Package 1 diagnostics.
- Diff integrity: PASS.
- Previous Package 1 verification evidence retained; overlapping counts not aggregated.
- Owner browser acceptance deferred to consolidated verification after Package 4.
- No staging, commit, deployment or certification.
- Proceed to Package 2 only.

### Package 2 — MI-D22–MI-D26 hierarchical addressing (2026-12-15)

Ratified A2/A3 applied:
- A2: there is no change to inventory identity.
- A3: the canonical address is DISPLAY only. `location_code` stays the immutable identity, and the scan identity stays the existing label authority.

There is no migration, renaming, redistribution or new stored field.

| ID | Guarantee | Regression |
|---|---|---|
| MI-D22 | There is one formatter, `@lasyncro/shared` `contracts/location-address.ts`. Segments come only from explicit parent links; the warehouse root is excluded. An already-prefixed segment is never repeated. Case and structure are preserved, and flat locations keep their own code. Missing parents and cycles are handled safely. New child-position suggestions use the canonical `<parent address>-B-NN`, skip used codes and barcodes (since CA-5 also used addresses), and stay editable. The Stow `describeLocationPath` and CanvasEditor `suggestPositionCode` walkers are replaced by this formatter. | `tests/unit/services/location-address.mi-d22` (8); `CanvasEditor.childPositions` |
| MI-D23 | The full address is shown where operational precision matters: Floor Planning inspection header, the Pick Location step, Stow directions (`Address …`) and search results. The Pick heading, scan fields and "Scan …/Placing into …" prompts keep the scannable code. Compact map labels keep the short code. | `FloorPlanningModuleFT2.address-mi-d23` (4); `PickSessionPage.location-truth-01` MI-D23; `StowSessionPage.map-ux-stow-ux-01` |
| MI-D24 | **Superseded in part by CA-1, CA-2 and CA-11 (2026-12-29):** the barcode encodes the printed address, there is no SCAN line, and bars under 0.25 mm refuse the format. Was: Labels (single bin, lane placard, every sheet format) print the full address. The barcode still encodes `barcode ?? location_code`. A separate `SCAN <identity>` line appears only when the address is not one of the location's identities. If the address cannot fit, the label falls back to the legacy code caption, never clipping. | `location-address-labels-mi-d24` (single, zebra-4x6, avery-5160, override); `barcode-print` (GH1305 overrides); `warehouseLabelPdf.geometry` |
| MI-D25 | Existing labels and identities still resolve exactly. **Superseded in part by CA-3 (2026-12-29):** the full address now resolves to the internal code; it was "a generated address never resolves". Labels encode it since slice 2. Flat and merchant-prefixed locations print exactly one caption, as before. | `location-address-labels-mi-d24` resolver and flat cases; `location-identity-1305` |
| MI-D26 | Configuration, inspection, search, labels, Pick and Stow all use the same formatter. The backend reads ancestors with one bounded, tenant-scoped recursive query (`loadLocationAddresses`). | the suites above; `global-search-categories-mi-d27` |

- **Retired assertions (superseded by MI-D22/D23):**
  - GH-1305 S3B suggestion values `…-NN` became `…-B-NN`; the ancestry, no-repeat, editability and collision guarantees are kept.
  - Stow "Found in LANE-1 › SHELF-2" became "Address LANE-1-SHELF-2-BIN-A"; the root is still excluded.
  - The Floor Planning inspector breadcrumb `root / parent` became the warehouse context plus the full address heading.
- **RED:**
  - Unit/UI: 15 failed. The flat-location and compact-label cases passed and act as guards.
  - Integration: 5 of 9 failed. The flat/prefixed label and resolver cases passed and act as guards.
- **GREEN:**
  - Unit/UI: 82/82.
  - Integration: 6 suites, 44/44, on the disposable runner, `TEST_DB_CLEANUP_OK`.
  - Label geometry: 25/25.
  - Neighbours: 52 suites, 779 tests. Three suites (CanvasEditor marquee, CanvasEditor s2c, Free Stow canonical shell) timed out under parallel load and then passed in isolation (22/22, 28/28, 9/9).
  - Backend `tsc`: 0.
  - Frontend `tsc -p apps/frontend/tsconfig.json`: 17, equal to the accepted baseline, none in a touched file.
- Owner browser and physical-print acceptance pending.

### Package 2 closure — MI-D22–MI-D26 outstanding guarantees (2026-12-15)

Decision numbering is unchanged. Earlier Package 2 evidence still stands. Every addition below goes through the one shared authority, `modules/shared/src/contracts/location-address.ts`.

| Guarantee | Gap found | Correction |
|---|---|---|
| MI-D23 Free Stow | Current/New location, direction line and map note showed the bare code | `formatLocationAddress(code, floorZones)`; scan input and recovery identities unchanged |
| MI-D23 Replacement Finder | Rows named by bare code | Row label and map button name use the address of `floor`; row testids, take actions and selection stay keyed by `location_code` |
| MI-D23 Counting (Reconcile Inventory) | Bin progress showed only the code | The code stays the scan target; an "Address …" line is added when it differs (`floorZones` = the WMS grid locations) |
| MI-D23 Reconcile review | Discrepancy lines showed the code | The address is shown when floor data is present |
| MI-D26 Global Search | A displayed address (e.g. `A-01-PICK-02-B-02`) found nothing, because only code/barcode were matched | Bounded, tenant-scoped address step. Seeds are locations whose own code occurs in the query (≤24) plus their direct children (≤60). They are formatted by the shared loader, and kept only if the address contains the query, within `SOURCE_LIMIT`. The resolver and scan identities are unchanged |
| MI-D24 Print preview | Preview captioned the code while the PDF printed address + SCAN line | Preview items carry `caption = address` and `scanLine`, mirroring `warehouseLabelText`; the symbol is still `barcode ?? location_code` |
| MI-D24 Long addresses | The 4×2in bin label and the lane placard silently reverted to the code when the address did not fit one line | Two-line wrap at a `-` segment boundary (most balanced split) within the same dimensions; the code-only fallback is used only if even two lines cannot fit |

**Physical-format constraint (owner decision):**
- A4 sheet cells (Avery 5160) have no vertical room for a second caption line.
- A 62-character address prints at 5.1 pt. Addresses longer than about 65 characters fall back to the code caption.
- The encoded identity stays correct in every case.

**Housekeeping:**
- The separate `useRef` import in `FloorPlanningModuleFT2.tsx` was merged into the main React import.
- The Package 1 `consumedInspection` effect and its regressions were preserved.

**RED (closure):**
- Consumers: 4/4 failed.
- Search (PostgreSQL): 3/3 failed, with the 9 earlier cases passing.
- Preview parity: 1/1 failed.
- Long bin label: the pre-fix PDF dump drew only `BIN-0001` at 18 pt.

**GREEN:**
- Affected unit/UI: 22 suites, 315 tests. Seven Counting/Pick suites timed out under parallel load (42–69 s); run in band they pass, 112/112.
- Long-address label unit: 3/3.
- PostgreSQL (`scripts/ci/local-integration.sh`): 6 suites, 47/47, 121 s, `TEST_DB_CLEANUP_OK=zero_orphans_baseline_preserved`.
- Backend `tsc`: 0.
- Frontend `tsc`: 17 (baseline), none in a touched file.
- Generated hierarchical labels were rasterised and inspected: short single, long single (wrapped), Zebra 4×6 and Avery 5160.

Browser and physical-print acceptance are consolidated after Package 4.

### Package 2 final closure — MI-D24 format compatibility, MI-D26 exact address discovery (2026-12-15)

This supersedes the closure note above on two points:
- the "falls back to the code-only caption" behaviour;
- the Avery 5160 "owner decision" constraint.

Decision numbering is unchanged.

**MI-D24 — one fit decision (`warehouseLabelPdf.service.ts`)**
- Every caption is planned once, from the embedded Helvetica-Bold metrics and the existing geometry:
  - `planBinLabel` (4×2 label, two-line wrap);
  - `planLaneTitle` (A4 placard);
  - `planSheetCaption` (A4 fixed cells and thermal).
- Generation draws exactly that plan.
- `assessWarehouseLabelFormats` asks the same planners for every selected label and every format.
- A label whose full address cannot be printed is **rejected** with `LabelFormatIncompatibleError`, before any barcode is drawn. The code is never substituted.
- A mixed selection with one incompatible label rejects the whole sheet, so there is no partial print.
- Legacy labels (address === location_code) keep their exact prior behaviour.
- The barcode payload (`barcode ?? location_code`) and product labels are unchanged.

**MI-D24 — HTTP**
- `POST /floor-planning/zones/print-compatibility`, behind the same guards as print, returns `{ formats: { [formatId]: codes } }`.
- Batch print returns 422 `LABEL_FORMAT_INCOMPATIBLE` with `incompatible` and `compatibleFormats`.
- Single print generates inside its transaction, so a 422 leaves `last_printed_at` unchanged.

**MI-D24 — preview**
- `PrintPreviewPanel` takes `onCheckFormats`: one server check per selection, covering every selected id, including labels beyond the first sheet.
- Print is disabled while the check runs and while the chosen format is incompatible.
- The panel lists the affected locations and offers "Use <format>" buttons for compatible existing formats.
- When no format fits, it says so.
- A failed check does not block printing, because the server still rejects.
- The single-label rail and the batch `submitPrint` map 422 to guidance.

**MI-D26 — exact address discovery (`search.service.ts`)**
- A displayed address always ends with the location's own code at a `-` boundary. Exact candidates are therefore the codes equal to a segment-suffix of the query.
- That set is bounded only by the query's own segments, with no seed or candidate limit.
- Each candidate is confirmed by the shared formatter (case-insensitive).
- Confirmed exact matches are placed ahead of the `SOURCE_LIMIT` cut.
- Candidates carry `addresses`. `searchRanking` ranks an exact address as `match: 'exact'`, directly after exact identifiers and above prefix/text matches.
- Addresses are never identifiers, and the resolver is unchanged.
- Partial address discovery keeps its bounded seed/children step.

**RED:**
- Label service: 5 of 9 failed against the pre-change service; the 4 that passed are guards.
- Preview guard: 3/3 failed.
- Ranking: 2 failed; the third case (identifier outranks address) is a guard.
- Search (PostgreSQL): integration cases were authored after implementation. Their detection was proven by mutation: with the exact step disabled, 2/2 failed.

**GREEN:**
- Unit/UI: 10 suites, 107/107, run in band, 10 s.
- PostgreSQL (`local-integration.sh`): barcode-print, mi-d24, global-search-api, categories-mi-d27; 40/40 in 90 s; `TEST_DB_CLEANUP_OK`.
- Backend `tsc`: 0.
- Frontend `tsc`: 17 (baseline), after rebuilding the git-ignored `modules/floor-planning/dist` declarations.

### Package 3 — MI-D08–MI-D12 contextual product search and map interaction (2026-12-15)

The Package 2 final closure is recorded above. Package 4 items (vertical levels, migration) are untouched.

| Decision | Resolution |
|---|---|
| MI-D08 | `modules/shared/src/contracts/location-product.ts` is the one matcher. It matches name, variant or SKU (substring, case-insensitive) and supplier/LSP barcodes (exact). It reads only exact-location inventory records: fully reserved, zero and negative records still match, and an unknown location never does. Floor Planning has a "Find product" search over the inventory inspection it already loads (no new request). Matches are marked on the map, and the selected location's Contents are filtered ("k of n items match", Show all). The product-location deep link (`variantFocusBins`, previously destructured nowhere) is restored through the same channel and can be dismissed. The available-stock lookup authority is unchanged. |
| MI-D08 data | The occupancy route's additive `inventoryInspection` variants now carry `barcode` and `lasyncro_barcode`. The legacy positive-only `occupancy` shape is unchanged. |
| MI-D09 | `productDisplayName` gives "Product · Variant" (Shopify "Default Title" and repeats dropped) and never the SKU. `productStockLabel` adds the actual SKU, labelled "SKU …". Overview and Products (`overviewMapStock`) previously used `sku ?? variant_title`, which named a variant title where the SKU belongs, under an "SKU" column. They now use a "Product" column and the shared label, and the variant-count row is renamed "Items". The Floor Planning rail shows name, "SKU …" and reserved units. |
| MI-D10 | Hover is compact and ephemeral: address, on hand / available, at most 3 product names (matches first), no table (`floorPlanningHoverPulses`). The selected location gets no hover card, because the rail is the persistent, searchable, interactive selection. Overview/Products keep their compact hover and pinned detail. |
| MI-D11 | `IsometricCanvas.searchMatchCodes` is its own channel: an ink pin marker plus dimming of non-matching bins. It never uses the selection outline (accent dashed), the status ring (operational colours, including azure) or the hover stroke. All three stay intact on a matched bin. Absent means rendering is unchanged, so Pick/Stow destination highlighting, Reconcile selection and the overlays are untouched. |
| MI-D12 | The rail stays a side column with its own scroll area and pinned actions, so the map stays fully visible. Search-filtered contents and compact rows reduce scrolling. |

**Retired assertions (superseded by MI-D09/MI-D10, quantities unchanged):**
- `overviewMapStock.test`: "SKU" column → "Product"; SKU-as-label rows → shared labels; hover preview label → product name.
- `OverviewFT2Page.stock-inspection`: "SKUs" → "Items"; SKU-only row labels → `Product … · Variant … · SKU …`.
- Occupancy integration POSITIVE-A and METADATA-A: extended with the additive barcode fields.

**RED:**
- Shared contract: suite failed (exports absent).
- Canvas: 2 of 3 failed; the absent-prop case is a guard.
- Overview projection: 3 failed. The new MI-D09 case was masked by a test-nesting error; it fails by construction against the old `sku ?? variant_title` label.
- Floor Planning UI: 10 of 15 failed. The 5 pulse-builder cases are new pure code.
- Occupancy (PostgreSQL): 1 failed (POSITIVE-A).

**GREEN:**
- Affected unit/UI: 27 suites, 210/210, in band, 17 s. Includes every canvas suite, every `FloorPlanningModuleFT2.*` suite, Overview, Products, the spatial workspace, and the new suites.
- Occupancy integration: 8/8, 76 s, `TEST_DB_CLEANUP_OK`.
- Backend `tsc`: 0. Frontend `tsc`: 17 (baseline).
- Git-ignored shared and floor-planning dists were rebuilt for type and frontend-Jest resolution.

Owner browser acceptance is pending.

### Package 3 closure — MI-D08–MI-D12 outstanding guarantees (2026-12-15)

**1. Overview Stock search (MI-D08)**
- The Stock perspective has the same "Find product" input, using the shared matcher and the `inventoryInspection` already loaded. No new request.
- Matches are marked through `IsometricCanvas.searchMatchCodes`.
- The pinned location's item list is filtered by the same input: a "Search · k of n items match" row is shown. Location totals stay the location's truth.
- Hover previews put matches first.
- The search applies to Stock only. Leaving Stock removes it from the map.
- Not added to task-based operational maps.

**2. Truthful semantics**
- `classifyProductMatches` / `describeProductMatches` (shared) classify each placed location from its matching records:
  - in stock;
  - fully reserved (on hand, none available);
  - negative (signed discrepancy, which takes precedence);
  - recorded at zero: **not marked** and described "recorded at zero, not marked";
  - unknown: placed bins with no record.
- Frames and unplaced records (e.g. the warehouse root) are not results.
- Missing stock data reads "Stock information unavailable".
- Floor Planning uses the same classifier. Its earlier "N locations hold a match" wording counted zero records as presence, and was retired.

**3. Deep link vs search**
- The product deep link keeps the existing available-stock endpoint (`/variant/:id/bins`, `available_quantity > 0`) and its consumers.
- Its status now states its scope: "N locations with available stock for the linked product · reserved, zero and negative records are not included — search the product to see them".
- For the same product, the deep-link set equals the search's "with stock" class. Fully reserved, negative and zero records appear only through the search, with explicit labels.

**4. Channel independence**
- Renderer: the search marker coexists with the selection outline and the status ring (`IsometricCanvas.search-match-mi-d11`).
- Overview: with search plus selection on a phantom location, the canvas receives `searchMatchCodes`, `selectedLocationCode`, the critical `operationalPresentation` and `enableHoverFocus` together.
- Floor Planning: hover cards omit the selected location (the rail owns it).

**RED:**
- Classifier: suite failed (exports absent).
- Floor Planning: 6 of 16 failed (wording, zero-record marking, deep-link scope).
- Overview: 4 of 4 new cases failed.

**GREEN:**
- Targeted: 54/54.
- Affected unit/UI: 35 suites, 286/286, in band, 20 s. Includes every `OverviewFT2Page.*` suite, every canvas suite, every `FloorPlanningModuleFT2.*` suite, and Products.
- Backend `tsc`: 0. Frontend `tsc`: 17 (baseline).
- Earlier PostgreSQL evidence (occupancy 8/8) is reused: no backend change in this closure.

Browser acceptance is pending.

## Package 4 — addressable rack levels (MI-D13 … MI-D19, A1–A3)

| ID | Guarantee | Authority | Regression |
|---|---|---|---|
| MI-D13 | `rack_levels` stays decorative geometry. A level is a storage position only when a child bin location claims it via nullable `warehouse_locations.rack_level` (0268). Parent must be a same-tenant bin/shelf with `rack_levels >= rack_level`; one location per (shop, parent, level); the level must be a bin. | DB trigger `guard_rack_level_0268`, partial unique index, CHECK; controller maps `LOCATION_RACK_LEVEL_INVALID/CONFLICT/IN_USE/STOCKED` to 409 and bounds to 400 | `tests/integration/floor-planning/rack-level-positions-mi-d13.test.ts` |
| MI-D13 | Geometry cannot orphan levels: `rack_levels` cannot drop below (or be cleared under) a claimed level, and the parent cannot stop being a rack; a stocked level cannot change level or parent. | same trigger | same |
| MI-D14 | Levels are ordinary locations: same codes, immutability, labels, barcodes and resolver. No new identity model. | existing hierarchy, label and identity authorities | same (scan resolves the exact level) |
| MI-D15 | Optional: every existing row keeps `rack_level = NULL`; decorative racks and flat bins are unchanged and freely editable; unlevelled nested children stay valid. | 0268 is additive; no backfill | same; `rack-levels.mi-d13.test.ts` |
| MI-D16 | Addressable levels render as identity-bearing slices (`data-rack-level-code`) of the host rack; decorative slices carry no identity. Click/keyboard selects the exact level; selection and search highlight the exact slice; a level match keeps its host undimmed. Map search scope = placed bins + addressable levels of placed racks (`mapSearchLocationCodes`), shared by Floor Planning and Overview Stock. | `contracts/rack-levels.ts`, `IsometricCanvas` | `IsometricCanvas.rack-levels-mi-d16.render.test.tsx`, `rack-levels.mi-d13.test.ts` |
| MI-D17 | Scanning, counting and fulfilment keep exact location identities: a level resolves to itself, never to its rack. | `resolveLocationIdentity` (unchanged) | integration MI-D17 cases |
| MI-D18 | Parent totals = own record + each descendant record once, identical to the Overview parent inspection; missing records are reported as unknown, never zero; negatives are surfaced. | `aggregateRackStock` (parity with `parentInventoryInspection`) | `rack-levels.mi-d13.test.ts`, `floorPlanningStockPulses.rack-levels-mi-d18.test.ts` |
| MI-D19 | Never redistributes: creating, validating or rejecting levels leaves `inventory_truth` byte-identical; down migration refuses while levels exist. | trigger + 0268 down guard | integration |

Initial implementation limitation superseded by Package 4 closure and final acceptance corrections below.

### Package 4 closure

| ID | Guarantee | Authority | Regression |
|---|---|---|---|
| MI-D13/D15 config | The 2D editor inspector shows a **Rack levels** section for any bin/shelf with `rack_levels`: decorative (no level claimed), unassigned (dashed row) and addressable (solid row, exact code, Print label). Assignment reuses `onCreateZone` (`rack_level`, parent's zone type), the shared `suggestChildPositionCode` and the label authority; no optimistic rows. Levels are not listed again under generic positions. Flat bins show nothing. Enabled by `allowRackLevelAssignment` (Floor Planning page); the general child-position flag stays off. | `CanvasEditor` `RackLevelPositions`, `rackLevelErrorMessage` | `CanvasEditor.rackLevels-mi-d13-closure.test.tsx` |
| MI-D13 errors | Refusals (`CONFLICT/INVALID/IN_USE/STOCKED`) are explained in merchant terms in both the level form and the Levels field (previously a generic geometry error). | `rackLevelErrorMessage` | same |
| MI-D19 safeguard | Repositioning a level (`rack_level` change) runs the location lifecycle authority (stock, reservations, units, stow, counts, sessions). The trigger also refuses any non-zero on-hand/reserved/committed/available record for direct writers. Empty levels with no open work stay movable. | `httpUpdateZone` → `assertLocationLifecycleEligible`; `guard_rack_level_0268` | integration "Closure — repositioning" |
| MI-D13 concurrency | Parallel rack shrink vs level creation: exactly one wins; never a level above its rack (tenant advisory lock + trigger). | 0251 lock, 0268 trigger | integration "Closure — concurrent" |
| MI-D17/D21 | A Global Search handoff to a level selects that exact level in the rail **and** on the map slice (the module now controls the canvas selection). | `FloorPlanningModuleFT2` `selectedLocationCode` | `FloorPlanningModuleFT2.search-location-mi-d21.test.tsx` |
| A1 migration | 0268 is applied after 0267 and is latest; with no levels in use, down removes exactly the column/check/index/function/trigger and up restores them (rolled back); down still refuses while levels exist. | 0268 | integration "Closure — migration" |

### Final consolidated closure — Phase A (Package 4 operational guarantee) — 2026-12-15

| ID | Guarantee | Authority | Regression |
|---|---|---|---|
| MI-D17 Stow | A rack with levels is structural: Stow to the rack is refused (`STOW_DESTINATION_STRUCTURAL`); Stow into the level succeeds and records truth at the level. | `assertStowDestinationEligible` (unchanged) | `pick-location-truth-01.test.ts` LT-P4 (PostgreSQL) |
| MI-D17 Pick | Release allocates at the level; verifying the rack code is refused (422 `PICK_LOCATION_MISMATCH`, `location_code` = level); the level verifies, scans and completes; truth decrements at the level only. | pick verify authority (unchanged) | same LT-P4 |
| MI-D17 Count | A recount task for a level expects the level's record, claims, counts and closes; no truth row is created at the host rack. | recount authority (unchanged) | `recount-multi-location.test.ts` "MI-D17 Count" (PostgreSQL) |
| MI-D16 context | Execution maps (Pick, Stow, Free Stow) treat an addressable level of a placed rack as on the map (`isLocationOnMap`): the map shows and the exact level slice carries the destination treatment (`data-level-destination`). Previously a level destination hid the map. | `contracts/rack-levels.ts` `isLocationOnMap`; `IsometricCanvas` | `StowSessionPage.map-ux-stow-ux-01`, `PickSessionPage.location-truth-01` (Package 4 Phase A), `IsometricCanvas.rack-levels-mi-d16`, `rack-levels.mi-d13` |

No backend defect found; `allowRackLevelAssignment` and the structural-parent safeguards are unchanged; general child-position configuration stays off.

### Final consolidated closure — Phase B (ratified UX-C01 … C10) — 2026-12-15

| ID | Decision | Authority | Regression |
|---|---|---|---|
| C01–C02 | Global Search never shows results for a query other than the one typed: while the debounce catches up, the previous category/query result is withheld (loading). Runtime freshness: `@lasyncro/shared` and `@lasyncro/floor-planning` resolve to `dist`; browser observations before a rebuild are stale behaviour, not source defects. Location search already includes filtered locations and addressable levels. | `useGlobalSearch` | `useGlobalSearch.mi-d27.test.tsx` (stale result) |
| C03 | Cmd/Ctrl+K toggles Global Search open and closed (close clears, unfocuses and returns focus); scanner ownership and modal guards unchanged. | `OpsConsole` / `GlobalSearch` `closeRequest` | `ops-console-surface.test.tsx` "Ctrl+K toggles" |
| C04 | **SCAN line retired by CA-2 (2026-12-29); order, alignment and dimensions stay.** One label layout for single bin, lane placard, tiled sheets, thermal and preview: barcode first; full address beneath, left-aligned with the first barcode bar (bwip-js quiet zone 8 px excluded); separate SCAN line beneath when the address is not scannable. Payload, barcode rectangles, label dimensions and the shared fit planners (format compatibility) unchanged; each label's raster is generated once. Placard text may extend to a 20 pt right page margin so the long-title capacity stays 515 pt. Preview: no text inside the barcode, zero margin, left-aligned address/SCAN. | `warehouseLabelPdf.service` `planUnderBarcode`; `PrintPreviewPanel` | `warehouse-label-layout-c04.test.ts`, `PrintPreviewPanel.layout-c04.test.tsx`, MI-D24 closure, geometry, `barcode-print.test.ts` (PostgreSQL) |
| C05–C06 | Product search lives in one map toolbar (`role=toolbar` "Map tools", 44 px) in all four perspectives; Needs attention stays default; a meaningful query (≥ 2 chars) activates Stock; clearing stays in Stock; manually switching perspective clears the search. Styling matches the Floor Planning search box. Task execution maps unchanged. | `OverviewFT2Page` | `OverviewFT2Page.stock-inspection` (UX-C05–C06; two MI-D08 cases retargeted) |
| C07–C08 | The Operations panel fills the map row height with four equal groups in priority order: Needs action (blocked · value, past SLA · value, never summed; Clear), Fulfillment (ready to release, active batches, stages), Inbound, Inventory integrity. Same data and permission-safe routes; independent of perspective. | `OverviewModuleFT2` `OperationsPulse` | `OverviewModuleFT2.ov-v1-operations-pulse` (UX-C07–C08; group names/order retargeted) |
| C09 | One plain-language notice (`role=status` "Map data") and one Refresh replace the per-source technical lines and Retry buttons on Overview and Floor Planning. Outdated / unavailable / updating stay distinct; healthy shows nothing; Refresh retries failed sources only. | `contracts/data-refresh.ts` `describeDataRefresh` | `data-refresh-notice-c09.test.ts`, `OverviewFT2Page.operationalPresentation-wiring`, `FloorPlanningPage.spatialWorkspace` (copy retargeted) |
| C10 | Perspective notes rewritten in plain merchant language (no "signed", "phantom", "evidence", "sources"); meaning unchanged. | `OverviewFT2Page` | `OverviewFT2Page.stock-inspection` UX-C10 |

## Final acceptance corrections — UX-C11–C17 (2026-12-15)

- C11: Compact merchant-facing map copy; preserve unknown, zero and discrepancy semantics.
- C12: Shared variant-specific product suggestions from two characters.
- C13: Amber exact-location highlighting and subtle pulse, respecting reduced motion and critical status.
- C14: One anchored matching-product list with thumbnails where available, variant identity and local quantities.
- C15–C16: Canonical product inspection modal reused across discovery surfaces, with capability-gated shared placement map.
- C17: Preserve origin search, highlighting and selection when closing inspection.
- Rack-level assignment is offered for storage locations, not operational stations. Existing valid levels remain accessible.
- Overview dist rebuilt; owner confirmed equal-height Operations panel.
- Shop 1 inspection confirmed PICK-01/PICK-02 are direct root children; printed addresses are correct.
- Targeted UX regression evidence GREEN. Backend typecheck zero; frontend 17 accepted baseline diagnostics.
- FreeScanPage.rc06b obsolete copy assertion replaced by disabled-action and no-request guarantees: 17/17 PASS, 2.932s.
- Local QA migration 0268 applied through canonical checksum runner; RLS gate 171/171 PASS.
- Browser evidence demonstrates product suggestions, matching-location highlighting, anchored product results and canonical placement map.
- Fixture-dependent browser scenarios remain outstanding. No acceptance waiver or release authorization inferred.

## CERT-01 — Owner acceptance (2026-12-15)

Verdict: PASS with owner-ratified browser verification exceptions.

Scope:
- MI-D01–MI-D27 and A1–A4.
- Packages 1–4 and UX-C01–C17.
- Storage-only rack-level assignment restriction.
- Targeted automated regression evidence retained.
- Owner visual acceptance completed.
- FreeScanPage.rc06b: 17/17 PASS.
- Local QA migration 0268 applied; RLS gate 171/171 PASS.
- Backend typecheck: zero errors.
- Frontend typecheck: accepted 17-diagnostic baseline.

Mandatory L4 E2E verification before Shopify submission:
1. Addressable-level creation, selection and invalid geometry reduction protection.
2. Exact addressable-level execution and highlighting in Pick, Stow, Free Stow and Count.
3. Long-address label incompatibility protection in the live browser.

Owner explicitly approved this transfer on 2026-12-15.
These are verification deferrals, not functional waivers.
Previously approved L1.3 Free Scan L4 exceptions remain binding.

Local acceptance only. Consolidated release gates and CERT-02 remain outstanding.
No staging, commit, push or deployment authorized by this certification.

## Integrated L1 CERT-01 — 2026-12-15

Owner approved integrated L1 certification and release engineering.

Scope: L1.1–L1.3, MI-D01–MI-D27, A1–A4,
Packages 1–4 and UX-C01–C17.

Verdict: PASS for verified local scope.
All component evidence is retained.
Six ratified browser verification groups remain mandatory
at L4 before Shopify submission.

WORKFLOW_DOC_UPDATE_REQUIRED: NO

Authorized release scope: 295 files.
Comprehensive exact-SHA certification remains mandatory.
Production migration and deployment require separate authorization.
CERT-02 LIVE_BROWSER remains outstanding.

## MAP-05 P6-B C2 — one shop timezone (2026-12-30; TZ-1 to TZ-6)

| ID | Must stay true | Where |
|---|---|---|
| T1 | Install, reconnect and reinstall store a readable timezone or none; a merchant's own choice is kept | `shop-timezone-ingestion-p6b-c2` |
| T2 | Settings accepts UTC, rewrites older names, refuses abbreviations and offsets | `shop-timezone-p6b-c2` (contract, server), `ops-console-timezone-p6b-c2` |
| T3 | Postgres accepts every name on offer, with the same wall time in January and July | `shop-timezone-p6b-c2` (server) |
| T4 | Midnight, 23 and 25 hour days, weeks and months agree on every surface | `shop-timezone-p6b-c2` (contract, server), `outbound-read-model.contract` |
| T5 | A missing or invalid timezone gives unknown, no error, and stops no work; a period export says why it is refused | `shop-timezone-p6b-c2` (server), `OverviewFT2Page.departures-p6b-c2`, `OrdersOutboundPage.filter-model` |
| T6 | One To do row, owners and admins only, on every plan, gone after saving, no polling | `ops-console-timezone-p6b-c2` |
| SEC | The reconnect security guard admits only NOT NULL and the UTC default leaving `shops.timezone`, only for 0301, and refuses everything else | `gh979-0220-security-evolution.contract` |
| T7 | Migration 0301 on rows with data, and its guarded way back; a change of timezone counts each sale once | `shop-timezone-p6b-c2` (server) |
| C3-1 | After install, reconnect, reinstall or a change in Settings, Overview's revenue belongs to the timezone at once, also for reads that overlap the change; unknown without one; never another shop's | `revenue-consistency-p6b-c3` |
| C3-2 | Overview and the stored daily rows put each sale on the day that the Shop Clock gives, also on days of 23 and 25 hours and with older names; days have no gap or overlap | `revenue-consistency-p6b-c3`, `shop-day-start-p6b-c3` (contract) |
| C4-R1 | A day's revenue is rounded after it is added up, never per sale, and the difference is that of the rounded amounts | `business-pulse-revenue-semantics` OV-REV-07 |
| C4-R2 | A sale with several risk snapshots counts once in Overview and in the daily rows; the current snapshot decides whether it is at risk | `business-pulse-revenue-semantics` OV-REV-08 |

## MAP-05 P6-C — final frontend corrections (2026-12-30; map contract v1.52, C1 to C5)

Status: proposed invariants for the owner's C1 to C5. Implemented locally on 2026-12-30 and independently certified through correction C1. MAP-05 implementation is frozen. The milestone ledger records signed-in results and the remaining acceptance checks. See the [milestone ledger](../evidence/launch-readiness/l2/milestone-ledger.md) for outstanding obligations. Results, readings and limits are in the [P6-C evidence](../evidence/launch-readiness/l2/release-d-map05-p6c/README.md). The RED column is the state before the change. UI = `apps/frontend/src`; tests = `tests/unit/ui`. "Source" is what reading the code shows today, not a test result.

| ID | Must stay true | RED before the change (source) |
|---|---|---|
| P6C-C1-1 | `?constraint=<valid>` alone opens Blocked, also when data arrives later, with that group open | RED: `OrderFlowPage.tsx:546` reads only `lane=blocked` |
| P6C-C1-2 | A change of the URL on the same page moves the workspace and group; a later manual switch is kept | RED for workspace: lane is set once; group follows (`:482`) |
| P6C-C1-3 | No blocked work: Order Pool, no empty Blocked tab, no error. Empty named group: first group with work. Invalid constraint: as without one | guard (`:483`, `:547`) |
| P6C-C2-1 | No coach while onboarding flags load or when they cannot be read; a dismissed coach never shows | RED: `isDismissed` is false while loading; `OrderFlowPage`, `WmsOperationsPage` (`:1719-1724`), `SuppliersPortalPage` (`:345-348`) pass it without `isLoading` |
| P6C-C2-2 | At most one eligible coach after reload, dismissal and progression | to be shown by test per surface |
| P6C-C3-1 | Light, dark and system (both OS values) show the matching logo, on first paint, reload and change, desktop and mobile | RED for system with a dark OS: `TopnavbarContent.tsx:119` tests `mode`, not the resolved mode as `ThemeToggle.tsx:85` does |
| P6C-C4-1 | Both chords open and close through the existing handlers (`TOGGLE_OPS_CONSOLE`; `AppLayout/index.tsx:235`; mobile drawer where the Sidenav is one), only where the control itself is allowed | RED: no such binding |
| P6C-C4-2 | Nothing happens in a text field or editable area, under a scanner owner, with a modal open, or on `event.repeat`; the wrong platform modifier and extra Alt do nothing | RED with C4-1 |
| P6C-C4-3 | Cmd/Ctrl+K behaves as before; closing returns focus as the buttons do | guard |
| P6C-C4-4 | Tooltips show the platform's keys; none on touch-only devices; no permanent header label | RED: no hint |
| P6C-C5-1 | One metric grid in Order Flow (`MetricGrid` of `@lasyncro/shared/ui`), each total once | RED to be confirmed: header summary (`OrderFlowPage.tsx:780`) and metric rows (`:1312-1313`); the grid is not used there |
| P6C-C5-2 | Stock headings, tabs, search and linked filter chips preserve URL state, page reset, plan gates and responsive layout. See the 2026-12-31 Stock rule in the modules UX playbook | guard: `stock-workspace-inv03` |
| P6C-C5-3 | Counted 0 and not counted stay different | guard: `stock-workspace-inv03` |

**Reuse.** `useSpotlight` and the guard in `MapSetupCoach` (`OverviewFT2Page.tsx:74-75`); `useColorScheme` with `ThemeToggle`'s resolved mode and `public/logo.png`, `logo-dark.png`; the Cmd+K handler in `OpsConsole.tsx` (~1930) with `isMacPlatform` and `useGlobalSearchSuspended`; MUI `Tooltip` as used in `OpsConsole.tsx`; `MetricGrid`, `FilterChipGroup`.

**Implementation boundary (proposed).** Under UI: `pages/ft2-pages/{OrderFlowPage,WmsOperationsPage,SuppliersPortalPage}.tsx`, `hooks/useSpotlight.ts`, `layouts/AppLayout/{index,TopnavbarContent}.tsx`, `components/OpsConsole/OpsConsole.tsx`, `pages/products/StockWorkspace.tsx`; `modules/shared/src/ui` only to extract or extend an existing control. New tests only beside the existing ones. Anything else needs the owner.

**RED then GREEN.** Write the tests first, run them by exact path, one worker; RED rows must fail for the stated reason and guard rows pass; the same files must pass after the change. New: `orders/OrderFlowPage.constraint-route-p6c`, `onboarding/saved-state-coach-p6c`, `layouts/theme-logo-p6c`, `layouts/global-shortcuts-p6c`, `orders/OrderFlowPage.metrics-p6c`. Reused: `orders/OrderFlowPage.order-limit-plan-access-01`, `ops-console/ops-console-global-search`, `ops-console/useGlobalSearch.mi-d27`, `layouts/theme-control-placement-1158`, `layouts/SidenavContent.ov-v1-theme-ownership`, `lifecycle/TopnavbarContent.*`, `products/stock-workspace-inv03`. No broad rerun.

**Signed-in browser acceptance (one pass, after `l2ctl.sh verify` PASS).** At 375 px, 1211 px and desktop: (1) open a constraint link cold, then from an alert on the same page, then switch workspace; (2) reload and progress each of the three surfaces, dismiss, reload; (3) light, dark, system with the OS in each, hard reload; (4) press both chords with a physical keyboard, open and close, in a field, in a modal, while scanning, held down; then Cmd/Ctrl+K; check focus and tooltips, and a touch device; (5) Order Flow totals, and Stock linked filters, sortable headings, URL, paging, a Core and a paid shop, zero against not counted.

**Browser limit, unverified.** Both chords are also browser bookmark shortcuts. Record per supported browser and OS whether the page receives them. Synthetic events do not certify this. A kept chord is reported to the owner, not replaced.

**Open.** (a) The recorded P6-C audit findings are not in this repository; the rows above come from the owner's brief and source reading. (b) C5: Stock's filter and sort are inline menus in `StockWorkspace.tsx`, not yet a shared component, and the surface that should reuse them is not named. (c) `AuthLogo.tsx` always shows the white logo; treated as outside C3 unless the owner says otherwise.

**P6-C correction C1 (2026-12-30).** Open item (b) was closed by `FilterSortControls`. The 2026-12-31 Stock decision supersedes its use on Stock. The Suppliers order list retains its controls. Results and remaining limits: [correction evidence](../evidence/launch-readiness/l2/release-d-map05-p6c/c1/README.md).

## MAP-05 final owner acceptance correction (2026-12-31)

- `OverviewFT2Page.ops-console-wiring`: active/complete/pending states including out-of-sequence completion; only the active step is a button; no button without a destination; destinations unchanged; one coach; toolbar absent when all three are complete or first entry is over.
- Layout, checked in the browser (jsdom cannot): step height 34px (44px phone), toolbar 49px (59px phone), footer 44px (56px phone); no horizontal overflow or clipped step label at 375, 768, 1211 and 1440px in light and dark; map and Operations panel share top and bottom at 1211px.

## MAP-05 acceptance correction C2 (2026-12-31)

- Overview, Ops Console, commercial-access, activation hook and map canvas suites cover: no Overview setup toolbar; one row-level control per actionable setup step, none for pending or completed; title-only first-entry rows; layer independence and camera stability through the Filter controls; legend entries per visible layer; plan offer and gates.

## Station geometry refinements (2026-12-31)

- A stock mark is a closed carton (front and lid, no open back), inside its shelf, without text.
- Packing: at least 12 sheets along the rear; returns: a mailers bin and a tools bin, with no stock mark or sheet (`IsometricCanvas.final-refinement-map01`, `visual-semantics-map01`).

## Stock layer independence (2026-12-31)

- With the symbols hidden, 1, 2 and 3+ shelf locations and stations are drawn with identical shapes and fills (`IsometricCanvas.stock-layer-independence`).
- All eight layer combinations keep the discrepancy mark and entry (`OverviewFT2Page.stock-inspection`, VC20).

## Shelf count and Console labels (2026-12-31)

- An invalid shelf count left behind is not saved and is reported; a refused save after the inspector closed is reported (`CanvasEditor.rackLevels-mi-d13-closure`).
- Screen-reader-only text uses `'1px'`, never `1`, which the style system reads as 100%.
