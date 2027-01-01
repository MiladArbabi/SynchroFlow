# Release D: independent delta review package, return intake and Stow (2026-12-28)

State: implemented and tested, uncommitted, on `feat/release-d` at `d01d75493`. **NOT certified.** Tier HIGH (inventory). The implementing session cannot review its own delta.

## Defects reproduced, then corrected

All in `tests/integration/returns/returns-intake-stow-integrity.test.ts`, real routes and PostgreSQL.

| Defect on the old code | Correction |
|---|---|
| Both intake paths took in any quantity | Received for an order and item, on returns of the same origin, cannot exceed what was ordered (`assertIntakeWithinOrder`, advisory lock) |
| A refund line could be received again, adding a second Stow task | A line with a received quantity is refused; one saved with 0 can still be received |
| A refund line of another return was accepted | Refused as not found |
| Two scans at once both counted | Serialized; one is refused |
| Non-integer or negative quantities were accepted | 400 |
| Return Stow placed more than the task held | Capped at what is outstanding; without a quantity, the outstanding amount is placed |
| Stock could rise by more than the movements and units | One unit per item placed, or nothing is written |
| Product-scan putaway took units still waiting after receiving ahead of the returned ones | Takes units recorded as sent or returned first |
| The same unit, returned again into the same bin, failed with a server error | The repeat movement uses reference type `inventory_unit_return` |

A quantity of 0 on a refund line is accepted and writes no Stow task. Units received before their refund no longer raise a shortfall.

## Metric semantics

| Figure | Rule now |
|---|---|
| Refund rate (product table, product facts, summary) | Orders with a refund over orders, so at most 100% |
| Restock rate | Put away from customer returns over returned from customers. The cap at 100% remains |
| Supplier return rate | Unchanged. Above 100% only when a unit is returned, resold and returned again |
| Supplier ranking | Unchanged from the previous round: unknown On time or Fill counts as the average |

## Please challenge

1. **Stow with a unit that is not out.** The phone sends a unit id picked by the barcode resolver, often one already in stock, so such a unit is not refused; shipped units are taken instead. A label scanned twice can therefore place the second unit of the task. Stock, movements and units still agree, and the task total caps it.
2. **Units still waiting after receiving are still used** when too few are recorded as sent or returned. Existing Stow contracts (`receive-held-safety-s4-2`) require it, so it was not removed. It can leave a receive putaway short of units. Owner decision.
3. **Receipt before refund.** The limit is per order and item. With more than one ordered, a unit received early can be received once more through the refund line, up to the ordered quantity.
4. **The limit for undelivered returns** is counted apart from customer returns, so a reshipped order can be returned.
5. **Other Stow triggers** now also refuse a quantity above the task and a unit count that differs from the quantity.
6. **Screens.** A refused scan on the web shows a generic "status code 409" message.

## Deployment conditions

[deployment-conditions.md](release-d-review-01/deployment-conditions.md): D-LOCK, D-RECON, D-DATA, D-API, and new: D-INTAKE (stored excess is not corrected) and D-FLOW (return Stow needs units recorded as shipped). Migration 0295 is unchanged, so its isolated validation (`release-d-review-01/10-green-integration.log`) stands. The 60-second limit still awaits owner approval.

## Evidence (SIMULATED_TEST, SAME_SESSION_VERIFY), in `release-d-review-01/`

| File | Content |
|---|---|
| `12-red-intake.log`, `13-red-intake-metrics.log` | Invalid first runs: a fixture column, then a wrong route. In `13`, the two metric tests are a valid failure (200% and the restock rate) |
| `14-red-intake.log` | Old code: 10 of 11 failed for the defects above; the partial-and-resale case is a control |
| `15-green.log` | First run of 33 affected suites: 6 failed (10 tests from this change, 57 seat errors) |
| `16-baseline-seat.log` | The two seat-error suites on `HEAD`: 57 failed, 1 passed |
| `17-green.log` | Final code, the other 31 suites: 537 passed, 3 skipped |
| `delta-fingerprint.sha256` | Hashes of this delta |

Also on the final code: 12 contract suites, 148/148; backend `tsc` clean. Logs are filtered to result and failure lines.

**Not verified:** `opening-inventory-physical-target.service` and `scan-act-rc01-problem-outcome.red` fail with `WorkSeatError` on `HEAD` and on this code, so their return Stow cases (C08A, P03) never ran. No browser or device check.

One of the new tests was changed during the work: it first expected a repeated unit id to be refused, which would have broken phone putaway (challenge 1).

## Round 2: remaining blockers (2026-12-28)

| Blocker | Old behaviour (reproduced) | Now |
|---|---|---|
| Refund arriving after a receipt | The refund line took the same unit in again when more than one was ordered | It adds only refunded units not yet received; any further physical unit is scanned in. Replaces challenge 3 |
| Return Stow custody | Took units of open receipts and waiting putaways | A unit marked `received` is used only when its receipt is closed, nothing is deferred and no putaway or exception is left. Replaces challenges 2 and the owner question on it |
| Supplier ranking | Unknown counted as the average, an invented figure; unknown defects counted as none | A figure counts only when every compared supplier has it |
| Refused return scan | The web showed a status code; a refused line save showed nothing | The reason is shown |
| Work seats in tests | `opening-inventory-physical-target` could not run | Its fixture gets a plan with a seat; its return Stow cases now run |

