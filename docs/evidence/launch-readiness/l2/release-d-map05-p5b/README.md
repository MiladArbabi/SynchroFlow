# MAP-05 P5-B: unified warehouse intelligence, S1 to S4 and dispatch groupings (2026-12-29)

**Certification (owner, 2026-12-30): P5-B S1 to S3 and dispatch groupings with C1 (28 fingerprints matched) and S4 with its own C1 (40 matched) are independently certified under v1.42. P5-A and P5-B are frozen.** The review notes below reflect the earlier runs. Signed-in paired runtime, owner visual acceptance and Help remain open. Rules: map decision contract v1.42, "MAP-05 P5-B", B1 to B10 and CV-1 to CV-6. Evidence class: `SAME_SESSION_VERIFY`; the browser check is `SIMULATED_TEST`. Uncommitted, on `feat/release-d` at `d01d75493`.
No migration, table or write path.

| File | Content |
|---|---|
| `red-ui.txt`, `red-integration.txt`, `red-older-suites.txt` | New cases against the source before P5-B |
| `green-integration.txt`, `green-ui.txt` | Results on the final source |
| `tsc-web.txt` | Frontend type check |
| `p5b.patch` | Changed files that existed before, against their state before P5-B. New files are in the tree. The P5-B cases added to `dispatch-s5` and `outbound-read-model.contract` are not in the patch, because no copy was taken before editing |
| `fingerprints.sha256` | Pre-certification SHA-256 after S4 with C1. All 40 matched before recording certification. The 38 other files still match. Only the map decision contract and milestone ledger differ after recording v1.42. The earlier S1 to S3 baseline is `s4/fingerprints-before-s4.sha256` |
| `c1/` | Correction C1: RED, GREEN, patch against the state before C1, earlier fingerprints, browser check |
| `s4/` | S4: RED, GREEN, patch against the certified state, certified fingerprints, browser check |
| `s4/c1/` | Correction C1 of S4: RED, GREEN, patch against S4, fingerprints before it |
| `harness/`, `browser.txt`, `*.jpg` | Browser check: script, facts and pictures |

## RED

- `warehouse-intelligence.p5b`: six cases fail on behaviour (awaiting pack 10 where 8 were picked; 3 stow tasks where the list offers 2; unlocated stow absent). Two plan cases pass before and after: they protect lower plans.
- **The first RED run of this suite proved nothing:** its fixture had no warehouse root row and failed before any figure was read. The fixture was completed and RED was taken again on the old source.
- **B2 has no valid RED.** Its fixture also lacked a receipt line, completed after the second run. It is green on the final source only.
- Overview: 7 of 11 failed, 4 protective cases passed. The Ops Console suite could not load, because its hook did not exist.

## Changes to older tests

Six Ops Console suites render without the plan provider that the app always has. Each got one stand-in for `useWorkObligationRows`, as they already have for the Problem Center summary. No assertion was changed or removed.

## Browser check

The real Overview page and Ops Console, bundled from source, with a stand-in API. **Not signed in**: no server or database behind it. Widths 1440, 1280 and 390, light and dark, reduced motion, a failing stow read, Basic and Core.
It found one defect, now corrected: the line for unlocated stow was cut off at 1280 and not visible at 390.

## Limits and open points

- The launcher exits 1 after passing suites (`CLEANUP_FAILURE_STAGE=inventory`), as recorded earlier in the ledger. It dropped its own databases.
- `live-activity-spatial-truth-c2e` fails as committed: its fixture has no warehouse root row. A temporary copy with that row passes on the final source. The committed file was not changed.
- The `CanvasEditor` suites were not run to completion: a combined run was stopped after four minutes without a result. Their source is unchanged by P5-B.
- Noticed, not changed: the map footer divides units picked by a number of lines.
- Two files of the certified P5-A fingerprints changed: `OverviewFT2Page.tsx` and the map decision contract; see `p5b.patch`. The others are identical.
- Help: no article describes these figures or the two Ops Console rows, and none is made wrong. Not updated; open for the Help step of the contract (step 6).
- Open: independent certification, a signed-in check on a paired runtime, owner visual acceptance.

## Correction C1 (2026-12-30)

Two blockers from the independent review. All fingerprints matched before the first edit.

| Blocker | Cause | Correction |
|---|---|---|
| B7d, CV-3 | The notice of a partly departed cancelled order depended on the count of whole orders, and the map draws no station at 0. "Open outbound" opened Awaiting handover, which never lists a partly departed order | At 0 the notice stands alone in the corner. The panel opens the Outbound list that holds the order; with both kinds present there is one link for each. New read-only figure `cancelledPartlyDeparted` |
| B3, B6 | Inbound and Warehouse Operations kept different shapes under `['wms', 'stow-tasks']` | One reader, one shape, one key (`pages/wms/stowTasks.ts`), also used by the Ops Console row |

