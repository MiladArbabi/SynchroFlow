# MAP-05 P6-A, correction C2: inactive locations (2026-12-30)

**Status: corrected locally, uncommitted, returned for independent delta certification.** C1 checked against Canonical Address S3 (CA-12, M2). Rules: map decision contract v1.45. Evidence class: `SAME_SESSION_VERIFY`; browser `SIMULATED_TEST` (stand-in API, not signed in).

| Check | Result |
|---|---|
| Drawn on the isometric or 2D map | No. Both maps take their objects from `mapObjects`; the shared canvas does so for every page. The database refuses an active location inside an inactive one |
| Placement text | **Defect of C1:** "Inactive, its place is kept on the map", for a location that is not drawn. Now "Inactive, not shown on the map" |
| Search link | **Defect of C1:** a link to an inactive or unplaced location switched the Bins layer on again, and an inactive level brought back its filtered rack. Now only a location that is drawn does this |
| Preserved | Inspection of inactive locations, exact level, red marks, camera: the C1 cases pass unchanged. The canvas source did not change |

## Results

- **RED** (`red.txt`): 4 failed. The new canvas case, an inactive rack with a saved place, passed before the correction: it protects existing behaviour.
- **GREEN** (`green.txt`): 5 suites, 110 passed, including the S3 suites of both maps and Global Search. The broad run of C1 was not repeated.
- **Assertion replaced:** the C1 case for `OLD-1` expected the wrong text.
- **Types:** web 20, the same errors as `../c1/tsc-web.txt`.
- **Browser** (`browser-c2.txt`, `ONLY=c1`): inactive with a saved place, inactive without one, inactive level: details open, `drawn=false`, 20 locations at full strength. `drawn` looks for a whole location, so it is also false for an active level; `level` is the figure for that.

## Blue token, light theme

Calculated contrast, #1FA8FF to #0B84D8. Not looked at on those pages.

| Use | Before | Now |
|---|---|---|
| Bars, dots and the password meter on white | 2.59 | 3.96 |
| Progress bar on its track (`--rule-2`) | 1.66 | 2.54 |
| White text on a blue map badge | 2.59 | 3.96 |
| Work card tint (8%), its lowest text (`--ink-4`) | 4.96 | 4.84 |

No material regression: every fill gains contrast, and text on the tint stays above 4.5. Dark is unchanged. The progress bar stays under 3:1 against its track, as before; its count is written beside it.

## For the reviewer

- Found, not changed, from before P6-A: `hasOperationalFloor` counts an inactive location with a saved place, so a floor with only such locations shows an empty map instead of the setup state.
- Found, not changed: the line "locations · stock unknown" above the map does not look at the active state.
- `c2.patch` is the difference against C1 as returned. `fingerprints.sha256` covers P6-A with C1 and C2; the lists of P6-A and C1 are earlier states.
