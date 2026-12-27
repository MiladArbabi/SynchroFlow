# Pick Exception Workflow

**Status:** LIVE — GH-1049 Pick-core implemented and verified 2026-09-09
**Issue:** GitHub #1049 — `PICK-EXC-01: Pick exception UI/backend contract mismatch`

This playbook is the authoritative contract for Pick-stage warehouse exceptions.

It supersedes older documentation that said allocation-backed Pick exceptions must
fail closed with `ALLOCATION_PICK_EXCEPTION_NOT_READY`.

---

## 1. Operational principle

There are two different inventory moments.

### Before release to the warehouse floor

Authoritative inventory is revalidated during batch release.

If an order is no longer pickable before release:

```text
Order Pool
→ release-time inventory revalidation fails
→ Blocked Orders
```

Do not knowingly release impossible work to the floor.

### After the picker has claimed the work

Once the batch is on the floor, do not pull work away from the picker because
physical reality differs from system inventory.

```text
Picker discovers discrepancy
→ report Pick exception
→ account for that allocation's Pick work
→ continue healthy Pick tasks
```

A Pick exception does **not** detach, requeue, or remove the affected order from
the batch.

The affected order remains part of the batch and reaches downstream Pack
context, where unresolved Pick exceptions can later block fulfillment of that
specific order.

Pack gating is now implemented by GH-1086 / PACK-GATE-01. A recorded Pick
deficit blocks only the affected order from ordinary Pack while healthy sibling
orders continue. The affected order remains in its batch/history and is owned by
Problem Center; it never returns to Order Pool or Blocked Orders. Operational
exception resolution alone does not authorize shipment. Partial shipment requires
explicit owner/admin approval and is bounded by physically picked evidence.
Residual reservation/custody disposition remains a separate downstream concern.

---

## 2. Operator-visible Pick exception taxonomy

Web and mobile operators use exactly:

```text
item_missing
short_pick
product_defect
packaging_defect
wrong_item
```

`order_cancelled` remains a system-level exception type. It is not an
operator-selectable Pick exception.

---

## 3. Canonical client/server contract

A Pick exception report carries:

```text
lasyncro_line_item_id
lasyncro_variant_id
reservation_allocation_id
exception_type
stage = pick
quantity_required
quantity_found
device_event_id
```

`device_event_id` is stable across retry of the same operator action.

The client performs exactly one Pick-exception write.

It does **not** separately create a Problem Center task.

Problem-task creation is server-owned.

Canonical server helper:

```text
apps/backend/src/services/wms/problemCenterTask.service.ts
createProblemCenterTask(...)
```

The helper receives the caller's transaction. It does not open a second
transaction.

---

## 4. Allocation identity and locking

`pick_reservation_allocations` is immutable execution identity.

Do not UPDATE an allocation merely because its Pick outcome changes.

Both normal confirmed Pick and Pick-exception handling serialize on the same
allocation row using `FOR UPDATE`.

This prevents two incompatible physical outcomes from winning concurrently.

Existing database guards remain authoritative:

```text
pick_scan_log_confirmed_allocation_unique
pick_exceptions_pick_allocation_unique
```

A `short_pick` is the deliberate exception to an otherwise single-outcome
mental model: one allocation may have both a partial confirmed scan and one
Pick exception as one atomic composite operation.

---

## 5. Quantity semantics

```text
quantity_required = quantity expected for the allocation
quantity_found    = quantity physically found by the picker
missing_quantity  = quantity_required - quantity_found
```

Examples:

```text
item_missing: required 5, found 0, missing 5
short_pick:   required 5, found 3, missing 2
```

The system must never represent missing units as physically picked.

---

## 6. Item missing and non-short discrepancies

For a fully missing allocation:

```text
allocation quantity = 5
quantity_found = 0
```

The transaction creates:

```text
Pick exception
linked Problem Center task, quantity 5
```

It does not create:

```text
pick_scan_log
pick_removal
reservation_release
inventory_truth mutation
```

The allocation remains held and unchanged until a later disposition resolves
the remaining reservation.

The same non-fabrication rule applies when the reported discrepancy does not
represent a physical partial Pick.

---

## 7. Short pick — atomic composite contract

Example:

```text
allocation quantity = 5
picker physically finds = 3
missing = 2
```

One transaction records:

```text
confirmed pick_scan_log quantity_confirmed = 3
pick_removal             quantity_delta = -3
reservation_release      quantity_delta = -3
inventory_truth.on_hand  -= 3
inventory_truth.reserved -= 3
pick_batches.units_picked += 3

Pick exception:
  quantity_required = 5
  quantity_found    = 3

Problem Center task:
  quantity = 2
```

