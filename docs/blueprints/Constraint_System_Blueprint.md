# Constraint System Blueprint (v2 — Unified Model)

## Overview

The constraint system is the **single source of truth** for all blocking conditions affecting order processing.

It replaces:

- `*_block_type` columns
- scattered evaluator logic
- implicit business rules in projections

All constraints are now:
> **explicit, normalized, deterministic, and replay-safe**

---

## Core Principles

### 1. Single Source of Truth

All constraints MUST be stored in:

order_constraints

No other table is allowed to:

- store constraint state
- derive constraint truth
- act as fallback

---

### 2. Deterministic Writes

All projections must:

- compute constraint state deterministically
- write using **idempotent upsert pattern**

**Pattern:**

update → insert if missing
`

**Constraint identity:**

constraint_id = uuidv5(`${type}:${orderId}:${targetId}`, NAMESPACE)

---

### 3. One Active Constraint Per Type

Enforced by DB:

UNIQUE (lasyncro_order_id, constraint_type, target_id)
WHERE is_active = true

Implication:

- Multiple historical records allowed
- Only ONE active per type PER TARGET — variant-scoped types (inventory) can have several simultaneous active constraints across different `target_id` values on the same order; order-level types (customer, operational) use `target_id = null`, so still effectively one active row.

**Corrected 2026-06-26:** this section previously described a stricter single-active-per-type model the schema doesn't enforce (see migration `20260320124601_0070_create_order_constraints.ts`, `uniq_active_constraint_per_scope`). Real schema drift, not a simplification.

---

### 4. No Lifecycle Diffing in Code

Do NOT:

- compare previous vs next state
- track transitions manually

Instead:

- rely on `is_active`
- use `started_at` / `resolved_at` as simple timestamps

---

### 5. Read Model Consistency

ALL reads must use:

order_constraints

NEVER:

- `order_fulfillment_status.*_block_type`
- derived booleans from legacy fields

---

## Data Model

### Table: `order_constraints`

| Column            | Description                                            |
| ----------------- | ------------------------------------------------------ |
| constraint_id     | deterministic UUID (v5)                                |
| lasyncro_order_id | order identifier                                       |
| constraint_type   | `inventory`, `customer`, `operational`, ...            |
| block_type        | specific reason (`oversell`, `incomplete_address`, `pick_item_missing`, etc.) |
| is_active         | boolean                                                |
| started_at        | when activated                                         |
| resolved_at       | when resolved                                          |
| created_at        | insert timestamp                                       |

---

## Constraint Types

### Inventory

- Source: inventory projection
- Example block types:

  - `oversell`
  - `allocation_pending`

#### Inventory demand aggregation invariant — corrected 2026-08-10 / INV-RES-01 supporting fix

Order demand and physical inventory have different cardinalities.

An order may contain one demand row for a variant while
`inventory_truth` contains several rows for that same variant because
stock exists at multiple physical locations.

Demand must therefore be aggregated **before** joining location-level
inventory.

Canonical evaluation order:

```text
order_revenue_units
→ calculate remaining demand
→ aggregate remaining demand by lasyncro_variant_id
→ one demand row per variant
→ join inventory_truth
→ aggregate pickable available inventory across active locations
→ compare supply against demand
```

Forbidden pattern:

```text
raw demand rows
→ join every inventory_truth location
→ SUM(demand after join)
```

That pattern multiplies required quantity by inventory-location
cardinality.

Example:

```text
real remaining demand = 6
matching inventory_truth rows = 3

