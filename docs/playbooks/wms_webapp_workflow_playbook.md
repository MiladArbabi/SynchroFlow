# LaSyncro WMS — Webapp Workflow Playbook

## Current implementation cross-reference — 2026-12-04

Keep the applicable UX/session conventions and dated acceptance records below. Historical Pack inspect/summary flows, LSO-to-Ship descriptions and first-scan label behavior must not be used as current execution contracts: the current implementation closes Pack from verified contents, handles labels separately and confirms physical shipment through a separate service. A named historical test or LIVE label does not certify the integrated baseline.

See the [source-backed WMS E2E reference](../blueprints/wms_end_to_end_decision_contract.md) at baseline `45d1555ecb54553e3e36633b1dda1b74cc4ee380` (`SF-WMS-E2E-DOCUMENTATION-001`). This notice does not change ratified product decisions or certify runtime behavior.

---

**Version:** 1.2
**Date:** October 8, 2026
**Status:** ✅ Live — includes verified STOW-SPLIT-01 location-first per-unit Stow contract
**Scope:** All WMS workflows on the webapp (Stow, Pick, Pack/Ship)  
**Authority:** This document is the engineering and UX contract for all webapp WMS workflow surfaces.  
Every workflow built after Receive MUST be audited against this playbook before shipping.

**STOW-SPLIT-01 amendment:** The current webapp Stow contract is location-first,
sticky-bin and per-physical-unit. The authoritative Stow definition in §9
supersedes the historical quantity-confirm / review model retained in §12.

---

## 1. The Mandatory Session Structure

Review-based WMS workflows on the webapp MUST follow this four-phase structure.

```
Brief → Inspect → Summary → Done
```

| Phase | Purpose | Required elements |
| ------- | --------- | ------------------- |
| **Brief** | Orient the operator before work begins | Job summary (supplier/batch/order info), expected counts, mode selector if applicable, single CTA to start |
| **Inspect** | The active work phase | Progress indicator, item identity, action surface, exception reporting, mode toggle |
| **Summary** | Review before committing | Per-line/per-item breakdown (expected vs actual), total row, warnings for shortfalls, single CTA to close/confirm |
| **Done** | Confirmation + next step | Success state, what was created (stow tasks, fulfillment status, etc.), navigation back to Operations |

**Rationale:** Without Brief, operators enter work blind. Without Summary, operators commit without reviewing. Both were missing in the initial Receive implementation and caused data integrity issues (0-qty accepts).

**STOW-SPLIT-01 exception:** Stow commits each successful physical unit scan
immediately. Its current contract is:

```text
Brief → location_scan → item_scan loop → complete
```

---

## 2. Scan Input — Desktop vs Mobile

### The Rule

**NEVER use `BarcodeScanSurface` (camera component) on a desktop page.** Its only user is the phone scanner, `apps/frontend/src/phone/PhoneScanner.tsx` (SCAN-UX-01; camera contract in the [mobile playbook](wms_mobile_workflow_playbook.md) §3).

### Webapp scan input pattern — `ScanInput`

All barcode/location/product scanning on the webapp uses a text `TextField` with these properties:

```tsx
<TextField
  inputRef={scanInputRef}          // always ref for programmatic focus
  fullWidth
  size="small"
  type="text"
  placeholder="Scan barcode or type and press Enter"
  disabled={scanProcessing}
  value={scanInputValue}
  onChange={(e) => setScanInputValue(e.target.value)}
  onKeyDown={(e) => {
    if (e.key === 'Enter') {
      const val = scanInputValue.trim();
      if (val) { void handleScan(val); setScanInputValue(''); }
    }
  }}
  helperText="Scanner auto-submits · manual entry: press Enter or tap Scan"
  autoComplete="off"
/>
{scanInputValue.trim() && (
  <Button onClick={() => { void handleScan(scanInputValue.trim()); setScanInputValue(''); }}
    sx={{ bgcolor: 'var(--accent)', borderRadius: '6px', fontWeight: 600 }}>
    Scan
  </Button>
)}
```

### Behaviour rules

- **Enter-to-submit is primary** — USB/BT scanners send Enter automatically. Never change this.
- **Inline Scan button** appears only when input has a value — gives manual typists a visible submit target
- **Auto-focus on mount** — `useEffect` focuses `scanInputRef.current` when entering scan phase
- **Re-focus after error** — `useEffect` on `scanError` state refocuses input after React re-renders
- **Re-focus after success** — `setTimeout(() => scanInputRef.current?.focus(), 50)` after state updates
- **Clear input after submit** — always `setScanInputValue('')` after processing

### Focus re-focus pattern (copy exactly)

```tsx
// Auto-focus on phase enter
useEffect(() => {
  if (phase === 'scan_active') scanInputRef.current?.focus();
}, [phase]);

// Re-focus after error (Alert render steals focus)
useEffect(() => {
  if (phase === 'scan_active') setTimeout(() => scanInputRef.current?.focus(), 50);
}, [scanError, phase]);
```

---

## 3. Exception Handling — Shortfall Modal Pattern

When a count/review workflow allows an operator to confirm fewer units than
expected, the system MUST force full exception accounting before allowing
confirmation.

This pattern applies to Receive and other quantity-review flows.
STOW-SPLIT-01 Stow commits exactly one physical unit per successful scan and
does not expose bulk quantity-confirm or shortfall accounting.

### The shortfall modal contract

```
accepted < expected
  → shortfall modal opens (cannot be bypassed)
  → operator selects exception type
  → operator enters qty (always blank — never pre-filled)
  → onReportException called → Problem Center called
  → remainingShortfall decremented
  → if remaining > 0: loop (operator reports next chunk)
  → if remaining = 0: submit inspection → advance
```

### Exception types (standard set — do not modify without updating all workflows)

```typescript
type ExceptionType =
  | 'defect'            // unit physically damaged
  | 'packaging_damage'  // unit OK, packaging damaged
  | 'wrong_item'        // item doesn't match expected variant
  | 'wrong_variant'     // correct product, wrong size/colour
  | 'wrong_quantity'    // quantity doesn't match label
  | 'barcode_mismatch'  // scanned barcode doesn't match expected SKU (notes required)
  | 'other';            // catch-all (notes required)
```

### Miscount escape hatch — strict rules

- Shows as a ghost pill button (NOT a filled button) — `var(--accent-border)` outline
- ONLY visible before any exception has been committed in the current shortfall
- DISAPPEARS once first exception is reported — prevents orphaned PROB tasks
- Accepts full expected quantity, files no exception

### Problem Center — always called on exception

Every exception report MUST call two endpoints in sequence:

1. `POST /api/v1/suppliers/receive-jobs/:jobId/exception` (or workflow equivalent)
2. `POST /api/v1/wms/problem-center` with `{ lasyncro_variant_id, quantity, exception_type, source }`

Never report an exception without creating a Problem Center task.

---

## 4. UX Standards — WMS Workflow Surfaces

These rules are in addition to the global UX playbook (`docs/playbooks/modules-ux-playbook.md`).

### CTA hierarchy in workflow sessions

| CTA | Style | When |
| ----- | ------- | ------ |
| Primary action (Confirm, Close, Ship) | Filled accent — `var(--accent)`, `borderRadius: '6px'`, `fontWeight: 600` | One per screen maximum |
| Mode toggle (Switch to scan, Switch to count) | Ghost pill — `var(--accent-border)` border, accent text | Inline in session header |
| Escape hatch (I miscounted, Cancel) | Ghost pill — smaller, subdued | Bottom-left of modal, never prominent |
| Danger action (Cancel PO, Report Problem) | Outlined warning/error | Always secondary to primary |

### CTA label standards

| Situation | Label |
| ----------- | ------- |
| Confirming one item in count mode | `Confirm Batch` |
| Confirming last item in count mode | `Confirm & Finish` |
| Finishing scan mode (go to summary) | `Finish & Review` |
| Closing session and writing to DB | `Close & Create Stow Tasks` / `Close & Confirm` |
| Submitting an exception | `Confirm Exception` |

### Confirm button disabled states

- **Count mode:** disabled when `totalCounted === 0`
- **Scan mode:** never disabled — shows "Finish & Review" which gates at `confirmedLines.size === lines.length`
- **Exception modal:** disabled when no exception type selected OR qty field empty

### Progress indicators

Review-based inspect phases MUST show:

- Linear progress bar (top of screen) showing `currentIndex / total` as percentage
- Text label: `Variant N of M — SupplierName` or `Task N of M`
- Per-item progress in scan mode: `N / expected` chip per line

**STOW-SPLIT-01 exception:** Webapp Stow intentionally avoids a duplicate
linear progress bar. Its persistent work context is `Stow N of M`, the active
bin, `N placed here · M remaining`, and one next-action instruction.

### Warehouse Operations home — WMS-OPS-LIFECYCLE-IA-02 / WMS-OPS-OWNER-1A / WMS-OPS-MODAL-PARITY-01

Warehouse → Operations has two role-specific compositions. Owner/Admin use the
workspace described here. Operator remains task-focused and is not a
compressed copy of the management board.

#### Owner/Admin workspace: OPS-UX-01 (ratified by the owner 2026-12-26; implemented locally, not released)

