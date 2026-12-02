# WMS End-to-End Decision Contract — Receive → Stow → Pick → Pack → Ship

- **Issue:** SF-WMS-E2E-DECISION-MAP-01
- **Status:** 🟡 DRAFT — awaiting owner review. Not ratified. Nothing in this document authorizes implementation.
- **Revision:** r9 (2026-11-24). Lead-approved contract alignment (SF-PACK-B2-1-R9-CONTRACT-ALIGNMENT-001), accepting SF-PACK-B2-1-PLO2-RECONCILIATION-001: PLO-2 retains the mandatory sorted tenant order anchors → batch → current-session fence prefix and withdraws only universal downstream status-before-unit ordering in favor of established transaction-specific inventory/custody lock contracts. Formal owner ratification and separate independent CERT-01 delta certification remain pending. No production-source correction or roadmap change is authorized; all other r3–r8 decisions are preserved.
- **Previous revision:** r8 (2026-11-24). Adds to §L2.11 the owner/lead-approved Pack lock-order rule **PACK-LOCK-ORDER-1** (PLO-1 to PLO-10) that resolves the confirmed release-blocking defect **P1-DL** (Pack holds `pick_batches` while its foreign-key checks wait on `orders`; cancellation and Pick take `orders → pick_batches`) (SF-PACK-B2-1-P1-DL-CONTRACT-RED-001). Withdraws only the r5/IMPL-B lock-order statement that Pack "never locks `orders`". All r3 to r7 decisions are unchanged.
- **Earlier revision:** r7 (2026-11-24). Adds to §L2.11 the decision-only order sessions and Pack-work activation rules DO-1 to DO-10 (SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001), recording the approved SF-PACK-B2-1-DECISION-ACCESS-CORRECTION-001 decision and the backend integration rules that remain open. All r3 to r6 content is unchanged.
- **Earlier revision:** r6 (2026-11-23). Corrects §L2.11 **B2-S7 and OD-4** to the owner/lead-ratified **authorize → takeover only** model (SF-PACK-B2-1-ORDER-SESSION-CONTRACT-CORRECTION-001): there is no direct supervisor takeover before expiry. Records IMPL-C acceptance requirements, including the invoice-on-open issue (D-C), as acceptance criteria rather than new product decisions. All other r3 to r5 content is unchanged.
- **Earlier revision:** r5 (2026-11-23). Added §L2.11: owner-ratified **order-scoped** Pack sessions B2-S1 to B2-S13 and decisions OD-1 to OD-6 (SF-PACK-B2-1-ORDER-SESSION). In §L2.10 the batch-level rows B2-D1, B2-D3, WMS-E2E-PAK-31, PAK-32 and PAK-34 are **SUPERSEDED**; B2-D2, B2-D4 to B2-D8 and PAK-30, 33, 35, 36 are retained (PAK-30, 33, 36 re-scoped to the order). r3/r4 content is otherwise unchanged: WMS-E2E-PAK-20, UQ-01 (Option D), UQ-07 and B1 per-order commercial metering remain as recorded. The rest of the document remains DRAFT.
- **Audited tree:** branch `audit/sf-pack-ux-01-red-20261119`, HEAD `9e94100cc49b6779e1b2fc46188c6283f0ebfcec`, **plus uncommitted Pack WIP** (SF-PACK-UX-01). Line numbers below refer to the working tree at audit time.
- **Return point:** **SF-PACK-LSU-ENFORCEMENT-01** (see §L2.7 and §L3.4).
- **Scope:** identity provenance foundation only. This is not a WMS redesign. Carton tracking is recorded as PLANNED and is not designed here.

### Status vocabulary

| Tag | Meaning |
|---|---|
| `IMPLEMENTED` | Behaviour confirmed in source at the audited tree. |
| `TESTED` | A named regression test exists. **Not re-executed in this audit** (no DB provisioning was authorized). |
| `RED` | A contract test exists that is expected to fail until implementation. |
| `WIP` | Uncommitted change in the audited worktree. Not released. |
| `PLANNED` | Owner-approved direction. **Not implemented.** |
| `GAP` | Source behaviour contradicts a ratified rule or this contract's provenance principle. |
| `UNRESOLVED` | Needs an owner decision. |

---

## 0. The identity question this contract answers

> How does LaSyncro distinguish an LSU that was **physically scanned** from an LSU that was **internally assigned** behind a generic product barcode?

**Short answer (source-confirmed):**

1. The **only** runtime signal that a unit identity came from a physical LSU scan is the resolver's `resolution_method === 'unit_barcode'` (`apps/backend/src/services/wms/barcodeResolution.service.ts:36`, `:63`). Every generic namespace (EAN/UPC `barcode`, `sku`, `external_variant_id`, LSP `product_barcode`) **also** returns a `lasyncro_unit_id`: a candidate chosen by `resolveAvailableUnitForVariant` (`barcodeResolution.service.ts:85`), with `received` units first and then the lowest `receive_sequence`.
2. That signal is **not persisted** and **not sent** to Stow or Pick. `POST /stow-tasks/:id/confirm` and `POST /pick/scan` accept only unit IDs (`wms.controller.ts:3245`, `:4041`). Provenance therefore depends on the **calling client**:
   - **Pick (web and mobile)** forwards a unit ID only when `resolution_method === 'unit_barcode'` (`modules/wms/src/ui/pages/PickSessionPage.tsx:848`, `apps/mobile/src/screens/PickBriefScreen.tsx:118`). The result is persisted as `pick_scan_unit_lineage`, which is *client-asserted exact, server-validated for eligibility*.
   - **Stow (web)** forwards the resolver candidate **regardless of method** (`StowSessionPage.tsx:1064`; behaviour pinned by `tests/unit/ui/wms/StowSessionPage.expected-units-lsu-visibility-01.test.tsx:141`). Inbound Stow placement identity is therefore **inferred** when the operator scanned a product barcode.
   - **Pack free-scan** is the only surface where the **server sees the raw scanned value** (`wms.controller.ts:1765`). It accepts only `LSU-` and `LSO-` prefixes and rejects everything else (`:2212`).
3. Persisted evidence that keeps the distinction **today**:
   - `pick_scan_unit_lineage`: exact LSU evidence at Pick (migration `0204`).
   - `pick_scan_unit_settlement`: units consumed **by quantity**, explicitly *not individually verified* (migration `0234`).
   - `inventory_units.identity_unverified`: siblings whose identity is no longer trusted after a quantity settlement (migration `0234`).
   - `inventory_units.label_printed_at`: an **operator acknowledgement** that a label was printed and attached. It is not a scan.
   - Nothing at Receive or Stow records scan provenance.

---

## L0 — Master Receive → Ship workflow

```mermaid
flowchart LR
  subgraph R["RECEIVE"]
    R1["Inspect line<br/>mint 1 LSU record per accepted unit<br/>(E1 RECORD)"]
    R2{"Usable external<br/>variants.barcode?"}
    R3["Operator acknowledges labels<br/>printed + attached<br/>(E2 LABEL-ACK)"]
    R4["Close job<br/>inbound_purchase → WH-ROOT<br/>inbound_stock Stow task"]
    R1 --> R2
    R2 -- "yes: no label required" --> R4
    R2 -- "no" --> R3 --> R4
  end
  subgraph S["STOW"]
    S1["Scan bin, then scan item"]
    S2{"Raw scan<br/>is LSU-?"}
    S3["Exact unit moved<br/>(E5 EXACT, client-asserted)"]
    S4["Resolver candidate moved<br/>(E4 INFERRED) ⚠ GAP-STOW-01"]
    S1 --> S2
    S2 -- yes --> S3
    S2 -- "no: EAN/LSP/SKU" --> S4
  end
  subgraph P["PICK"]
    P0{"Eligible LSU records<br/>at allocation location?"}
    P1["≥1 raw LSU scan required<br/>→ pick_scan_unit_lineage (E5)"]
    P2["Remainder settled by count<br/>→ pick_scan_unit_settlement (E4)"]
    P3["Product-only pick<br/>(E3 VARIANT)"]
    P0 -- yes --> P1 --> P2
    P0 -- no --> P3
  end
  subgraph K["PACK"]
    K0{"Line carries labelled<br/>Pick evidence?"}
    K1["Per-LSU verification<br/>(SF-PACK-LSU-ENFORCEMENT-01, RED)"]
    K2["Generic quantity count"]
    K3["Final verified scan closes Pack<br/>(SF-PACK-UX-01, WIP)"]
    K0 -- yes --> K1 --> K3
    K0 -- no --> K2 --> K3
  end
  subgraph H["SHIP"]
    H1["Carrier label / ship confirmation<br/>(out of scope here)"]
  end
  R4 --> S1
  R4 -. "root stock may be picked<br/>without Stow (A18)" .-> P0
  S3 --> P0
  S4 --> P0
  P1 --> K0
  P3 --> K0
  K3 --> H1
```

### Evidence classes (used throughout)

