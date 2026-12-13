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

## L2 per-unit bulk-labeling amendment

The operator may start **Print LSU Labels** from Global Free Scan by scanning one unambiguous EAN/UPC/GTIN/SKU/LSP, or from the selected variant in Inventory Items. They verify one stock location and enter the number of physically unlabeled items staged there. L2 issues existing eligible stowed LSU identities only. A durable per-unit issuance preserves the exact identities through PDF retry or interruption; an uncertain printed identity is never silently released or reassigned. PDF delivery does not assert attachment. Each exact LSU is acknowledged only after its matching physical label is attached and current unit custody and stock are revalidated. Changed or ambiguous stock fails closed for reconciliation. Quantity Pick, whole-cohort Free Stow and product-barcode Pack replacement cannot automatically select a pending issued identity; unrelated eligible stock remains usable. L2 changes no inventory quantity or movement and does not disable legacy identification.

## Final L2 labeling interface and traceability amendment

This amendment supersedes the earlier L2 recovery prompts and completion screen. Global Free Scan and Inventory Items use one interface showing product and variant, verified location, physically attached labels against total stock, pending attachment quantity, quantity to label and a primary **Print LSU Labels** action. Scanner and quantity inputs suppress browser form history while retaining scanner focus and Enter submission. A previous local request is retried internally with its exact operation identity; durable pending claims remain reserved. Pending attachment can be continued without blocking other eligible stock from a new operation. Normal operation does not expose operation UUIDs or technical recovery controls.

PDF generation may show **Label ready**; a confirmed physical attachment shows **Label attached**. Feedback returns to the preserved product and location after approximately three seconds or immediately on **Continue**, refreshing stock and history. Print dispatch is not physical attachment. The current QZ adapter confirms job acceptance only, so **Printing completed** requires a future verified printer-completion signal and must not be inferred from dispatch.

L2 includes the formerly deferred L4 history view as a separate canonical detail modal. It shows the last issuance and a paginated, searchable record of issued quantity, operator, date/time, location and attachment stage. Search accepts product, EAN, GTIN, SKU, LSP and LSU through existing identification evidence; stage, operator and date filters narrow results. Missing historical names or print-completion evidence are shown as unavailable rather than invented. Issuance remains distinct from verified physical attachment.

The completed S8 QA batch `F407A85A` and its inventory are preserved. Its opening-inventory units have digital LSUs but no acknowledged physical labels; L1 does not retrofit them.


## Final L2 amendment — issuance without attachment administration

Owner-ratified: 2026-12-10.

This amendment supersedes all earlier L2 attachment-confirmation,
pending-attachment and issuance-based custody restriction decisions.

- Merchant workflow: identify product, verify location, enter quantity,
  print LSU labels and continue working.
- No separate attachment confirmation, attachment management modal
  or outstanding attachment task.
- Issuance records provide identity uniqueness, retry recovery and
  traceability, not inventory reservations or movement restrictions.
- Printing and PDF generation do not establish physical attachment.
- Normal warehouse scans provide contextual identity evidence.
- Preserve existing Receive/L1 behavior and custody safeguards.
- Preserve legacy SKU/EAN/LSP operation without issuance-specific
  restrictions.
- History records issuance quantity, product, operator, timestamp,
  location and lifecycle stage.
- Reprinting preserves existing identities and rejects invalid custody.
- Mixed legacy/LSU acceptance remains required before consolidated release.

## L3 contextual printing — withdrawn by owner

Owner-ratified: 2026-12-11. This supersedes all previous decisions to
introduce contextual LSU printing into Pick, Pack or Problem Center.

- Keep Receive's existing LSU support and the certified L2 shared printing
  workflow through Global Free Scan and Inventory Items.
- Pick and Pack are execution workflows: scan the supported identifier,
  complete the operation and advance. No label-printing mode, attachment
  administration or printing-related custody exception.
- Labeling stored inventory is voluntary: identify product, verify location,
  enter quantity, print and continue. Retain safe retry and issuance history.
- Preserve real SKU/EAN/LSP scan guidance and established custody evidence.
- L4 retains physical-label coverage and legacy compatibility; L5 retains
  mixed-stock end-to-end acceptance. Retain LSU identities after shipment. Reuse the existing shipped lifecycle
  authority and preserve historical evidence; introduce no expiry scheduler,
  retirement subsystem or additional operator action.
