# REVIEW-01 resolution, Release D (2026-12-28)

State: corrected and tested by the session that did the review, so **it is not independent for this delta**. INDEPENDENT_DELTA review outstanding. Uncommitted. NOT certified.

## Disposition

| Finding | Disposition |
|---|---|
| B1: suggested quantity and "days left" for uncounted items | **Withdrawn, the finding was wrong.** The forecast plans only items with a stock record (`computeVariantPlanning`, default mode), so an uncounted item gets none. It came from reading consumers without the producer. No production code changed; a regression test now pins the behaviour. |
| B1, smaller part: supplier advice returns a suggested quantity | **Withdrawn**, same cause. |
| S1: refunds counted as returns | **Corrected** in Returns Overview (summary, product table, condition figures), product operator facts and the returns CSV. Definition: `services/returns/returnedUnits.ts`. The product rate is refunds over orders and is now named refund rate. Help updated. |
| S2: phone shows "0 units left" for uncounted items | **Withdrawn**, same cause as B1. |

## Remaining supplier findings

| # | Finding | Disposition |
|---|---|---|
| 1 | Migration locks | Deployment condition D-LOCK |
| 2 | Older defect records | Deployment condition D-DATA |
| 3 | Average delivery days uses the On time orders | Unchanged; owner to confirm |
| 4 | Unknown On time ranks as 0 | Unchanged: any other order is an owner decision |
| 5 | Return rate above 100% | Unchanged: follows the ratified definition |
| 6 | Stock alerts | Unchanged; no quantity is suggested |
| - | Stored figures written between migration and deploy | Deployment condition D-RECON |

See [deployment-conditions.md](deployment-conditions.md).

## Raw evidence (SIMULATED_TEST, SAME_SESSION_VERIFY)

| File | Content |
|---|---|
| `01-red-integration.log` | New tests against unchanged production code: 2 failed, 90 passed. The S1 test stopped at its first assertion (5 returned instead of 1), so its facts and CSV assertions were not seen failing. The stock test failed because no forecast exists, which disproved B1. |
| `02-green-integration.log` | Corrected code: 178 of 178 tests passed in 4 suites. The fifth, `orders-outbound-export.contract.test.ts`, did not load: the isolated copy does not include the web file it imports. Not run. |
| `03-web-unit.log` | 274 of 274 in 20 suites |
| `04-types.log` | Backend 0 errors; web 19, the recorded baseline, none in the changed files |
| `05-contract.log` | Export plan access and plan-access mounts: 19 of 19 |
| `source-fingerprint.sha256` | Hashes of the files in this delta |

Integration ran through `scripts/ci/local-integration.sh` in a separate copy with its own containers (label `synchroflow.rc1=c33fa6486627`). The GH-1396 runner was not touched. Phone code is as it was before this work, so phone tests were not rerun.

## Observation, not changed

With nothing counted yet, the phone's demand view reads "0 SKUs monitored · all healthy".

## For the delta review

The files in `source-fingerprint.sha256`. Check the returned-unit rule against `returns.correlation.controller.ts`, which states the same rule in its own SQL, and confirm the B1 and S2 withdrawal in `demandIntelligence.service.ts`.
