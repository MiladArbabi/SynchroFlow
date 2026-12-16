> **L1 release status — 2026-12-16:** CERT-01 and CERT-02 complete.
> PR #1368 merged and production SHA `112fa890c9c264627d28e9ae706dee8cf003ae2e`
> deployed successfully. Earlier pending-release statements are historical.
> See the authoritative certification record at
> `docs/evidence/launch-readiness/l1/certification.md`.
> Deferred verification obligations remain binding.

# Free Scan consolidation (L1.3): regression contract

## Decision → verification map

| Decision(s) | Status | Verification |
|---|---|---|
| FS-D03, D12 (in-place modal) | GREEN for all seven (Attempt 2). Stow, Problem and Return intake run in the shell execution overlay; Reconcile opens Count setup in place. | `GlobalFreeScan.consolidation-l13` FS-D03; `global-return-launcher-s8` |
| FS-D13 (Back → launcher) | GREEN for the 4 in-modal workflows | `GlobalFreeScan.consolidation-l13` FS-D13 ×4 |
| FS-D14 (X closes, no navigation) | GREEN, unchanged `onClose` paths | `global-return-launcher-s8`, s8 replacement, rc05 |
| FS-D31 (no unsolicited return redirect) | RED → GREEN | `GlobalFreeScan.consolidation-l13` FS-D31 ×2; s8 assertions updated |
| FS-D30, D32 (explicit handoffs) | GREEN. Count, Replacement and Return-decision handoffs restore the origin (FS-D48). | s8 replacement context, s8 launcher |
| FS-D05, D15, D19, D22, D24, D25, D34 (Free Stow shell) | RED → GREEN | `FreeStowSessionPage.canonical-shell-l13`, exit and static override checks |
| FS-D09, §7E (geometry) | RED → GREEN; confirmed defect: root-only and unplaced zones drew a map | `FreeStowSessionPage.canonical-shell-l13` geometry ×5; rc02 map fixture placed |
| FS-D10, D26 (operational logic and permissions unchanged) | GREEN | `FreeStowSessionPage.rc02` (34 incl. L1.3), `WmsOperationsPage.free-stow.rc02`, Stow suites, s8 gating |
| FS-D17, D23 (one scanner) | Partial: Free Stow scanner focus is gated while the exit sheet is open; launcher stacking is refused (`aria-modal` check). Bidirectional arbitration GREEN (FS-D47, Attempt 2). | rc05, rc02 |
| FS-D33 (legacy compatibility) | GREEN, unchanged | `FreeScanPage.rc06b`, `FreeScanModeDialog.rc06` |
| FS-D04, D18, D20, D28 (persistent owner over execution) | GREEN (Attempt 2) | `FreeScanExecutionProvider.l13-2b` |
| FS-D16 (no redirect on completion) | GREEN; execution exit restores the mounted origin | `FreeScanExecutionProvider.l13-2b` FS-D03 |

## Attempt 1 evidence (2026-12-14)

- **RED** (4.8 s): 13 failed and 3 passed across the 2 new suites.
  - The 3 passes are controls: undefined geometry, empty geometry, and Exit with nothing started.
  - The failures: Scan Info navigated instead of opening a modal; there was no Back; a return redirected on identification; the shell overrides were present; root-only and unplaced zones drew a map; there was no exit sheet; Exit was not disabled in flight.
- **First GREEN pass** (29.6 s): 16 suites, 237 passed and 20 failed.
  - 16 rc02 failures were caused by my own regression: a null `floorZones` at the alias check. It was fixed.
  - 1 was an intended rc02 fixture change: the map test now uses a placed floor and the mobile toggle.
  - 1 was a defect in my new test: the in-flight exit test's preview mock lacked product fields. It was fixed.
  - 2 were superseded s8 redirect assertions, now an explicit handoff.
