# Canonical address, slice 4: Locations & labels (2026-12-29)

**Correction C1 applied; awaiting independent delta certification. Not certified.** Rules: map decision contract v1.34, W1 to W4. Evidence class: `SAME_SESSION_VERIFY`.
Uncommitted. No migration, permission, plan gate or menu entry changed.

| File | Content |
|---|---|
| `red.txt` | New tests against the old code: UI 20 of 20 failed, database 2 of 3 failed |
| `green.txt` | Results on the final code, with the counts per batch |
| `slice-4.patch`, `fingerprints.sha256` | The slice with correction C1 against certified slice 3, and the SHA-256 of its files |
| `correction-c1.patch`, `red-c1.txt`, `green-c1.txt`, `6-c1-not-shown-390.jpg` | Correction C1 alone, its tests before and after, and a phone screenshot |
| `1-edit-1440.jpg`, `2-print-updated-1440.jpg` | A new parent with old and new addresses, then the affected labels preselected |
| `3-table-dark-1280.jpg`, `4-phone-basic-390.jpg`, `5-zoom-200.jpg` | Table in dark, phone on Basic, 200% zoom |

## Browser check

Real Floor Planning component with sample data and a simulated server, not signed in. 1440 light, 1280 light and dark, 390 light and dark, and 640×400 for 1280×800 at 200%.
No sideways scroll or overlapping controls were measured at 390, 1280 and 200% zoom; 1440 was checked by eye. By keyboard: Enter opens, Space selects, Escape closes the menu and then the window, and focus returns to the opening button.
Opening from the map and from a location, editing, preview, print and closing back to the location were exercised. The Overview entry is covered by component tests only.

## Changes to certified code and tests

- `floor-planning.controller.ts`: the format check also answers for the single label when exactly one location is asked.
- `CanvasEditor.childPositions.test.tsx`: one assertion expected the stored barcode in the panel. The panel now shows the address, so the assertion does too. For the reviewer to confirm.
- Four other UI suites were updated for the retired window name, zone-type choices and short scan codes.
- Fingerprints of slices 1 to 3 therefore no longer match for the files this slice changes; `slice-4.patch` has every difference.

## Limits and open items

- "Place on map" opens the 2D editor with the parent selected; the location itself is placed from the Unpositioned list.
- A selected format that does not fit stays marked, with buttons to switch to one that does. Printing is blocked meanwhile.
- "Generated" does not prove that a label was printed.
- Open: independent review, signed-in check on a paired runtime, physical print-and-scan, owner visual acceptance.

## Correction C1: bulk selection

The independent review found that "Select all shown locations" also selected matches after the first 200 rows, which were not drawn. A bulk change could then reach locations nobody had seen.

- The checkbox works on the drawn, matching rows only. "Show more" makes further rows selectable; it selects none.
- A selected location that is not drawn (filtered out, folded, or after the first 200) stays selected and is counted: "4 selected · 3 not shown". The print line says it too, and the print view lists the labels.
- Deactivating, activating or removing a selection with locations not shown asks first. It gives their number and names the first five.
- "Select outstanding labels" still selects every outstanding label, also beyond the rows shown, and that is now counted.

Only `LocationsWorkspace.tsx` and its test changed. Plan gates, services and server are untouched. Tests: 11 of 11 new ones failed before; 31 of 31 pass after, with 83 of 83 in nine neighbouring suites.
Two C1 tests first failed on faults in their own helper, not in the window. The C1 tests draw 200 real rows, up to 4.8 s each, so the file has a 30 s limit per test.