| Class | Name | Proves | Never proves | Persisted as |
|---|---|---|---|---|
| E0 | NONE | — | anything | — |
| E1 | RECORD | An LSU identity was minted for an accepted unit | That a label exists on any box | `inventory_units` row |
| E2 | LABEL-ACK | Operator states labels were printed **and** attached for a line | Which physical box carries which LSU | `inventory_units.label_printed_at` |
| E3 | VARIANT | The scanned object is this variant | Which unit | not persisted as provenance |
| E4 | INFERRED-UNIT | A unit **record** was consumed (FIFO, resolver candidate, quantity settlement) | That this specific unit was handled | `pick_scan_unit_settlement` (Pick only); **nothing** at Stow |
| E5 | EXACT-SCAN | An `LSU-` label was scanned | Server-side, only at Pack free-scan; elsewhere client-asserted | `pick_scan_unit_lineage`; `pack_scan_log.lasyncro_unit_id` |

**WMS-E2E-ID-00 (principle, this contract):** An E4 identity must never be recorded, displayed or consumed as E5. An E1 or E2 record must never be treated as a physical scan.

---

## L1 — Workflow decision diagrams

### L1.1 Receive

```mermaid
flowchart TD
  A["inspectReceiveJobLine<br/>receiveJob.service.ts:555"] --> B["batchConfirmUnits: N accepted → N LSU rows<br/>status=received, location NULL, label_printed_at NULL<br/>receiveJob.service.ts:669 / inventoryUnit.service.ts:91"]
  A --> Bh["held units → mintHeldUnits (status=held)<br/>outside truth/Stow until recovery"]
  B --> C{"evaluateReceiveJobBarcodeReadiness<br/>receiveBarcodeReadiness.service.ts:185"}
  C -- "trim(variants.barcode) non-empty" --> D["ready: external_barcode<br/>(no LSU label required)"]
  C -- "all accepted units label_printed_at NOT NULL" --> E["ready: labels_acknowledged"]
  C -- "otherwise" --> F["barcode_assignment<br/>(blocks close)"]
  F --> G["POST …/unit-labels/printed<br/>httpAcknowledgeUnitLabelsPrinted wms.controller.ts:6510<br/>→ markLabelsPrinted inventoryUnit.service.ts:435"]
  G --> C
  D --> H["closeReceiveJob receiveJob.service.ts:868<br/>inbound_purchase +qty @ WH-ROOT (:1032)<br/>barcode_print_jobs row (:1097, non-authoritative)<br/>inbound_stock Stow task (:1126)"]
  E --> H
```

### L1.2 Barcode resolution

```mermaid
flowchart TD
  S["scanned value"] --> L{"prefix"}
  L -- "LSU-" --> U["inventory_units exact lookup<br/>method=unit_barcode (E5)"]
  L -- "LSO-" --> X["null (invoice; handled by Pack free-scan)"]
  L -- "LSP-" --> P["variants.lasyncro_barcode<br/>method=product_barcode (E3)<br/>+ candidate unit (E4)"]
  L -- "other" --> G{"legacy_barcode_fallback_enabled?"}
  G -- false --> N["null"]
  G -- true --> E["identity map / variants.barcode → barcode<br/>→ external_sku → sku<br/>→ external_variant_id<br/>(E3) + candidate unit (E4)"]
  P --> C["resolveAvailableUnitForVariant :85<br/>status IN (received, stowed)<br/>ORDER BY received first, receive_sequence ASC<br/>no location, line, label or identity_unverified filter"]
  E --> C
```

### L1.3 Stow (inbound_stock)

```mermaid
flowchart TD
  A["Operator scans item"] --> B["/barcode/resolve"]
  B --> C{"requiresExactUnit(task)?<br/>(recovery triggers only)"}
  C -- yes --> D["candidate must be in task.unit_ids"]
  C -- "no (inbound_stock)" --> E["forward resolved.lasyncro_unit_id<br/>whatever resolution_method was<br/>StowSessionPage.tsx:1064"]
  E --> F["POST /stow-tasks/:id/confirm<br/>body: quantity_placed, lasyncro_unit_id only<br/>wms.controller.ts:3245"]
  D --> F
  F --> G["confirmStow: unit must match shop + variant + task line<br/>+ status=received + location NULL<br/>else INBOUND_LSU_MISMATCH stow.service.ts:421"]
  G --> H["−1 ROOT / +1 bin location_transfer, reference=inventory_units.id<br/>unit → stowed @ bin"]
  H --> I["identity_unverified cleared for that unit<br/>stow.service.ts:852 ⚠ GAP-STOW-01"]
```

### L1.4 Pick

```mermaid
flowchart TD
  A["Allocation (batch, line, location, qty)"] --> B["unit_scan_required = LEAST(1, qty, eligible LSU rows)<br/>wms.controller.ts:567 (no label_printed_at filter)"]
  B --> C{"eligible LSU rows > 0?"}
  C -- no --> D["product scan (E3) + count<br/>no unit lineage"]
  C -- yes --> E["≥1 LSU forwarded only if resolution_method=unit_barcode<br/>PickSessionPage.tsx:848"]
  E --> F["resolvePickUnits pickLocationTruth.service.ts:239<br/>provided LSUs must be eligible at location"]
  F --> G["scanned → pick_scan_unit_lineage (E5) :566"]
  F --> H["min(qty, eligible) − scanned → pick_scan_unit_settlement (E4) :571"]
  F --> I["remaining siblings → identity_unverified=true"]
  G & H & D --> J["pick_removal −qty @ location; reservation_release<br/>pickScan.service.ts:451<br/>pick_scan_log.lasyncro_unit_id = first scanned LSU only (:601)"]
```

### L1.5 Pack (audited tree incl. WIP)

```mermaid
flowchart TD
  A["Pack line"] --> B{"has_tracked_unit<br/>= pick_scan_log.lasyncro_unit_id IS NOT NULL<br/>wms.controller.ts:1541 / :2144"}
  B -- yes --> C["UI scan mode: free-scan raw LSU-"]
  B -- no --> D["UI count mode: POST /pack/scan qty<br/>PackSessionPage.tsx:147"]
  C --> E{"LSU in pick_scan_unit_lineage<br/>for this batch/line?"}
  E -- yes --> F["pack_scan_log(unit) ; unit → packed"]
  E -- "no (e.g. settled unit)" --> G["409 no_pick_record :1974<br/>→ RED test C"]
  D --> H["/pack/scan carries no unit identity<br/>server does not check whether line is labelled<br/>→ RED test A"]
  H --> I["ALL picked units of the variant shop-wide → packed<br/>packScan.service.ts:318-321 ⚠ GAP-PACK-02"]
  F & I --> J["closeOrderPackIfComplete (WIP) packScan.service.ts:95"]
```

---

## L2 — Numbered behavioural and inventory contracts

Each row: **ID — rule — authority — status — evidence.**

### L2.1 Namespaces (ratified)

| ID | Rule | Authority | Status |
|---|---|---|---|
| WMS-E2E-ID-01 | `LSU-` = exact physical unit; `LSP-` = catalog variant; EAN/UPC/SKU = merchant/platform identity; `LSO-` = order/parcel. Never collapsed. | BARCODE-LIFECYCLE-01 §10.1 (GH-1085), `docs/playbooks/wms_barcode_identity_resolution_playbook.md` | IMPLEMENTED |
| WMS-E2E-ID-02 | Generic identifier (incl. LSP) = **variant evidence**; raw `LSU-` scan = **physical-unit evidence**; `reservation_allocation_id` = reservation ownership evidence. A resolver candidate behind a generic scan must not be promoted to exact-unit evidence. | INV-RES-01 §9 and §10.6 of the same playbook | IMPLEMENTED at Pick; **GAP at Stow** (GAP-STOW-01) |

### L2.2 Receive

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-RCV-01 | One LSU **record** is minted per accepted unit at line inspection, deterministically: `SHA256(shop:line:seq)[0:8]`. A record is E1 only. | IMPLEMENTED | `inventoryUnit.service.ts:91`, `receiveJob.service.ts:669` |
| WMS-E2E-RCV-02 | Label generation (GET unit-labels PDF) never mutates `label_printed_at`. | IMPLEMENTED | `wms.controller.ts:6497-6508` (doc-comment) |
| WMS-E2E-RCV-03 | `label_printed_at` is a **line-level operator acknowledgement** (E2). It is **not a scan**. All units of the line are stamped together; there is no per-unit attachment verification. | IMPLEMENTED | `wms.controller.ts:6510`, `inventoryUnit.service.ts:435` |
| WMS-E2E-RCV-04 | A line is Stow-ready if it has a usable external `variants.barcode` **or** every accepted unit carries `label_printed_at`. LSP, LSU-row existence and `barcode_print_jobs` do not count. | IMPLEMENTED | `receiveBarcodeReadiness.service.ts:185` |
| WMS-E2E-RCV-05 | **Products can be received without any physical LSU label** when a usable external barcode exists (Class A). Their LSU records exist (E1) with `label_printed_at = NULL`. | IMPLEMENTED (by design) | as RCV-04 |
| WMS-E2E-RCV-06 | Inventory effect: at close, one `inbound_purchase` per (job, variant) at `WH-{shop}-ROOT`; units stay `received` with `current_location_code = NULL` ("not on a shelf"). | IMPLEMENTED | `receiveJob.service.ts:1032`; `docs/playbooks/stow_lsu_01_received_unit_source_fallback_2026_08_11.md` |

