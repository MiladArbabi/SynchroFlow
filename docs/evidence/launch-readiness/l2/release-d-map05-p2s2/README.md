# Release D, MAP-05 Package 2, slice 2: drag refinement

Same-session evidence (`SAME_SESSION_VERIFY`), 2026-12-29, branch `feat/release-d` on `d01d75493`, uncommitted. No independent review.
Rules: decision contract, "MAP-05 Package 2, slice 2". Spatial grouping is not built: its storage awaits the owner's approval.

| File | What it shows |
|---|---|
| `red.txt` | New contracts before the change: 3 failed, 30 passed (28 from slice 1 and 2 existing guarantees) |
| `green-1.txt`, `green-final.txt` | The ten editor suites that cover dragging, snapping, groups and alignment, after the change and on the final source |
| `tsc-web.txt` | Web typecheck: 19 errors, the known baseline; none in floor planning |
| `browser-after.txt`, `s2-*.jpg` | Real editor: 80 drops around a cluster, and a refused and an accepted group move, on desktop in light and phone in dark |
| `bench-drag.txt` | Cost of deciding one drag step |
| `harness/` | The scripts; made-up layouts and a stand-in for saving |
| `source-fingerprints.txt` | SHA-256 of the changed files |

A first run of the 80 drops reported large distances. The script took its scale from the outline of a selected rack, which is wider than the rack; it now uses the 20 m floor.

**Limits:** no server, plan limits or signed-in page. The complete set of 37 editor suites was last run in slice 1; this slice ran the ten affected ones.