- The experimental L3 implementation and its local-only migration 0265 are
  withdrawn, not certified or deployed.

## Ratified L4/L5 — Adaptive Pick and mixed-stock compatibility

Owner-ratified: 2026-12-11.

- Consolidate L4 and L5 into one compatibility milestone.
- Location verification is the primary Pick gate.
- Permit visual product identification and quantity confirmation
  where existing inventory and custody evidence make this safe.
- Require item scanning only where identity or custody risks demand it.
- Single-item visual Pick requires one-tap confirmation.
- Multiple-item Pick requires quantity confirmation.
- Preserve independent Pack verification.
- Never fabricate exact LSU identity evidence.
- Verify existing lifecycle retirement before introducing changes.
- No new labeling workflows, dashboards or merchant settings.
- Reuse existing infrastructure and correct demonstrated gaps only.

## Ratified amendment — Mixed-variant storage and Adaptive Pick

Owner-ratified: 2026-12-11.

Supersedes all previous single-variant bin eligibility restrictions.

- Mixed-variant bins must support visual Pick.
- Evaluate the requested variant independently of neighbouring stock.
- Retain mandatory location verification for binned stock.
- Support visual identification and optional product barcode scanning.
- Digital LSU existence alone must not mandate physical LSU scanning.
- Preserve genuine custody, quantity and individual identity safeguards.
- Preserve independent Pack product verification.
- Challenge remaining operational restrictions before certification.
- No new infrastructure or unrelated refactoring.

## Ratified amendment — Visual Pick card and optional scanning (SF-PICK-ADAPTIVE-001)

Owner-ratified: 2026-12-11.

After successful bin verification the Pick card presents, top to bottom:

1. A large, clearly visible product image with preserved aspect ratio.
2. Product name, variant attributes, available identifiers and required
   quantity, stacked vertically.
3. Quantity controls where applicable and the primary confirmation CTA.
4. The existing reusable Quick Scan input field.

The layout uses the available space, stays scroll-free where practical and
responsive, and preserves visual identity and the warehouse map.

- Visual confirmation and optional scanning coexist; the scanner stays active
  during visual quantity confirmation.
- Valid product barcode, SKU, LSP and eligible LSU scans are accepted with
  contextual green verification feedback; incorrect scans are rejected
  without advancing the task.
- Actual LSU evidence is preserved when scanned; no additional confirmation
  step follows an optional scan. Mandatory verification remains where
  genuinely required.
- Normal Pick and Short Pick transmit consistent, genuine verification
  evidence: scanned LSUs, else the verified bin scan, else the actual product
  scan. Displayed identifiers are never sent as evidence.
- The step reads CONFIRM PICK instead of SCAN PRODUCT when scanning is optional.
- Reuses ScanProductCard, ScannerField, the Quick Scan layout and canonical
  action components; no new infrastructure, settings, restrictions or
  migrations.

## Owner-directed amendment — Pick aligned with Stow execution UX (SF-PICK-ADAPTIVE-001)

Owner-directed: 2026-12-11.

- Pick reuses Stow's step indicator (shared ExecutionStageRail): the active
  location step pulses orange and turns green once the server verifies it;
  the product step then becomes active and pulses. An optional product or
  LSU scan annotates the product step with verification feedback but never
  marks the quantity complete; only a server-confirmed pick completes the
  Picked step. Unbinned stock has no location step.
