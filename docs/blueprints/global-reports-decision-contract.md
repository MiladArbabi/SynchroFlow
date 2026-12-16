> **L1 release status — 2026-12-16:** CERT-01 and CERT-02 complete.
> PR #1368 merged and production SHA `112fa890c9c264627d28e9ae706dee8cf003ae2e`
> deployed successfully. Earlier pending-release statements are historical.
> See the authoritative certification record at
> `docs/evidence/launch-readiness/l1/certification.md`.
> Deferred verification obligations remain binding.

# Global Reports (L1.2) — Governing Decision Contract

Initiative: SF-UX-GLOBAL-REPORTS-001 · Roadmap L1.2 · Risk HIGH · Branch `feat/launch-readiness` · Baseline `a727f02d6`.
Origin: locked L1 follow-up in `overview-isometric-map-decision-contract.md` ("Global Reports access").
Regression contract: `global-reports-regression-contract.md`.

## Objective

Provide the existing reporting system through one persistent TopNav Reports launcher. No new reporting functionality.

## Owner-ratified decisions (2026-12-14)

| ID | Decision |
|---|---|
| RP-D01 | Persistent Reports launcher in TopNav. |
| RP-D02 | Opens the existing `ExportDrawer` directly. |
| RP-D03 | No navigation and no remount of the underlying screen. |
| RP-D04 | Reuse the canonical report registry (`config/exportReports.ts` `QUICK_REPORTS`). |
| RP-D05 | Retain Settings → Reports (`/settings/reports`) and the drawer's "Go to Reports →" handoff. |
| RP-D06 | Preserve contextual Orders (Outbound), Inventory and Returns exports. **Partially superseded by RP-D14/RP-D15 (Attempt 3): only Inventory's contextual export remains.** |
| RP-D07 | Remove Overview's redundant global Export button. |
| RP-D08 | Preserve existing `exports.core` and `exports.column_selection` entitlements. |
| RP-D09 | Available on eligible authenticated screens where TopNav exists. |
| RP-D10 | Hidden during canonical execution-focus sessions. |
| RP-D11 | No expansion of operator permissions or access. |
| RP-D12 | No new reporting engine, endpoints or report types. |
| RP-D13 | Canonical TopNav and drawer presentation, dismissal and focus behavior. |

## Derived constraints (from existing source, not new decisions)

- The launcher lives inside `TopnavbarContent`, beside `OpsConsoleButton`, in the existing FT2-only control group. RP-D10 and RP-D11 then follow from existing shell rules: `AppLayout` renders no TopNav during execution focus or for operators. Pre-FT2 TopNav shows no global controls.
- Commercial authority stays with `useCommercialAccess().decide()` inside `ExportDrawer` and `ColumnPicker`. The launcher adds no role or tier check of its own.

## Ratified resolutions (Attempt 2, 2026-12-14)

- **OD-1 — four global reports.** The launcher passes `reportIds = ['orders-all','orders-outbound','returns','products']` (`GLOBAL_REPORT_IDS`, TopnavbarContent). *Correction to Attempt 1:* Finances & Margin is already commented out of `QUICK_REPORTS` (EXP-FINANCES-ORPHANED-139), so the active registry holds exactly these four. The explicit filter keeps the global scope pinned if the entry is ever restored. Registry and Settings → Reports unchanged.
- **OD-2 — ExportDrawer accessibility.** MUI `Unstable_TrapFocus` (the primitive MUI Modal uses) traps focus while open, moves focus into the drawer and restores it to the originating trigger on close. Dialog semantics apply while open only: `role="dialog"`, `aria-modal` and `aria-labelledby` = the "Export data" title; while closed the panel is `aria-hidden` and `inert`. An always-present `aria-modal` would block GlobalFreeScanButton. Escape closes an open column picker first, then the drawer. The close control is labelled "Close export drawer". The ColumnPicker trigger is a real `<button>` with `aria-expanded`, with native chrome neutralised. No visual redesign.
- **OD-3 — Overview cleanup.** Removed: the Overview ExportDrawer import, state and mount; the `onExport` prop and its "Export →" header button in OverviewModuleFT2. There was no other consumer; Inventory's contextual `onExport` is a separate prop and is unchanged.
- **OD-4 — OrdersModuleFT2: DEFERRED.** It has no runtime mount, but its file also defines `OrdersModuleFT2DataProps`, consumed by `useOrdersFt2Adapter` and `useOrdersFt2Snapshot`, so removal cascades into types and adapters. Its constraint-admission (487 lines) and operational-episodes (656 lines) suites need a per-guarantee successor map onto Order Flow coverage. The component and its 6 suites are retained.

## Owner deprecations recorded (2026-12-14)

- **Finances & Margin:** deprecated. Already inactive in the registry; excluded from the global launcher.
- **customers/:** deprecated. Still referenced by the FT1 `/customers/*` route (`CustomersPage`). Not removed under L1.2 (out of scope); follow-up.

## Attempt 3 owner-ratified decisions (2026-12-14)

### Workstream A: Reports CTA retirement

| ID | Decision |
|---|---|
| RP-D14 | Retire the Export CTA at `/orders/outbound`. |
| RP-D15 | Retire the Export CTA at `/returns`. |
| RP-D16 | Remove resulting dead wiring and superseded tests. |
| RP-D17 | Preserve underlying reporting capabilities and commercial boundaries: the registry (`orders-outbound` and `returns` entries), the four-report TopNav launcher, Settings → Reports, export endpoints, column configuration, `exports.*` entitlements, the shared ExportDrawer accessibility, and Inventory's contextual export. |

### Workstream B: Opening-inventory success banner lifecycle

The surface is `modules/wms/src/ui/components/OpeningInventoryCutoverCard.tsx`, mounted in the WmsModuleFT2 work-tally area at `/warehouse/operations`.

| ID | Decision |
|---|---|
| UX-D01 | The successful-sync confirmation is temporary. |
| UX-D02 | It retires on explicit acknowledgement, or 24h after successful sync, whichever comes first. |
| UX-D03 | Acknowledgement persists using existing infrastructure. |
| UX-D04 | Pending, in-progress (executing) and failed states remain visible and actionable. |
| UX-D05 | Presentation only: inventory truth, readiness and sync logic are unchanged. |

Authorities:

- **Completion timestamp.** `shopify_synced_at` from `GET /api/v1/wms/opening-inventory/progress`; otherwise `cutover.completed_at`. If neither is present, no expiry is derived (no timestamp is ever invented) and the confirmation stays until it is acknowledged.
- **Acknowledgement.** No backend preference store exists, and none may be added. Acknowledgement uses shop-scoped browser `localStorage`, following the existing `shop:<shopId>:` convention (LifecycleProvider `ft2-seen`):
  - Key: `shop:<shopId>:opening-inventory-sync-ack`.
  - Value: the milestone, i.e. the completion timestamp (or `complete` when there is none).
  - An acknowledgement of an older milestone never hides a newer sync.
  - Tenant scope comes from the existing `packShopId` (`Number(user.shop_id)`), passed through WmsModuleFT2. Without a finite shop id, nothing is written and the acknowledgement lasts only for the current mount.
- **Persistence scope.** The acknowledgement survives navigation, refresh and a later login in the same browser profile, because logout does not clear `localStorage`. It is **not** cross-device or cross-browser; that would need backend persistence, which this attempt excludes. The 24h expiry is server-derived, so it holds on every device regardless.
