# MAP-05 Package 5: rack access space and operational visualization (2026-12-29)

**Certification (owner, 2026-12-29): P5-A certified under map contract v1.37; scope frozen.** The status below is what it was before certification. The signed-in check and owner visual acceptance stay open.

**Status: implemented and verified locally. Not independently certified.** Rules: map decision contract v1.36, P5-1 to P5-16. Evidence class: `SAME_SESSION_VERIFY`. Uncommitted.
Migration 0300 was applied only to disposable test databases.

| File | Content |
|---|---|
| `red.txt` | New tests against the old code |
| `green.txt` | Results on the final code, with the counts per batch and the first failures |
| `p5.patch`, `fingerprints.sha256` | The package against the source as it was before it, and the SHA-256 of its files |
| `c1.patch`, `c1.txt` | The visual refinement (P5-13 to P5-16) against the first version of this package, and its test results |
| `c2.patch`, `c2.txt` | Correction C2 against the visual refinement, its test results and the pixel count |
| `r19.patch`, `r19.txt` | R19 simplified, against C2: its test results and the pixel count |
| `performance.txt` | 500 racks, before and after |
| `1` to `3` `.jpg` | All states at once: light, dark, mirrored |
| `4-map-physical-only-1440.jpg` | The physical map without live work, as Basic and Core get it |
| `5`, `6` `.jpg` | 2D editor with a warning (light), and dark |
| `7` to `9` `.jpg` | Phone: map light, map dark and mirrored, editor |
| `10` to `12` `.jpg` | Dense rows with aisles: light, dark, mirrored |
| `13`, `14` `.jpg` | The same floor with an aisle selected, and in the editor |

## Browser check

The real map and the real editor with the app's colours, bundled from source, on a scratch page with sample data. **Not signed in**: no server or database behind it.
No page errors, and no sideways scroll at 1440 and 390.

## How the brief was read

- "Yellow: needs attention" is the existing yellow state, named "Action required" in the legend. "Red: outstanding problem" is the existing red state, named "Needs attention". The names
  in the legend were not changed, and no signal was added.
- Blue (in progress) does not pulse: nothing waits for anybody.
- New work first pulses twice, as before, and then has the steady pulse.

## Visual refinement (P5-13 to P5-16)

- **Outlines.** Three lines could lie on one edge: the aisle, the foot of the rack and the dashed access space. Now the aisle is quiet until it is inspected, and neutral access space
  leaves out every part that runs along a rack or an aisle. Only drawing changed: no size, parent or group.
- **Hidden work.** In dense rows the floor in front of a rack is covered by the next row, so a mark on the ground would be hidden too. The still line is therefore on the top edge of the rack,
  and only when less than a third of the access space is in sight. *(That limit is replaced, see "R19 simplified".)*
- **Movement on Overview only.** Before this, Floor Planning pulsed as well, because it uses the same map with the same work. It keeps the colours. The map now moves only when a page asks for
  it (`livePulses`), and only Overview does.
- **Tab order.** `CanvasEditor.s2c` fixed Shelves right after Y. That assertion is replaced on purpose by P5-16, with a new case for the first access field. Two calls in
  `visual-semantics-map01` now ask for movement, as Overview does; what they check is the same.

## Correction C2 (three blockers of the independent review)

- **What is in sight (P5-14, R19).** *Replaced by "R19 simplified" below.* The first estimate took a rack for a solid block up to the top of its posts, counted 16 points, and gave front and rear the same weight. The map draws
  open shelves. The share is now worked out along the lines of sight from the parts that are drawn solid, and each area counts for its size. Both map orientations give the same share, because
  mirroring swaps left and right only.
  Checked in the browser against the drawing itself: the area of each rack painted in one colour and its pixels counted, with and without everything that stands there. 108 cases on three
  floors, both orientations. Before: 14 wrong. After: one rack of the mixed floor differs, in both orientations, close to the limit: 34% by calculation, 32% in pixels, because the outlines of the
  shelves are a pixel wide. Counted without outlines it is 34% as well, and no case of that floor is wrong.
- **What is in the way (P5-6, R8).** The check used the 50 mm that placement tolerates, so something up to 50 mm inside the access space gave no warning. Now every millimetre counts. Placement
  keeps its tolerance, and a warning still refuses nothing.
- **Tab order (P5-16, R21).** "Moves with" stood between access space and Shelves. It now comes after Shelves and before the actions. The new test walks the whole panel with the Tab key, with
  advanced editing, an aisle and a set size. The earlier test had no aisle, so "Moves with" was not there.
- **Speed.** 500 racks with work and access space first paint in about 132 ms, against 123 ms before this correction. Frames at rest and while dragging are unchanged.

## R19 simplified (contract v1.37)

The owner ratified a simpler rule: no numerical limit, and a still line whenever it is uncertain that the work can be seen on the floor. A line too many is accepted.

- **Rule.** A rack with work has the line when anything on the map may be drawn over a part of its access space, also by a corner, or when more urgent work has a part of the same floor. The heights
  are generous: up to the posts of a rack, the screen of a packing table and the port of a dock. The calculation of the share from C2 is removed.
- **Unchanged.** The look of the line, no line on neutral racks, no movement of the line, and the level that shows its own work.
- **Checked against the drawing.** The same 108 cases as in C2, now with stock and posts drawn: no rack with a covered area is without a line. One rack in the demo has a line it does not need, in both
  orientations, because a dock stands close to its area.
- **Tests replaced on purpose.** The C2 tests of the limit of one third, and of the share itself, checked the rule that is gone. An inactive rack still hides nothing: it is not on this map.

## Performance at 500 racks

The contract sets no pass limit (MAP-PERF-02: a regression is reported for a decision). The reference is what the owner accepted on 2026-12-27: 187 ms for the first render of the plan.
With access space on all 500 racks the plan took 226 ms in the first version and now takes 170; before this package it took 141. The map stays at 60 frames per second; in one of three
drags a few frames took 33 ms, on the map with work. Not the same tool as MAP-PERF-02, so compare the figures with care.

## The 20th type error

It was in the check, not in the product. My temporary configuration read `@lasyncro/floor-planning/inspection` from the built package of 18:41, which does not have `LocationsWorkspace` yet;
the source has had it since 20:43. With that entry read from source as well, the error in `OverviewMapContext.tsx` is gone and the count is the baseline of 19.

## Limits

- Not checked in the signed-in app or on a real phone. The running app needs the shared and floor-planning packages rebuilt and migration 0300.
- Other maps (Count, Pick, Stow, Problem Center) choose their own fields and do not show access space. The new aisle lines and the movement do not reach them.
- Files of certified slices S1 to S4 changed where this package adds to them, so their fingerprints no longer match for those files; `p5.patch` has every difference.
