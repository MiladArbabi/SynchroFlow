# Release D, MAP-05 Package 2: certification corrections B1 to B3

Same-session evidence (`SAME_SESSION_VERIFY`), 2026-12-29, `feat/release-d` on `d01d75493`, uncommitted. **Independent delta review is outstanding.**

| Finding | RED | Correction | GREEN |
|---|---|---|---|
| B1 rollback | With a group being saved in another connection, going back answered "dropped" instead of refusing | `down` locks the table (ACCESS EXCLUSIVE) before it looks, with row security off so that hidden rows raise an error | Going back is seen waiting in `pg_locks`, then refuses; a write that starts during it waits too |
| B2 stale controls | Alignment and gaps kept the values of the old group (2 failed). The number of moving locations was already right and is now tested | The group is part of the key of these calculations | Grouping, reassigning and ungrouping equal a freshly opened editor, with the same selection |
| B3 panel | The panel kept its side during a drag, a gap preview and an aisle move (3 failed) | It follows what is drawn, and changes side only when it covers something and the other side is free | Never over the dragged rack in 14 steps, map still, focus and text kept, no save |

| File | Content |
|---|---|
| `red-integration.txt.gz`, `green-integration.txt.gz` | 27 of 29, then 29 of 29, PostgreSQL 16, throwaway database |
| `red-editor.txt`, `green-editor.txt` | 45 of 50 (contextual suite); then 150 of 150 in three suites on the final source |
| `browser.txt`, `c1-*.jpg` | Real editor, desktop light and dark, phone light; made-up layouts |
| `bench-drag-1.txt`, `-2.txt`, `bench-drag.txt` | 1000 racks, 200 linked racks dragged, each time against the same source with only the placement during a drag switched off |
| `build.txt`, `tsc-web.txt` | Rebuilt `modules/shared` and `modules/floor-planning`; web typecheck back to the known 19, none in floor planning |
| `source-fingerprints.txt` | SHA-256 |

**Evidence gaps closed:** the aisle is really created again after its deletion (201, active); a rack with a released pick batch and its reservation is grouped, reassigned and freed
with batch, reservation, stock, movements and order unchanged, while switching that rack off is refused (409); an operator gets 403 `ACTION_FORBIDDEN` for all three states.

**Drag cost, median per step:** the first version added about 31 ms because it measured the panel every time. The final one is level with the old placement: 107 and 110 ms against 109 and 103 ms.
The same drag at the end of `browser.txt` read 123 ms in a single run without a comparison; the development build and other load on the computer make single runs vary.

**Corrected in the new tests:** the open-work fixture lacked warehouse settings, so that test failed RED for this reason and not because of the product. The limit on panel measurements was
first set per step, then tightened to none during a drag.

**Limits:** no signed-in page, no shared database. The other floor-planning suites were not run again. If neither side is free, the panel stays where it is.