- **Also corrected (B3):** Inbound's "Awaiting stow" counted whole tasks. It now counts the units still to place, like the map and the Console (8 instead of 11 in the test).
- **Unchanged:** Outbound's filters and populations, the count of the station, its look and place on the map, the shared map canvas. No assertion in an existing case changed.
- **Integration D14** uses real handovers. Before C1 it stopped at its first new assertion, the missing figure. Its Outbound assertions therefore have no RED: they protect the existing lists the panel now opens.
- **Browser check** (`c1/browser.txt`, `harness/run-c1.mjs`): real page and canvas, stand-in API, **not signed in**. 1440 light and 390 dark: notice and panel show at 0 whole orders, and the map stands at the same position with and without them.
- The launcher exits 1 after passing suites, with the known `CLEANUP_FAILURE_STAGE=inventory`; it dropped its database.
- Earlier pictures and results outside `c1/` are reused; they show states that C1 does not change.

## S4, recoverable units (2026-12-30)

All 28 certified fingerprints matched before the first edit. Readings and limits of the rule: contract, "Implementation record (v1.42, S4)".

| Case | Proof (`recoverable-shortages.p5b-s4`, real routes, disposable database) |
|---|---|
| Eligibility, B5a, B5b | Cancelled-order units shown; ordinary quarantine, missing units and cases without evidence not shown; amended orders only while Shopify removed the items; stock, movements, tasks and blockers identical after the read |
| Partial recovery | Short 5 with 2 units: both numbers stay |
| Write-off, discard, re-stow, B5c | The units leave the figure; after re-stow one stow task, order still blocked |
| Shared shortage, B5d | Two orders, one figure |
| Unknown | Uncounted item: shortage null. Failed or incomplete reads: UI suite |
| Plan, role, tenant, B8 | Basic and Core 403; downgrade closes the figure and re-stow still works on Core; operator only with Problem Center access; second shop empty |
| Held Receive units | One case added to `receive-held-recovery-stow-s4-5-i3`: 2 units, none while the Shopify sync is off, 1 after one re-stow |

- **RED:** 17 of 18 integration cases failed because the route did not exist (404), so they prove absence and not single rules. **The operator case failed on its own fixture and has no valid RED.** UI: 12 of 13 failed, 1 protective case passed. The held-unit case was written with the code and has no RED; its first run failed because its order had no fulfilment status row, completed since.
- **Moved, not changed:** the checks for held Receive units went into one function that `re_stow` and the figure both call. The Pack-cycle check can skip its row locks for this figure only. All suites of both areas pass.
- **Older test:** `OverviewFT2Page.stock-inspection` renders without the query provider the app always has. It got one stand-in; no assertion changed.
- **Not caused by S4:** `ProblemCenterPage.role-composition-gh1222` (1 case, in the ledger before) and `pick-location-truth-01.contract` (3 cases; test and service are unchanged since before S4). `problem-center-loss-authority` (3 of 44) fails because its stand-in lacks `resolveStoredLocationScan`, a function S4 does not touch. The last two are open: their stand-ins do not know the current location code. Neither was corrected here.
- Two migration suites (0226, 0227) failed in the combined run, because they need a database without held-unit evidence. Run alone, they pass (9 and 13).
- The launcher exits 1 after passing suites, with the known `CLEANUP_FAILURE_STAGE=inventory`; it dropped its databases.
- **Browser check** (`s4/browser.txt`, `harness/run-s4.mjs`): real page and canvas, stand-in API, **not signed in**. At 390 the corner scrolls to reach the second action.
- Not tested: more than 100 open cases against a database (UI wording only), and speed with many cases.
- Open: independent certification, a signed-in check on a paired runtime, owner visual acceptance.

## S4, correction C1 (2026-12-30)

One blocker from the independent review, B8. All 40 S4 fingerprints matched before the first edit.

**Cause:** the panel hid the figures only while the *latest* error was a 403. A later 500 replaced that error, and the figures still in memory returned with the action.
**Correction** (`useRecoverableShortages.ts`, one line in `OverviewMapOrders.tsx`): a refusal is kept as the answer itself, so it replaces the figures and only a successful read ends it. Figures from before the panel opened are not shown. The action needs a successful read.

| Case | Shown now |
|---|---|
| 200, 403, 500, 200 | figures, nothing, nothing, new figures |
| Refused, panel closed and reopened, 500 | nothing |
| First read fails, operator | nothing |
| First read fails, owner or admin | "unknown", without the action |
| Plan lost and regained, new read pending or failed | no earlier figures, no action |
| Other shop or other person | no earlier figures, no action |
| Authorized, later read fails | last figures, marked "Last loaded", with the action |

- **RED:** 9 of 10 new cases failed; the last row passed before and protects it. The first RED run had a test helper that checked before the page was told; it was corrected and RED taken again on the S4 source. No assertion changed.
- **Reading, for the reviewer:** owners and admins see "unknown" after a failed first read, because Problem Center access belongs to their role and B4 forbids silence. After a refusal they see nothing either.
- **Reused:** all server, integration, contract and browser evidence of S4; no server file changed. The browser pictures show authorized reads, which look the same.