- **Final:**
  - 20 frontend suites: 475/475 (34.7 s).
  - The 4 remaining consumer suites (return-scan-dialog-s7, unit-label-entry-l2, and the inventory and overview live-map commercial-access suites): 25/25 (6.2 s).
- tsc: 17, the accepted baseline. `git diff --check` clean; `test:config` 0; unmerged 0; staged 0.

## Attempt 2 (FS-D35–FS-D49, OD-1–OD-4)

| Decision(s) | Guarantee | Verification |
|---|---|---|
| FS-D35, D41 | Only the Free Stow, Problem Bin, physical-presence and Return-intake authorities moved; `recountRecovery` stays page-owned; no hidden mount and no duplicated adapter | `WmsOperationsPage.free-stow.rc02` (15, through the real shell owner), `problem-recovery.rc01` (3) |
| FS-D36 | Global and local entry share one adapter instance | `l13-2b` FS-D36; `FreeScanModeDialog.rc06` (local entry → shared view) |
| FS-D37, D45 | tenant / generation / instance fencing before dispatch and at completion | `l13-2b` FS-D37 ×3; rc02 "old scoped adapter cannot dispatch after account change" |
| FS-D38, D39, OD-3 | logout or unmount mid-write keeps the write-ahead record; recovery without replay; no recovery while revoked | `l13-2b` FS-D38/D39 and revocation |
| FS-D46 | Restoration never revives a retired adapter or origin | `l13-2b` revocation and origin generation. Mutation probe: keying the token without the access decision turns it RED |
| FS-D47 | Warehouse scanner ↔ global entry ↔ execution ↔ Reports never compete | `l13-2b` FS-D47; Reports is disabled while Free Scan is active (TopNav); executions are `aria-modal` |
| FS-D40, D49, OD-4 | Exact, operation-specific invalidation | `l13-2b` refresh (Free Stow keys; Return keys; Count key only) |
| OD-1, FS-D48 | Reconcile in place, then Count handoff with origin | `l13-2b` OD-1 ×2; `countFocus` source contract unchanged |
| OD-2, FS-D48 | Return intake overlay; decision handoff and Back restore path, query, hash and state | `l13-2b` OD-2 ×3; `global-return-launcher-s8`; `GlobalFreeScan.consolidation-l13` |
| FS-D42, D43 | Assigned sessions and legacy routes unchanged | 133-suite affected selection (`WmsOperationsPage.*`, Pick, Pack, Receive, Stow, Count, `FreeScanPage.rc06b`, `return-job-deeplink`) |

Superseded assertions, retargeted without weakening:
- The Attempt 1 intake navigation (`l13` and `s8`) is replaced by OD-2. The tests now assert the overlay and no navigation.
- The rc02 and rc01 host suites mount the page under the real shell owner.
- The CTA source contract reads `CountSetupDialog`, which holds the moved Count setup verbatim.

Baseline failures outside L1.3 (certified L1.1 route `/warehouse/floor-planning`):
- `ops-console-map-zones-navigation` ×2
- `WmsOperationsPage.floorPlanningNav` ×1

## Attempt 2C — correction and re-verification

| Finding | Correction | Evidence |
|---|---|---|
| FS-D45 instance ownership | Execution adapters are bound to one workflow instance (`execution.id`); reads are gated before and after await, writes before dispatch; bodies keyed by instance; Count handoff gated by a surface epoch. | `FreeScanExecutionProvider.l13-2c` (stale preview / superseded submit / stale Return fetch+add / Count after close-reopen). Mutation `live = () => true` → 3 RED; restored byte-identical. |
| FS-D49 exact refresh | Exit refreshes nothing. Refresh only on confirmed operations, per `freeScanAffectedKeys` (Free Stow, presence register, Problem Bin check/recorded resolve, return line, return complete). | l13-2c D49 cases; 2B exit/intake expectations retargeted to "no operation → no refresh". |
| FS-D47 scanner arbitration | `scannerOwned` covers entry modals and execution; Warehouse consumes it as `externalExecutionActive`; own trigger not self-disabled. | l13-2c D47 cases. |
| FS-D48 view state | `useFreeScanViewState` registry: snapshot at handoff capture, applied once, owner + pathname fenced, on the origin back path; bounded scroll retry. Adopted for read-only view state in OrdersOutbound, OrderFlow (pool view + inspection selection, never bulk `selected`) and Inventory (range). | `FreeScanOriginViewState.l13-2c` 3/3; apply-disabled mutation → RED; restored byte-identical. |
| Route assertions | `/floor-planning` → canonical `/warehouse/floor-planning` in ops-console-map-zones-navigation and WmsOperationsPage.floorPlanningNav. | 3/3. |
| TypeScript | 17 diagnostics, identical file list to the 2B baseline. | `tsc --noEmit` diff vs baseline: identical. |

