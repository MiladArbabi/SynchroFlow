# Release D: canonical warehouse address, slice 3

Location lifecycle and maps. `SAME_SESSION_VERIFY`, simulated tests, 2026-12-29, `feat/release-d` on `d01d75493`, uncommitted.
**Independently certified with correction C1, as recorded by the owner on 2026-12-29, and frozen.** The record below is as it stood before that. Rules: map decision contract v1.33 (CA-12) and final audit M1 to M8.

| File | What it shows |
|---|---|
| `red.txt`, `green.txt` | Tests before and after the change |
| `1-before.jpg` to `4-returned.jpg` | The plan and the isometric map side by side: before, the question, inactive, returned |
| `slice-3.patch`, `fingerprints.sha256` | The slice with correction C1 against certified slice 2, and the SHA-256 of its files |
| `red-c1.txt`, `green-c1.txt`, `correction-c1.patch` | Correction C1 alone |

## What changed

- **One calculation** (`modules/shared/src/contracts/floor-space.ts`) for the editor and the server: overlap, closest free place and return. It was
  moved out of the editor. Of two equally close places, the one with the larger coordinate is used, so the order of the data no longer matters.
- **Maps:** an inactive location is on neither map and takes no space, for new, moved, copied and resized locations and for the floor size.
- **Palette:** a list "Inactive" with Activate for each location, and "Activate all" on Core and above.
- **Return:** saved place, else closest free place, else unplaced. A message says which. Code, size, orientation, parent, group and label stay.
- **Several at once:** `PATCH /floor-planning/zones/active`, Core and above, `floor-planning:write`. All or nothing. One at a time stays on every plan.
- **A parent:** deactivating or removing it names what is inside. Removal offers a move to another parent, or removing the rest as well. Nothing goes
  along unasked. Removing one parent used to answer 500; it is now a 409 that names the locations.
- **Guards:** stock, reservations, custody, counts and open work are checked first, by the same function as before. No migration, no new permission.

A move to another parent changes the addresses of what moves, so those labels become Reprint (slice 2). A return never does.

## Correction C1: closest valid place (M3)

The independent review found that the search only tried places that touch a neighbour exactly, while the overlap rule lets two locations share 0.05 m.
So a returning location moved up to 0.05 m too far, or stayed unplaced although it fitted.

- Candidates now stand as near to a neighbour as the overlap rule itself accepts, to the millimetre. The rule and its 0.05 m are unchanged.
- Positions, floor limits and distances are compared in whole millimetres. Before, two equally close places could differ by a rounding error.
- Two 2 x 1 m locations at (2, 2): the second goes to (2, 2.95). On a 2 x 1.95 m floor it goes to (0, 0.95). With 1 mm less it stays unplaced.
- Compared with brute force on 6000 generated layouts (seed 20261229, 0.05 m grid, scratch script): the closest place, or none, in all of them, including 1218
  where nothing fits. The earlier calculation missed the closest place in 2182.
- Time for one search, median of five, old and new: 100 locations 0.3 and 0.3 ms, 500 locations 1.9 and 1.9 ms, 1000 locations on a full floor 3.2 and 5.0 ms.

Three expected coordinates in `location-lifecycle-map.slice3` moved by 0.05 m for this reason: (2, 3) to (2, 2.95), and twice (2, 1) to (2, 1.05).
The editor uses the same calculation, so "Add" and "Place" next to a neighbour may now also share up to 0.05 m. In `4-returned.jpg`, made before
the correction, R2 stands at (4, 3); it would now stand at (4, 2.95).

## Superseded assertions

| Test | Was | Is now |
|---|---|---|
| `root-dimension-containment` | creating over an inactive location is refused | allowed; one without a saved size still refuses |
| `CanvasEditor.layoutIntegrity-map02` | an inactive location counts as an overlap | it does not |
| `CanvasEditor.locationLifecycle` | selected on the plan, then activated | activated from the palette |
| `CanvasEditor.premium-map02` 10.15 | hollow mark for a selected inactive location | only the green mark of an active one |
| `CanvasEditor.workspace-map02` | an inactive parent is copied along | case removed: it cannot be selected |
| `CanvasEditor.multiply-map02` | the source is inactive | the source is active |
| `CanvasEditor.childPositions` | an inactive rack offers no position | the rack is not on the plan |
| `IsometricCanvas.digital-twin-map01` | drawn faded and dashed | not drawn |

`plan-access-01.contract` lists the new route as Core and above. Two page tests mock the new hook.

## Browser evidence

The real editor and the real isometric map, with the app's colours, on a scratch page with sample data. It is **not a signed-in run**: there was no server
or database behind it, and the page called the shared return calculation itself. Rack R2 and its three shelves were deactivated, R1 was put in the old place,
and all four were activated: R2 stood next to R1 at the closest free place, on both maps, and its shelves stayed with it. The page also showed that shelf
codes in the palette were cut off; they now wrap.

## Deviations

- The database RED run first failed before starting, because Docker had no free automatic subnet. It ran in an isolated copy with its own labelled network on a
  free subnet, and with dependencies copied read-only from an existing local volume. No network of others was changed.
- UI RED was recorded with the original source files put back for the run, because the shared calculation was already written. They were restored and compared byte for byte.
- The first RED of the browser hook failed on a mistake in the test and does not count. It was corrected and run again before and after the change.
- The rewritten `digital-twin-map01` assertion first failed on `undefined` against `null` in a test helper; the location was not drawn. It now asks the map directly.
- A healthy UI run was stopped twice, because passing suites print nothing here and it looked stuck. The suites were then run in batches.
- UI tests read the shared package from source through a temporary configuration. Nothing was built in this checkout. The running app needs the shared
  and floor-planning packages rebuilt.
- Slice 3 changes files of the certified slices: `floor-planning.controller.ts` and `useZoneManagement.ts` (1 and 2) and `warehouseBoundary.ts` (1).
- C1: two UI runs were started at the same time by mistake; four tests then timed out and passed on a rerun alone. The browser pages were not made again.

## Limits

- No signed-in run and no paired runtime. The acceptance environment was not refreshed.
- An unplaced return empties the saved position. If space is made later, the location is placed from the palette, not at its old place.
- An aisle or shelf area returns to its saved place whenever that is on the floor, because only bins take up space.
- The drawing code for a faded inactive location is still in both maps and can no longer be reached. It can be removed in a later clean-up.
- On Basic, a parent with locations inside is deactivated or removed one location at a time, starting inside.
- Help must say where inactive locations are found. It is not updated.

- Closest is measured from the saved place, or from the nearest point on the floor when the saved place is outside it.
- Moving or multiplying several locations together uses its own search in the editor (`nearestFreeOffset`), which still places them edge to edge. It accepts
  no invalid place, but may offer one up to 0.05 m further away. It is not part of a return and was not changed.

## Rollback

Reverse `slice-3.patch`. No data change is needed. Locations that were moved or unplaced by a return keep that position.