**Older tests changed.** The D2 ranking case now states the new rule. Two `receive-held-safety-s4-2` cases used an open receipt for return Stow; they now close it first, with unchanged assertions. `scan-act-rc01` is unchanged and still fails on seats: it has no return Stow case.

**Owner decisions still open.**

1. Ranking: one supplier without history turns a figure off for all. The alternative is to list unknown suppliers apart.
2. A unit received before its refund is matched by order and item, not by label. Two different units (one scanned early, one refunded and handed over later) must both be scanned.

**New deployment risk (D-FLOW).** Shops whose returned units are only on record as `received` under an unfinished receipt or putaway are now refused at return Stow until that work is finished.

Evidence: `release-d-review-01/18-red-blockers.log` (old code: 5 failed, 79 passed), `19-green-blockers.log`.


### Impact-based selection (owner instruction, 2026-12-28)

Changed in round 2: the refund-line cover rule in `assertIntakeWithinOrder` (consumers: desk line save and scanned intake), the `return_restock` unit selection in `confirmStow`, the supplier score in the item sourcing route, and the refusal text in two web files.

| Suite | Why it is material |
|---|---|
| `returns-intake-stow-integrity` | Intake limits, duplicate receipt, custody, concurrency, another shop |
| `returns-supplier-attribution-d2` | Supplier score and an intake consumer |
| `receive-held-safety-s4-2` | Return Stow choosing among received and held units |
| `stow-inventory-credit-enqueue`, `return-restock-release-capacity-1145a`, `stow-shopify-push-trigger-contract`, `stow-receive-lineage-contract`, `stow-placements-read-contract` | Confirm a `return_restock` task |
| `opening-inventory-physical-target` | Its return Stow cases, unblocked by the seat fixture |
| `foundational-workflows-plan-access-01` | Return intake and restock through the routes |
| `problem-center-resolution-safety-gh1238` | Uses the shortfall written by `processReturnLine` |
| `returns-expected-return-s7` | Calls `createManualReturnLine` |

Not rerun: other Stow suites (their branch is unchanged since `17-green.log`), sourcing suites (they assert no order among suppliers), receiving and free-Stow screens. Reused: 13 contract suites 238/238 and `ReturnSessionPage` 3/3, both on the current code. A broad web run and a 39-suite run were stopped before finishing and count as no evidence. Exact-SHA certification remains a release gate.

## Round 3: independent review blockers B1 and B2 (2026-12-28)

| Blocker | Old behaviour (reproduced) | Now |
|---|---|---|
| B1: custody | A scanned picked unit was placed as the returned one | One rule for the scanned unit and the automatic pick: sent or returned, else received with its receipt finished. Picked, packed, stowed and lost units are never taken, and a scanned unit that was not placed is not marked verified. A resolver pick that is not eligible is ignored, as before |
| B2: early receipt | The same early unit cleared the shortfall on every later refund line | Each early unit covers one refunded unit, replayed over the lines saved earlier. A line saved again after nothing arrived reports nothing twice (only when a shortfall task already exists for that return and item) |

`lost` units were previously accepted when scanned and are now excluded.

Suites, each directly affected: `returns-intake-stow-integrity` (both findings, concurrency, another shop); `receive-held-safety-s4-2`, `stow-inventory-credit-enqueue`, `return-restock-release-capacity-1145a`, `stow-shopify-push-trigger-contract`, `opening-inventory-physical-target` (they confirm a return Stow); `problem-center-resolution-safety-gh1238` (the shortfall writer). No schema, ranking or web change, so earlier evidence for those stands.

Evidence in `release-d-review-01/`: `21-red-b1-b2.log` (old code: 4 failed, 19 passed), `22-green-b1-b2.log` (7 suites: 142 passed, 6 failed in `gh1238`, whose fixture has a line saved with nothing and no task; the first guard silenced it), `23-rerun-b1-b2.log` (that suite and the new tests after the fix), `delta-fingerprint.sha256`. That rerun then failed 2 new cases: a second save of the first line recounted it after the later line, which the first guard had hidden. A line now keeps its first saved time (`processed_at`); `24-rerun-b1-b2.log` is the result. The other five suites ran before these two changes, which only affect refund-line saves.

## Round 4: shortfall tasks follow receipt quantities (2026-12-28)

**Gap (reproduced).** A line saved with nothing raised a shortfall task; saving it later with a quantity, or scanning the unit in, left the task open and unchanged.

**Now.** After every saved receipt, desk or scan, and under the intake lock, the shortfall of each return on that order line is recalculated with the same early-receipt rule:

- nothing missing: the open task is closed as `resolved` / `units_received`, with who and when; it is not deleted;
- still missing: the same open task takes the new quantity and notes the old one;
- already resolved tasks and other exception types are not touched, and what someone decided on is not reported again;
- repeated saves add no task.

Stow code is unchanged. Only `returns-intake-stow-integrity` and `problem-center-resolution-safety-gh1238` were run; all other evidence is reused. Logs: `release-d-review-01/25-red-shortfall.log` (3 failed, 24 passed), `26-green-shortfall.log` (6 failed in `gh1238`: its line claims units with no refund record, which was first read as an early receipt), `27-green-shortfall.log` (after that correction). A line now counts as a claim when a refund made it or units it names are missing; anything else is an early receipt.

**For the owner.** The automatic closing adds a resolution value, `units_received`, to the Problem Center record. Stored tasks left open by earlier code are corrected only when a receipt on the same order line is next saved.