RED-first record: 2B's suite was written after implementation (deviation). In 2C the
D45/D47/D49 suite was run RED before the fix (9 failed / 2 passed). The D48 suite was
written after implementation (deviation); its sensitivity is established by mutation.

## Attempt 2D — remaining contractual gaps

| Finding | Resolution | Targeted evidence |
|---|---|---|
| Orders Outbound syntax blocker | Corrected terminal-first before 2D; retain 2C evidence. | Orders Outbound affected regression: 9/9 PASS (prior terminal record). |
| FS-D45 post-confirmation fencing | Static trace confirms `freeStowRecovery.submit`, `check` and `resolve` use the adapter's shop/user token and session generation. `submit` rechecks before dispatch and after outcome; `check` and `resolve` delegate to recovery helpers with the same `current` fence, and committed refresh runs only while current. No correction required. | 2C stale-operation cases retained; 2D `FreeScanExecutionProvider.l13-2c` exact selection. |
| FS-D48 Problem Center origin state | Host owns the Free Scan registry hook; the module reports and restores only filters and inspection `selectedKey`. Confirmation, pending action, note and recovery state remain local and are not restored. | `ProblemCenterModuleFT2.free-scan-view-state`; 2C origin registry cases retained. |
| FS-D49 Free Stow movement | Inventory catalog (`products/catalog`) and Overview snapshot (`overview/modules-ft2`) consume moved stock and now invalidate on confirmed Free Stow. Existing occupancy, variant bins, bin statistics, bin log and live activity keys were already present. The `overview` prefix reaches the snapshot; `floor-planning` prefixes reach the location consumers. | `FreeScanExecutionProvider.l13-2c` confirmed Free Stow exact-key case. |

2D selection is limited to the changed Problem Center view-state case and the affected Free Scan provider case. All other 2C evidence is reused.

## Attempt 3 — UX consolidation