### L2.3 Barcode resolution

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-RES-01 | Precedence: LSU → LSO (null) → LSP (before the legacy gate; a miss never falls through) → legacy barcode → SKU → external variant ID, gated by `legacy_barcode_fallback_enabled`. | IMPLEMENTED | `barcodeResolution.service.ts:42-253` |
| WMS-E2E-RES-02 | Non-LSU resolutions attach an **auto-selected candidate** unit (E4) from `received` first, then `stowed`, by `receive_sequence`. There is no location, Receive line, label or `identity_unverified` filter. | IMPLEMENTED | `barcodeResolution.service.ts:85-94` |
| WMS-E2E-RES-03 | `resolution_method` is the only provenance discriminator. It is returned by `/barcode/resolve` and **not persisted** by any downstream writer. | IMPLEMENTED | `wms.controller.ts:4009` |

### L2.4 Stow

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-STW-01 | `inbound_stock`: one confirmation = one unit ID, quantity 1. The unit must match shop + variant + task Receive line + `received` + location NULL, and is locked before mutation. | IMPLEMENTED | `stow.service.ts:384-422`; BARCODE-LIFECYCLE-01 §10.4 |
| WMS-E2E-STW-02 | Inventory effect per unit: `location_transfer` −1 ROOT / +1 bin, `reference_type = inventory_unit`, `reference_id = inventory_units.id`; the unit becomes `stowed` at the bin. Quantity and location are conserved per unit. | IMPLEMENTED | `stow.service.ts:740-845` |
| WMS-E2E-STW-03 | **Scan provenance does not survive Stow.** The HTTP body has no scanned value or method, and neither movements nor units record whether the unit ID was scanned or inferred. | IMPLEMENTED (fact) | `wms.controller.ts:3245-3271` |
| **GAP-STOW-01** | For `inbound_stock` the web UI forwards the resolver's candidate after an EAN/LSP/SKU scan. The server then (a) records **that specific unit** as being in the bin, and (b) **clears `identity_unverified`** on it ("physically verified here"). An E4 identity is therefore promoted to trusted. This contradicts WMS-E2E-ID-00 and the "explicit LSU" wording of BARCODE-LIFECYCLE-01 §10.4. Quantity and location are still correct by count. **Which** unit record sits in which bin is not physically proven. | GAP | `StowSessionPage.tsx:1064`, `stow.service.ts:850-854`, pinned by `StowSessionPage.expected-units-lsu-visibility-01.test.tsx:141` |

### L2.5 Pick

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-PCK-01 | Release refuses allocations without a practical scan path: an external barcode, or enough `label_printed_at` units at the location. | IMPLEMENTED | `pickExecutionReadiness.service.ts:76`; playbook §10.5 |
| WMS-E2E-PCK-02 | When eligible LSU **rows** exist at the allocation location, ≥1 LSU must be forwarded; the remainder of the quantity is settled by count (owner decision B, revised by SF-PICK-UX-ADAPTIVE-01-QUANTITY-CUSTODY-001). With no eligible rows, product-only picking is allowed. | IMPLEMENTED | `pickLocationTruth.service.ts:239-370`, `:7-31` |
| WMS-E2E-PCK-03 | Clients forward a unit ID only for `resolution_method === 'unit_barcode'`. | IMPLEMENTED (client-enforced) | `PickSessionPage.tsx:848`, `PickBriefScreen.tsx:118` |
| WMS-E2E-PCK-04 | Scanned LSUs → `pick_scan_unit_lineage`. Count-settled records → `pick_scan_unit_settlement`, **never lineage**. Remaining siblings → `identity_unverified`. Quantity settlement does not invent verified lineage. | IMPLEMENTED | `pickLocationTruth.service.ts:537-585`; audit log `quantity_settled_unit_ids` `pickScan.service.ts:722` |
| WMS-E2E-PCK-05 | Evidence ownership: lineage and settlement rows hang off `scan_id` → `pick_scan_log(pick_batch_id, lasyncro_line_item_id, reservation_allocation_id)`. That is the order/batch binding. | IMPLEMENTED | `pickScan.service.ts:590-605` |
| WMS-E2E-PCK-06 | Inventory effect: one `pick_removal` −qty and one `reservation_release` per allocation; `inventory_truth` is decremented under lock. | IMPLEMENTED | `pickScan.service.ts:451-560` |
| GAP-PICK-01 | `pick_scan_log.lasyncro_unit_id` holds only the **first** scanned LSU. Downstream readers that use it as "the unit" (Pack `has_tracked_unit`; the shipped-unit return lookup `wms.controller.ts:1936`) see only that one. | GAP (minor; outside Pack scope except as noted in L2.7) | `pickScan.service.ts:601` |
| GAP-PICK-02 | Pick unit requirement counts eligible LSU **rows**, not `label_printed_at`. For Class A stock (RCV-05), a Pick may demand an LSU scan for units that never received a physical label. Runtime impact is **unverified**. | GAP (source-confirmed divergence from RCV-04 / PCK-01) | `wms.controller.ts:561-568`; `pickLocationTruth.service.ts:76`, `:178` |
| WMS-E2E-PCK-07 | Server-side, lineage is *client-asserted exact*: the server validates eligibility but cannot prove the client obtained the ID from a raw LSU scan. | IMPLEMENTED (boundary) | `wms.controller.ts:4041-4064` |

### L2.6 Pack

| ID | Rule | Status | Evidence |
|---|---|---|---|
| WMS-E2E-PAK-01 | Pack writes no inventory movement (deduction happened at Pick). | IMPLEMENTED | `packScan.service.ts:15-18` |
| WMS-E2E-PAK-02 | An exact-unit Pack scan must have `pick_scan_unit_lineage` for the same batch, line and variant. | IMPLEMENTED | `packScan.service.ts:204-221`; free-scan `wms.controller.ts:1963-1975` |
| WMS-E2E-PAK-03 | Pack quantity is bounded by Pick evidence and commercial authorization (GH-1086). | IMPLEMENTED | `packScan.service.ts:236`; `docs/playbooks/wms_pack_decision_playbook.md` §11 |
| WMS-E2E-PAK-04 | UI mode selection: LSU scan mode iff `pick_scan_log.lasyncro_unit_id IS NOT NULL` for the line. | IMPLEMENTED | `wms.controller.ts:1535-1541`, `PackSessionPage.tsx:147` |
| WMS-E2E-PAK-05 | The final evidence-complete scan closes Pack (no separate LSO scan); LSO uses the same closure path. | **WIP** (SF-PACK-UX-01, uncommitted) | `packScan.service.ts:95-153` (working tree) |
| GAP-PACK-01 | `POST /pack/scan` accepts a quantity for a labelled line with no unit identity. The server does not enforce LSU-required lines. | GAP → **RED** → CLOSED in r2 (worktree, unreleased) | `wms.controller.ts:1668-1705`; RED test A |
| GAP-PACK-02 | The generic Pack path marks **every** `picked` unit of the variant **shop-wide** as `packed`, including units belonging to other orders and batches. This fabricates Pack state. Present at HEAD (`HEAD:packScan.service.ts:208`), not introduced by the WIP. | GAP → covered by RED test A's shop-wide unit assertion → CLOSED in r2 (worktree, unreleased) | `packScan.service.ts:318-321` |
| GAP-PACK-03 | A count-settled LSU (E4 at Pick) that is physically presented at Pack is refused (`no_pick_record`). Pack cannot verify it, so a quantity-custody line cannot complete by LSU scans. | GAP → **RED** → CLOSED in r2 (worktree, unreleased) | `wms.controller.ts:1963-1975`; RED test C |
| WMS-E2E-PAK-20 | **SF-PACK-GENERIC-ENTRY-01 (owner-ratified):** a generic-only Pack job opens without an LSU. The operator selects an eligible order of the Pack batch, and the server establishes and verifies the context via `POST /batch/:batchId/pack/orders/:orderId/open`: tenant → batch membership → GH-1086 eligibility → not already packed → shared claim, or a read-only resume for the same packer. Opening writes no Pack evidence and moves no stock. Product verification then uses UQ-07 `/pack/scan`. A product barcode alone never selects an order. `packOrderId` in the URL persists the context for refresh. | IMPLEMENTED (worktree, uncommitted; not released) | GREEN: `pack-generic-entry-01` 1–6, `pack-generic-entry-01.ui`; browser desktop and mobile |

