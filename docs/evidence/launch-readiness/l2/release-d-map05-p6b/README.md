# MAP-05 P6-B: carrier cutoff, UPH, Operations Pulse and Carrier Settings (2026-12-30)

**Status: implemented and verified locally, uncommitted, returned for independent certification.** Rules: map decision contract v1.47, PB-1 to PB-8. Evidence class: `SAME_SESSION_VERIFY`; server tests on the disposable database; browser `SIMULATED_TEST` (stand-in API, not signed in). Baseline `feat/release-d` at `d01d75493` plus uncommitted work.

## What was wrong, and what it is now

| Area | Before | Now |
|---|---|---|
| Setting the cutoff | The page used `/api/v1/modules/cashflow/settings`, which the server does not mount: it could neither load nor save. That handler also required Growth, had no role check and accepted 99:99 | `GET/PATCH /api/v1/settings/shop/carrier-cutoff`: owner or admin, from Core, 00:00 to 23:59 or empty. Same column |
| Reading the cutoff | Each surface worked it out; a missing timezone was read as UTC | One reader, `readCarrierCutoff`: upcoming, passed, not set, unknown |
| Required UPH, on-track | Open orders × units per order *line*, including picked and packed work, ÷ everyone on the schedule, compared with a picking-only rate | Null in the API and shown nowhere |
| Pick progress | Units picked ÷ order lines | Units picked of units, of batches being picked |
| Shipped today (analytics, display) | Any shipped order whose row changed today | Departures in the shop's day, the certified Overview population |
| Display progress bar | Shipped orders of all channels against open floor orders | Orders packed in LaSyncro only |
| Pulse | Mixed text rows | One tile form with the unit in the label; gaps are named |
| Carrier Settings | One long page | Two equal columns, dispatch and connections; the page does not scroll on desktop |

## Results

- **RED** (`red.txt`): interface 24 failed, 3 passed; server 16 failed, 2 passed.
- **GREEN** (`green.txt`): 51 affected interface and contract suites, 1020 passed. All Overview, settings, map, Warehouse Analytics and display suites: 72 suites, 936 passed. The two sets overlap. Server: 3 suites, 67 passed.
- **Permissions:** plan and role are refused separately on the real route: Basic by plan, operator on an included plan by role, no sign-in, another shop. The live countdown is refused below Growth.
- **Same figures everywhere:** one test reads Overview and Warehouse Analytics on the same shop and compares shipped today, orders awaiting the carrier and the cutoff. The display uses the same server function as Warehouse Analytics.
- **Types:** backend, shared and overview 0. Web 20 with the current overview source (`tsc-web-current-source.txt`), the baseline number. In the worktree it reports 21 (`tsc-web-worktree.txt`), because `modules/overview/dist` is older than the source. It was not rebuilt.
- **Browser** (`browser.txt`): 27 checks at 1440 and 390, light and dark, and the display at 1920.

## For the reviewer

- **Changed assertions, five:** four Pulse texts became tile texts, and "80% lines picked" became "4 of 20 units picked". No other existing assertion changed.
- **Older server test that fails without P6-B:** `live-activity-spatial-truth-c2e` (5 cases) creates locations without the warehouse root that committed migration 0251 requires, and stops there. It passes with that one row added. The row was added in the disposable copy only; the file in the worktree is unchanged and still fails.
- **Runner:** `wms-analytics-v1-gh1231` imports a frontend file that the local runner leaves out. The disposable copy let that file and the types it names through. `server-first-run.txt` holds the run before both adaptations.
- **P6-A list:** `OverviewFT2Page.tsx`, the contract and the ledger changed after the P6-A fingerprints; this list replaces them for those files.

## Not done

- A signed-in check on a rebuilt runtime.
- `getCostStory` still dates historical shipped orders by the last change of the row. It is not a current figure and was left alone.
- The start of the shop's day can be an hour off on the days the clocks change, as already documented in the code.
- The display shows "Invalid or expired token" for any loading error.
