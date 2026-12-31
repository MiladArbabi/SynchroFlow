# Release D, MAP-05 Package 2: contextual warehouse editor

Same-session evidence (`SAME_SESSION_VERIFY`), 2026-12-29, branch `feat/release-d` on `d01d75493`, uncommitted. No independent review yet.
Requirements and their state: milestone ledger, "Release D: MAP-05 Package 2".

| File | What it shows |
|---|---|
| `browser-before.txt`, `before-staggered-packs.jpg` | Defects in the real editor before any change |
| `red.txt` | New contracts before the change: 24 failed, 4 passed (existing guarantees) |
| `green-1.txt`, `green-suite-1.txt`, `green-2.txt` | Intermediate runs, including the four failures described below |
| `green-suite-final.txt` | All floor-planning editor suites on the final source: 37 suites, 661 tests, all passed |
| `tsc-web.txt` | Web typecheck: 19 errors, the known baseline; none in floor planning |
| `browser-after-probe.txt` | The "before" probe repeated on the final source |
| `browser-after.txt`, `after-*.jpg` | Filter, gap, refused drop, staggered case; desktop and phone in light and dark, tablet in light |
| `browser-menu-backdrop.txt` | Why the probe's first drag after closing the grid menu did nothing: the closing menu took the press |
| `bench-selection.txt` | Cost of the alignment checks before and after |
| `harness/` | The scripts. They mount the real `CanvasEditor` with made-up layouts and a stand-in for saving |
| `source-fingerprints.txt` | SHA-256 of the changed files |

## Tests that were changed

- `CanvasEditor.precision-map02`, "needs three locations to distribute": expected a disabled button. 03.4e and P2-3b require the reason on focus and press,
  which a disabled button cannot give. It now expects `aria-disabled` (TEST-05). The refusal itself is tested in the new file.
- Two fixtures in the new test file were moved: the first values were within 6 px of another edge, so object snapping (03.2c) correctly applied.

`CanvasEditor.warehouseRoot` failed once because the panel measured the canvas with nothing selected. The source was corrected, not the test.

## Limits

- The harness has no server: refusals by the real API, plan limits and the signed-in page were not exercised.
- Tablet in dark was not captured.
- The preview gap in `browser-after.txt` is measured between selection outlines, so it reads lower than the saved 0.35 m.