### L2.7 Pack identity contract — SF-PACK-LSU-ENFORCEMENT-01 (ratified, not implemented)

Ratified text, from the RED test header (`tests/integration/wms/pack-lsu-enforcement-01.test.ts:1-20`):

> Every individually labelled LSU must be physically scanned during Pack, one by one. A quantity-only Pack request never substitutes for individual LSU verification. Unlabelled (generic) stock keeps quantity confirmation. … Pack verifies the LSUs physically presented without inventing individual Pick lineage.

#### Decision UQ-01 — **OWNER-RATIFIED: Option D** (2026-11-20)

Pack verification is determined by **physical identity evidence**, not by the existence of an `inventory_units` record. This supersedes the agent recommendation (b) in the r0 draft.

For each unit record that Pick consumed for a (batch, line) — `pick_scan_unit_lineage ∪ pick_scan_unit_settlement` (WMS-E2E-PCK-05):

| Pick evidence of the unit | `label_printed_at` | Pack requirement |
|---|---|---|
| Lineage (scanned at Pick, E5) | any | **Individual LSU scan** (rule 2) |
| Settlement (count, E4) | NOT NULL (E2) | **Individual LSU scan** (rule 1) |
| Settlement (count, E4) | NULL | Generic: verified product identity + physical quantity (rule 3); an individual LSU scan is also accepted (rule 4) |
| none (product-only Pick) | n/a | Generic (rule 3) |

| ID | Rule (owner-ratified Option D) | Implementation | Verification |
|---|---|---|---|
| WMS-E2E-PAK-10 | LSU-required units of a line = its lineage units ∪ its settled units with `label_printed_at` NOT NULL. Generic-eligible quantity = settled units with `label_printed_at` NULL, plus the quantity of a product-only Pick. Physical labels are never inferred from an LSU row existing. | IMPLEMENTED (worktree, uncommitted; not released) — `packEligibility.service.ts` | GREEN: A, OD-A1, OD-A2, OD-B |
| WMS-E2E-PAK-11 | A quantity-only Pack request that would cover any LSU-required unit is refused **before any mutation**. | IMPLEMENTED (worktree, uncommitted; not released) — `confirmPackScan` identity ceiling | GREEN: A, OD-A1, OD-A2, OD-B, UQ7-D |
| WMS-E2E-PAK-12 | Pack accepts a raw LSU scan for a unit in the line's lineage **or** settlement set while that unit remains eligible (`picked`, same batch/line/variant). A Pack scan of a settled unit is Pack-time E5 evidence in `pack_scan_log`. | IMPLEMENTED (worktree, uncommitted; not released) — custody check (lineage ∪ active settlement) | GREEN: C, OD-B, OD-F |
| WMS-E2E-PAK-13 | Pack never writes, backfills or rewrites `pick_scan_unit_lineage` or `pick_scan_unit_settlement`. | IMPLEMENTED (Pack has no lineage/settlement writer) | GREEN: C, OD-B, OD-F |
| WMS-E2E-PAK-14 | Generic Pack transitions only units of its own (batch, line) custody, never units of other lines, orders or batches. | IMPLEMENTED (worktree, uncommitted; not released) — generic transitions limited to the line's unlabelled settled units | GREEN: OD-D, OD-F, UQ7-F |
| WMS-E2E-PAK-15 | Pack writes no inventory movement; Pick already deducted. | IMPLEMENTED (no movement writer in Pack) | GREEN: OD-B, OD-D, UQ7-C (movements and truth unchanged) |
| WMS-E2E-PAK-16 | Duplicate scans, wrong products and quantities above the eligible amount fail without mutation. | IMPLEMENTED (worktree, uncommitted; not released) | GREEN: OD-E, UQ7-B, UQ7-C, UQ7-E |
| WMS-E2E-PAK-17 | The order closes only when every LSU-required unit is individually verified **and** the generic-eligible remainder is confirmed. Fulfillment stays `pending`. | IMPLEMENTED (worktree, uncommitted; not released) — `packEvidenceComplete` requires `lsuOutstanding = 0` | GREEN: OD-B, OD-F, UQ7-C |
| GAP-PACK-04 | ~~Generic `/pack/scan` had no trustworthy product-scan evidence.~~ **Closed by UQ-07 (owner-approved 2026-11-20):** generic Pack requires `scanned_value`, resolved server-side by `resolveBarcode` inside the Pack transaction and verified against the order line (the client variant can never override it). An `LSU-` value is refused on this channel. Manual fallback is owner/admin-only, needs a reason, and has the same ceilings. Provenance is a `pack_scan_log` row with no unit plus a fail-closed, same-transaction `operator_audit_log` `pack_scan` row (method, scanned value, resolver method, operator, quantity, reason/roles, `client_event_id`). No migration. | IMPLEMENTED (worktree, uncommitted; not released) | GREEN: UQ7-A to UQ7-F, OD-B (provenance) |

The RED contract tests use the existing `/pack/scan` as the generic channel and **do not** claim it proves product identity.

**RED result (SF-PACK-LSU-ENFORCEMENT-01-RED-001 ATTEMPT 2, 2026-11-20, disposable harness):** 7 tests, 6 RED, 1 PASS.
- A, C, OD-A, OD-B, OD-D and OD-F are RED for the expected reasons (GAP-PACK-01, GAP-PACK-02, GAP-PACK-03).
- OD-E passes pre-implementation through the existing guards. It protects existing behaviour.

Evidence: `synchroflow-evidence/SF-PACK-LSU-ENFORCEMENT-01-RED-001/`.

**IMPLEMENT/VERIFY result (SF-PACK-LSU-ENFORCEMENT-01-IMPLEMENT-001, 2026-11-20, disposable harness):**
- RED on the reconstructed pre-implementation backend: 14 tests, 12 RED for the expected reasons, 2 protective PASS (OD-E, UQ7-F).
- GREEN on the implementation:
  - `pack-lsu-enforcement-01`: 14/14.
  - Pack neighbours: `pack-gate-1086` 8/8 (after a contract-driven correction), `pack-quantity-identity`, `pack-auto-complete-sf-pack-ux-01`, `pack-context-safety`.
  - Pick custody: `pick-unit-lineage`, `pick-quantity-custody-001`.
  - Integration total: 58 tests, 56 pass in the first run; the 2 failures were in `pack-gate-1086` and were corrected and re-run at 8/8.
  - Pack UI unit tests: 12/12 across 3 suites.
- Typecheck errors: backend 0, WMS module 0, frontend 0 on touched lines.
- Evidence: `synchroflow-evidence/SF-PACK-LSU-ENFORCEMENT-01-IMPLEMENT-001/`.

Status: implemented in the worktree, not committed, not released, and no independent review yet.

### L2.8 Ship

| ID | Rule | Status |
|---|---|---|
| WMS-E2E-SHP-01 | Pack completion is not shipment. Closure leaves fulfillment and Shopify untouched. | WIP (asserted by RED test C: `fulfillment: 'pending'`, `shipments: []`) |
| — | Ship decision mapping is out of scope for this revision. | UNRESOLVED (later revision) |

### L2.9 Carton tracking — PLANNED

| ID | Rule | Status |
|---|---|---|
| WMS-E2E-CTN-01 | Optional homogeneous-carton model (a carton holds units of one variant), approved by the owner as a direction. | **PLANNED — not implemented. No schema, API, UI or test exists.** Not designed in this task. |
| WMS-E2E-CTN-02 | Until CTN-01 is designed and ratified, no carton identity may be treated as E5 evidence for any unit, and no carton scan may substitute for an LSU-required Pack scan. | DRAFT guard |

### L2.10 Pack ownership and recovery — SF-PACK-OPERATIONAL-B2-1 (owner-ratified, not implemented)

Recorded 2026-11-23 at the start of SF-PACK-OPERATIONAL-B2-1-RED-001 ATTEMPT 2. The owner explicitly approved and ratified decisions B2-D1 to B2-D8 in that brief. The decision text is recorded as given. Status for every row: **PLANNED — not implemented**. B2-1 covers B2-D1 to B2-D3 and B2-D8 plus the invariants below. B2-D4 to B2-D7 are recorded here but are not implemented in B2-1.

