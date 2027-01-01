# Order changes across the fulfilment lifecycle (additions, removals, reductions, cancellations)

Ratified contract (tracking only; nothing here is implemented yet). Stages: order pool, pre-release, released/unclaimed, picking, pick complete, pre-pack,
packing, packed/unshipped, partially shipped, fully shipped.

- Before packing: update the existing order.
- Packed but unshipped: adjust the existing parcel through the authorized workflow.
- Already shipped: added items go in a separate parcel under the same order.
- While packing is in progress: preserve completed work, pause completion of the affected order, and
  add the extra items to what must be picked.
- Preserve completed work, inventory truth and physical custody.

First step: audit current behaviour per stage and change type. No implementation until reviewed.
Related: #1387, #1388 (prerequisites), #1335 (adjacent).