The allocation row remains unchanged.

`available_quantity` is not increased by the Pick-time partial reservation
release because the three physically picked units leave on-hand at the same
time.

### Economic identity

The short-pick physical movements use the Pick exception as their economic
reference.

They do not consume the allocation-wide reservation-settlement identity.

The remaining reservation belongs to a later explicit disposition and must
have its own economic identity.

---

## 8. Pick completion invariant

Allocation-backed Pick completion is quantity-accounted.

For each allocation:

```text
accounted =
  confirmed physical quantity
  +
  exception missing quantity
```

where:

```text
exception missing quantity =
  quantity_required - quantity_found
```

Completion requires:

```text
accounted == allocation.quantity
```

Examples:

```text
normal:      5 = 5 + 0
short pick:  5 = 3 + 2
missing:     5 = 0 + 5
incomplete:  3 != 5
```

An unresolved Pick exception may therefore allow the **Pick stage** to finish.

That does not mean the affected order is authorized for shipment.

Pick completion and fulfillment authorization are separate contracts.

---

## 9. Problem Center incident ownership

A Pick exception creates exactly one linked Problem Center task server-side in
the same transaction.

For the GH-1049 Pick path:

```text
problem_center_tasks.source = pick
source_exception_id = pick_exception_id
source_pick_exception_id = pick_exception_id
quantity = missing/problem quantity
```

Migration `0169_pick_exception_event_identity` provides a dedicated Pick
exception FK and uniqueness guard without changing the legacy meaning of
`source_exception_id` for cancellation and returns flows.

A missing configured `problem_bin_location` does **not** prevent creation of the
Pick incident.

The GH-1049 Pick path also does not increment `prob_label_sequence` and does not
print a new `PROB-*` physical label.

---

## 10. Idempotency and concurrency

### Exact replay

Same `device_event_id` + same semantic request:

```text
→ same pick_exception_id
→ same Problem task
→ no duplicate scan
→ no duplicate movement
→ no duplicate inventory mutation
→ no duplicate batch progress
```

The replay receives canonical success.

### Event-key misuse

Same `device_event_id` with materially different request content:

```text
→ deterministic conflict
```

### Different events against one allocation

Two distinct events attempting incompatible outcomes:

```text
→ one winner
→ one deterministic conflict
```

### Scan vs exception race

Normal full Pick and Pick exception serialize on the same allocation lock.

They cannot both independently win.

### Atomic failure

If downstream server-owned Problem-task creation fails, the entire Pick
exception transaction rolls back.

No half-written exception, task, scan, movement, reservation release,
`inventory_truth` mutation, or `units_picked` mutation may survive.

---

## 11. Problem Station, Problem Bin and physical custody

The product model distinguishes three concepts:

```text
Problem Station
= fixed warehouse work area/location

Problem Bin
= shared scannable operational custody container

Problem task / PROB reference
= incident identity, not the physical item identity
```

Problem Bins may contain items from multiple orders/incidents.

An LSU-labelled item keeps its LSU identity. Do not require another PROB barcode
to be attached to it merely because it enters problem custody.

The intended future custody flow is:

```text
scan LSU / identify quantity
→ scan nearby Problem Bin
→ record custody
→ place item in shared bin
→ continue warehouse work
```

Custody placement itself is not an inventory movement and does not make stock
sellable.

**GH-1049 Pick-core does not yet implement Problem Bin container/custody
persistence.**

---

## 12. Downstream scope boundary

GH-1049 Pick-core intentionally does not complete these later contracts:

- Pack gate for orders with unresolved Pick exceptions
- Problem Bin/container persistence
- LSU → Problem Bin custody
- all-missing order handling at Pack
- owner/admin resolution concurrency
- residual reservation settlement
- re-stow idempotency
- write-off/discard settlement
- true partial fulfillment
- recount creation/coalescing
- recount freshness correction

The owner/admin/problem solver remains the eventual commercial decision-maker.

A Pick exception or recount result does not itself authorize shipment.

**GH-1238 (2026-10-10) — containment until settlement exists:**