| ID | Owner-ratified decision | B2-1 scope |
|---|---|---|
| ~~B2-D1~~ | ~~Owner/admin may release or reassign an **idle** Pack batch. The current packer may self-release at any time. No unauthorized peer takeover.~~ **SUPERSEDED in r5** by B2-S1 to B2-S13 (order-scoped sessions, §L2.11). | — |
| B2-D2 | Idle uses the existing warehouse `pick_recovery_threshold_minutes` (default 30 minutes), measured from **server-recorded** Pack activity. *r5: measured per order session (B2-S5).* | In scope |
| ~~B2-D3~~ | ~~Ownership uses `packed_by`, conditional transactional locks and audit records. **No generation/custody migration in B2-1.**~~ **SUPERSEDED in r5** by B2-S3 and B2-S9: generation-fenced order sessions and custody acknowledgement, persisted by additive migration 0235. | — |
| B2-D4 | Owner/admin and explicitly designated **Pack Problem Solvers** may resolve permitted Pack decisions. Restricted cancellation authority remains unchanged. | Later |
| B2-D5 | Pack short and hold are **requests** that need authorization. A packer cannot approve their own request. | Later |
| B2-D6 | Pack-stage shortage recovery is required before complete Pack certification. It uses quantity-aware shortfall evidence, preserves Pick truth and explicitly authorizes damaged-unit custody and recovery. Schema and migration need a separate bounded workshop and approval. | Later (separate workshop) |
| B2-D7 | Order and line Pack issues use Pack decision requests. The generic Problem Center remains for unrelated incidents. | Later |
| B2-D8 | A dedicated `wms:pack:assign` permission, independent of Pick assignment. | In scope |

Operational invariants (owner-ratified with B2-D1 to B2-D8):

| ID | Invariant | Status |
|---|---|---|
| WMS-E2E-PAK-30 | Release and reassignment never reset verified Pack evidence, order statuses, unit custody or commercial accounting. *r5: applies to order-session release and takeover.* | PLANNED |
| ~~WMS-E2E-PAK-31~~ | ~~An unowned Pack batch stays in `packing` status.~~ **SUPERSEDED in r5** by B2-S10 (a released **order** stays `packing`). | — |
| ~~WMS-E2E-PAK-32~~ | ~~Eligible operators may reclaim an unowned batch by explicit claim, by opening an order, or by a first LSU scan.~~ **SUPERSEDED in r5** by B2-S1 and OD-3 (order start; start-by-scan only for a free order). | — |
| WMS-E2E-PAK-33 | Resume uses server-persisted evidence. *r5: per order session.* | PLANNED |
| ~~WMS-E2E-PAK-34~~ | ~~Consequential Pack writes require current batch ownership.~~ **SUPERSEDED in r5** by B2-S11 (current **order** session). | — |
| WMS-E2E-PAK-35 | Completed orders are never reopened or metered again (preserves B1 exactly-once commercial accounting). | PLANNED |
| WMS-E2E-PAK-36 | Release, reassignment and reclaim are audited. *r5: session start, takeover, authorization, custody acknowledgement, release, close and legacy conversion are audited.* | PLANNED |

The batch-assignment RED contract `tests/integration/wms/pack-operational-b2-1.test.ts` (SF-PACK-OPERATIONAL-B2-1-RED-001, 16/16 RED) is **SUPERSEDED in r5** and retained as evidence only. Its retained intents (R3b, R5, R8 to R12, D8) are re-targeted in the r5 RED contract (§L2.11).

### L2.11 Order-scoped Pack sessions — SF-PACK-B2-1-ORDER-SESSION (owner-ratified r5, corrected r6, not implemented)

Recorded 2026-11-23 from the owner approval in SF-PACK-B2-1-ORDER-SESSION-RED-001, which ratifies the order-session contract and OD-1 to OD-6 as reconciled in SF-PACK-OPERATIONAL-B2-1-ORDER-SESSION-WORKSHOP-001. Status for every row: **PLANNED — not implemented**.

*r6 correction (2026-11-23, SF-PACK-B2-1-ORDER-SESSION-CONTRACT-CORRECTION-001):* the owner/lead accepted the IMPL-B correction and ratified OD-4 as **authorize → takeover only**. B2-S7 and OD-4 below are restated accordingly. The r5 wording ("Owner/admin may also take over directly before expiry with a mandatory reason, as one audited action") is **withdrawn**; it is kept verbatim in the revision history for traceability. No other row changes.

Normal workflow: batch release → Pick claim → Pick completion → individual orders available to Pack → the operator starts an order → exclusive order session → verified Pack completion → Ready to Ship. Batch release and the Pick workflow are unchanged.

| ID | Owner-ratified rule |
|---|---|
| B2-S1 | Pack ownership is per **order**. Starting an order atomically acquires its exclusive session. There is no prominent manual Pack claim and no batch-level Pack release or reassignment in normal execution. Different operators may pack different orders of one batch concurrently. |
| B2-S2 | At most one active session per order. A start by another operator is refused as held by another operator. |
| B2-S3 | Each acquisition or takeover creates a new session generation. Every consequential write presents the current session id. All earlier generations, including A → B → A, are fenced. |
| B2-S4 | The current holder resumes the same session without rotation (refresh, second tab). |
| B2-S5 | Idle threshold = the warehouse `pick_recovery_threshold_minutes` (default 30), measured from server-recorded session activity. There is no background heartbeat. Refused requests and reads do not count as activity. |
| B2-S6 | Expiry makes takeover eligible. It never transfers ownership by itself; the holder may continue, and an accepted write refreshes activity. |
| B2-S7 | *(r6)* Before expiry, owner/admin (`wms:pack:assign`) may **authorize** a **named** eligible operator, with a reason, against the current session generation (OD-2). Authorization alone never transfers ownership: the holder keeps the session and may keep writing. The named operator must then **explicitly initiate** the takeover. Owner/admin who want to take over themselves must first authorize **themselves** through the same authorization operation; there is **no direct supervisor takeover before expiry** (OD-4). After expiry (B2-S6) any eligible operator may take over with no supervisor approval. Every takeover, whatever its basis (idle or authorization), rotates the session generation (B2-S3) and requires custody acknowledgement before any consequential write (B2-S9, OD-5). |
| B2-S8 | A takeover or release never resets scans, quantities, LSU identity, unit custody, order status or commercial accounting. |
| B2-S9 | After any change of operator, the new operator must confirm physical custody before any consequential write (OD-5). |
| B2-S10 | The holder may release at any time. The order stays `packing` and its evidence is kept. |
| B2-S11 | Generic scan, LSU scan, LSO closure, Pack exceptions, Pack decision requests and Pack closure require the current authoritative session. There is **no tokenless legacy mutation bypass** (OD-6). |
| B2-S12 | Closure ends the session in the same transaction. B1 exactly-once per-order metering is unchanged. Ship confirmation stays separate and session-free. |
| B2-S13 | Batches already in `packing` under `packed_by` convert lazily to per-order sessions for the existing packer, without any evidence change. |

Owner decisions (ratified as recommended in the workshop):

| ID | Decision |
|---|---|
| OD-1 | Labels stay in Pack **after** successful closure. Label purchase requires the order to be `packed`, has its own authorization (not the order session), and keeps the existing per-order serialization and label reuse. A label is never purchased for in-progress work. |
| OD-2 | Supervisor reassignment before expiry is an **authorization** for a named operator. Ownership moves only when that operator takes over and confirms custody. |
| OD-3 | An LSU scan without a session starts a session only for a **free** order (atomic start plus scan). It never takes over and never acts on an order held by someone else. |
| OD-4 | *(r6, owner/lead-ratified)* **Authorize → takeover only.** Owner/admin never take over directly before expiry. An owner/admin who wants to take over authorizes themselves (one audited authorization), then initiates the takeover (one audited takeover); a direct early takeover is refused as `PACK_SESSION_NOT_IDLE`, with or without a reason. Idle takeover needs no supervisor approval. Every takeover rotates the generation and requires custody acknowledgement. |
| OD-5 | Custody acknowledgement is required whenever a different operator starts or takes over an order after a session that did not close. |
| OD-6 | Strict fence: every consequential Pack mutation needs the current session. Existing Pack suites adapt their **setup only**; certified B1 commercial assertions stay byte-identical. |

Further locked rules: no offline mutation queue; Pick and batch release unchanged; all existing verification evidence and B1 accounting are preserved.

**UX distinctions (owner-ratified, critical):**

| Server state | Operator-facing meaning |
|---|---|
| Order closed (`packed` or later) | "Order already packed." |
| Active session held by another operator, not takeover-eligible | "Another operator is currently packing this order." |
| Active session held by another operator, idle or authorized | The same message, plus an explicit takeover offer. |

In-progress work is never represented as already packed.

RED contract: `tests/integration/wms/pack-order-session-b2-1.test.ts` (SF-PACK-B2-1-ORDER-SESSION-RED-001, scenarios S01 to S24). *r6:* S12b is re-targeted to authorize → takeover only (a direct early admin takeover fails `PACK_SESSION_NOT_IDLE`; self-authorization, then takeover, succeeds; stale generations are refused; custody acknowledgement stays mandatory). It remains RED until IMPL-C wires the routes.

#### IMPL-C acceptance requirements (r6; acceptance criteria, not new product decisions)

These record what IMPL-C (route, scan-fence and UI wiring) must prove before it can be accepted. They apply existing decisions (B2-S1, B2-S11, OD-1, OD-6, WMS-E2E-PAK-20) and add no product behaviour.

