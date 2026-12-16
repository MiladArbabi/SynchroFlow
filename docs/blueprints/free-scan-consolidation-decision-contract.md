> **L1 release status — 2026-12-16:** CERT-01 and CERT-02 complete.
> PR #1368 merged and production SHA `112fa890c9c264627d28e9ae706dee8cf003ae2e`
> deployed successfully. Earlier pending-release statements are historical.
> See the authoritative certification record at
> `docs/evidence/launch-readiness/l1/certification.md`.
> Deferred verification obligations remain binding.

# Free Scan consolidation (L1.3): decision contract

Initiative: SF-UX-FREE-SCAN-CONSOLIDATION-001. Baseline HEAD: `a727f02d662f4adac5387de0cb51cdf99b8e7295`. L1.1 and L1.2 are CERT-01 and uncommitted; release is consolidated after L1.3 (FS-D11).

## Owner-ratified decisions

FS-D01–FS-D34 are as written in the Attempt 1 brief (2026-12-14). Canonical UX references are task-based Stow, Pick and Pack (FS-D02).

## Locked presentation model

| Workflow | Entry | Execution |
|---|---|---|
| Free Stow | Canonical modal | Canonical Stow-style execution |
| Register into Problem Bin | Canonical modal | Canonical operational shell |
| Reconcile Inventory | Canonical modal | Existing Count execution when required |
| Scan Info | Canonical modal | Remains within the modal |
| Print LSU Labels | Canonical modal | Remains within the modal |
| Find Replacement | Canonical modal | Remains within the modal |
| Scan a Return | Canonical modal | Canonical operational shell when required |

## Authorities (established in Attempt 1)

- **Presentation owner (FS-D28).** `GlobalFreeScanButton`, mounted by the Ops Console in TopNav, owns the launcher and every in-modal workflow. Entry modals replace the launcher (FS-D12). Each entry modal has a canonical `EntityDetailModal` `parentNavigation` "← Free Scan" Back (FS-D13). X closes without navigation (FS-D14).
- **Scan Info lookup.** `GET /api/v1/wms/scan-info`, the same endpoint as the Warehouse adapter. Requests are fenced by the auth session generation and keyed by shop:user:generation, and use the canonical `renderCanonicalScanEntity` renderer.
- **Return identification (FS-D31).** `ReturnScanDialog` is unchanged. The global owner shows a "Return identified" modal. Navigation happens only on the explicit "Continue to intake" or "Open return decision" action.
- **Free Stow execution (FS-D05/D15/D19/D22/D24/D34).**
  - Uses the shared `ExecutionSessionShell` map region with `desktopMapLayout`, the canonical mobile "Show map" `ReceiveFooterButton`, and the `ReceiveExitSheet` / `ReceiveCta` exit overlay.
  - `exitDisabled` is set while a submission is in flight.
  - The map is task Stow's `StowFloorMap`, now exported with optional `regionId` and `status` props.
  - Movement and recovery semantics are unchanged. The exit copy states pending confirmation honestly and never says "progress is saved".
- **Geometry (FS-D09, §7E).**
  - A map is shown only for a placed floor, via the exported `hasPlacedFloor`: the bootstrapped root never counts.
  - Unresolved (`undefined`), empty, root-only and unplaced geometry all fall back to text directions.
  - Alias detection still uses whatever zones exist.
  - Acquisition is still WmsModuleFT2's `gridLocations → warehouseLocationToZone` under warehouse.operations / wms:read.

## Global execution ownership (Attempt 2, owner-ratified 2026-12-14)

The Attempt 1 blocker is resolved by option 3, narrowly scoped shared execution ownership. Hidden Warehouse mounting and duplicated global adapters stay rejected.

### Decisions FS-D35–FS-D49