- **Authenticated browser diagnosis:** Chrome Network recorded the application XHR `GET /api/v1/wms/free-stow/preview` as HTTP 200 with `{"enabled":false}`. The backend's `freeStowEnabled()` reads `FREE_STOW_ENABLED === 'true'`; the running environment is genuinely unavailable. The launcher now distinguishes loading, request error, disabled, and ready while keeping all access gates. A separate unauthenticated console fetch returned 401 and was not used as readiness evidence.
- **Browser visual evidence (local app, 1329 × 1502 responsive viewport):** Before correction, Problem Bin displayed a small custom form in a full-screen gray canvas and “Return To Operations”; Reconcile used a separate narrow dialog without Free Scan Back/X. After correction, Problem Bin uses the canonical execution header, scanner and Exit; Reconcile uses the shared modal header, Back/X and footer. Scan Info, Scan a Return, Print LSU Labels and Find Replacement were compared directly in the dark theme: the same scanner tile/pill, centered `md` modal width, and Free Scan Back/X are visible. Scan Info was also inspected in the light theme, then dark mode restored. No transactional scan was submitted in the browser.
- **Presentation changes:** Free Stow, Problem Bin, Scan Info, Return lookup and Return intake use `ScannerField`; the Problem Bin and Return intake executions use `ExecutionSessionShell`; Reconcile setup uses `EntityDetailModal`; Find Replacement uses `md` width; Count uses the canonical scanner and 600px execution column. Count commit/recovery state and authority remain unchanged. Return intake disables Exit during in-flight line and completion writes.
- **Targeted regression:** `FreeScanModeDialog.readiness-l13`, `FreeScanExecutionProvider.l13-2c`, `FreeScanModeDialog.rc06`, `ProblemBinPresenceFlow`, `ScanInfoDialog.rc05`, `return-scan-dialog-s7`, `GlobalReplacementFinderDialog.context-s8`, `FreeStowSessionPage.canonical-shell-l13`, `WmsCtaTierConsistency`, `GlobalFreeScan.consolidation-l13`, `RecountLeaveSemantics`, `RecountFreshNoBins`, `WmsOperationsPage.recountCreateEntry`, `ReturnSessionPage.free-scan-shell`. The first affected 8-suite selection found two presentation regressions: Scan Info's exact preserved-scan message and Count setup's secondary button token. Both were corrected; their two exact suites passed 53/53. The other six suites passed in the same selection; Count neighbours passed 26/26, readiness/provider 15/15, and Return exit guard 1/1. Existing 1–2D functional evidence is reused.
- **Visual boundary:** Free Stow execution and a live Count task were not available to enter in this browser session; Free Stow remains backend disabled. Owner visual acceptance remains pending.
- **390 × 616 mobile inspection:** The launcher initially scrolled its final tile and Scan Info's long scanner hint clipped. After compacting narrow-screen tiles, the browser showed all seven launcher tiles within the modal without scrolling. The Scan Info placeholder was shortened; its mobile retest is covered by the affected scanner suite. Desktop sizing remains unchanged. The two exact affected suites passed 36/36.

## Attempt 4 — rollout retirement contract and blocked RED

The following expectations supersede assertions that a missing or false rollout environment variable denies an otherwise authorized operation. Existing tenant, FT2, action, custody, reservation, conservation, replay, recovery and subscription assertions remain binding.

| Decision | Targeted RED/GREEN expectation |
|---|---|
| FS-D50 | An authorized Free Stow exact movement commits and its actor-scoped receipt remains readable while `FREE_STOW_ENABLED=false`; a fresh write after FT2 revocation remains forbidden with no further stock change. The no-query readiness request disappears; the read-only connectivity and operational preview remain. |
| FS-D51 | Authorized current Problem Bin registration and resolution work independent of `PROBLEM_BIN_REGISTRATION_ENABLED`; the legacy quarantine mutation routes remain closed independent of `PROBLEM_BIN_QUARANTINE_ENABLED`, while recorded outcomes and custody resolution remain available. |
| FS-D52 | Replacement acquisition, scan identification, custody, pack eligibility, cycle resolution and cancellation all see the same durable cycle state independent of `PACK_EXCEPTION_CYCLES_ENABLED`; PostgreSQL stock and replay guarantees still pass. |
| FS-D53 | With migration 0239 and a valid tenant baseline, the worker discovers and dispatches committed correction intents independent of `SHOPIFY_RECOUNT_CORRECTION_SYNC_ENABLED`; no-baseline holds, tenant fencing, retry and idempotency remain. |

**2026-12-14 execution boundary:** The exact FS-D50 integration case was updated first (`free-stow.rc02.test.ts`, one named case). The RED attempt used `node scripts/with-test-db.js -- npx --no-install jest --selectProjects backend-integration --runInBand --forceExit tests/integration/wms/free-stow.rc02.test.ts -t 'environment switch does not gate writes'`. The harness returned `DISPOSABLE_TEST_CONTEXT_REJECTED` before creating a database or running Jest (exit 1, 0.16 s). No `SYNCHROFLOW_TEST_*` or PostgreSQL test context variables are present. This is infrastructure rejection, **not an observed test RED**. No switch implementation was changed. PostgreSQL verification is required before retiring inventory or synchronization gates.

