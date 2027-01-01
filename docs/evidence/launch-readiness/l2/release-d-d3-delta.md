# Release D, D3: delta evidence after independent review (2026-12-28)

**SAME_SESSION_VERIFY. Uncommitted. The independent report is not in this repository; the checks below follow the owner's brief and were not reconciled item by item with it.**

## Corrections

| Finding | Change |
|---|---|
| Blocker: explanation said OR | Now "return rate at least 15% and at least 1.5× your average." Calculation unchanged; the Help page already said "and" |
| Found here: dark "Suspect batch" pill on a selected row, contrast 4.25 | `StatusPill` paints its tint over the surface |
| Found here: a failed load read "0 suppliers" | The count shows only after a successful load |

New tests: a batch at 20% with a 20% average, and a batch at 10% with a 4% average, are not suspect. Two D3 suites 29/29; web `tsc` 19 errors, same count as before; module builds passed.

## Browser checks (this worktree's web app, mock API, sample data)

| Check | Result |
|---|---|
| 1280x800, 1366x768, 1440x900, 1920x1080 | No page scroll or horizontal overflow; the detail panel scrolls at 1280 and 1366 |
| 1024 and 768 wide, 375, 320 | List or detail one at a time; no horizontal overflow or cut content |
| Tiles | Equal size within each group |
| Light, dark, system (following light and dark) | axe (WCAG 2 A/AA, best practice) found no violations in the workspace |
| Keyboard | Tab and Enter select a supplier with a visible ring; deliveries expand; both dialogs take focus, close on Escape and return focus; no axe violations |
| Touch size at 375 | Detail buttons 44px |
| States | Plan-locked, returns failed, load failed, empty and loading shown correctly |

Not checked: real API data, acceptance runtime, physical phone, screen reader, browser zoom, forced colours. Keyboard order was not walked through the whole page.

## Open observation, not changed

The suspect average uses only the deliveries the API returns (at most 50, highest rate first). With more than 50, the threshold is higher than the shop-wide average would give. This is inherited from the certified calculation.

## Rule discovery from the repository root

`CLAUDE.md` imports `AGENTS.md` and the operating instructions; `AGENTS.md` links them; the Product/UX load row names UX-CONSISTENCY-01; the documented print command returns it; it is outside the default core. Verified in this worktree only: **the main checkout does not contain it until committed and merged.** `apps/marketing/AGENTS.md` adds marketing-site rules only.
