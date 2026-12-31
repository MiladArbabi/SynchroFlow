# Release D, MAP-05 Package 1: evidence (2026-12-29)

Independently certified (owner's brief, 2026-12-29); signed-in acceptance is outstanding. Originally same-session verification on the uncommitted `feat/release-d` worktree at `d01d75493`. Made-up warehouse data; not a signed-in check.

| File | Shows |
|---|---|
| `red.txt`, `green.txt` | Frontend tests before and after the correction |
| `red-integration-first-fixture.txt` | First API run. It failed on the test's own setup (a new dock starts as "none", not Auto), before the grid check. Kept as the first failure |
| `red-integration.txt`, `green-integration.txt` | API runs with the setup corrected, old and new server code |
| `tsc-web.txt`, `tsc-backend.txt` | Typecheck: web 19 errors, the same 19 as before; backend 0 |
| `display-{before,after}-{light,dark}.jpg` | G7: the display map in a light and a dark browser |
| `grid-{before,after}-*.jpg` | G5: saved openings on a map fed by the grid. "Before" sets the opening to null, as the old adapter did |
| `batch-rack-highlight-light.jpg` | G6: the rack that holds a picked shelf is highlighted |
| `r4-*.jpg`, `browser-*.txt` | R4: measured overlap between the card and the selected location's top |
| `harness/` | The page and scripts behind the images |

R4: 144 selections at three sizes, in both views, had no overlap. A second pass used a tall card on a zoomed 760 x 420 map:
11 of 48 verified selections overlapped, 5 of them in the standard view. In each one the card (380 x about 310) had no free position.

Correction, 2026-12-29: the second pass was first reported as 96 selections at two sizes. The retained file covers 48.