### Continuation: isolated runner and targeted RED

- The owner supplied `scripts/ci/local-integration.sh`; its externally run FS-D50 RED was expected 200, received 409 at the intended assertion (`free-stow.rc02.test.ts:235`; 5 pass, 15 fail after the first assertion leaked `FREE_STOW_ENABLED=false`; Jest 6.707 s, runner 102 s, zero orphan databases). The test now restores the prior environment value in `finally`.
- The seven recount-claim 409s had a separate cause: the fixture sent `{}` to ordinary Recount claim, count and close routes, which require an operation ID and claim generation. The fixture now uses the request shape already established by `free-stow-concurrency.rc02.test.ts`. This corrects the test fixture, not the Recount execution authority.
- FS-D51/D52 RED: the exact `pack-ui-integration-001.test.ts` runner returned 409 where the retargeted same-receipt replay expected 200 with both historical variables false. Five cases passed, two failed (one intended RED, one pre-existing Problem Center access expectation); Jest 16.624 s, runner 98 s, zero orphan databases. The latter assertion now reflects the current 403 Problem Center grant boundary.
- FS-D53 RED: one exact worker unit case expected migration 0239 tenant discovery without a rollout variable; zero discovery calls occurred (one fail, 68 skipped, Jest 0.8 s).
- Backend TypeScript check after the switch removal passed. Frontend TypeScript still reports the established baseline diagnostics outside the changed files. Exact frontend no-readiness-probe case passed 1/1; existing provider and launcher suites passed 15/15. FS-D51 settlement authority unit selection passed 14/14.

### GREEN and deployment boundary

- The first six-suite PostgreSQL selection, after implementation, passed `problem-bin-registration.test.ts` (14.498 s Jest) and `pack-recovery-certification.test.ts` (30.944 s Jest). The remaining suites exposed stale fixture and retired-route assertions, not a switch-dependent inventory failure; disposable cleanup reported zero orphans.
- The exact four-suite rerun passed `shopify-recount-correction-dispatch-rc04.test.ts` (60.602 s Jest), `pack-ui-integration-001.test.ts` (16.347 s Jest) and `problem-bin-quarantine.test.ts`. Free Stow's six quantity cases still used an empty B location to create a Recount; the current Recount route refused that scope with 400. The fixture now seeds positive B stock and proves its transition to zero through ordinary count, owner review and commit, matching the certified concurrency fixture. That run completed in 162 s with zero orphan databases.
- The final exact `free-stow.rc02.test.ts` rerun passed **20/20** (Jest 8.944 s; isolated runner 79 s; zero orphan databases). The FS-D50 false-variable movement and subsequent FT2 denial passed in this selection. The six-suite guarantee is therefore GREEN across the exact affected suites; unchanged functional evidence is reused.
- Worker activation without its rollout variable passed the exact RED-to-GREEN unit case (Jest 0.687 s); the worker lifecycle and retired quarantine unit suites passed in the affected unit selection. The FS-D51 settlement authority selection passed 14/14; after its query-double supplied the already-required verified identity fields, the full registration-boundary unit suite passed 23/23 (Jest 2.341 s). Frontend Free Stow provider/launcher passed 15/15, the explicit no-readiness-request case passed 1/1, and Warehouse host Free Stow passed 15/15. Backend TypeScript passed; frontend TypeScript retains only established diagnostics outside the changed files. `git diff --check` passed.
- **Deployment prerequisites:** apply and verify migration 0239 before starting the unconditional recount worker. Apply and verify Pack migrations 0243, 0244, 0246 and the loss-authority migration 0250 before using unconditional replacement custody and cycle resolution. The disposable runner applied the full migration chain and verified RLS on 171 tenant tables. Production migration state was not inspected or changed. Tenant Shopify baseline, credentials, retry, receipt and idempotency guards remain in force; `held_no_baseline` corrections remain explicitly held.