incorrect post-join SUM:
6 + 6 + 6 = 18
```

The required quantity must remain:

```text
6
```

regardless of whether the stock exists in one location or ten.

**Invariant:**

> The number of physical inventory locations must never change an
> order's required quantity.

This is particularly important for split-location reservation because
multi-location stock is a valid fulfillment source and must not create
a false `oversell` constraint.

#### Single shortage definition — ratified 2026-09-02 / ORD-DECISION-01 Slice 2

There is exactly **one** definition of "is this variant short?" in the
system: `evaluateInventoryConstraint`
(`apps/backend/src/services/constraints/evaluators/inventoryConstraintEvaluator.ts`).

Every consumer that needs a shortage verdict must call it. No caller may
restate the comparison in its own query.

The canonical contract is:

- demand is **remaining unfulfilled demand**
  (`SUM(quantity - fulfilled_quantity)`), never the original ordered
  quantity;
- supply is the **aggregate** `available_quantity` summed across
  canonical **pickable** locations only;
- **non-pickable stock cannot satisfy demand** — quarantine and other
  non-pick zones are excluded by the canonical
  `pickableLocationCondition` predicate;
- `isActive = available < remaining`, evaluated **per variant**, and the
  emitted constraint is variant-scoped via `target_id`.

**Legacy handler now reuses the evaluator.**
`resolve_inventory_block.handler.ts` previously carried its own shortage
query. That second definition was wrong on all three axes and is
removed:

| Axis | Old local query | Canonical evaluator |
|---|---|---|
| Demand | `order_line_items.quantity` (original) | remaining unfulfilled demand |
| Aggregation | one row **per inventory location**, ungrouped | `SUM` over pickable locations |
| Pickability | every `inventory_truth` row counted | pickable locations only |

Concretely, a variant holding 0 at the warehouse root and 7 in pick bin
`A-1` produced a row of `0` under the old query, which the shortage
filter read as a shortage while seven pickable units sat on the shelf.

**Invariant:**

> A second shortage definition is a defect, not an optimisation. If a
> caller needs a shortage verdict it calls `evaluateInventoryConstraint`.

#### Natural resolution — no manual dismissal

An inventory constraint is **never** manually cleared.

Resolution is a lifecycle outcome, written by `projectOrderConstraints`
(`is_active = false`, `resolved_at` set). For an order waiting for release,
only the shared recovery below lifts a stock block, or the order no longer
needing the product. Nothing else may resolve it.

In particular:

- navigating the merchant to Sourcing does **not** clear the constraint;
- returning from Sourcing does **not** clear the constraint;
- no UI action writes `order_constraints` directly.

The constraint clears when, and only when, the stock is really there and
no order ahead of it needs that stock.

#### Recovery when stock returns — PLAN-ACCESS-01, owner ratified 2026-12-27

`recoverBlockedOrders` (`blockedOrderRecovery.service.ts`) checks a shop's
blocked orders together:

1. Orders already in the Order Pool keep their place; their demand comes off first.
2. Blocked orders share the rest in pool priority (`orderPoolRankingSql`, the
   one rule for the pool, release and recovery). An order returns only if all of
   it fits, and only then does it use stock.
3. An order with another blocking reason stays blocked and holds no stock. Its
   stock block goes only when the stock left after step 2 covers it.

- **Entering the pool follows the same rule.** A new order, an order that needs
  more units, and an order whose last other block was lifted enter only if their
  units fit after the pool's demand and after older waiting orders that now fit.
  Units an order already had a place for stay its own. Order events decide this
  in `evaluateOrderConstraints`; other paths call `enterPoolOrWait`.
- **Eligible is not reserved.** Recovery writes stock blocks only. It creates no
  batch, reservation or movement; release checks stock again under row locks.
- **When it runs:** as the first step of the shop job (`shop_snapshot_jobs`), and
  directly when stock is received or stowed. A path that frees pickable stock or
  lifts another block must call `enqueueShopSnapshotJob` in its own transaction.
- **The job cannot be lost or postponed.** A repeated request keeps the due time and
  gives the row a new version (`xmin`). The dispatcher deletes only an unchanged
  version, so a change made during a run gets its own run.
- **One shop cannot hold up the others.** Every transaction of a shop's run waits at
  most 5 seconds for a lock and 15 for a statement. After 60 seconds the dispatcher
  cancels the run in the database, so its unfinished work is rolled back before the
  next shop starts. A failed shop retries 30 seconds later, behind the rest.
- **One worker per shop.** A claim moves the due time 90 seconds ahead, and that exact
  time is the proof of ownership: requests keep it, every claim writes a new one. Only
  its owner may finish, retry or delete the job. Each transaction of a run also holds a
  shared lock (1307) and checks its ownership first. A claim needs that lock for itself,
  so even an expired run cannot overlap with the next.
- **A long queue recovers in turns.** Orders, demand and stock are read in pages of
  5,000. A turn ends after 200 changed orders or a third of the run's time, but never
  before its first change, and commits. The next turn starts again from the top of the
  Order Pool, so priority and totals hold across turns.
- **Opening cutover** does not decide this in its final transaction, which cannot see
  orders that entered after its snapshot. It schedules the job there and runs the
  normal recovery right after it commits.
- **Lock order:** the shop-wide location lock (1305), then orders in ID order, then
  the pool entry lock (1306). Whoever holds an order must not take 1305
  afterwards, and whoever holds 1306 must not wait for 1305 or another order.
  The shop job takes its own lock (1307, shared) before any of these. A claim only
  tries 1307 and never waits for it.
- **Events:** an event on a waiting order may add a stock block but does not lift one.

#### Inventory treatment assistance — updated 2026-09-08 / INV-TREAT-01

Order Detail may expose fresh read-time `inventoryAssist` enrichment for an
active `inventory/oversell` target.

This enrichment is **not constraint truth**.

Authority remains:

```text
active inventory constraint target_id
→ fresh blocker evidence
→ purchasing evidence
→ ranked treatment
→ optional workflow navigation
```

Rules:

- only a variant named by an active inventory constraint may receive an
  inventory treatment;
- stale assist data for a variant that is no longer actively blocked is
  ignored;
- missing assist data does not remove the canonical action path — that active
  variant falls back to **Source this item**;
- blocker evidence is order-specific: remaining unfulfilled demand, canonical
  pickable available stock, and exact shortage;
- current availability uses the same canonical `pickableLocationCondition`
  used by inventory constraint evaluation;
- committed inbound is future supply, never current availability;
- pending purchasing queue and draft PO quantities are workflow state, never
  stock;
- purchasing evidence may enrich the recommendation but may not redefine the
  oversell verdict;
- v1 presents exactly one ranked treatment (`treatments[0]`) per assisted
  blocked variant;
- `open_sourcing` is workflow navigation only;
- `investigate_inventory` is informational and has no action;
- the read path performs no inventory mutation, constraint resolution,
  reconciliation, queueing, or Decision Engine execution.

Supported v1 treatment types:

```text
wait_for_inbound
continue_purchasing
source_remaining
find_supplier
investigate_inventory
```

Not implemented in this slice:

```text
automatic PO/reorder
transfer
silent reallocation
substitution
cancellation
fulfillment-location change
inventory movement
```

Transfer is deliberately excluded from v1 because canonical oversell
evaluation already aggregates pickable availability shop-wide. Existing
canonically pickable stock is therefore already represented in the shortage
verdict.

**Invariant:**

> `inventoryAssist` may explain and recommend against canonical inventory
> truth. It may never create, hide, clear, or replace that truth.

#### Action → required active constraint (stale-decision defence)

`decisions` is enrichment; `order_constraints` is truth. A decision
recommending `resolve_{type}_block` is **stale** the moment its required
constraint type has no active rows for that order.

Both the read path and the write path resolve this through one shared
map,
`apps/backend/src/domain/decision/decisionConstraintRequirements.ts`:

| Action | Required active constraint |
|---|---|
| `open_sourcing` | `inventory` |
| `resolve_customer_block` | `customer` |
| `resolve_operational_block` | `operational` |
| `open_return_job` | `operational` |

**Legacy compatibility (INV-ACTION-ARCH-01, 2026-09-06):**

`resolve_inventory_block` → `inventory`

LEGACY COMPATIBILITY ONLY — no longer emitted for new inventory decisions;
its handler remains registered temporarily so persisted legacy work can
drain. Its mapping is retained so previously persisted decisions stay
stale-checked exactly as before.

#### Required-constraint vs executability vs user triggerability — three separate questions

`CONSTRAINT_TYPE_BY_ACTION` answers only **whether an action requires an
active constraint to still be meaningful**. It does not say whether the
action can be executed. Executability is a separate question, answered by
`WORKFLOW_ACTION_TYPES` / `isExecutableDecisionAction()` in the same
module.

Workflow-only actions describe **where the operator should go**, not work a
machine can perform. `open_sourcing` is the current example: it requires
active inventory truth (so it is stale-checked like any other inventory
action) but is **intentionally non-executable** — it has no execution
handler and is never registered in the execution registry.

An action that is in neither structure has no constraint prerequisite and
may still be **system-executable** (for example by background/system
execution). That says nothing about whether a user may trigger it through
generic `POST /execute`.

**User-triggered generic executability (GH-1223, 2026-10-07)** is a third,
separate question, answered by `USER_EXECUTABLE_DECISION_ACTION_TYPES` /
`isUserExecutableDecisionAction()` in the same module. It is a fail-closed
allow-list — currently **`resolve_operational_block` only**.

> **System-executable does NOT imply user-triggerable.** Execution-registry
> membership means a machine can perform the action, not that a user is
> authorized to enqueue it.

`POST /api/v1/orders/:orderId/execute` (behind `orders.core` +
`orders:execute`, owner/admin) elects a candidate only when it is **system
executable AND user executable AND still valid (non-stale)**. It must not
admit, and each has its own owner instead:

- `proceed_fulfillment` — fulfillment stays Release → Pick → Pack → Ship;
- `resolve_inventory_block`, `open_sourcing` — inventory goes to Sourcing;
- `resolve_customer_block` — the dedicated shipping-address correction
  (`PATCH /api/v1/orders/:orderId/shipping-address`);
- `open_return_job` — returned packages go to Returns / WMS;
- an unknown or missing action type.

A denied candidate inserts no `decision_execution_queue` row, dispatches no
`EXECUTE_DECISION` command, and the route answers through its existing
`400 "No actionable decision found for this order"` path rather than
inventing a new one.

Consumers:

- `GET /api/v1/orders/:orderId/decision` — **validity only**: elects the
  first non-stale candidate in priority order (behaviour unchanged; the map
  moved out of the controller). It is a read model, not a user-authorization
  surface;
- `POST /api/v1/orders/:orderId/execute` — **validity + system
  executability + user-triggered allow-list**. The shared staleness map means
  a stale decision can never be queued. (Previously this route took the
  top-priority pending decision unconditionally, so an order whose block had
  already cleared naturally could still be executed with `202` while the
  read model correctly refused to surface it.)

**Invariant:**

> Read validity and execute validity answer the same question from the
> same map. Adding an action to that map makes it stale-checked on both
> paths at once.

**Natural-resolution invariant (unchanged):**

> Navigating to Sourcing does not clear oversell. Creating a PO, transfer or
> sourcing request does not clear it either. Canonical inventory truth is the
> only resolution authority — the constraint clears when, and only when, the
> stock is really there.

---

### Customer

- Source: `orders.shipping_address1` / `shipping_city` / `shipping_zip` / `shipping_country_code` completeness
- Example block types:

  - `incomplete_address`

**Corrected 2026-06-25:** this section previously said "order/payment state" with example `awaiting_payment`. That's not achievable in this system — laSyncro only ever receives the Shopify `orders/paid` webhook; draft (pre-payment) orders are never visible here, so there is no payment-pending state to detect. The evaluator was also found to still read the forbidden legacy field `ofs.customer_block_type` (see "❌ Legacy Reads" below) — fixed in `customerConstraintEvaluator.ts` the same day. Address completeness is the correct, durable, derivable signal for this constraint type.

**Updated 2026-09-06 (ORD-DECISION-01 Slice 4):** The dead `orderCustomerConstraintProjection.ts` — which still derived `awaiting_payment` from `orders.paid_at IS NULL` — was deleted together with its `projectionExecutionOrder.ts` and `projectionDependencies.ts` manifest entries. The live `customerConstraintEvaluator.ts` remains unchanged; `incomplete_address` is the only reachable customer block type.

**Updated 2026-09-07 (ADDR-ASSIST-01):** An active
`customer/incomplete_address` constraint may now expose read-only historical
address evidence through Order Detail. Eligible evidence must come from a
different, fulfilled order in the same tenant with the same
`customer_hashed_id`, a non-null fulfillment timestamp, and complete
`address1`, `city`, `zip` and `country_code`. Historical addresses never
clear the constraint and are never written automatically. **Use this address**
only pre-fills the existing correction form; the merchant must review and
submit through the existing shipping-address PATCH. The constraint clears only
after canonical address truth is persisted and the normal projection /
reevaluation path resolves it. No Shopify customer/default-address lookup is
part of this contract.

**Known limitation:** no `requires_shipping`/pickup-order concept exists anywhere in this codebase. A genuine Shopify local-pickup order (no shipping address by design) would currently be misflagged as `incomplete_address`. Not fixed — flagged honestly pending a real signal if/when pickup orders become relevant.

---

### Operational

- Source: unresolved `pick_exceptions` rows joined via `order_line_items` — physical pick/pack blockers (item missing, short pick, product/packaging defect, wrong item)
- Example block types:

  - `pick_item_missing`
  - `pick_short`
  - `product_defect`
  - `packaging_defect`
  - `pick_wrong_item`

**Corrected 2026-06-26:** previously said `sla_breach`. The evaluator's own comment explicitly forbids this — shipping-SLA breach is a TIME signal owned exclusively by `order_age_snapshot.is_shipping_sla_breached`; re-deriving it here would create two identical signals on the same orders. Operational is a PHYSICAL-blocker signal, orthogonal to age. See `operationalConstraintEvaluator.ts`.

---

## Write Contract (MANDATORY)

Every constraint projection MUST:

### 1. Compute block type

let blockType: string | null = ...

---

### 2. Perform update

await trx('order_constraints')
  .where({ lasyncro_order_id, constraint_type })
  .update({
    block_type: blockType,
    is_active: !!blockType,
    resolved_at: blockType ? null : new Date()
  });

---

### 3. Insert if missing

if (updated === 0) {
  await trx('order_constraints').insert({
    constraint_id,
    lasyncro_order_id,
    constraint_type,
    target_id: targetId, // null for order-level types; required for variant-scoped types — corrected 2026-06-26, previously omitted
    block_type: blockType,
    started_at: blockType ? new Date() : null,
    resolved_at: blockType ? null : new Date(),
    is_active: !!blockType,
    created_at: new Date()
  });
}

---

### 4. Logging (optional, non-authoritative)

if (blockType) {
  console.debug('[CONSTRAINT_ACTIVE]', { orderId, blockType });
}

---

## Read Contract (MANDATORY)

All consumers MUST read like this:

// NOTE (corrected 2026-06-26): for variant-scoped types (inventory), this
// generic example returns only ONE of potentially several active rows
// across different target_id values — add target_id to the where() when
// checking a specific variant. For order-level types (customer,
// operational), target_id is always null and this example is complete.
const constraint = await trx('order_constraints')
  .where({
    lasyncro_order_id: orderId,
    constraint_type: 'inventory',
    is_active: true
  })
  .first();

Derived:

isBlocked = !!constraint
blockType = constraint?.block_type ?? null

---

## Priority Model

Priority is computed **dynamically**, not stored.

**Scope (clarified 2026-09-06):** This model describes reconciliation-intent
scheduling priority in `reconciliation.intent.dispatcher.ts`. It does not
define merchant-facing blocker or action precedence.

Current reachable scheduling cases:

```sql
CASE
  WHEN inventory:oversell THEN 1
  WHEN inventory:allocation_pending THEN 3
  ELSE 99
