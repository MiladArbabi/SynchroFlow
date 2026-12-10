# Progressive LSU adoption — owner-ratified decision contract

- Run: `SF-LSU-PROGRESSIVE-ADOPTION-001`; ratified 2026-12-10.
- Execution follows [Engineering Workflow v5.2](../agent_directives/engineering_workflow.md).
- The physical label format is governed by [GitHub #1357](https://github.com/MiladArbabi/SynchroFlow/issues/1357).

## Binding product decisions

1. Onboarding never requires mass LSU labelling. Existing EAN, SKU and LSP identification remains available in normal Pick and Pack. Incoming Receive stock continues through its existing LSU print and explicit attachment acknowledgement.
2. `inventory_units.lasyncro_unit_id` is a generated digital identity. `label_printed_at` records the separate operator assertion that a matching physical label was printed and attached. PDF generation, print dispatch, retry and failed printing never set that field.
3. Inventory → Items will offer voluntary bulk labelling of existing stock. Custody workflows will offer contextual labelling only when the physical item can be safely associated with an existing LSU. Both reuse the same label rendering and acknowledgement authority as Receive. Neither creates inventory, rewrites historical Pick evidence or assigns an LSU to an unverified physical item.
4. Every printed LSU label has a scannable LSU barcode and matching human-readable code, authoritative product name, and all applicable distinguishing variant text, including size and colour when present. Omit meaningless `Default Title`. Retain existing supported 50 × 25 mm unit-label stock. Reprinting retains the LSU and quantity.
5. Unit Label Coverage must distinguish generated LSU records from physically acknowledged labels. A generated identity is never counted as a physically attached label. Legacy fallback stays enabled during progressive adoption; any future disablement must use verified physical coverage and active-workflow safety, not row count alone.
6. Printer failure or absence leaves the label pending. The operator may retry the same PDF through the established printer/browser path and acknowledge only after physical attachment. No automatic stock or coverage change follows a failed print.

## L1 implementation boundary

L1 establishes the shared per-unit renderer and acknowledgement/reprint service while preserving the existing Receive-line route and UI as an adapter. It does not expose opening-count unit acknowledgement, bulk Inventory Items actions or contextual custody actions before their physical-association guards exist. No migration, mass labelling or live QA inventory mutation is part of L1.

## Later guarded steps

- Bulk: stage a known quantity of one variant from one location; lock eligible unlabelled, unreserved unit records; print their existing LSUs; confirm each physically attached label. Fail closed on changed location, reservation, identity or custody.
- Contextual: identify a single physical item under the current Pick/Pack/Problem Bin custody fence before assigning its existing LSU; do not infer identity merely from a prior generic quantity settlement or unacknowledged historical scan.
- Coverage and fallback: reconcile active physical stock against unit records and acknowledged labels without hiding drift through clamping. Keep legacy product-level identification available while any active path requires it.

The completed S8 QA batch `F407A85A` and its inventory are preserved. Its opening-inventory units have digital LSUs but no acknowledged physical labels; L1 does not retrofit them.