## Attempt 6 — correction, owner acceptance and live-browser boundary (2026-12-15)

- **Owner browser acceptance:** the owner accepted every browser scenario and exit check that was available in Attempts 1–5. That evidence is kept and reused.
- **TypeScript correction:** `FreeScanExecutionView.tsx:48` now passes `disabled={Boolean(suspended)}` to `ProblemBinPresenceFlow`, which requires a `boolean`. Behaviour is unchanged because `undefined` already meant not suspended. The `modules/wms` TypeScript check passes with 0 errors. The frontend TypeScript check reports nothing in `FreeScanExecutionView` or `ProblemBinPresenceFlow`. The 17 remaining errors are the established baseline outside the changed lines. This includes `problemBinApi.ts:154`, which is already present at HEAD; this work changed only a comment in that file.
- **Problem Bin registration exit regression:** a new case in `ProblemBinPresenceFlow.test.tsx` covers:
  - the exact eyebrow, title and body copy for the saved and pending exit sheets;
  - exit refused while a submission is in flight (Exit disabled, no sheet, `onExit` not called);
  - after leaving with a pending scan, exactly one local record that keeps the pending `operation_id`.
- **Targeted result:** `ProblemBinPresenceFlow` plus the two `FreeScanExecutionProvider` suites passed 3/3 suites and 30/30 tests.

### Remaining live-browser limitations

The QA tenant has no eligible records for these three scenarios, so they were not executed in a browser. No mutation was performed to create them. The shortest safe route uses existing workflows in this order:

1. **Successful Free Stow movement.** Free Stow needs a labelled LSU with exact unit proof at its source and an empty or compatible destination bin. Steps:
   - Receive one unit on an open PO through the normal Purchasing Receive flow and print its LSU.
   - Open Free Stow and scan that LSU, then a bin.
   - This produces one `location_transfer` pair, and the unit becomes `stowed`.
2. **Actionable replacement.** The candidate list only offers `stowed` units for the order's variant at a non-root location. Unstowed root stock is marked `unstowed_root_stock_requires_stow`.
   - Use the unit stowed in step 1.
   - Raise a Pack exception for an order of that same variant.
   - Find Replacement then shows an actionable candidate. Acquiring it is a further mutation that requires separate approval.
3. **Return intake execution.** `resolveOrCreateReturnJobForScan` creates the return job when Scan a Return scans a fulfilled order's LSU or order reference.
   - Use a test order that has already shipped. Steps 1 and 2 can supply it if that order is packed and shipped.
   - Scanning it opens Return intake. Processing lines and completing the job are mutations.

Each step mutates tenant inventory or order state, so each needs explicit owner authorisation on a disposable QA tenant. Until then these scenarios remain covered only by their existing unit and PostgreSQL integration evidence.

## L1.3 CERT-01 — Owner acceptance (2026-12-15)

Scope: SF-UX-FREE-SCAN-CONSOLIDATION-001, FS-D01–FS-D53.

Verdict: PASS for verified local scope, with owner-ratified
browser verification exceptions.

- Attempts 1–6 evidence retained.
- Available owner browser scenarios accepted.
- Targeted closure: 30/30 PASS.
- Rollout retirement PostgreSQL evidence retained.
- FreeScanPage.rc06b subsequent regression closure: 17/17 PASS.
- WMS TypeScript: zero errors.
- Frontend TypeScript: accepted 17-diagnostic baseline.

Mandatory L4 E2E verification before Shopify submission:
1. Successful Free Stow movement.
2. Actionable replacement selection and execution.
3. Return intake execution.

These scenarios remain unverified in a live browser.
Owner-approved deferral does not waive functional guarantees.

Production prerequisites remain binding:
verify migrations 0239, 0243, 0244, 0246 and 0250
before enabling the affected unconditional authorities.

Consolidated release verification and CERT-02 remain outstanding.
No production deployment authority granted.
