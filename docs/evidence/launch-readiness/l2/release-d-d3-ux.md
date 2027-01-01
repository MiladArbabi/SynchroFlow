# Release D, D3: visual composition under UX-CONSISTENCY-01 (2026-12-28)

**State: visual acceptance pending from the owner. SAME_SESSION_VERIFY only. Uncommitted.**

## Composition

- Detail pane: Contact (one card: name, phone, email) beside Purchasing (minimum order, lead time, open and received purchase orders as tiles).
- Performance: six equal tiles (on time, fill rate, defect rate, average delivery, return rate, suspect batches), value first. Plan locks leave two or four tiles.
- Returned, received and refunded units stay as one caption; the suspect rule and deliveries open under "Returns by delivery".
- Phone: search and Add on one row, filter and sort as two selects, the open supplier takes the screen with Back, footer buttons wrap.
- Metric definitions, entitlements and unknown handling are unchanged. "Suspect batches" reads "Not enough data" when no delivery has a known rate. The heading pill is replaced by that tile.

## Shared components

Reused: `ActionButton`, `FilterChipGroup`, `InlineNotice`, `DecisionConfirmationModal`, `StatusPill`. Audit found no shared metric tile or compact select: added `MetricGrid` and `CompactSelect`. The `FactGrid` added earlier today is removed (no other user). Contact card and header search are local.

## Screenshots (`release-d-d3-ux/`)

`after-suppliers-*` (current): dark and light at 1440px, light with deliveries open, dark and light phone detail at 375px, light detail and list at 320px, dark phone list. `before-*`: earlier states. `reference-*`, `workspace-*`: other screens.

## Verification

- This worktree's web app, mock API, sample data. Acceptance runtime not used (stale at the last read-only check; rebuild not authorised).
- 320px and 375px: one vertical scroll area, no horizontal overflow, nothing cut in the workspace. 1440px: the detail fits without scrolling. 1280/1366/1920 were measured before this recomposition, not after.
- **Correction:** the earlier finding of two stacked scroll areas was wrong; the second one measured was the hidden CSV report dialog.
- Name wrapping at 320px was changed after the last screenshot.
- System theme: background follows the device; components not inspected in that mode.
- Tests: supplier suites 18, 307 tests: one failed on the old suspect wording, ported to the tile; a phone-controls test added; both D3 suites then 27/27. Web `tsc` 19 errors, same count as before. Module builds passed.
- Not verified: real API data, a physical phone, restricted-plan, loading and error states in the real shell, Add/Edit dialog, keyboard and contrast review, independent visual acceptance.
- App header clipping at 375px and below, and reference-screen phone faults, are recorded in the ledger register and not fixed.