END
```

**Legacy branch — cleanup debt (2026-09-06):**
`reconciliation.intent.dispatcher.ts` still contains an
`operational:sla_breach -> 0` branch. ORD-DECISION-01 Slice 3 established that
`operational/sla_breach` is not a valid canonical constraint. That branch is
legacy cleanup debt, not supported product semantics.

### Constraint vs SLA — admission vs urgency (ORD-OVERVIEW-INVENTORY-01, 2026-09-02)

Two independent dimensions. Conflating them is a defect class, not a
styling choice:

```text
WHY BLOCKED   = active merchant-actionable canonical constraint
HOW URGENT    = SLA / age
```

**Invariant:**

> An active merchant-actionable canonical constraint must be eligible for
> a merchant decision surface independently of shipping-SLA breach, order
> age, and any aging/watch population derived from an age floor.
>
> SLA/age must NEVER be an admission prerequisite.

An approaching or breached SLA raises an order's **urgency** — the
objective is customer satisfaction, getting the order out of the door
quickly — but a blocked order needs a decision from the moment it is
blocked, not from the moment it is late.

Where an order is both constrained and SLA-breached, the canonical
constraint owns the classification and SLA remains urgency metadata; the
order is represented once.

**Actionability is explicit, never "all active rows".** A constraint
type must opt in to being merchant-actionable. An unrecognised type, or
one whose lifecycle has not been audited (currently
`inventory:allocation_pending`), is not automatically a merchant
decision. Excluding such a type is a conservative default pending audit,
not a ruling that it is permanently non-actionable.

First consumer: Orders Overview "Needs a decision" — see
`OrdersModule.md` § ORD-OVERVIEW-INVENTORY-01 for the surface-specific
group mapping, Watch-band ownership rule, and permanent contracts
OV-CONSTRAINT-01..13.

---

## Dispatcher Contract

Dispatcher MUST:

1. Lock intents WITHOUT joins
2. Join constraints AFTER locking
3. Compute priority via `order_constraints`
4. Never rely on legacy fields

---

## Forbidden Patterns

### ❌ Dual Writes

Writing to both:

- `order_constraints`
- `order_fulfillment_status`

---

### ❌ Legacy Reads

ofs.inventory_block_type
ofs.customer_block_type

---

### ❌ Recomputing Constraints Outside Projections

- No duplication of logic in workers/services
- Evaluators must be read-only or minimal

---

### ❌ Lifecycle Diffing

if (!prev && next) ...

This is obsolete.

---

## Allowed Extensions

To add a new constraint:

1. Define new `constraint_type`
2. Add projection
3. Follow write contract
4. Update priority mapping if needed

No schema changes required.

---

## Observability

Recommended logs:

- `[CONSTRAINT_ACTIVE]`
- `[CONSTRAINT_RESOLVED]` (optional)
- `[PRIORITY_ORDER]`
- `[PRIORITY_BREAKDOWN]`

---

## Migration Guarantees (Achieved)

- No legacy column reads
- No legacy column writes
- Deterministic rebuild
- Idempotent projections
- Consistent prioritization

---

## Future Work (Optional)

- Drop `*_block_type` columns from DB
- Remove `order_fulfillment_status` entirely
- Add constraint analytics (duration, frequency)
- Multi-constraint prioritization tuning

---

## Final Truth

This system works because:

> **Constraints are no longer implicit behavior — they are explicit data**

Break that principle, and the system will drift again.