- Pick's exit uses the same ExecutionSessionShell exit control and
  ReceiveExitSheet layout, confirmation and navigation as Stow ("Keep
  picking" resumes scanning; "Back to Warehouse" leaves). Pick-specific
  ownership, session recovery and unfinished-work copy are preserved; no
  Stow business logic is copied.
- The stacked product card, large imagery, quantity controls, confirmation
  CTA, optional scanner and isometric map are preserved. No new design
  system, workflow, settings or backend restrictions.
- Binding layout: no vertical or horizontal scrolling on supported
  operational viewports during normal Pick execution. Pick uses Stow's
  ExecutionSessionShell proportions (equal map and execution panels on
  desktop, map toggle on mobile). The progress indicator, product details,
  quantity controls, CTA and scanner stay visible together; product imagery
  is sized to the remaining viewport height without distortion, never by
  clipping content or shrinking controls.

## Ratified amendment — Pack UX alignment (S8.4)

Owner-ratified: 2026-12-11.

- Remove mandatory intermediate batch/order selection.
- Single-order batches open Pack directly.
- Multi-order batches open a scan-ready Pack workspace.
- Preserve contextual order selection and session recovery.
- Preserve order identification and custody safeguards.
- Display one large image for the active product only.
- Display other products as compact thumbnails.
- Completed thumbnails have green borders; pending ones are neutral.
- No duplicate active-product thumbnail.
- Single-product orders require no thumbnail strip.
- Repeated units use quantity progress instead of duplicate images.
- Display actionable product and variant identifiers.
- Preserve balanced, symmetrical, responsive, scroll-free layouts.
- Reuse canonical scanner and execution components.

Implementation deferred to S8.4.
Do not interrupt current L4/L5 functional verification.

### S8.4 decisions D01–D03 (owner-ratified 2026-12-13)

Supersedes the single-column Pack presentation shipped in S2; restores the C4 two-panel desktop intent
(`ship_operations_decision_contract.md` C4).

- **D01 — Responsive Pack workspace.** Desktop: balanced equal-weight two panels, consistent with Stow and Pick.
  Left: persistent contents ledger, quantity progress, parcel allocations and compact package cards. Right: active
  product, actionable identifiers, progress, scanner and contextual controls. Mobile/tablet: existing responsive
  execution patterns, contextual drawers and progressive disclosure. Reuse ExecutionSessionShell, ScannerField,
  PackParcelLedger, ExecutionStageRail and existing Stow/Pick components and tokens; no parallel framework.
- **D02 — Active product presentation.** One large image for the next suggested active product; brief green
  confirmation of the last verified scan; unrestricted scan order and authoritative server verification preserved;
  one compact thumbnail per non-active product variant (completed green, pending neutral); no duplicate active
  thumbnail; no strip for single-product orders; repeated units as quantity progress; actionable identifiers
  (barcode, SKU, verified LSU where applicable).
- **D03 — Contextual entry and layout acceptance.** Single-order batches open Pack directly through the existing
  guarded open(); multi-order batches open a scan-ready workspace; custody, recovery, takeover, entitlement and
  order-identification safeguards preserved. Outbound, Problem Center and Ops Console change only where browser
  measurement demonstrates noncompliance.
- Binding: responsive, scroll-free normal execution without horizontal overflow; no clipping, distortion, reduced
  text or undersized targets to force fit; scanner and essential controls always visible; bounded internal scrolling
  allowed only for exceptionally large contents while the workspace stays stationary. Frontend only.
- **D04 — Adaptive short-height layouts (owner-ratified 2026-12-13).** On short viewports (≤680px high) Pack gives
  priority to scanner, product identity, quantity progress and essential controls over decorative imagery: the hero
  image yields, thumbnails compact, and the redundant "Scan next" and "To verify" lines yield (the scanner prompt
  carries the method). Phone landscape (≤520px high, ≥640px wide, below md) reuses the two-panel workspace with
  the persistent ledger, which replaces the thumbnails and active-package line. The quantity/unreadable-barcode row
  moves into the footer. Nothing is clipped to force fit.
- **D05 — Authoritative variant barcode in Pack reads (owner-ratified 2026-12-13).** The Pack order-open and LSU
  free-scan line reads expose `barcode` through the existing vetted display rule (`PICK_DISPLAY_BARCODE_SQL`:
  tenant-bound, null when absent, internal-prefixed, a location code or ambiguous). Display only; it is never
  verification evidence. Pack still resolves the scanned value server-side (UQ-07). No migration, identity logic or
  mutation.

#### S8.4 acceptance record (local, 2026-12-13)
- Unit: `pack-ux-alignment-s84` (new, 14) plus updated Pack suites. The 69-suite / 568-test Pack/WMS UI regression
  passed before D04/D05. After D04/D05, the changed-component suites pass 70/70 and WMS module `tsc` exits 0.
- Browser (real Vite build and auth against local synchroflow_s8_qa; Pack endpoints answered by contract fixtures,
  because the QA database has no pick batches; Pack writes intercepted, 0 database writes). Evidence under
  ~/Codes/s8-acceptance-evidence/SF-S8.4-LAYOUT-ACCEPTANCE-R{1..7}. Normal Pack execution has no vertical or
  horizontal workspace overflow, with scanner, identity, quantity and controls visible, at 1920×1080, 1440×900,
  1280×720, 768×1024, 1024×768 and 390×844 (R3), and at 360×640, 844×390 and 1440×900 (R7) across the
  single-product, multi-product, multi-parcel-resumed and 14-line scenarios. D03 single-order direct open and the
  multi-order scan-ready entry pass at 1440×900 and 390×844.
- G8: Outbound, Problem Center and Ops Console have 0px page-level overflow at all 8 viewports; no defect, no change.
- D05 read contract: `pack-line-identity-f10` integration was extended (real barcode, null, and a suppressed
  LSU-prefixed value). Not executed locally: the disposable-PostgreSQL harness requires the isolated runner
  (#1360 scope). A read-only execution of the controller SQL against synchroflow_s8_qa as `sf_app` under RLS
  confirmed tenant isolation and nullability; the QA lines carry no barcodes, so no positive case was observed.
  The f10 suite must run in Release B certification.

## Correction — Same-variant mixed LSU/legacy stock (SF-PICK-ADAPTIVE-001)

Owner-ratified: 2026-12-11.

Example: 10 units of one variant in a bin, 2 labelled and 8 unlabelled.

- Identity scans are required only for the part of the requested quantity
  that safely available stock cannot cover. Safe capacity is on-hand stock
  at the location minus protected records (attached label, held or
  quarantined). The mere presence of labelled units never forces a scan.
- Picking 4 unlabelled units: visual or product verification. Picking a
  labelled unit: its actual LSU scan. 1 labelled + 3 unlabelled: LSU
  evidence plus quantity confirmation. Picking 9: one exact LSU scan is
  required before quantity settlement.
- The same rule drives visual eligibility, Pick unit resolution, the Pick
  line-item projection and the UI, and is rechecked against the locked
  inventory truth row in normal Pick and Short Pick.
- Quantity settlement never consumes protected records (full-location
  settlement keeps its earlier rule) and never marks protected siblings as
  identity-uncertain.
- Optional and necessary LSU scans need no mode selection. Unacknowledged
  issuance alone does not restrict operations. Pack's independent
  verification, custody conflicts, reservations, ownership and duplicate
  protection are unchanged.

## Release A certification record — SF-LSU-RELEASE-PREPARATION-001

- Scope: L2 voluntary bulk labels, L3 withdrawal, L4/L5 Adaptive Pick and mixed-stock compatibility, migration 0264 and necessary shared dependencies. S8.1–S8.4 implementation and development-only Shopify configuration are excluded. Review route: SAME_SESSION_VERIFY.
- Accepted local evidence: owner-confirmed combined 100/100 focused PostgreSQL regressions and 8/8 UI suites; prior candidate backend/migration TypeScript build and frontend Vite bundle passed. The PostgreSQL raw result for the combined run was not retained in this chat; its acceptance and source attribution are owner-provided. Do not describe this as an independently retrieved log.
- Disposable database proof from the earlier candidate run: migration 0264 applied; `sf_app` was the restricted runtime role, forced RLS applied to `unit_label_issuances`, SELECT/INSERT were granted and DELETE was not; the database was dropped with zero-orphan cleanup. Migration 0264 is unchanged.
- Frontend `tsc -b` still exits nonzero, but the complete diagnostic output from this candidate exactly matches a clean `5ce12f9aa` snapshot typechecked with the same installed dependency set. No Release A diagnostic remains after the modal-width correction. This is baseline equivalence, not a passing typecheck.
- The existing backend and UI CI workflows now select the exact Release A regression files. CI execution on the eventual committed SHA, ship lineage and production deployment remain RELEASE-stage gates; this local record does not claim them complete.
- Shopify merchant privacy remediation remains tracked in #1076 and is outside Release A. Retained LSU identities and the shipped lifecycle authority are unchanged.
