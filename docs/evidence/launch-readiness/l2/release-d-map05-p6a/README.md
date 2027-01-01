# MAP-05 P6-A: packing bench, racks, cardboard, selection by contrast, search destination (2026-12-30)

**Status: implemented and verified locally, uncommitted, not independently certified. The drawing awaits the owner's acceptance.** On `feat/release-d` at `d01d75493` plus uncommitted work. **Correction C3, levels on shelves and a still camera: [c3/README.md](c3/README.md). Correction C2, inactive locations: [c2/README.md](c2/README.md). Correction C1: [c1/README.md](c1/README.md); it replaces the redirect to Floor Planning and the light blue seen in the pictures here.** Rules: map decision contract v1.43, "MAP-05 P6-A". Evidence class: `SAME_SESSION_VERIFY`; the browser check is `SIMULATED_TEST` (real page and canvas, stand-in API, **not signed in**).
No migration, API, permission, plan or stored footprint changed.

| File | Content |
|---|---|
| `pack-*.jpg`, `pack-before-light.jpg` | The bench: light, dark, mirrored, with recorded stock and work; and before P6-A |
| `racks-*.jpg` | Flat rack tops with stock, work, search marks and a task destination |
| `overview-*.jpg`, `dense-*.jpg`, `canvas-selected-390-*.jpg` | Selection at 1440 and 390, light and dark; 120 racks; the canvas alone on a phone, because the inspector covers the map there (UNIFIED-MAP-01) |
| `keyboard-focus-1440-dark.jpg`, `search-to-overview-1440-light.jpg` | Focus ring on the selected location; a search result opened on Overview |
| `red.txt`, `red-flat-top.txt`, `green.txt`, `tsc-web.txt`, `browser.txt`, `performance.txt` | Results |
| `harness/` | `node harness/run.mjs <output folder> [folder with the source before P6-A]` |
| `p6a.patch`, `fingerprints.sha256` | Difference against the state before P6-A, with the new test; SHA-256 of every changed file |

## Tests

- **RED:** 15 failed on the source before P6-A. The cases that passed then are protective: camera, pulses, problems, task screens, other stations, unknown or refused links. The bench cases were changed with each refinement by the owner; their final form has no RED of its own.
- **RED, flat rack tops:** 3 failed, 20 passed, before the change. **The cardboard colour has no RED:** its tests were written with the change.
- **Assertions replaced because the owner's rule changed:**

| Suite | Before | Now |
|---|---|---|
| `visual-semantics-map01`, VC10 | Ink edge on the selected shelf | No outline, others at 0.4 |
| `keyboardInspection`, Enter | Ink edge after Enter | No outline, full strength |
| `final-refinement-map01`, `hover-selection-map01` | Others at 0.55 | 0.4 |
| `final-refinement-map01`, F2 | Shelf measured on the outline | The same four points, on the shelf itself |
| `ops-console-global-search`, MI-D21 | `/warehouse/floor-planning?location=` | `/overview?location=` |

## Result on the final source

- 135 suites: 1771 tests passed, **1 failed**: `ProblemCenterPage.role-composition-gh1222`, "I2C owner settles aggregate write-off through the real host". It fails again alone. P6-A changed neither the test nor the Problem Center page, and the test does not name a changed file. One failing case in this suite is already recorded in the ledger and in `release-d-map05-p5b`, from before P6-A. It was not run again here on the source from before. It was not changed or skipped.
- Types: shared 0, floor planning 0, web 19, the same errors as the baseline of P5-B, none in a changed file.

## Speed

500 racks, 250 with work, against the source before P6-A in the same run: `performance.txt`. The figures include the page around the canvas and two frames, so they cannot be compared one to one with those of `release-d-map05-p5`.

## Limits and open points

- Not checked signed in or on a real phone. A running app needs `modules/shared` rebuilt first; `dist` was not touched.
- While the Ops Console is open it still hides the inspector (U-2). A location opened from search then shows on the map, and its details when the Console closes.
- The 2D editor keeps its own symbol for a packing station.
- Help was not reviewed; open for the Help step.
- Open: independent certification, owner acceptance of the drawing, the colour of the stage blocks beside the floor, a signed-in check.
