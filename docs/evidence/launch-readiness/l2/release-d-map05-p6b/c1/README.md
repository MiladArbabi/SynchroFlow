# MAP-05 P6-B, correction C1: PB-2, PB-6, PB-7 (2026-12-30)

**Status: complete locally, uncommitted; returned for independent delta certification.** Rules: map decision contract v1.48. Evidence class: `SAME_SESSION_VERIFY`. The first session stopped at its time limit; this record covers that session and the verification that followed. The follow-up changed no product code.

| Check | Result |
|---|---|
| Interface and pure functions, before (`red.txt`) | 36 failed, 104 passed. 35 are the new contract; the other, a P6-A C3 case, passed in every later run |
| Server, before (`red.txt`) | 7 of 10 fail on the source from before C1: no orders awaiting handover, no cutoff state, and an invalid timezone that Postgres refuses, after which the request does not end. The 3 on plan access and the Overview figures pass before and after, as those rules did not change |
| Interface and contract suites, final source (`green.txt`) | 69 suites, 1100 passed; the older Order Detail suite `sla-treatment`, 6 passed |
| Server suites, final source (`server.txt`) | 5 suites, 95 passed, `dispatch-truth-p6b-c1` 10 of 10 |
| Browser (`browser.txt`, pictures; `harness/run.mjs`) | 20 checks passed: the Pace card at 1440 and 390 px, light and dark; the display at 1920 px; every cutoff state on both |
| Types (`tsc-web.txt`) | Backend 0. Web 19 with Overview and Floor Planning read from source, all in files unchanged since HEAD |

**19 against 20.** The twentieth, `OverviewMapContext.tsx(71,7)`, came from the compiled declarations of `@lasyncro/floor-planning`, which are older than its source. My earlier count read only Overview from source. The compiled files in the worktree were not rebuilt.

**Proven on the server:** orders fulfilled on any channel (4) against LaSyncro departures (2); a partly dispatched order counted once, as departed; an order that left last month in neither; Basic refused, Core refused the live map, Growth and Scale equal on every surface; an invalid timezone with orders, and a passed cutoff, on Overview, Warehouse Analytics, the Floor Display and Order Detail.

**Fixture, `dispatch-truth-p6b-c1`:** the projection guard is set in the transaction; `lasyncro_fulfillment_id` is given. After the run on the old source, the Floor Display was added to the invalid-timezone and passed-cutoff cases, which already failed there; those added lines were not run on the old source.
**Changed existing assertions:** the surface rule on the WMS/legacy split (reworded, still bans the raw fields); two exact summaries in `wms-analytics-availability` gain `departed_today`; two lists in `wms-analytics-v1-gh1231` gain the new fields.
**Only in the disposable copy:** a warehouse root row in `live-activity-spatial-truth-c2e` (without it five of its cases fail, as reported with P6-B), and three frontend files let through by the runner.
**Harness:** one browser check first failed because it measured the progress bar during its one-second animation; it now waits for the end. The page is mounted once the plan is known, as the gate in `WmsFT2Page` does; mounted earlier it keeps two columns at 390 px.

**Left alone:** Outbound period lists and exports still fail in SQL for an invalid timezone; historical Analytics keeps its disclosed UTC fallback.

**Remaining:** independent certification; a signed-in check on a rebuilt runtime.