**D-C — invoice printed on order open (assigned to IMPL-C).** With generic order-selection entry (WMS-E2E-PAK-20), opening a Pack order mounts `PackSessionPage`, whose mount effect calls `ensureInvoice()` unconditionally (`modules/wms/src/ui/pages/PackSessionPage.tsx`, "The first valid scan opened this session" effect). That mount-time assumption predates generic entry, so the invoice can print before any item is scanned. The governing behaviour is unchanged: the invoice prints once, on the first **server-accepted** Pack scan.

Mandatory IMPL-C acceptance tests:

| # | Requirement |
|---|---|
| IC-1 | Opening a generic Pack order does **not** print the invoice. |
| IC-2 | The first server-accepted Pack item scan prints the invoice exactly once. |
| IC-3 | The first accepted LSU start-by-scan (OD-3) prints the invoice exactly once. |
| IC-4 | Invalid or refused scans (any 4xx, including session-fence refusals) do not print. |
| IC-5 | Resume, rerender and retry never print a duplicate invoice. |
| IC-6 | The label-gate defect D-1 (a label is printable or purchasable for an order that is not `packed`) is corrected on **both** the single and the bulk label request (RED S24a). |
| IC-7 | Session fences (B2-S11, OD-6) are enforced on **every** consequential Pack write: generic scan, LSU scan, LSO closure, Pack exceptions, Pack decision requests and Pack closure. |

#### r7 — Decision-only order sessions and Pack-work activation (SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001)

*Recorded 2026-11-24.* Records the engineering decision already approved in SF-PACK-B2-1-DECISION-ACCESS-CORRECTION-001 (Option b, narrow; independently reviewed in SF-PACK-B2-1-DECISION-ACCESS-REVIEW-001, CERTIFY DELTA, component scope). It also records the backend integration rules that the review left open. These rules apply B2-S1 to B2-S13 and OD-1 to OD-6 to Pick-deficit orders and do not replace them.

*Background.* A Pick-deficit order (eligibility `authorization_required`) needs an owner decision. A decision request is session-fenced (B2-S11), but r6 sessions could only start on Pack-authorized orders. Such an order therefore could never be decided.

| ID | Rule | Status |
|---|---|---|
| DO-1 | An order whose Pack eligibility is `authorization_required` or `held` may open and resume an exclusive **decision-only** order session. Every other non-packable state is refused as before: not a member, cancelled, detached, packed or later, or a batch or order outside the startable states. | IMPLEMENTED (CORRECTION-001) |
| DO-2 | A decision-only session is **never** Pack authorization. Generic scan, LSU scan, LSO closure, Pack closure, metering and label purchase each keep their own eligibility gate. Opening decision-only moves no order or batch status and creates no invoice job. An LSU scan never starts a decision-only session (OD-3 starts only for authorized, free orders). | IMPLEMENTED (CORRECTION-001) |
| DO-3 | Decision-only sessions follow every r6 ownership rule without exception: one active session per order (B2-S2), generation fencing (B2-S3), resume (B2-S4), idle threshold (B2-S5/S6), authorize → takeover (B2-S7, OD-4), custody acknowledgement (B2-S9, OD-5), release (B2-S10). A Pack decision request presents the current session; there is **no** tokenless path (B2-S11, OD-6). | IMPLEMENTED (CORRECTION-001) |
| DO-4 | After an owner/admin decision, the **same** session continues; it is never rotated by the decision. Earlier generations stay fenced. | IMPLEMENTED (CORRECTION-001) |
| DO-5 | **Pack-work activation.** When an order is not yet active, the first **accepted** consequential Pack contents write activates its Pack work in that write's own transaction, under the batch lock, before the Pack evidence is persisted. This applies to a generic scan or an LSU scan by the current holder of a Pack-authorized order. Activation writes three things, exactly once, idempotently: <br>• the order: `picked → packing`; <br>• the batch: `pick_complete → packing`; <br>• the order's WM-34 invoice print job (pending; insert-or-ignore). <br>It applies whether the session began decision-only, was taken over, or was resumed. Opening or resuming an authorized order performs the same activation (CORRECTION-001). The batch must be `pick_complete` or `packing`. | PLANNED |
| DO-6 | A refused write leaves **no** activation side effect. This covers every refusal: eligibility, quantity ceiling, product mismatch, fence, metering or any rollback. Activation, evidence and any closure commit or roll back together. | PLANNED |
| DO-7 | The Pack queue (`GET /pack/queue`) lists `authorization_required` and `held` member orders. Each row carries an explicit non-packable state: `pack_state` = `decision_required` or `held`, and `packable: false`. Authorized orders carry `pack_state: ready` and `packable: true`. A decision state is never presented as ready-to-pack. Session projection is unchanged: the holder sees its own session and custody flag; peers see the holder, idle and threshold, plus a takeover offer when eligible. Cancelled and detached orders are absent even when an orphaned active session remains (r6 P2-1 decision). | PLANNED |
| DO-8 | Queue retrieval is **read-only**. It never converts legacy batches and never inserts sessions or audit rows. A legacy `packed_by` batch without sessions is projected as held by its existing packer, with activity taken from `pack_last_activity_at`. Conversion (B2-S13) happens only on an ownership operation. | PLANNED |
| DO-9 | A Pack decision request names a line that belongs to the fenced order in the fenced batch of this tenant. It is refused otherwise: another order's line, an unknown or malformed id, or another tenant's line. The refusal is `409 PACK_DECISION_LINE_NOT_IN_ORDER`, before any decision row, alert or notification. Valid requests keep GH-1086 semantics unchanged: one request per line (deduplicated), hold outranks approval, an approved partial is capped by physical Pick evidence, and a resolved decision is never re-resolved. | PLANNED |
| DO-10 | Cancellation refusal, tenant isolation (RLS), resolver authority (owner/admin) and B1 exactly-once per-order metering are unchanged. Activation never meters; metering stays at closure only. | UNCHANGED |

RED contract: `tests/integration/wms/pack-decision-integration-r7.test.ts` (SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001, matrix Q1 to Q5, A1 to A7, D1 to D3).

#### r8 — PACK-LOCK-ORDER-1: order anchors before batch locks (SF-PACK-B2-1-P1-DL-CONTRACT-RED-001)

*Recorded 2026-11-24.* Owner/lead ruling: the r7 technical delta is approved. **P1-DL is confirmed and blocks certification and release.** PACK-LOCK-ORDER-1 is the approved design basis. The final independent review must run in a separate reviewer session outside the implementing parent. This revision authorizes no production implementation.

*Defect P1-DL.* Pick (`lockPickBatch`), Pick exceptions, release and cancellation (`unwindCancelledOrder`, `batchCancellation`, the `orders/cancelled` projection worker) lock `orders` (sorted) `FOR UPDATE` and then `pick_batches FOR UPDATE`. Every Pack ownership operation and Pack write locks `pick_batches FOR UPDATE` first. While it still holds the batch, it inserts rows whose foreign keys reference `orders`: `pack_order_sessions` (start, takeover, legacy conversion), `pack_scan_log` (generic and LSU scans) and `barcode_print_jobs` (Pack-work activation). Each of these inserts takes `FOR KEY SHARE` on the order row. Pack therefore waits on the order while it holds the batch. If an order holder then asks for that batch, PostgreSQL detects a deadlock (`40P01`). The independent review's V14P oracle reproduces this cycle: a takeover receives `40P01`. The route currently answers `500` and leaks the PostgreSQL message. The r5/IMPL-B statement ("`pick_batches → pack_order_sessions …`; this service NEVER locks `orders` … no cycle exists") is **withdrawn**. Foreign-key checks are order locks.