- The legacy direct resolve `POST /problem-center/pick-exceptions/:exceptionId/resolve` is retired (410, no writes) for every role. Operators keep reporting through `POST /wms/batch/:batchId/exception`.
- Ordinary Pick incidents (`item_missing`, `short_pick`, `product_defect`, `packaging_defect`, `wrong_item`) have no closing Problem Center disposition. `write_off`, `discard`, `re_stow` and `quarantine` return `409 RESOLUTION_NOT_ELIGIBLE`. `find_replacement` is investigation only.
- Reason: the missing/defective units remain reserved at the allocation location and no resolution settles that residual reservation. A debit would consume healthy unreserved units and leave the reservation behind.
- Residual reservation settlement and write-off/discard settlement are tracked as **GH-1240**.

---

## 13. Verification contract

Permanent regression coverage:

```text
tests/contract/pick-exception-1049.contract.test.ts
tests/integration/wms/pick-exception-allocation-1049.test.ts
```

Verified 2026-09-09:

```text
contract:             6 passed / 6
backend integration:  9 passed / 9
```

The integration suite runs against a migrated disposable
`synchroflow_test_*` PostgreSQL database using the restricted runtime role and
proves database cleanup after execution.

---

## 14. Canonical implementation surfaces

```text
apps/backend/src/api/wms/wms.controller.ts
apps/backend/src/services/wms/pickScan.service.ts
apps/backend/src/services/wms/problemCenterTask.service.ts
apps/backend/migrations/20260909120000_0169_pick_exception_event_identity.ts

modules/wms/src/ui/pages/PickSessionPage.tsx
modules/wms/src/ui/pages/WmsModuleFT2.tsx
apps/frontend/src/pages/ft2-pages/WmsOperationsPage.tsx

apps/mobile/src/screens/PickBriefScreen.tsx
apps/mobile/src/ui/ProblemSheet.tsx
```

When another document conflicts with this playbook on the GH-1049 Pick-stage
contract, this playbook is authoritative unless a later dated implementation
explicitly supersedes it.

---

## 15. Picking on a smartphone — GH-1392 M3.3 (2026-12-24)

The owner ratified D1 to D7 on 2026-12-24. The phone screen is built (`PhonePickPage`, M3.3b, accepted 2026-12-24); its steps are in the [mobile playbook, 7.3](wms_mobile_workflow_playbook.md). Merchant entry is closed in the deployed Release B; the owner opened it for Release C on 2026-12-24.

| Decision | Rule |
|---|---|
| D1 | A phone may read the warehouse map (`GET /floor-planning/grid`), and an unknown Pick save counts as unsaved. **Amended by the owner the same day:** the phone's map answer has no bin barcodes; the computer's answer keeps them |
| D2 | A phone may look a code up only inside the Pick active on it (`POST /wms/barcode/resolve` with `pick_batch_id`). It learns the product and match method, and the unit only when that unit's own label was scanned. Every other code gets one and the same 404 |
| D3 | The camera sits beside its text; the step rail hides on short phones |
| D4 | One map renderer. When the whole floor would draw the bin too small, the same map is centred on it (`minDestinationWidth`). A bin that is a rack level lights its rack |
| D5 | The number of picked units starts at zero |
| D6 | Count gets the same visuals after Pick is accepted, and never shows recorded stock |
| D7 | **Amended by the owner the same day.** One action, "Try again", for a lost connection or an unconfirmed save. It settles the original outcome before any safe repeat. If a safe repeat cannot be established, progress is kept and the worker is pointed to the existing support contact, contact@laSyncro.com. A stock discrepancy uses "Report problem", which is this playbook's exception report. No other support system, offline queue or recovery system. This replaces "Send again" and "Continue on computer" |

### Saving and recovery

`createPickRecoveryOver` in `modules/wms/src/ui/pickPendingRecovery.ts` is the only path for a phone's Pick saves.

1. A save is stored before it is sent, and blocks the next one until its outcome is known.
2. No usable answer: the phone asks `GET batch/:id/pick-session` for the committed record. It never repeats a save by itself.
3. "Try again" asks first. Only if nothing is recorded does it send the stored request unchanged, event ID included. A refusal ends the wait only when the server also reports that nothing was recorded.
4. It repeats only a line with a reservation allocation. When the server has answered but the save cannot be settled this way, the result says `needsHelp`: the save is kept, scanning stays blocked, and the screen points to support.
5. When the claim is over, the save is let go and is not called saved.

**Why repeating is safe.** Each allocation takes one result: a second pick answers `PICK_SCAN_ALREADY_RECORDED`, and a report with the same event ID returns the first one (section 10). Both run under the Pick's row lock, after the claim and device checks.
Proof: `tests/integration/wms/phone-pick-1392.test.ts` (PR-1 to PR-5).
