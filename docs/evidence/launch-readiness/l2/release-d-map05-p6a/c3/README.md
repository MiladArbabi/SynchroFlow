# MAP-05 P6-A, correction C3: levels on shelves, and a still camera (2026-12-30)

**Status: corrected locally, uncommitted, returned for independent delta certification.** Rules: map decision contract v1.46, P6-4 and P6-6. Evidence class: `SAME_SESSION_VERIFY`; browser `SIMULATED_TEST` (stand-in API, not signed in).

| Blocker | Cause | Correction |
|---|---|---|
| P6-6: a level on a shelf is not shown | The canvas drew every shelf as flat floor space, without levels. The link always switched on "Bins", but a shelf is in "Floor & grid" | A shelf with levels in use is drawn standing, with the existing rack drawing. The link shows the layer of the parent, and only that one |
| P6-4: the camera moves when a search shows hidden geometry | The fitted view, and the place of the stages beside the floor, were measured on what the filters left | Both are measured on the whole layout. Zoom, pan and Reset are unchanged |

## Results

- **RED** (`red.txt`): 9 failed, 4 passed. The passing cases protect existing behaviour: a level on a rack in the canvas and in the link, a shelf without levels in use, and refitting when the layout itself changes.
- **GREEN** (`green.txt`): 49 of 49 targeted. Affected regressions: 137 suites, 1882 passed, 0 failed, on the final source. No existing assertion was changed.
- **Types:** shared 0; web 20, the same errors as `../c1/tsc-web.txt`.
- **Browser** (`browser-c3.txt`, `ONLY=c1,c3`): a level on a rack and on a shelf, each with its zone type and layer filtered away, from the fitted view and after zooming by hand: level shown, details open, camera still. The inactive cases of C2 are as before. Panning by hand is covered in the canvas tests, not here.

## For the reviewer

- **Wider effect:** the shelf drawing applies on every page with the isometric map, and red marks, search and stock on it follow the rules of a rack. The 2D editor is unchanged.
- **Consequence of a still camera:** after zooming in by hand, a found level can lie partly or wholly outside the view. Reset shows it.
- `ProblemCenterPage.role-composition-gh1222`, the failure recorded with C1, is not among these suites and was not run.
- The timing of P6-A was not measured again.
- `c3.patch` is the difference against C2 as returned. `fingerprints.sha256` covers P6-A with C1 to C3; earlier lists are earlier states.