Concept B, "Three answers", from the [design workshop](https://claude.ai/artifact/Xstk7Ws9knYjxDCAiR3mP3) (private page). Risk: STANDARD, frontend only. It replaces the five-stage board, its View all lists and the alert strip. Production shows those until the release that contains this.

**Problem.** Counts live in three places and are left out of the summary. Finding what needs a decision means reading every stage. The alert strip repeats Ops Console.

**Decisions**

| # | Decision |
|---|---|
| 1 | Six equal stage filters: Receive, Stow, Count, Pick, Pack, Ship. The page says Stow, never Put away |
| 2 | Three equal columns: Needs attention, In progress, Ready to start |
| 3 | Count creation, the opening count, counts, corrections and reviews live in this workspace. There is no separate Count tasks control |
| 4 | The Needs attention alert strip is removed. Ops Console holds alerts and obligations. The column of the same name holds tasks, never alerts |
| 5 | Ops Console gains the one confirmed gap: counts waiting for review |
| 6 | Wording: Resume for own work in progress; Open to team for unassigned work and for the action that releases it. "Reorder needed" only where it is accurate; this page has no such state |
| 7 | Each column pages in place and holds as many cards as fit. No page-size choice |
| 8 | No page scroll at standard desktop sizes; normal vertical scrolling at smaller sizes and higher zoom |

**Placement.** Uses only states the page already receives. Needs attention wins when two fit.

| Column | Tasks |
|---|---|
| Needs attention | Count waiting for review. Opening count with bins to review, a bin never counted, differences or approval pending, Shopify quantities unavailable, or an update failed or unfinished. Pick batch the viewer may take over |
| In progress | Receive started. Stow, Pick or Pack under way. Count claimed or being counted. Opening count being counted |
| Ready to start | Receive not started. Stow or Pick waiting. Picked batch ready to pack. Count not claimed. Opening count not started (it still starts from Ops Console) |

**Acceptance criteria**

| AC | Criterion | Proof |
|---|---|---|
| 1 | Owner and admin see six filters in work order, none selected on arrival, including when there is no work | Component |
| 2 | Every task is in exactly one column, as placed above. A packed batch is not listed | Component |
| 3 | The three columns replace the five-stage board | Component |
| 4 | Stage numbers, column numbers and the summary agree and include counts. Ship never shows a number: it reads "Not tracked here yet", never zero. Count does the same when it is outside the plan or not loaded yet | Component |
| 5 | The opening count is one card that stands for all its bins; every bin stays reachable from it, with today's correct, assign and reassign limits. Review, start and "New count" use the existing screens. Updating Shopify still needs the review and the consent tick | Component, with the retained opening count suites |
| 6 | The page shows no alert and writes nothing to alerts. Every former strip row is still in Ops Console, in order | Component, with the retained console suites |
| 7 | Wording follows decision 6 | Component |
| 8 | No page scroll at 1440x900, 1366x768 and 1280x720, light and dark. At 200% zoom and 390px wide the page scrolls down, never sideways, and every action is reachable by keyboard | Browser |
| 9 | A filter narrows all three columns and is announced as pressed. One "Show all tasks" click returns to everything. Ship filters to no tasks and offers carrier setup | Component |
| 10 | Every task is reachable by paging, once. A refresh keeps page and filter, and never strands an empty page. Where height cannot be measured, or the columns are stacked, a page holds five | Component; card fit in the browser |
| 11 | Unchanged: operator page, permissions, commercial locks, scanner, task lifecycle, and the page staying mounted behind Ops Console | Component, with retained suites |
| 12 | Owner and admin see each ordinary count waiting for review in Ops Console, opening that review. Operators, locked shops and failed reads show none. Opening bins stay with the opening count row | Component |

**Test names the implementation must meet:** group "Filter by stage"; regions "Operations", "Needs attention", "In progress", "Ready to start", each described by its totals; one `article` per task; buttons "Show all tasks", "New count", "Next page, <column>", "Previous page, <column>".

**Ops Console coverage audit (AC12).** Closing an ordinary count with differences sets `manual_review` and raises no alert, and no Console section reads count tasks. This is the only confirmed gap. `shopify_stock_check` covers a later step, comparing a committed correction with Shopify. The opening count review is already a Setup row. The fix reads the existing `GET /api/v1/wms/recount-tasks` and links to the existing `?reviewCountId=`; it needs no backend change.

**Final presentation (owner, 2026-12-26).**

- The opening count card holds status, one progress bar, short warnings, one next step and "View details". Bin codes never appear on the card.
- Two totals stay apart: bins counted in this count, and warehouse bins never counted (active pick and storage bins with no opening task).
- Next step: Review Shopify sync when the count is settled; otherwise Review bins, then Count missing bins, then Continue count. What opens from the card is the count journey below.
- Blue marks work in progress, amber ordinary attention, red a real failure. Orange is for actions. The operator page keeps its own colours.
- "Ready to scan" replaces "Listening" in the Operations scan field; it reads "Paused" while a scan result is open. Task screens keep their own wording.
- An empty stage shows 0 without repeating it in words. Unknown and unavailable stages still say why.

**Count journey (ratified by the owner 2026-12-26, with the scope addendum of the same day).** From the [journey workshop](https://claude.ai/artifact/3uNJuQxvfdQaJfLHpf3yeD) (private page). It replaces the separate details, correction, bin list and Shopify windows, and the details rule above. The addendum extends the same components and patterns to New count, ongoing counts, Reconcile inventory and count review, without extra steps.

| JC | Criterion |
|---|---|
| 1 | One `EntityDetailModal` with steps: Opening count, Choose bins to count, Bins still open, Review count, Update Shopify. Back returns to the step before, and shows only when there is one |
| 2 | "Count missing bins" opens with the first 50 never-counted bins selected. 50 is a starting choice, not a limit. Nothing starts until the merchant presses "Count N bins" |
| 3 | Bins are grouped as Never counted, To finish, Counted and Not available, with search from 25 bins and pages that fit the window. The selection survives paging, filters, search and Back |
| 4 | Not available bins say why and cannot be selected. The server still decides |
| 5 | If some bins are refused, the window stays open, names them, says how many are ready and keeps the selection. "Leave out" removes the refused bins. Starting again reuses the open counts; it never makes a second one |
| 6 | When a batch started here is finished and never-counted bins remain, the window returns with the next bins selected. Starting them is still one explicit press. Leaving a batch early does not reopen it |
| 7 | The Shopify step keeps the comparison, the refresh, the consent tick and its token. Consent clears on refresh, on Back and on close |
| 8 | While a start or an update is pending, Close, Back and Escape do nothing |
| 9 | Opening a step moves focus into it; Back returns to the control that opened it; closing returns to the card |
| 10 | Shared components only: no direct MUI dialog, button, alert or checkbox in the journey |
| 11 | New count (Reconcile inventory) chooses bins with the same picker beside its map, keeps assignee and notes, and still creates with one press. Count review and ongoing counts use the same messages. Their rules do not change |

**Tests.** `OpeningCountJourney.opsux01.test.tsx`, with the retained opening count, review and New count suites. JC3 page fit is a browser check.

**Setup dismissal.** Not a gap: dismissing Setup never hides an unresolved opening count or its badge number, because the first-entry rows ignore the dismissal until readiness reports the count reconciled. A guard test holds this.

**Tests.** `WmsOperationsPage.workspace-opsux01.test.tsx`, `ops-console-count-review-opsux01.test.tsx`.

Older suites were corrected on 2026-12-26 to reach the same protections through the filters and columns. `WmsOperationsPage.needs-attention.test.tsx` was retired with the strip: eligibility, order, routes and History stay in the Ops Console suites, and "no alert writes" is in AC6. The retirement is registered in `scripts/ci/db-regression-targets.json`.

**Non-goals.** Backend capabilities or API changes (alert wording only), the operator page, task screens, alert lifecycle, Ship tracking.

#### Assignment affordances

Where lifecycle assignment authority already exists, the `⋮` assignment menu is
placed consistently at the top-right of the work card.

Current management precedents:

- Receive — existing assignment/reassignment authority, top-right menu.
- Stow — existing claim/assignment authority, top-right menu.

Do not invent assignment menus for Pick or Pack without separate audited
authority.

#### Ops Console coexistence

Opening Ops Console must not unmount, remount, replace, or reflow the Operations
page underneath it. The existing Operations composition remains visually in
place and is withdrawn from interaction with the established inert /
`aria-hidden` contract.

#### Operator composition

Operator remains task-focused:

- lifecycle orientation is informational;
- `Current work` and bounded `Up next` are the execution-oriented surfaces;
- management-only controls remain absent according to role policy;
- the Owner/Admin workspace does not redefine the operator shell.

The operator redesign remains a separate target and must not be inferred from
management-page changes.

### Recount management entry vs recount execution — GH-1222 (2026-10-07)

Recount has two distinct role contracts on Warehouse → Operations.

**Management entry — owner/admin only.** Owner/admin see the header
`Reconcile inventory` action, its commercial lock / `Core` upgrade treatment
when recount is not entitled, and the `Set up bins` path inside the
reconcile (count-creation) flow. Operators see none of these: no
`Reconcile inventory` CTA, no `Set up bins` path, and no `Core` upsell for
these role-forbidden controls.

**Execution — operators keep it.** When the merchant is commercially
entitled, operators still see applicable count tasks in Inventory checks and
run them under the existing execution contract: `Claim & Start Count`,
count/scan, skip, findings, and submit/close. GH-1222 does not exclude
operators from recount.

**Evaluation order.** Role eligibility is evaluated before commercial
eligibility:

```
ROLE ELIGIBILITY
    ↓
COMMERCIAL ELIGIBILITY
```

A user who is role-ineligible for a management action never receives an
upgrade prompt for that action. Commercial treatment of the execution surface
(`recountLocked` on Inventory checks) is unchanged.

**Security boundary.** Hiding these controls in the frontend is advisory
presentation only. Backend `requireAction` recount authorization remains
authoritative.

---

## 5. Session Persistence — Refresh Recovery

### The rule

Active sessions MUST survive page refresh. Operators work in warehouses with unreliable connectivity and accidental refreshes.

### Implementation pattern

**Step 1 — Keep session ID in URL while active:**

```tsx
// Keep ?receiveJobId= (or ?batchId=, ?stowTaskId=) in URL while session active
// Only clean param when session completes via onSessionExit
onSessionExit={() => setSearchParams({}, { replace: true })}
```

**Step 2 — Restore confirmed state from backend on re-entry:**

```tsx
// On session mount, initialise confirmed state from backend-persisted data
const initialConfirmedLines = new Set<string>();
for (const line of lines) {
  if (line.inspection_complete) initialConfirmedLines.add(line.receive_job_line_id);
}
const hasPartialProgress = initialConfirmedLines.size > 0;
```

**Step 3 — Persist mode in sessionStorage:**

```tsx
// Persist inspect mode — survives refresh within same tab
const storedMode = sessionStorage.getItem(`receive-mode-${jobId}`);
// Set on mode change: sessionStorage.setItem(`receive-mode-${jobId}`, mode)
```

**Step 4 — Skip brief screen on resume:**

```tsx
const [sessionPhase, setSessionPhase] = useState<SessionPhase>(
  hasPartialProgress || storedMode ? 'inspect' : 'brief'
);
```

**Step 5 — Show resume banner when mid-progress is lost:**
Mid-scan progress (not yet confirmed to backend) cannot be restored. Show an info Alert:
> "Session resumed — fully confirmed items are restored. Any partial progress must be re-done."

### What survives refresh

| State | Survives? | How |
| ------- | ----------- | ----- |
| Fully confirmed lines (inspection_complete = true) | ✅ Yes | Restored from backend |
| Partially scanned lines (count < expected) | ❌ No | Pure React state — not persisted |
| Session mode (count/scan) | ✅ Yes | sessionStorage |
| Session phase (brief/inspect/summary) | ✅ Partial | Inferred from confirmed state |
| Stow committed unit progress | ✅ Yes | Restored from `stow_tasks.quantity_placed` |
| Stow remaining quantity | ✅ Yes | `quantity - quantity_placed` |

**STOW-SPLIT-01:** Browser-local remaining state is never authoritative for
Stow completion. `GET /api/v1/wms/stow-tasks` exposes cumulative
`quantity_placed`, and the confirm response returns `is_fully_placed`,
`quantity_placed`, `quantity_total`, and `placed_now`.

---

## 6. Form Input Standards

### Numeric fields

- **Qty fields:** `type="number"`, validate on change, show inline error `helperText` when invalid
- **Cost/price fields:** `type="text"`, `inputMode="decimal"`, regex `/^\d*\.?\d{0,2}$/` on change, auto-format to 2 decimal places on blur, `$` start adornment
- **Never block input silently** — always show a `helperText` error when input is rejected

### Dropdown with search (variant autocomplete)

- Clear `variantOptions` on `onBlur` with 150ms delay (allows click on dropdown option to register first)
- `variantOptions` must be per-line-item scoped OR cleared between line interactions to prevent overlay blocking adjacent fields
- Always validate that a variant is selected before allowing form submission — free-text without variant link must be blocked with a named error

### Linked vs unlinked items

- PO line items MUST be linked to a Shopify variant (`lasyncro_variant_id` non-null)
- Free-text entries (no variant) must be blocked at form submit with error: `"[description] is not linked to a Shopify product. Search and select it from the dropdown, or create it in Shopify first."`
- Tooltip on unlinked field: link to `https://admin.shopify.com/store/products/new` + "Then re-sync."

---

## 7. Scan Mode — Free-Scan Pattern

For workflows with multiple items (receive, pick), use **free-scan** rather than per-item scan:

```
Operator scans any item in the batch
  → barcode resolved via POST /api/v1/wms/barcode/resolve
  → matched to correct PO/batch line
  → count incremented on matched line
  → green flash on matched line row (150ms rgba(34,197,94,0.15) → transparent)
  → auto-confirms line when count = expected
  → all other lines remain active
```

### Green flash pattern

```tsx
const [flashLine, setFlashLine] = useState<string | null>(null);

// On successful scan increment:
setFlashLine(matchedLine.id);
setTimeout(() => { setFlashLine(null); scanInputRef.current?.focus(); }, 600);

// In render:
sx={{
  bgcolor: flashLine === line.id ? 'rgba(34,197,94,0.15)' : 'transparent',
  transition: 'background-color 0.4s ease',
}}
```

### 409 handling on auto-confirm

When a line reaches expected count and `onInspectLine` is called, a 409 means it was already confirmed in a prior session. Treat as success:

```tsx
try {
  await onInspectLine({ ... });
} catch (err: any) {
  if (err?.response?.status !== 409) throw err;
  // 409 = already confirmed — continue
}
```

### Overcount dialog

When scan count exceeds expected qty, pause and confirm:

- "You've already scanned N of N expected. Add another?"
- Yes → increment and continue
- No → dismiss, refocus input

---

## 8. Barcode Architecture

### Barcode namespace reservation (WM-46)

| Prefix | Namespace | Table | Notes |
| -------- | ----------- | ------- | ------- |
| `LSU-{8hex}` | Unit barcode | `inventory_units` | Generated at receive batch-confirm. Immutable. |
| `LSO-{8hex}` | Order invoice | `orders.wms_barcode` | Generated at batch release (WM-34). |
| Raw EAN/UPC/Shopify | Legacy variant | `external_product_identity_map` | Accepted while `legacy_barcode_fallback_enabled = true`. |

### Dual-namespace resolver (WM-46)

`barcodeResolution.service.ts` routes by prefix before any lookup:

1. `LSU-` prefix → unit barcode path → `inventory_units.lasyncro_unit_id`
2. `LSO-` prefix → invoice barcode path (WM-34, existing logic unchanged)
3. Known EAN/UPC/Shopify → legacy path, gated by `shop_wms_settings.legacy_barcode_fallback_enabled`
4. Unknown → reject with clear error — never silent failure

### Unit barcode generation (WM-46)

- **At receive batch-confirm:** `batchConfirmUnits` creates one `inventory_units` row per accepted unit
- **ID format:** `LSU-{SHA256(shop_id:receive_job_line_id:receive_sequence)[0:8]}` — deterministic, 12 chars, fits 50×25mm thermal label
- **Class A (has EAN/UPC):** `shopify_barcode` stored alongside for reprint disambiguation
- **Class B (no barcode):** anchored by receive_job_line_id + receive_sequence only
- **Reprint:** retrieval not regeneration — same inputs always produce same ID

### Progressive labelling + legacy sunset

- `legacy_barcode_fallback_enabled` defaults `true` — new shops accept both namespaces
- `coverage_sunset_threshold` defaults `100` — auto-disables legacy path at 100% coverage
- `GET /wms/coverage` returns `labelled_units`, `total_active_units`, `coverage_pct`
- Settings → Warehouse → Unit Label Coverage shows live metric

### Test store barcodes (dev only)

| SKU | Shopify barcode | LSU- format |
| ----- | ---------------- | ------------- |
| sku-hosted-1 | TEST-003 | LSU-{8hex} per unit |
| sku-managed-1 | — (Class B) | LSU-{8hex} per unit |

### Full architecture reference

See `docs/blueprints/unit_barcode_architecture.md` for locked decisions, data model, invariants, and implementation register.

---

## 9. Workflow-Specific Contracts

### Receive

- **Brief:** supplier name, variant table, mode selector (Count / Scan), Start button
- **Inspect (count):** one variant per screen, +/− counter, Set All shortcut, shortfall modal on confirm
- **Inspect (scan):** free-scan all lines simultaneously, per-line progress chips, green flash on hit
- **Summary:** per-line expected vs accepted table, total row, warning if shortfall, Close & Create Stow Tasks
- **Session key:** `?receiveJobId=` in URL · `receive-mode-{jobId}` in sessionStorage

### Stow *(STOW-SPLIT-01 — verified August 12, 2026)*

- **Brief:** task/SKU/unit orientation and one Start CTA.
- **Location first:** a valid destination bin must be active before a unit can be placed.
- **Sticky bin:** the active location survives successful unit scans and task auto-advance.
- **Unified scanner:** while a bin is active, scanning another location switches the destination; scanning an LSU/product commits one physical unit.
- **Per-unit commit:** each successful physical scan confirms exactly `quantity_placed = 1`.
- **Persisted progress:** cumulative `stow_tasks.quantity_placed` is authoritative.
- **Remaining quantity:** reconstructed as `quantity - quantity_placed`.
- **Completion:** driven by the server's `is_fully_placed` response, never a browser-local decrement.
- **Split-bin behavior:** changing the active bin does not move previously stowed units and does not itself create an inventory movement.
- **Movement identity:** per-unit movements use `reference_type = inventory_unit` and UUID `inventory_units.id` as `reference_id`.
- **Scanner safety:** synchronous scan lock prevents overlapping physical mutations.
- **No qty-confirm phase, bulk Stow shortfall modal, review Summary, NodeTrack, or duplicate linear progress bar.**
- **Session key:** `?stowTaskId=` in URL.
- **Detailed contract:** `docs/playbooks/stow_split_01_location_first_per_unit_2026_08_12.md`.

### Pick *(allocation-backed — INV-RES-01 complete 2026-08-10)*

- **Brief:** batch summary (line item count, total units), optimized route instruction, Start Picking CTA, and a non-mutating `Leave pick`. Shown only for a `pending` batch — a canonical `picking` batch resumes directly into execution (see *Focused WMS sessions & Pick execution*).

- **Inspect:** single physical reservation task per screen. A commerce line may appear more than once when its reservation spans multiple locations.

- **Physical task identity:** allocation-aware line items expose:

  ```ts
  reservation_allocation_id?: string | null
  ```

  Allocation-backed tasks always carry the exact allocation ID. Legacy batches may omit it.

- **Scan sequence:**
  - `location_scan` — ScanInput matches the task's exact `location_code`.
  - `product_scan` — ScanInput resolves through `POST /api/v1/wms/barcode/resolve`.
  - `qty_confirm` — numeric confirmation when allocation quantity > 1.

- **Generic product barcode rule:** EAN / UPC / SKU / external variant scans verify variant identity but do not forward an arbitrary resolver-returned `lasyncro_unit_id`.

- **Explicit LSU rule:** only when the actual scanned value begins with `LSU-` does Pick forward `lasyncro_unit_id`.

- **Pick submission contract:**

  ```text
  lasyncro_line_item_id
  lasyncro_variant_id
  reservation_allocation_id
  location_code
  quantity_confirmed
  scan_source
  lasyncro_unit_id?   ← explicit LSU scans only
  ```

- **Split-line behavior:** one order line may produce multiple physical tasks:

  ```text
  line qty 6

  allocation A
    A-4
    qty 3

  allocation B
    C-1
    qty 3
  ```

  The UI treats these as two independent tasks.

- **Track UI:** 3-point animated progress track. Active node pulses orange. Confirmed node solid green. Inactive node faded grey. Line fills left→right as steps complete.

- **Summary:** results reflect physical task execution. Backend remains authoritative for completion.

- **Completion contract — GH-1049:** for allocation-backed batches, `POST /api/v1/wms/batch/:id/pick-complete` uses quantity accounting per allocation: confirmed physical quantity + exception missing quantity (`quantity_required - quantity_found`) must equal the persisted allocation quantity. An unresolved Pick exception may account for Pick-stage completion without pretending the missing units were physically picked. See `docs/playbooks/pick_exception_workflow.md`.

- **Legacy compatibility:** batches with zero `pick_reservation_allocations` retain the historical line-based completion behavior.

- **Session key:** focused URL `/wms?batchId=<id>&warehouseFocus=pick`, reported by `onPickSessionEnter` before the line-item fetch and cleared (both params) by `onSessionExit`.

- **Execution workspace:** session header, current instruction, spatial route map and scan controls — see *Focused WMS sessions & Pick execution*.

- **Exception behavior — allocation-backed tasks — GH-1049:** allocation-backed Pick exceptions are live. The picker reports against `reservation_allocation_id`; the order remains in the batch and healthy work continues. `item_missing` creates no fake physical movement. `short_pick` records the physically found quantity plus a missing-quantity exception atomically. The server creates one linked Problem Center task in the same transaction. See `docs/playbooks/pick_exception_workflow.md`.

- **Backend API:** `GET /api/v1/wms/batch/:id/line-items` emits allocation-backed physical tasks when allocations exist; legacy batches continue through the historical line-item path. Allocation tasks are ordered by warehouse location coordinates for the optimized route.

### Pack/Ship *(complete — June 2, 2026)*

- **Brief:** batch summary (order count, line item count, total units), Start Packing CTA
- **Inspect:** order-by-order scan. Per order: scan each line item barcode via `ScanInput` → barcode resolved via `POST /api/v1/wms/barcode/resolve` → match confirmed → `order_complete` flag returned by `POST /api/v1/wms/pack/scan`. On `order_complete`: ship via `POST /api/v1/wms/batch/:id/ship`, advance to next order.
- **Blocking exceptions** (`item_missing`, `short_pick`): raise `PackDecisionRequest` → `awaiting_decision` phase → poll `GET /pack/decision-request/:id` every 4s → approved: advance with `partial_shipment` flag → rejected: record as `skipped`, requeue.
- **Non-blocking exceptions** (`product_defect`, `packaging_defect`, `wrong_item`): problem bin → advance immediately.
- **Summary:** per-order results (shipped / partial / skipped), counts strip, Confirm Pack Complete CTA → `POST /api/v1/wms/batch/:id/pack-complete`.
- **Session key:** `?packBatchId=` in URL, set by `onPackSessionEnter`, cleared by `onSessionExit`
- **Exception dialog:** non-dismissible (`onClose={() => undefined}`), split into blocking (warning style) / non-blocking (error style) sections.
- **Progress:** `LinearProgress` bar showing current order index / total orders at top of inspect phase.
- **Step banner:** `Alert icon={false}` on scan phase — "Scan the item barcode to verify it matches this order line."
- **Backend API:** `GET /api/v1/wms/batch/:id/orders` returns `product_title` (products join) + `variant_title` (oli.title). `POST /api/v1/wms/pack/scan` returns `{ scan_id, order_complete }`. `POST /api/v1/wms/batch/:id/ship` accepts `{ lasyncro_order_id, partial_shipment }`. `POST /api/v1/wms/batch/:id/pack-complete` closes batch.
- **Pack complete route:** `/batch/:batchId/pack-complete` (hyphen) — not `/pack/complete`.

---

## 10. Pre-Build Checklist for Each Workflow

Before writing any code for a new webapp workflow, run through this checklist:

- [ ] Read `docs/blueprints/WMS_process_blueprint.md` — confirm backend is live and stable
- [ ] Read `docs/blueprints/ReceiveJobProcess.md` — understand the receive pattern this is derived from
- [ ] Read `docs/playbooks/modules-ux-playbook.md` — CTA tokens, border-radius, fontWeight
- [ ] Read this document — apply all patterns without deviation
- [ ] Audit existing session page file with `grep -n "camera\|Camera\|BarcodeScan\|disabled\|brief\|summary"` — identify missing phases and wrong components
- [ ] Confirm `?sessionId=` param is kept in URL while session active
- [ ] Confirm `onSessionExit` cleans the URL param
- [ ] Confirm `sessionStorage` persists the inspect mode
- [ ] Confirm shortfall modal is wired for any `accepted < expected` scenario
- [ ] Confirm Problem Center is called on every exception report
- [ ] Confirm green flash on scan success
- [ ] Confirm scan input auto-focuses and re-focuses after error and after success
- [ ] Build check: `npm run build -w modules/wms` must be clean before and after

---

## 11. Open Backlog (Webapp WMS)

| ID | Workflow | Description | Priority |
| ---- | ---------- | ------------- | ---------- |
| WEB-STOW-03 | Stow | ✅ RESOLVED June 1, 2026 — Brief + Summary screens built, 15 bugs fixed, UI simulation complete. See §12. | P1 |
| WEB-PICK-01 | Pick | ✅ RESOLVED June 1, 2026 — Brief screen added: batch ID, line item count, total units, optimized route instruction, Start Picking CTA. | P1 |
| WEB-PICK-02 | Pick | ✅ RESOLVED June 1, 2026 — Two-scan pattern per item: location_scan (client-side match) → product_scan (barcode resolver) → optional qty_confirm (quantity > 1). Camera/BarcodeScanSurface removed. 3-point animated track UI with pulse animation. | P1 |
| WEB-PICK-03 | Pick | ✅ RESOLVED June 1, 2026 — Summary screen: per-line results, exception count, Confirm Pick Complete CTA. Problem Center wired on every exception. Session persistence via ?batchId= URL param. product_title + variant_title added to line-items API. Full backend + UI simulation verified. | P1 |
| WEB-PACK-01 | Pack | ✅ RESOLVED June 2, 2026 — Full Playbook-compliant Pack workflow audited and implemented. 17 issues resolved. Brief screen (batch summary), ScanInput pattern, session persistence (?packBatchId= URL param), LinearProgress, step banner, Summary screen (per-order shipped/partial/skipped results), Problem Center on every exception, wrong_item added to dialog, product_title + variant_title split on backend. Backend smoke test passed: single-item + multi-item orders, ship confirmation, pack-complete. See §14. | P1 |
| WEB-RECEIVE-03 | Receive | Scan path (Path B) on webapp — Phase 2: per-unit barcodes | P2 |
| WEBHOOK-01 | Backend | ✅ RESOLVED June 2, 2026 — products/create + products/update webhooks registered. Dual-secret HMAC verification fixed. REST→GQL normalizer built. End-to-end verified. | P1 |
| UX-RESYNC-01 | Top Nav | ✅ RESOLVED June 2, 2026 — Live pill wired to Catalog Sync popover. Shows status, counts, recently synced products, ghost-orange resync trigger. GitHub #999 + #1000 filed for future expansion. | P2 |
| GH-998 | Backend | Per-unit barcode tracking (inventory_units table) | P3 |
| RECOUNT-LEVEL-GRANULARITY-35 | Counting | Level-aware bin/storage-location model — Floor Planning models `rack_levels`, but operational bin selection (recount, pick, stow) currently selects the whole bin/location, not a level within it. Discovered during WMS-CTA-CONSISTENCY-34 live review. Requires WORKSHOP before implementation. | Pending WORKSHOP |
| WMS-PICK-MAP-ISOMETRIC-36 | Pick | Replace/reevaluate the current flat pick map against the canonical spatial/isometric warehouse canvas (`IsometricCanvas`). Should be considered after RECOUNT-LEVEL-GRANULARITY-35 is resolved. Discovered during WMS-CTA-CONSISTENCY-34 live review. Requires WORKSHOP before implementation. | Pending WORKSHOP |

---

## 12. Stow Workflow — UI Simulation Findings (June 1, 2026)

> **Historical record:** This section documents the June 1 Stow workflow.
> STOW-SPLIT-01 superseded its quantity-confirm, shortfall, Summary, NodeTrack,
> and linear-progress requirements on August 12, 2026. The current contract is
> defined in §9 and
> `docs/playbooks/stow_split_01_location_first_per_unit_2026_08_12.md`.

Derived from full webapp UI simulation and audit. All findings apply to future workflows unless noted.

### Bugs Found & Resolved

| ID | Description | Fix Applied |
| ---- | ------------- | ------------- |
| STOW-AUD-01 | No Summary screen — operator committed directly from qty_confirm with no review step | Added `summary` phase between `qty_confirm` and `complete` |
| STOW-AUD-02 | Scan errors silently swallowed — `void handler()` discarded rejected promises, `submitError` never set | Replaced with `.catch()` inline on both `ScanInput` call sites |
| STOW-AUD-03 | Shortfall modal dismissible via backdrop click — operator could bypass mandatory exception flow | `onClose={() => undefined}` — backdrop and Escape both neutralised |
| STOW-AUD-04 | `exQtyInput` pre-filled with shortfall qty — violates Playbook §3 (always blank) | `setExQtyInput('')` on shortfall dialog open |
| STOW-AUD-05 | Miscount escape hatch never disappeared — visible even after first exception committed | Wrapped in `{(shortfallDialog?.reported.length ?? 0) === 0 && (...)}` |
| STOW-AUD-06 | No inline Scan button on `ScanInput` — manual typists had no visible submit target | Added conditional `Button` appearing only when input has value |
| STOW-AUD-07 | No re-focus after error — Alert render stole focus from scan input | Added `useEffect` on `error` prop: `setTimeout(() => inputRef.current?.focus(), 50)` |
| STOW-AUD-08 | No `LinearProgress` bar on Inspect phases | Added `LinearProgress` after header `Box` on all three inspect phases |
| STOW-AUD-09 | No session persistence — refresh lost active session | Option B: frontend reads `?stowTaskId=` from URL, passes as `pendingStowTaskId` prop to `WmsModuleFT2`, auto-enters session on mount |
| STOW-AUD-10 | Brief screen had no title or orientation heading | Added "Stow Session" heading + subtitle before stats strip |
| STOW-AUD-11 | `opacity: 0.15` on container Box affected child Typography opacity | Replaced with `bgcolor: alpha(theme.palette.success.main, 0.15)` using MUI `alpha` utility |
| STOW-AUD-12 | `summary` phase name collided with upcoming Summary screen naming | Renamed to `brief` — `summary` reserved for the review-before-commit screen |
| UI-BUG-01/02 | Chip labels swapped — `location_scan` showed "Scan product", `product_scan` showed "Confirm quantity" | Corrected to "Scan location" (warning) and "Scan product" (info) respectively |
| UI-BUG-03 | No explicit operator instruction on scan order | Added `Alert` Step 1 of 2 / Step 2 of 2 banners under progress bar on each inspect phase |
| UI-BUG-04/05 | `fontWeight={700}` violations throughout, "Back To Operations" capitalisation | All `fontWeight` normalised to `600` per Playbook. CTA label lowercased. |
| BONUS | `qty_confirm` back button pointed to `brief` instead of `product_scan`, Chip label wrong | Fixed navigation and label |

---

### Stow-Specific Pitfalls — Do Not Repeat

**Session persistence — always Option B (URL param via frontend props)**
Never use `sessionStorage` alone for WMS session recovery. The established pattern is:

- Frontend reads `?{workflow}Id=` from URL via `useSearchParams`
- Passes as `pending{Workflow}` prop to `WmsModuleFT2`
- Module auto-enters session on mount via `useEffect`
- `onSessionExit` clears param via `setSearchParams({}, { replace: true })`
- `onSessionEnter` sets param via `setSearchParams({ {workflow}Id: id }, { replace: true })`

**Never use `void handler()` on async scan callbacks**
`void` discards the promise. Always use `.catch()` to surface errors to `submitError`:

```tsx
onSubmit={(v) => {
  void handleScan(v).catch((err: unknown) => {
    const msg = (err as any)?.response?.data?.error ?? (err instanceof Error ? err.message : 'Scan failed.');
    setSubmitError(msg);
  });
}}
```

**Never use `color="warning"` on MUI Buttons**
Renders MUI amber/yellow. Always use `sx={{ bgcolor: 'var(--accent)', '&:hover': { bgcolor: 'var(--accent)', opacity: 0.88 } }}`.

**Never use `opacity` on a container to tint child content**
Use `alpha(theme.palette.success.main, 0.15)` as `bgcolor` directly. Container opacity bleeds through to all children.

**Never pre-fill exception qty fields**
Playbook §3 is absolute: qty field in shortfall/exception modal always starts blank. Pre-filling removes operator accountability.

**Never use `BarcodeScanSurface` on a desktop page**
It opens the device camera. Desktop scan input is always the `ScanInput` TextField pattern from Playbook §2. Phone pages use the shared phone scanner (SCAN-UX-01).

**Chip labels must match phase exactly**
Always verify chip label, chip color, and `ScanInput` hint are consistent with the active phase:

- `location_scan` → chip "Scan location" `color="warning"`, hint "Scan bin barcode or type location code"
- `product_scan` → chip "Scan product" `color="info"`, hint "Scan product barcode or type barcode value"
- `qty_confirm` → chip "Confirm quantity" `color="success"`

**Step orientation banners are mandatory on scan phases**
Every scan phase must show an `Alert icon={false}` banner stating which step the operator is on and what to scan. Operators in a warehouse context cannot be expected to infer scan order from phase chips alone.

**`fontWeight` max is `600` — enforce on every Typography**
`fontWeight={700}` is a Playbook violation. Run this before every PR:

```zsh
grep -n "fontWeight={700}\|fontWeight: 700" modules/wms/src/ui/pages/StowSessionPage.tsx
```

---

### Historical Stow Contract — superseded August 12, 2026

The June 1 workflow was:

Brief → location_scan → product_scan → qty_confirm → summary → complete

STOW-SPLIT-01 replaced that active webapp contract with:

Brief → location_scan → item_scan loop → complete

The old quantity-confirm, Stow shortfall, Summary, NodeTrack and linear-progress
requirements above are retained only as historical audit context.

The authoritative current contract is §9 and
docs/playbooks/stow_split_01_location_first_per_unit_2026_08_12.md.

---

## 13. Pick Workflow — UI Simulation Findings (June 1, 2026)

Derived from full webapp UI simulation and audit. All findings apply to future workflows unless noted.

### Bugs Found & Resolved

| ID | Description | Fix Applied |
| ---- | ------------- | ------------- |
| PICK-AUD-01/02 | `BarcodeScanSurface` + `Camera` import in use — opened PC webcam on product scan | Removed entirely. All scan input is `ScanInput` (TextField + Enter-to-submit) per Playbook §2 |
| PICK-AUD-03 | No Brief screen | Added `brief` phase: batch ID, line item count, total units, route instruction, Start Picking CTA |
| PICK-AUD-04 | Single-item-per-screen with no location scan | Added `location_scan` phase with client-side barcode match. `product_scan` phase follows. Optional `qty_confirm` phase for quantity > 1 |
| PICK-AUD-05 | No Summary screen | Added `summary` phase: per-line results (picked vs exception), exception count warning, Confirm Pick Complete CTA |
| PICK-AUD-06 | No session persistence | `?batchId=` URL param via `pendingPickBatchId` prop + `onPickSessionEnter` callback — mirrors Stow pattern |
| PICK-AUD-07 | `void handler()` on all async callbacks | Replaced with `.catch()` throughout |
| PICK-AUD-08 | MUI `color=` props (`success`, `warning`, `error`) on Buttons | Replaced with `sx={{ bgcolor: 'var(--accent)' }}` pattern throughout |
| PICK-AUD-09 | `fontWeight={700}` violations in 9 places | All normalised to `600` |
| PICK-AUD-10 | Exception types incomplete — missing `wrong_item`, `wrong_variant`, `barcode_mismatch`, `other` | Full Playbook §3 taxonomy implemented |
| PICK-AUD-11 | Problem Center never called on exception | `onCreateProblemTask` prop added. Called in sequence after `onReportException` on every exception |
| PICK-AUD-12/13 | No URL param session persistence in `WmsModuleFT2` or `WmsPage` | `pendingPickBatchId` prop + `onPickSessionEnter` wired in both files |
| BACKEND-01 | `GET /batch/:id/line-items` returned `title` (variant title only, no product name) | Added `products` join, now returns `product_title` + `variant_title` separately |
| UI-BUG-01 | Node 3 (qty confirm) absolutely positioned outside relative container — rendered in top nav | Removed premature closing `</Box>` before Node 3 block. Container now correctly wraps all three nodes |

### Pick-Specific Pitfalls — Do Not Repeat

**`external_product_identity_map` rows required for barcode resolution**
Variants seeded directly into `variants` (not via Shopify sync) have no identity map rows.
The barcode resolver returns null — scans silently fail. Always seed `external_product_identity_map`
before UI simulation. See `docs/psql/README.md` § Dev Barcode Seeding for the exact pattern.

**`external_variant_id` must be unique per `(shop_id, platform, external_product_id, external_variant_id)`**
Two variants from the same product (e.g. LINEN-GRY-M and LINEN-GRY-L) must use distinct
`external_variant_id` values (e.g. `dev-variant-linen-grym` vs `dev-variant-linen-gryl`).
`ON CONFLICT DO NOTHING` silently swallows duplicates — always verify with a SELECT after insert.

**Variant UUIDs change on every DB reset**
Never hardcode variant UUIDs in seed commands. Always re-query `variants` for current UUIDs first.

**`product_title` vs `variant_title` are distinct fields**
`order_line_items.title` stores the variant title (e.g. "Blue / XL"), not the product name.
Product name requires a join to `products`. The `LineItem` interface reflects this:
`product_title: string` (from products join) and `variant_title: string | null` (from oli.title).

**Absolute positioning within relative container — closing tag discipline**
The 3-point track card uses `position: relative` on the outer container. All three node `Box`
elements must be inside this container. A premature `</Box>` before Node 3 causes it to escape
to the nearest positioned ancestor in the DOM (the top nav). Always verify container nesting
with `sed -n` before and after inserting absolutely positioned children.

**qty_confirm phase only appears when `quantity > 1`**
For single-unit line items the flow is: location_scan → product_scan → advance.
For multi-unit line items: location_scan → product_scan → qty_confirm → advance.
The track renders 2 nodes (qty=1) or 3 nodes (qty>1) dynamically via `needsQtyConfirm`.

### Updated Pick Contract

`brief → location_scan → product_scan → [qty_confirm] → summary → done`

| Phase | Track node | Active color | Step banner |
| ------- | ----------- | -------------- | ------------- |
| `brief` | — | — | — |
| `location_scan` | Node 1 at 25%/33% pulsing | orange (`var(--accent)`) | "Step 1 of 2/3 — Walk to the location and scan the bin barcode." |
| `product_scan` | Node 2 at 50%/66% pulsing | orange (`var(--accent)`) | "Step 2 of 2/3 — Find the item and scan the product barcode." |
| `qty_confirm` | Node 3 at 75% pulsing | orange (`var(--accent)`) | "Step 3 of 3 — Count the units and confirm the quantity." |
| `summary` | — | — | — |
| `done` | — | — | — |

**Track line fill:** 0% → 50%/66% (after location) → 75%/100% (after product, qty=1 completes) → 100% (after qty confirm)

**Node positions with qty=1 (2-node):** Location at 33%, Product at 66%
**Node positions with qty>1 (3-node):** Location at 25%, Product at 50%, Qty at 75%

**Session key:** `?batchId=` in URL, set by `onPickSessionEnter`, cleared by `onSessionExit`

**Exception dialog:** non-dismissible (`onClose={() => undefined}`), full taxonomy, notes required for `barcode_mismatch` + `other`, qty field for `short_pick`

**Summary screen shows:** per-line product title + variant + location + status (picked/exception) · exception type label · picked count · exception count · Confirm Pick Complete CTA

---

## 14. Pack Workflow — Audit Findings (June 2, 2026)

Derived from full audit and backend smoke test. All findings apply to future workflows unless noted.

### Bugs Found & Resolved

| ID | Description | Fix Applied |
| ---- | ------------- | ------------- |
| PACK-AUD-01 | `BarcodeScanSurface` imported and used — opened PC webcam | Removed. All scan input is `ScanInput` (TextField + Enter-to-submit) per Playbook §2 |
| PACK-AUD-02 | No Brief screen | Added `brief` phase: order count, line item count, total units, Start Packing CTA |
| PACK-AUD-03 | No Summary screen | Added `summary` phase: per-order shipped/partial/skipped results, counts strip, Confirm Pack Complete CTA |
| PACK-AUD-04 | No session persistence | `?packBatchId=` URL param via `pendingPackBatchId` prop + `onPackSessionEnter` — mirrors Pick/Stow pattern |
| PACK-AUD-05 | No `scanInputRef`, no auto-focus, no re-focus after error | `scanInputRef` added. Two `useEffect`s: focus on `scanState === 'scanning'` phase enter and on `submitError` change |
| PACK-AUD-06 | `void handler()` on all async callbacks | Replaced with `.catch()` throughout — errors surface to `submitError` |
| PACK-AUD-07 | `fontWeight={700}` in 6 places | All normalised to `600` per Playbook |
| PACK-AUD-08 | MUI `color=` props on Buttons | Replaced with `sx={{ borderColor, color }}` using MUI theme tokens |
| PACK-AUD-09 | `borderRadius: 2/3` throughout | All replaced with `'6px'` per Playbook |
| PACK-AUD-10 | `aspectRatio: '4/3'` on state feedback Papers — mobile camera dimension | Replaced with `py: 4` content-sized layout |
| PACK-AUD-11 | No LinearProgress batch progress bar | Added above order header — shows current order index / total orders |
| PACK-AUD-12 | No step orientation banner | Added `Alert icon={false}` on scan phase |
| PACK-AUD-13 | Problem Center never called on exception | `onCreateProblemTask` prop added, called in sequence after `onReportException` on every exception |
| PACK-AUD-14 | `wrong_item` missing from exception dialog | Added to non-blocking section. Type signature extended. |
| PACK-AUD-15 | `PackLineItem.title` single field — no product name separation | Backend: added `products` join to `/batch/:id/orders` line items query. Interface: split into `product_title` + `variant_title`. Render updated. |
| PACK-AUD-16 | Dead `handlePackComplete` function — never called | Removed |
| PACK-AUD-17 | Exception dialog dismissible via backdrop/Escape | `onClose={() => undefined}` + `maxWidth="xs"` — matches Pick pattern |

### Pack-Specific Pitfalls — Do Not Repeat

**Pack complete route is `/batch/:batchId/pack-complete` (hyphen)**
Not `/pack/complete`. The route uses a hyphen, not a slash. Confirmed in `wms.routes.ts` line 160. Frontend (`WmsPage.tsx`) is correct. Any future smoke test or curl must use the hyphen form.

**`pick_scan_log` is append-only**
Trigger `prevent_pick_scan_log_mutation()` blocks DELETE and UPDATE at DB level. Never attempt to clean up pick scan log rows in dev teardown. Use `pack_scan_log`, `pick_batch_orders`, `pick_batches`, `order_*` tables for test cleanup only.

**`external_order_id` must be numeric**
`external_order_identity_map` has a CHECK constraint: `external_order_id ~ '^[0-9]+$'`. All test order IDs must be numeric strings (e.g. `'9000000001'`), not human-readable slugs.

**Pack has two exception classes — never collapse them**
Blocking (`item_missing`, `short_pick`) → `PackDecisionRequest` → owner approval loop.
Non-blocking (`product_defect`, `packaging_defect`, `wrong_item`) → problem bin → advance immediately.
The dialog must always show both sections separately with clear labels.

**`packResults` state drives the Summary screen**
Results are accumulated per order as `{ orderId, externalOrderId, status: 'shipped' | 'partial' | 'skipped' }`. `handleShipAndAdvance` records `shipped/partial`. Rejected decision records `skipped`. Last order transitions to `phase === 'summary'` instead of calling `onPackComplete` directly — `onPackComplete` is called only from the Summary CTA.

**Session persistence uses `packBatchId` — not `batchId`**
Pick uses `?batchId=`. Pack uses `?packBatchId=`. Both can be active simultaneously in theory (different operators). Keep them distinct.

### Updated Pack Contract (§9 replacement — see above)

`brief → active (order loop) → summary → done`

| Phase | Content |
| ------- | --------- |
| `brief` | Order count · Line item count · Total units · Start Packing CTA |
| `active` | LinearProgress (order N of M) · Order header · Current item · Step banner · ScanInput · State feedback (processing/wrong_item/accepted) · Report Issue button · awaiting_decision screen when blocking exception pending |
| `summary` | Shipped/partial/skipped counts strip · Per-order result rows with icons · Confirm Pack Complete CTA |

**Exception dialog:** non-dismissible, blocking section (warning) above divider, non-blocking section (error/default) below divider
**Session key:** `?packBatchId=` in URL, set by `onPackSessionEnter`, cleared by `onSessionExit`

### WEB-PACK-02 — Item-centric Free-scan Pack Surface ✅ RESOLVED June 5, 2026

**What shipped:**

- `POST /wms/pack/free-scan` — universal pack scanner. Routes by prefix:
  - `LSU-` → resolves unit → auto-claims batch (pick_complete → packing) on first scan → confirms pack scan → returns full order context (variant image, sibling line items with scan status, shipping address)
  - `LSO-` → verifies all siblings confirmed → ships order → auto-completes batch if last order
- Auto-print: invoice (A4) + carrier label fire on session open. Print failure non-blocking (warning banner, packer proceeds).
- `lasyncro_unit_id` added to `pick_scan_log` + `pack_scan_log` migrations (nullable, populated on LSU- scans).
- `packScan.service.ts` fixed: now updates authoritative `inventory_units` table (WM-46) instead of stale `inventory_unit_status`.
- Operations page: always-on pack mode panel with NodeTrack pulse animation, sad path inline errors (auto-dismiss 3.5s).
- `PackSessionPage` fully rewritten — item-centric, sibling thumbnails, LSO- confirm, Problem Center escape hatch, back-nav guard, LSO- mismatch rejection.
- Batch auto-complete fires silently on last LSO- scan (no screen, no redirect).

**Sad path rejection codes:**

- `unit_not_found` — LSU- not in inventory_units
- `not_picked` — unit status ≠ picked
- `already_packed` — unit already packed/shipped
- `no_pick_record` — no confirmed pick_scan_log entry for this unit
- `batch_not_ready` — batch status not pick_complete or packing
- `siblings_incomplete` — LSO- scanned before all line items confirmed
- `invoice_not_found` — LSO- not matched to any order

**Screens removed vs WEB-PACK-01:**
Brief, Summary, Order Complete, Manual Ship CTA.

---

## 15. Carrier Integration — WM-38 (June 3, 2026)

### Architecture

Adapter pattern — `ICarrierProvider` interface at `services/wms/carriers/ICarrierProvider.ts`. Adding a new carrier = new file implementing the interface + one line in `carrierLabel.service.ts` `PROVIDERS` map. Nothing else changes.

### Sendcloud (implementation v1)

- Merchant's own Sendcloud account — LaSyncro incurs zero label cost
- Credentials encrypted at rest (AES-256-GCM) in `shop_carrier_settings`
- Decrypt context: `wms.carrier.sendcloud`
- API call: `POST https://panel.sendcloud.sc/api/v2/parcels` with `request_label: true` + `apply_shipping_rules: true`
- Response: `tracking_number`, `tracking_url`, `label.label_printer` (PDF URL)

### Data model

| Table | Purpose |
| --- | --- |
| `shop_carrier_settings` | Per-shop, per-carrier encrypted credentials. PK: (shop_id, carrier_code). RLS enforced. |
| `order_shipment_tracking` | One row per physical shipment. Supports partial shipments. Consumed by Outbound module + Shopify writeback. |

### Label generation flow

```
POST /orders/:orderId/generate-label
  → idempotency check (return existing if already generated)
  → resolve shipping address from orders table
  → carrierLabel.service → decrypt credentials → ICarrierProvider.generateLabel()
  → persist to order_shipment_tracking
  → return { trackingNumber, trackingUrl, labelUrl }
```

### Shopify tracking writeback

`shipConfirmation.service.ts` step 5.5 reads `order_shipment_tracking` for the order and passes `trackingInfo` into `writeShopifyFulfillment`. Customers receive Shopify shipping notification with live carrier tracking link.

### Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `PUT` | `/api/v1/wms/carrier-settings` | `wms:batch:release` | Upsert carrier credentials |
| `GET` | `/api/v1/wms/carrier-settings` | `wms:read` | List configured carriers (no raw keys) |
| `DELETE` | `/api/v1/wms/carrier-settings/:carrierCode` | `wms:batch:release` | Remove carrier |
| `POST` | `/api/v1/wms/orders/:orderId/generate-label` | `wms:pack:scan` | Generate + persist shipping label |

### Settings toggle

`shop_wms_settings.include_return_label` (boolean, default false) — controls return slip compositing onto WM-34 invoice PDF bottom half. Configurable via `PATCH /api/v1/wms/settings`.

### Testing without charge

Use Sendcloud's sandbox credentials + shipping method `"Unstamped letter"` (id: 8) — generates labels with no billing against merchant account.

---

## 16. Pack Label Generation — WM-38 Native Integration (June 3, 2026)

`handlePrintLabel` in `WmsPage.tsx` upgraded from Shopify packing slip to native carrier label generation.

### Flow

POST /api/v1/wms/orders/:orderId/generate-label
→ idempotent — returns existing label if already generated
→ labelUrl present → open carrier PDF in new tab ✅
→ no labelUrl / error → fallback to Shopify packing slip
→ 409 on packing slip → log and continue (fulfillment still processing)

### Operator experience

- Carrier configured: label PDF opens in new tab automatically at pack time
- No carrier configured: Shopify packing slip opens (pre-WM-38 behaviour preserved)
- Operator is never blocked — fallback always exists

---

## 17. Opening Inventory Reconciliation & Shopify Cutover — 4b-2 (September 23, 2026)

> **Status — GH-1179 Slices B–E / E06 (October 4, 2026).** The active
> backend cutover route uses immutable location-aware Slice-D generations and
> Slice-E orchestration, execution, recovery and final convergence verification.
> The modern POST response contract is ratified below. Descriptions of the
> retired 4b-2 aggregate / additive-delta authority are explicitly legacy.

Opening inventory is a one-time transition from Shopify's existing stock
evidence into LaSyncro's canonical physical inventory truth, followed by
bringing Shopify into line with that truth.

The workflow is:

```text
location-scoped Shopify opening snapshot (on_hand)
→ physical warehouse count
→ bin review / reconciliation
→ canonical LaSyncro physical truth
→ merchant final review
→ immutable cutover generation (Slice D)
→ Shopify execution + convergence proof (Slice E)
→ opening cutover complete
```

### Authority contract

Shopify opening quantity is **evidence only**. It must never directly create
or overwrite LaSyncro physical inventory.

Physical truth is established only by the opening recount workflow:

```text
NOT STARTED
→ COUNTING
→ NEEDS BIN REVIEW
→ PHYSICAL COUNT COMPLETE
→ FINAL REVIEW
→ SHOPIFY CUTOVER
→ COMPLETE
```

The implementation may expose operational states such as
`not_started`, `counting`, `needs_bin_review`, `review_required`,
`ready_for_cutover`, and `complete`, but the authority rule does not change:

- counting records evidence;
- counting alone does not mutate stock;
- settled opening recounts create canonical
  `opening_inventory_reconcile` inventory movements;
- those movements establish LaSyncro physical truth;
- Shopify never becomes the authority for the reconciled physical count.

### Opening snapshot — location-scoped `on_hand` evidence

The canonical opening snapshot is:

- scoped to the single participating Shopify Location;
- collected from that Location's Shopify inventory levels;
- read with quantity semantic `on_hand`;
- tied to the mapped participating warehouse;
- persisted with its provider evidence (pagination / page count and Shopify
  API version).

The aggregate `ProductVariant.inventoryQuantity` is ambiguous across locations
and is **not** cutover authority.

### Participating warehouse and Shopify Location

- The current Opening Inventory scope has exactly **one participating
  warehouse**: the opening cohort and the complete opening snapshot must refer
  to the same warehouse.
- That warehouse must have a canonical Shopify Location mapping
  (`warehouses.external_location_id`).
- The snapshot, warehouse and Location GID are part of the frozen generation
  scope.
- Mapping or scope drift fails closed.
- LaSyncro never distributes an aggregate discrepancy across several Shopify
  locations.

This applies to every generation, including one where no write is needed (see
[No-op generation](#no-op-generation)).

### Physical target

The Shopify target for each item is the **current, guarded LaSyncro physical
truth** for the participating warehouse.

- The target is never derived from Shopify `available` inventory.
- Physical readiness guards must pass before a generation can freeze; a
  readiness failure blocks before any provider read.

### Shopify mutation intent — absolute `on_hand` compare-and-set

Shopify mutation intent is frozen as:

```text
mutation:           inventorySetQuantities
name:               on_hand
reason:             correction
quantity:           absolute LaSyncro physical target
changeFromQuantity: freshly observed Shopify on_hand at the participating Location
```

This is optimistic concurrency (compare-and-set). Example:

```text
fresh Shopify on_hand observed = 100
LaSyncro physical truth        = 93
frozen request                 = "set on_hand to 93 only if Shopify still says 100"
```

It does **not** mean "subtract 7 regardless of what Shopify now contains".

A stale compare-and-set must fail rather than silently apply an old delta.
How a stale CAS is recovered is a Slice E contract and is not specified here.

The served Shopify Admin API version is recorded from provider response
headers. A missing or unsupported served version, or one that changes between
pagination pages, fails closed with no generation.

### Immutable generation authority

The request authority for the new path is:

- `opening_inventory_cutover_generations` — one immutable header;
- `opening_inventory_cutover_generation_entries` — exact immutable entries;
- `opening_inventory_cutover_generation_batches` — exact immutable batches.

All three tables ENABLE and FORCE tenant RLS. A generation is inserted
`assembling`, may only transition to `frozen` within the same transaction, and
is immutable afterwards (no update, delete or late append).

A frozen generation binds at least:

- opening snapshot;
- shop;
- warehouse;
- Shopify Location GID;
- Shopify shop domain (provenance);
- stable Shopify Shop GID;
- requested and served Shopify Admin API versions;
- the `on_hand` / `changeFromQuantity` CAS contract;
- identity fingerprint;
- physical target fingerprint;
- provider-read fingerprint;
- semantic generation fingerprint;
- its exact entries and exact batches.

Fingerprints are computed over canonical (key-sorted) JSON and exclude
transient timestamps.

Legacy `opening_inventory_cutovers` / `opening_inventory_cutover_batches`
remain as **lifecycle precedent only**. They are not the economic / request
authority for the new path.

### Stable Shopify merchant identity

- Canonical merchant identity is `shopify_app_installations.shop_gid`.
- Accepted shape: `gid://shopify/Shop/<digits>` — exact canonical value only,
  never normalized into validity.
- The shop domain remains provenance, not stable identity authority.
- A missing or invalid Shop GID on the active installation fails closed
  **before** provider collection.
- Shop GID drift between T1 and T2 fails closed, even when the domain is
  unchanged.
- The frozen generation persists the Shop GID (`shopify_shop_gid`, `NOT NULL`,
  canonical-shape CHECK), and the semantic generation fingerprint includes it.
- Migration 0202 refuses to add the column when generation evidence already
  exists (identity is never inferred or backfilled), and its rollback refuses
  to drop the column while generation evidence exists.

### Transaction / provider boundary

- **T1** reserves and validates local authority: approver, readiness, scope,
  Location mapping, installation identity (domain + Shop GID), requested API
  version and Shopify item identities.
- **Shopify provider collection** runs outside any long database transaction.
- **T2** re-validates approver, readiness, scope, mapping, installation
  identity, API version and item identities, recomputes the physical target,
  and freezes the generation. Any drift fails closed with no generation.
- T2 runs at `REPEATABLE READ`: all local reconciliation state used to freeze
  comes from one consistent PostgreSQL snapshot. Changes committed after T2's
  snapshot begins do not leak into later target reads inside that same T2.

### Batch contract

- Maximum 250 quantity changes per batch, ordered by canonical item identity
  (never by provider page order).
- Each batch persists:
  - the exact GraphQL document;
  - canonical variables;
  - a native Shopify idempotency key;
  - a reference document URI;
  - a request SHA-256;
  - the requested / served API contract.
- Retry must later consume these persisted request facts; it must never
  rebuild economic intent from current inventory state.

Execution of these batches is Slice E.

### No-op generation

When every target already equals the freshly observed Shopify `on_hand`:

- `write_count = 0`;
- the frozen generation may contain zero execution batches;
- no Shopify mutation is required.

The generation still depends on a valid scoped Shopify installation,
Location, item identity and provider evidence. Those are what prove the state
is actually a no-op.

Slice D does **not** mark Opening Inventory complete.

### Merchant approval

Only an active owner/admin may approve opening cutover.

For both `ready_for_cutover` and `review_required` (as implemented in the card):

- the card shows the current Shopify quantity, physical quantity and proposed adjustment per variant;
- the merchant must tick **“Update Shopify to match my physical count”**, and the consent is bound to the reviewed comparison token (a changed comparison clears it);
- the approval authorizes Shopify correction only;
- approval never mutates LaSyncro physical inventory.

When current Shopify quantities cannot be read, approval is blocked. The progress response carries `comparison.reason`, the classified cutover error code only (never raw provider text), and the card states the cause and next action:

| `reason` | Shown guidance |
|---|---|
| `OPENING_CUTOVER_FORBIDDEN` | Only an owner or admin can view current Shopify quantities. |
| `OPENING_CUTOVER_LOCATION` | Check the Shopify location in **Settings → Warehouse**, then refresh. |
| `OPENING_CUTOVER_IDENTITY` / `OPENING_CUTOVER_PREFLIGHT` | Check that inventory tracking is on for the counted products at this location, then refresh. |
| `OPENING_CUTOVER_SHOPIFY` | Check the Shopify connection in **Settings → Connections**, then refresh. |
| other | Refresh; if it persists, check **Settings → Connections**. |

Completing an opening bin settles its count, so **Complete bin** (and **Confirm bin is empty**) open `DecisionConfirmationModal` first. The confirmation states that the counted quantities become the bin's opening stock, cannot be changed afterwards, and do not update Shopify until an owner or admin approves the sync.

The frontend must never synthesize consent.

### Slice E boundary

Slice D is complete through the immutable generation.

Slice E owns:

- execution lease / ownership;
- dispatch of the exact persisted request;
- retry;
- ambiguous transport-result handling;
- stale CAS handling;
- provider reread;
- revalidation of current local readiness and target;
- convergence proof;
- writing the final completion marker.

The active POST economic path is:

```text
create/replay immutable location-aware Slice-D generation
→ Slice-E orchestration
→ inventorySetQuantities
→ name: on_hand
→ absolute quantity with changeFromQuantity CAS
→ E04 final convergence verification
→ E04 completion-marker write
```

On the same-request happy path, E02 confirms execution, the same owner renews
its lease, and E04 verifies convergence. There is no artificial five-minute
lease wait.

An ambiguous mutation returns pending/executing without immediate readback
or resend. A later retry after lease expiry uses E03 recovery.

When newly discovered drift requires regeneration, the current request ends
with `requires_regeneration` (public cutover status `failed`). Only a later
**new merchant approval request** may create generation N+1 through E05; the
request that discovers drift never automatically creates N+1.

### Legacy 4b-2 execution path

The original 4b-2 path is legacy and is superseded as cutover authority by
the generation model above. It:

- treated Shopify opening expectation as aggregate rather than
  location-scoped;
- froze an additive opening delta (`name: available`, `delta`,
  `changeFromQuantity: null`) instead of an absolute `on_hand` CAS;
- persisted `opening_inventory_cutovers` / `opening_inventory_cutover_batches`
  with `lasyncro:opening-cutover:<cutover_id>:<batch_sequence>` idempotency
  keys, `in_flight` reclaim and a resumable persisted `executing` state.

The active POST route no longer uses the legacy `executeOpeningInventoryCutover`
/ `inventoryAdjustQuantities` path (`available`, additive `delta`,
`changeFromQuantity: null`). Historical legacy services and data remain for
old evidence and fallback reads; they are superseded as active economic
authority. None of the legacy delta semantics are part of the modern contract.

### Public error contract

Raw provider/runtime diagnostics may remain persisted internally in
`last_error`, but merchant-facing APIs must never expose arbitrary raw provider
text.

The public read model exposes only:

```text
error_code
error_message
```

Controller error responses and historical legacy read failures use stable
`OPENING_CUTOVER_*` classifications. Unknown/unprefixed controller failures
are returned as a generic `OPENING_CUTOVER_INTERNAL` message.
The Slice-E projection exposes persisted durable failure reasons in
`error_code` and `error_message`; converged success returns both as `null`.

### HTTP boundary

Merchant operability lives in the WMS reconciliation surface.

```text
GET  /api/v1/wms/opening-inventory/progress
POST /api/v1/wms/opening-inventory/cutover
```

GET authorization:

```text
authenticateToken
→ requireFt2
→ requireCapability('inventory.core')
→ requireAction('wms:recount:read')
```

POST authorization:

```text
authenticateToken
→ requireFt2
→ requireCapability('inventory.core')
→ requireAction('wms:recount:commit')
```

The POST input remains `{ accept_physical_truth?: boolean }`. Explicit
`true` is required when mismatch acceptance is required:

```json
{
  "accept_physical_truth": true
}
```

The ratified successful POST response contains exactly:

```text
{
  status,
  physical_truth_accepted,
  error_code,
  error_message,
  completed_at
}
```

This intentionally replaces the historical legacy cutover snapshot response
fields: `cutover_id`, `shop_id`, `correction_variant_count`, `batch_count`,
`approved_by_actor_id`, `approved_by_role`, `approved_at`,
`physical_truth_accepted_at` and `last_error`. Those fields represented the
retired legacy delta authority and cannot all be truthfully reconstructed from
Slice-E. Generation/execution IDs are not aliased as legacy cutover IDs, and
modern CAS counts are not returned under legacy correction/batch semantics.

`physical_truth_accepted` comes from persisted generation acceptance.
`completed_at` comes from the converged execution's `terminal_at`, and is
`null` before convergence. HTTP success may carry a durable pending or failed
outcome; `status` retains the vocabulary `prepared`, `executing`, `failed`,
`complete`.

Error responses preserve `{ code, error }` under the existing controller
status mapping.

GET retains the same status vocabulary and reads modern generation/execution
authority. If no Slice-E generation exists, GET retains the historical legacy
fallback read model.

Shop/user identity always comes from authenticated `req.user`.
Client-supplied shop, user, role, delta, location, variant or Shopify payload
data is never authoritative.

### Frontend ownership boundary

`WmsOperationsPage` owns:

- HTTP requests;
- authenticated user/role context;
- refreshing opening progress after count/cutover actions.

`WmsModuleFT2` and `OpeningInventoryCutoverCard` remain presentational and
receive state/callbacks via props.

No HTTP hooks or `axiosInstance` calls belong inside `modules/wms` UI
components.

### Completion marker

`shop_wms_settings.opening_inventory_shopify_synced_at` is the durable
onboarding completion marker.

- It remains `NULL` while cutover is incomplete or failed.
- Slice D never writes it.
- E04 is the active completion-marker writer for the modern route, only after
  final convergence verification proves that Shopify converged to current
  guarded LaSyncro truth. Legacy execution is not the modern marker authority.

### Regression contract

The original 4b-2 certification continues to cover the physical side:
opening recount bootstrap and frozen-bin progress, canonical recount-origin
inventory units and provenance, projection / historical-repair / fulfillment
physical semantics, owner/admin authorization with explicit mismatch
acceptance, and public error sanitization.

The new-path certification through Slice D covers:

- location-scoped `on_hand` opening evidence;
- physical target and readiness guards (readiness failure blocks before
  provider I/O);
- immutable generation schema, RLS and immutability;
- 250-change batching with canonical ordering;
- persisted exact request facts per batch;
- canonical semantic and exact-request fingerprints;
- served API version fail-closed;
- provider identity disagreement fail-closed;
- T2 identity / readiness / scope drift protection;
- T2 `REPEATABLE READ` consistent snapshot;
- stable Shop GID binding (preflight, T2 drift, persistence, fingerprint);
- forward migration refusing retrospective identity invention;
- rollback migration refusing destruction of durable identity evidence.

Legacy additive-delta correction, stale `in_flight` recovery and the existing
route execution proof are legacy 4b-2 certifications, not new-path guarantees.
Execution, retry and convergence on the new path are Slice E certifications.

The central invariant is:

> LaSyncro owns physical truth. A frozen Opening Inventory generation binds
> that truth to one exact Shopify merchant and Location and freezes an
> absolute `on_hand` compare-and-set request. Execution may succeed only
> against that persisted authority.

---

## URL-targeted session handoff / first-paint contract — ratified 2026-10-02

A URL-targeted WMS session is already an instruction about which workflow the
merchant intends to enter.

Examples include:

- `?batchId=<id>` for Pick;
- `?countTaskId=<id>` for Counting;
- equivalent persisted session identifiers for other WMS flows.

### First-paint invariant

While a URL-targeted session is resolving, the ordinary Warehouse / Operations
body must **not** paint even for a transient frame.

The allowed sequence is:

```text
targeted URL
→ protected neutral resolving state
→ requested Brief / restored session
```

Never:

```text
targeted URL
→ ordinary WMS body
→ requested Brief / restored session
```

This applies both to:

- internal navigation into the targeted URL; and
- direct hard reload / restoration of the same URL.

### Precedent

Counting already implements the canonical protected-transition pattern:
while a focused count task is unresolved, `WmsModuleFT2` renders a neutral
session-loading hold so ordinary Warehouse content cannot flash underneath.

New WMS session handoffs should reuse that pattern rather than inventing a
second transition mechanism.

### Mutation boundary

Session navigation / restoration is not itself a workflow mutation.

For Pick specifically:

```text
/wms?batchId=<id>&warehouseFocus=pick
→ resolve requested batch
→ Pick Brief            (pending only)
→ Start Picking
→ claim
→ scanner
```

`Start Picking` remains the consequential claim boundary.

Opening or restoring the Pick Brief must never claim the batch.

### Failure behaviour

A targeted session must not remain in an unresolved hold forever.

Once resolution has definitively failed, surface the flow's explicit error or
existing fail-open behaviour without first rendering unrelated ordinary WMS
content as a transient frame.

### Regression contract

For URL-targeted session transitions, prefer tests that protect the committed
frames, not merely the eventual final DOM.

Where practical, cover:

1. unresolved target → neutral protected hold;
2. ordinary WMS content absent during the unresolved frame;
3. successful resolution → requested Brief directly;
4. direct hard reload obeys the same transition contract;
5. failed resolution reaches an explicit failure path;
6. navigation / restoration performs zero workflow mutations.

---

## Focused WMS sessions & Pick execution — ratified 2026-10-02

Extends the URL-targeted handoff contract above. Status: **current contract,
implemented and locally browser-certified** unless marked *Future direction*.

### WAREHOUSE-SESSION-FOCUS-02 — a task owns the viewport from its Brief

A physical WMS task owns the viewport from its Brief onward while its focused
session URL is active. For Pick:

```text
/wms?batchId=<id>&warehouseFocus=pick
```

- The URL is the source of truth. One shared predicate decides focus for every
  shell surface; no React context or duplicated session state.
- `warehouseFocus=pick` is valid only with `batchId`. A stale
  `?warehouseFocus=pick` without `batchId` fails open to the ordinary shell.
- Focused Pick hides app top navigation, app side navigation, Warehouse module
  tabs and trial/payment/commercial chrome.
- Critical system/task notices (system health, task errors) are not suppressed
  by focus.
- Hard reload of the focused URL reconstructs the same focused session.
- Focus is present at handoff: the originating navigation (Batch Detail,
  Operations card entry, restore) produces the focused URL itself. Focus is
  never applied later by an effect that lets the ordinary shell flash first.
- Because navigation is hidden, every focused surface carries its own
  non-mutating exit (`Leave pick` on the Brief and on a failed session
  resolution). Exit clears both `batchId` and `warehouseFocus`.
- Stow/Receive/Count keep their own existing focus semantics.

### PICK-RESUME-SEMANTICS-01 — canonical status decides Brief vs execution

```text
pending  → focused Pick Brief → Start Picking → claim exactly once → execution
picking  → focused execution directly (no Brief, no Start Picking, no claim)
unknown  → treated as not-picking: the Brief and its claim boundary stay
           until canonical status resolves
```

- Only exact canonical batch status `picking` bypasses the Brief, on every
  entry path (Operations card and focused URL restore).
- Canonical status may resolve after the session mounts; resume follows it.
- Resume moves Brief → execution only. Polling or status refresh never resets
  active scanner progress.
- A failed Start Picking stays on the Brief with its inline error.

### PICK-EXECUTION-SPATIAL-01 — spatial context is primary

Active Pick execution is spatial-first and reuses the shared renderer:

```text
@lasyncro/shared/ui IsometricCanvas
```

Never create Pick-specific warehouse geometry, a forked canvas, or renderer-side
business inference. Geometry uses the canonical WMS
`WarehouseLocation → WarehouseZone` adapter; Pick semantics live in the WMS
composition layer and are passed as caller-owned props.

**Truth model**

- Current location = the current remaining Pick line's `location_code`.
- Remaining route = remaining line items in canonical order, location codes
  de-duplicated keeping first occurrence (`B-4, B-4, C-2, D-6, C-2` →
  `B-4 → C-2 → D-6`).
- Current + upcoming stops may be visualized (selected current location;
  `active` operational state on remaining stops only; everything else neutral).
- A resumed allocation-backed response returns remaining work only. Absence
  from that response is **not** proof that a location was completed.
- Never fabricate completed bins, visited bins, historical route or
  merchant-facing activity events from transient UI state, `currentIndex`
  history, `pickResults` or missing lines.
- The map is orientation context, not manager inspection: only the current
  stop is an inspection target. An accessible ordered route list (`Pick route`)
  accompanies the map as text fallback.

### Session identity

Active execution (not the Brief) exposes a compact session header: Pick task
identity, batch/session reference, progress (`Item N of M`) and connection
state via the existing `WmsConnectionBadge`. It persists through
`location_scan`, `product_scan` and `qty_confirm`. Operator display identity is
shown only when canonical display data exists — never a raw user id.

### Execution viewport contract

Normal supported desktop:

- focused execution is scroll-free and its root owns the available viewport;
- header, current instruction, scan controls and Report problem stay visible;
- the spatial workspace consumes the remaining height (flex-safe,
  `minHeight: 0`), never a fixed height that pushes controls below the fold;
- the map never creates its own vertical scrollbar.

Constrained height / accessibility scaling: graceful vertical page scrolling is
preferred over clipping. Required controls or content are never hidden to keep
a no-scroll appearance.

### Spatial degradation

Missing or unavailable floor geometry degrades only the spatial surface, which
shows a quiet unavailable state. It must not block scanning, alter claim state,
create a workflow failure, or present missing geometry as zero or completed
locations. The text route and scanner workflow remain usable.

### Trace boundary

Pick execution may later show a compact, secondary canonical Trace rail. No
client-side activity history may be fabricated in the meantime. Canonical,
meaningful Trace composition is owned by **GH-1148**. Trace is supporting
evidence, not the primary Pick workspace. *Not implemented today.*

### Certified local behaviour (2026-10-02)

Locally browser-certified:

- Operations → focused Pick;
- no ordinary Warehouse-shell first-paint flash;
- direct resume for canonical `picking`;
- focused hard reload;
- scanner and Report problem continuously visible;
- page fits a 589px-high browser viewport with no page or map vertical scrolling.

### Future direction — WMS-SPATIAL-GUIDANCE-01 *(non-binding; not implemented)*

A possible shared SVG guidance layer for Pick and Stow, built as its own
future slice and **not** part of PICK-EXECUTION-SPATIAL-01:

- subtle current-destination pulse;
- transition emphasis from completed/current → next;
- route-order cues;
- gentle spatial refocus where useful;
- reduced onboarding burden for new/seasonal warehouse operators.

Guardrails:

- functional guidance, not decorative animation;
- no fake precise turn-by-turn navigation without trustworthy positioning;
- WMS owns workflow truth; the renderer owns visual animation only;
- accessibility and reduced-motion support are required.