| ID | Decision |
|---|---|
| FS-D35 | Extract only the operational authorities Free Scan needs: physical presence, Problem Bin recovery, Free Stow readiness and recovery, and the Return intake transports. `recountRecovery`, recount admission and every assigned-session authority stay page-owned. |
| FS-D36 | Global and Warehouse-local Free Scan consume the same execution authority instance. |
| FS-D37 | Ownership is fenced by tenant, user, authenticated session generation and workflow-instance identity. |
| FS-D38 | Workflow termination, logout, tenant switching and access revocation invalidate obsolete ownership. |
| FS-D39 | Pending-operation recovery, idempotency and uncertain-outcome handling are preserved unchanged. |
| FS-D40 | Committed operations refresh affected data through existing query authorities. |
| FS-D41 | No hidden Warehouse mounts, duplicated adapters or parallel operational state machines. |
| FS-D42 | Assigned Receive, Stow, Pick, Pack and Count sessions are architecturally unchanged. |
| FS-D43 | Legacy routes (`?freeScanMode=`, `?returnJobId=`, `?countTaskId=`) keep working through the existing execution authorities. |
| FS-D44 | Re-verify only the safety and recovery boundaries the extraction materially affects. |
| FS-D45 | Asynchronous operations are fenced before dispatch and at consequential completion boundaries, not only exit callbacks. |
| FS-D46 | Revocation followed by restoration never revives obsolete ownership. Restoration yields new adapters. |
| FS-D47 | Scanner arbitration is bidirectional. It covers entry, execution and competing overlays (Warehouse scanner, Ops Console, Reports). |
| FS-D48 | Explicit navigation handoffs restore the applicable originating-screen state (path, query, hash, navigation state and scroll), not only the URL. |
| FS-D49 | Every materially affected existing data authority is invalidated, using exact keys. |

### Owner decisions

- **OD-1.** Reconcile opens its setup modal over the current screen. Creating a count hands off explicitly to the existing Count execution, and the origin is restored on exit.
- **OD-2.** Return intake runs in the execution overlay. The consequential return decision may navigate explicitly, with origin restoration.
- **OD-3.** There is no recovery access while access is revoked. Pending evidence is retained.
- **OD-4.** Refresh is operation-specific and includes non-Warehouse consumers where they apply.

### Ownership contract

- **Host.** `FreeScanExecutionProvider` is mounted in `AppLayout`, outside the TopNav visibility conditional and inside the per-shop `QueryClientProvider`.
  - It owns the launcher, every entry modal, the execution overlay (Free Stow, Problem Bin, Return intake) and the global Count setup.
  - `GlobalFreeScanButton` is only a trigger.
  - Warehouse-local entry calls the same `start()`. `WmsModuleFT2` no longer renders the Free Stow or Problem Bin execution.
- **Fence.** An adapter is current only while all of the following hold:
  - the provider is alive;
  - its captured scope token is current (regenerated on a shop or user change, and on every loss of `warehouse.operations`);
  - its captured session generation is current;
  - `warehouse.operations` is allowed now.
  - Every one of these transitions is irreversible for the adapter that observed it.
- **Close is not cancellation.** Closing or unmounting a surface never clears a pending record. Only an exact receipt or terminal resolution clears it.
- **Workflow identity.** Each execution has an instance id. Callbacks from a superseded instance are ignored.

## Attempt 4 — owner-ratified availability decisions (FS-D50–FS-D53)

| ID | Permanent authority and required regression guarantee |
|---|---|
| FS-D50 | Free Stow availability follows commercial access, FT2, action permission and operational preview. Retire `FREE_STOW_ENABLED` and the launcher's no-query readiness poll. Keep the read-only connectivity probe and same-actor receipt recovery. |
| FS-D51 | Current Problem Bin registration and resolution follow their existing commercial, route, actor and custody authorities without `PROBLEM_BIN_REGISTRATION_ENABLED`. Retire `PROBLEM_BIN_QUARANTINE_ENABLED` without opening the legacy quarantine mutation endpoints; retain read-only outcome and existing-custody recovery. |
| FS-D52 | Pack exception cycles use one inventory authority across acquisition, scan identification, custody, pack eligibility, resolution and cancellation accounting. Retire `PACK_EXCEPTION_CYCLES_ENABLED` only with migration 0243–0246 and the PostgreSQL conservation, replay and cancellation cases passing. |
| FS-D53 | Committed recount corrections with a proven tenant Shopify baseline must enter the durable publication worker without `SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED`. Tenants without that baseline remain held. Migration 0239, tenant isolation, retry and idempotency are deployment prerequisites. |

The decisions above are ratified. Implementation and verification state is recorded separately in the regression contract.