| ID | Rule | Status |
|---|---|---|
| PLO-1 | **Scope.** A Pack operation that may touch an `orders` row through a foreign-key check must acquire its order anchors (`orders … FOR UPDATE`, read in the caller's tenant) **before** any `pick_batches` lock. This covers any insert into `pack_order_sessions`, `pack_scan_log`, `barcode_print_jobs` or any later table that references `orders`. In scope: start/resume (including approval resume and activation), takeover, authorize, custody acknowledgement and release (all reach `lockOrderScope` and its legacy conversion), standalone legacy conversion (`convertLegacyPackBatch`, also before pack-complete), the generic scan, the LSU free scan (with or without a session) and `closeOrderPackIfComplete` through those scans. | PLANNED |
| PLO-2 | **Canonical lifecycle prefix and downstream contracts.** A Pack operation covered by PLO-1 acquires all required tenant-visible `orders` anchors, sorted by `lasyncro_order_id`, before `pick_batches`, then locks/fences its current `pack_order_sessions` row, including custody. No nested caller adds an unanchored order lock under the batch; locked membership revalidation remains mandatory. Downstream order-status, line-status and unit/custody work follows the established transaction-specific contracts clarified in r9 below; the universal status-before-unit ordering is withdrawn. Commercial locking remains at closure: nonlocking `order_fulfillment_status` read → existing shop advisory lock → `shop_usage_metrics`. The existing Pick/cancellation order `orders → pick_batches → pick_batch_orders → order_line_item_warehouse_status → allocations → inventory_truth` is preserved. | PLANNED |
| PLO-3 | **Single-order paths** lock exactly the order they act on. | PLANNED |
| PLO-4 | **Multi-order paths.** Legacy conversion (B2-S13), in its standalone form and inside the order scope, locks **all** member orders of the batch in sorted order before the batch. The same rule applies to any later Pack path that writes for more than one order. | PLANNED |
| PLO-5 | **Locked revalidation.** Membership is read without locks to choose the anchors, then read again under the batch lock. That second read decides. A member that left the batch or stopped being startable (for example, it was cancelled while Pack waited) is skipped and receives no session, write or audit row. A single-order path whose order is no longer a member answers `PACK_ORDER_NOT_IN_BATCH` as before. If the locked read finds a member that was **not** anchored, the operation writes nothing, rolls back and answers PLO-9. It never takes a late order lock while it holds the batch. | PLANNED |
| PLO-6 | **LSU free scan.** The scan resolves unit → Pick custody → line → order with plain reads **before** any batch lock, anchors that order, locks the batch, and then re-verifies the whole mapping under the lock. A changed mapping is refused with the existing answers and writes nothing. An LSU scan without a session (OD-3) starts that order's session in the same transaction, after the anchor. | PLANNED |
| PLO-7 | **Nested callers.** A path that already holds a batch lock must never call an operation that needs an order anchor it does not hold. Anchors are taken once, at the outermost entry of the transaction. Inner operations (start inside the LSU route, `confirmPackScan`, `closeOrderPackIfComplete`, in-scope conversion) reuse those anchors and never add new ones. | PLANNED |
| PLO-8 | **Preserved.** Pick claim, assignment, scan, exceptions and completion; Pack exceptions (`stage = pack`), which already lock `orders → pick_batches`; release; cancellation and its projection worker; B2-S1 to B2-S13; OD-1 to OD-6; DO-1 to DO-10. Tenant isolation (RLS): anchors are read under the caller's tenant, so another tenant's rows are invisible and are never locked or waited on. Session fences still run under the batch lock, after the anchor. B1 per-order metering still runs exactly once, at closure only. Rollback stays atomic: one transaction per operation, and a refusal leaves no anchor, lock or row behind. | UNCHANGED |
| PLO-9 | **Sanitized retryable lock errors.** `40P01` (deadlock), `40001` (serialization failure) and `55P03` (lock not available) on any Pack route roll back the whole transaction. The answer is `409 { error: "PACK_RETRYABLE_CONFLICT", retryable: true, message }`. The body contains no SQLSTATE, PostgreSQL message, SQL, relation name, process id or transaction id. The SQLSTATE is logged on the server only. *Wire shape is agent-proposed; the lead must confirm it.* | PLANNED |
| PLO-10 | **Oracle.** While another transaction holds order O `FOR UPDATE`, a Pack operation on O waits on O **before** it obtains batch B: a third transaction can take `B FOR UPDATE NOWAIT` while Pack waits. When the O holder then continues in canonical order (O → B, including real cancellation), no transaction receives `40P01`. | PLANNED |

*Open for lead decision (not decided here):*
- **OQ-L1:** The Pack decision request and the LSO closure scan write nothing that references `orders` (by catalog: `pack_decision_requests`, `alerts`, `operator_audit_log` and `domain_events` have no foreign key to `orders`). PLO-1 therefore does not require them to take an anchor. Should they still anchor, so that one rule covers every Pack write? The agent recommends yes.
- **OQ-L2:** Confirm the PLO-9 wire shape (status, error code, `retryable` flag, message).
- **OQ-L3:** A member added between the unlocked read and the locked read is not a supported batch transition today. PLO-5 fails closed for it. Confirm that no automatic in-transaction retry is wanted.

RED contract: `tests/integration/wms/pack-lock-order-p1-dl.test.ts` (SF-PACK-B2-1-P1-DL-CONTRACT-RED-001, L1 to L14 plus catalog premise E0).

#### r9 — PLO-2 downstream lock-contract clarification (SF-PACK-B2-1-R9-CONTRACT-ALIGNMENT-001)

*Recorded 2026-11-24.* The lead accepts the focused findings of SF-PACK-B2-1-PLO2-RECONCILIATION-001 and approves this contract alignment. r8 PLO-2 was overbroad beyond the demonstrated order-before-batch deadlock boundary: the inspected production paths provide no feasible opposing order-status/unit lock cycle under their established lifecycle and custody contracts. This is a scoped finding, not a global deadlock-freedom guarantee. **Formal owner ratification and separate independent CERT-01 delta certification remain pending.** The final reviewer must run in a genuinely separate session outside the implementation and reconciliation parent sessions. This amendment authorizes no production-source correction, release or roadmap transition.

**Mandatory lifecycle prefix.** PLO-1 and PLO-3 through PLO-10 remain unchanged: all required tenant-scoped order anchors are acquired first, multiple orders in deterministic sorted order; the batch follows those anchors, then current-session and custody fencing. Membership is revalidated under the batch lock. Newly discovered unanchored membership fails closed and rolls back. The LSU path resolves unit → Pick custody → line → order before the batch, then revalidates the mapping under lock; nested calls reuse outer anchors and never acquire a late unanchored order lock.

**Downstream transaction contracts.** The universal requirement that every order-status or line-status lock precede every unit lock is withdrawn. After the mandatory prefix, order-status, line-status and unit/custody operations retain their established transaction-specific order. Exact LSU verification locks and validates the unit before activation/evidence; generic settlement locks eligible units in `inventory_units.id` order. Activation stays after all refusal checks; this amendment does not authorize moving it earlier. Accepted activation, evidence, unit transitions, line/order closure, session closure and B1 metering remain atomic in the caller's transaction, with unchanged status/quantity/custody checks, conditional transitions and rollback behavior.

**Preserved boundaries.** Pick, cancellation and related exceptions retain their order/batch anchors and allocation/truth/custody contracts. Stow, Receive recovery, quarantine/resolution and recount retain their task/location/custody contracts. Closure-only and decision paths retain the approved OQ-L1 scope; no order anchor is added solely for uniformity. Commercial locking stays at closure: a nonlocking fulfillment-status read, then the existing shop advisory/usage locks. The implementation authority's OQ-L1/L2/L3 rulings remain applicable: no uniformity-only anchors, sanitized `409 PACK_RETRYABLE_CONFLICT` with `retryable: true` for `40P01`/`40001`/`55P03`, and fail-closed newly added unanchored membership without automatic replay. Earlier r8 open-question text is retained as historical revision content, not reopened by r9.

**Future changes and safeguards.** New conflicting paths must be analyzed for feasible opposing cycles before implementation, including implicit FK locks; any new status/unit cross-domain write requires a source-bound competing-path analysis. Existing Pack, Pick, Stow, cancellation, session generation/custody, RLS, inventory evidence and B1 exactly-once commercial safeguards remain. DO-1 through DO-10 and all other r3–r8 decisions are unchanged except the explicit PLO-2 clarification above. Sanitized retryable responses contain no SQL/driver details, and non-idempotent writes are never automatically replayed.

---

## L3 — Source, regression and review evidence

### L3.1 Source map

| Surface | File | Key lines |
|---|---|---|
| Resolver | `apps/backend/src/services/wms/barcodeResolution.service.ts` | 36, 49-68, 85-94, 106-132, 135-248 |
| Unit minting / label acknowledgement | `apps/backend/src/services/wms/inventoryUnit.service.ts` | 70-79, 91-130, 163-200, 435-457 |
| Receive | `apps/backend/src/services/wms/receiveJob.service.ts` | 555, 669, 686, 868, 1032, 1097, 1126 |
| Receive readiness | `apps/backend/src/services/wms/receiveBarcodeReadiness.service.ts` | 1-51, 185, 296 |
| Stow | `apps/backend/src/services/wms/stow.service.ts` | 384-422, 652-700, 740-855 |
| Pick gate | `apps/backend/src/services/wms/pickLocationTruth.service.ts` | 7-31, 76-85, 178, 239-370, 537-585 |
| Pick write | `apps/backend/src/services/wms/pickScan.service.ts` | 451, 590-605, 712-724 |
| Release readiness | `apps/backend/src/services/wms/pickExecutionReadiness.service.ts` | 55-95 |
| Pack (WIP) | `apps/backend/src/services/wms/packScan.service.ts` | 95-153, 204-221, 236, 318-321 |
| HTTP | `apps/backend/src/api/wms/wms.controller.ts` | 561-568, 1535-1541, 1668, 1765-2215, 3245-3271, 4009-4034, 4041, 6510 |
| Web UI | `modules/wms/src/ui/pages/{PickSessionPage.tsx:848, StowSessionPage.tsx:1005-1067, PackSessionPage.tsx:147}` | — |
| Mobile UI | `apps/mobile/src/screens/PickBriefScreen.tsx` | 118 |
| Migrations | `apps/backend/migrations/` `0115_create_inventory_units`, `0204_create_pick_scan_unit_lineage`, `0234_pick_quantity_custody` | — |

### L3.2 Governing documents

- `docs/blueprints/unit_barcode_architecture.md`: WM-46 model. Its §4 schema and §12 movement table are partly historical (for example `received → stowed` is written by `stow.service.ts` as `location_transfer`, and Pick writes `pick_removal`, not `sale`).
- `docs/playbooks/wms_barcode_identity_resolution_playbook.md`: INV-RES-01 (§9) and BARCODE-LIFECYCLE-01 (§10).
- `docs/playbooks/stow_lsu_01_received_unit_source_fallback_2026_08_11.md`.
- `docs/playbooks/wms_pack_decision_playbook.md`: GH-1086.

### L3.3 Regression evidence (existing; not executed in this audit)

| Contract | Test |
|---|---|
| Pick lineage vs product-only | `tests/integration/wms/pick-unit-lineage.test.ts` |
| Quantity custody | `tests/integration/wms/pick-quantity-custody-001.test.ts`, `pick-quantity-custody-cert-01.test.ts` |
| Pick location truth / LSU required | `tests/integration/wms/pick-location-truth-01.test.ts` |
| Stow Receive lineage | `tests/integration/wms/stow-receive-lineage-contract.test.ts` |
| Stow EAN → resolver candidate (pins GAP-STOW-01 behaviour) | `tests/unit/ui/wms/StowSessionPage.expected-units-lsu-visibility-01.test.tsx:141` |
| Pack authorization | `tests/integration/wms/pack-gate-1086.test.ts` |
| Pack unit identity | `tests/integration/wms/pack-quantity-identity.test.ts` |
| Pack auto-complete (WIP) | `tests/integration/wms/pack-auto-complete-sf-pack-ux-01.test.ts`, `tests/unit/ui/wms/pack-auto-complete-sf-pack-ux-01.test.tsx` (untracked) |

### L3.4 RED evidence preserved — SF-PACK-LSU-ENFORCEMENT-01

- File: `tests/integration/wms/pack-lsu-enforcement-01.test.ts` (untracked; SHA-256 prefix `02b26cd922a4b74b` at audit start and end).
- Test A: quantity-only Pack of an individually labelled line must be 409 with zero durable mutation. Covers GAP-PACK-01 and GAP-PACK-02.
- Test C: after a quantity-custody Pick, the verified LSU and the settled LSU are each Pack-scanned; the order closes; lineage and settlement are unchanged. Covers GAP-PACK-03.
- The RED outcome was **not re-executed** in this audit (no DB provisioning authorized). Its RED status is as recorded by the preceding SF-PACK-LSU-ENFORCEMENT-01 run.

### L3.5 Review status

- Independent review: none. This is an agent-authored draft.
- Owner ratification: pending.

---

## Unresolved questions

| ID | Priority | Question | Recommendation (agent; not a decision) |
|---|---|---|---|
| ~~UQ-01~~ | RESOLVED 2026-11-20 | What makes a Pack line "individually labelled"? | **OWNER-RATIFIED Option D**: physical identity evidence (Pick lineage, or settled + `label_printed_at`). See L2.7. |
| ~~UQ-07~~ | RESOLVED 2026-11-20 (owner-approved; implemented, see GAP-PACK-04) | GAP-PACK-04: how should generic Pack prove product identity (for example, send the raw scanned value to the server for resolution)? | Owner decision needed before the generic channel counts as "verified". |
| UQ-02 | P1, separate issue | GAP-STOW-01: should inbound Stow (i) keep fungible EAN placement but stop clearing `identity_unverified` and record E4 provenance, or (ii) require a raw LSU scan when the unit is label-acknowledged? | Route to its own issue. It does not block Pack: Pack relies on Pick lineage, which needs a raw LSU scan at Pick regardless of how Stow placed the record. |
| UQ-03 | P1, separate issue | GAP-PICK-02: should the Pick unit requirement count only units with a practical scan path (`label_printed_at`), matching release readiness? | Route separately and verify at runtime first. |
| UQ-04 | P2 | Should scan provenance (`resolution_method`, or raw value class) be persisted at Stow and Pick so the server can prove E5 instead of trusting the client (PCK-07)? | Later revision. |
| UQ-05 | P2 | GAP-PICK-01: the return-intake lookup uses `pick_scan_log.lasyncro_unit_id` (first LSU only). | Separate follow-up. |
| UQ-06 | — | Carton model details (CTN-01). | Out of scope until it is scheduled. |

---

## Revision history

| Rev | Date | Author | Change |
|---|---|---|---|
| r0 | 2026-11-20 | Agent (SF-WMS-E2E-DECISION-MAP-01 AUDIT) | Initial draft from a read-only source audit. Not ratified. |
| r1 | 2026-11-20 | Agent (SF-PACK-LSU-ENFORCEMENT-01 RED) | UQ-01 recorded as OWNER-RATIFIED Option D (L2.7). Added GAP-PACK-04 / UQ-07. Other decisions unchanged. |
| r2 | 2026-11-20 | Agent (SF-PACK-LSU-ENFORCEMENT-01 IMPLEMENT/VERIFY) | Implementation and verification status of PAK-10 to PAK-17 updated. GAP-PACK-01 to 04 closed in the worktree (unreleased). UQ-07 resolved. Other decisions unchanged. |
| r3 | 2026-11-20 | Agent (SF-PACK-GENERIC-ENTRY-01 IMPLEMENT/VERIFY) | Added WMS-E2E-PAK-20: generic-only Pack entry by order selection. Other decisions unchanged. |
| r4 | 2026-11-23 | Agent (SF-PACK-OPERATIONAL-B2-1-RED-001 ATTEMPT 2) | Added §L2.10: owner-ratified Pack ownership and recovery decisions B2-D1 to B2-D8 and invariants WMS-E2E-PAK-30 to 36 (PLANNED). r3 decisions unchanged. |
| r5 | 2026-11-23 | Agent (SF-PACK-B2-1-ORDER-SESSION-RED-001) | Added §L2.11: owner-ratified order-scoped Pack sessions B2-S1 to B2-S13, OD-1 to OD-6 and the UX distinctions. Superseded B2-D1, B2-D3, PAK-31, PAK-32, PAK-34 and the batch-assignment RED file. Other decisions unchanged. |
| r6 | 2026-11-23 | Agent (SF-PACK-B2-1-ORDER-SESSION-CONTRACT-CORRECTION-001) | Owner/lead accepted the IMPL-B correction. B2-S7 and OD-4 corrected to authorize → takeover only. Withdrawn r5 wording: B2-S7 "Owner/admin may also take over directly before expiry with a mandatory reason, as one audited action (OD-4)."; OD-4 "Owner/admin may take over before expiry with a mandatory reason, as one audited action." RED S12b re-targeted. Added IMPL-C acceptance requirements IC-1 to IC-7, including D-C invoice-on-open (assigned to IMPL-C). GH-1242 locked-action test count corrections (15 → 16, 18 → 20 for `wms:pack:assign`) accepted. Other decisions unchanged. |
| r7 | 2026-11-24 | Agent (SF-PACK-B2-1-DECISION-ACCESS-INTEGRATION-001) | Added to §L2.11 the decision-only order sessions and Pack-work activation rules DO-1 to DO-10. DO-1 to DO-4 record the approved, independently reviewed DECISION-ACCESS-CORRECTION-001 behaviour (IMPLEMENTED). DO-5 to DO-9 are PLANNED: activation on the first accepted write, rollback on refusal, the queue decision state, a read-only queue and decision line validation. DO-10 is unchanged. RED contract `pack-decision-integration-r7.test.ts`. r3 to r6 content unchanged. |
| r8 | 2026-11-24 | Agent (SF-PACK-B2-1-P1-DL-CONTRACT-RED-001) | Owner/lead ruling recorded: r7 delta approved; P1-DL confirmed and release-blocking; PACK-LOCK-ORDER-1 is the approved basis; final independent review in a separate session. Added PLO-1 to PLO-10 to §L2.11. Withdrawn r5/IMPL-B lock-order statement: "pick_batches FOR UPDATE → pack_order_sessions … This service NEVER locks `orders` … no cycle exists." Open questions OQ-L1 to OQ-L3. RED contract `pack-lock-order-p1-dl.test.ts`. r3 to r7 decisions unchanged. |
| r9 | 2026-11-24 | Agent (SF-PACK-B2-1-R9-CONTRACT-ALIGNMENT-001) | Lead-approved alignment accepts PLO2-RECONCILIATION-001: retains sorted tenant order anchors → batch → current-session/custody fencing; withdraws only PLO-2’s universal downstream status-before-unit requirement in favor of established transaction-specific inventory/custody contracts. No production-source correction or roadmap change. All other r3–r8 decisions and prior revision-history rows preserved. Formal owner ratification and separate independent CERT-01 delta certification remain pending. |
