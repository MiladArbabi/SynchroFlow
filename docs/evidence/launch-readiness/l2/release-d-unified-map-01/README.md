# Release D: UNIFIED-MAP-01, Overview as the one warehouse map

Same-session evidence (`SAME_SESSION_VERIFY`), 2026-12-29, `feat/release-d` on `d01d75493`, uncommitted. **Not independently certified.**
Rules: map decision contract v1.30, U-1 to U-8. A reversible prototype awaiting the owner's visual and hands-on acceptance.

## Evidence

| File | What it shows |
|---|---|
| `red-ui.txt`, `red-nav.txt` | The new tests failing before the change |
| `green.txt` | Suite totals after the change |
| `browser.txt` | Four plans, operator, contexts, requests, timings, from the real pages with a stand-in API |
| `desktop-*.jpg`, `phone-*.jpg` | Overview, filter, inspector, history, print window and editor, light and dark; Ops Console on desktop, light |
| `harness/` | `node harness/run.mjs <output folder>` repeats the browser run |
| `unified-map-01.patch`, `fingerprints.sha256` | The change against the files as they were, and their SHA-256 |

## Amended contracts

- **Pinned location card** (MAP-01 F02 to F04, UX-C14): the same facts are now asserted in the inspector. Reserved, negative and unknown stock,
  long product lists, partial totals, whole-warehouse labels and the due count with its action are all still covered.
- **"Open in Floor Planning"** and "view all products" on a location: gone, because everything they led to is in the inspector.
- **Edit floor map** also carries `from=overview` and the selected location. The editor's "Done" also reports what was selected.
- **Aisles and shelves with stock of their own** now show it together with the stock inside. Floor Planning showed only their own.
  The old Overview tests caught this difference.
- **Print location label** opens the print window instead of printing at once. It still uses the single-label path, which records "last printed".
  Sheets do not record it; that was already so.

## Limits

- The signed-in check below ran on a frontend that is current but on a backend from 2026-12-27. `l2ctl.sh verify` still blocks (stale backend
  build, migrations 0295 to 0298 not applied), so it shows that the page works; it is not acceptance evidence.
- The API does not send the age of the order snapshot. Pulse can tell a missing answer from zero, but cannot call an old one stale.
- Timings are from an unminified bundle and a stand-in API. There is no measurement of the previous version, so no improvement is claimed.
- A location chosen in the global search still opens Floor Planning.
- The Ops Console panel itself is not in the harness; the picture shows Overview giving way to it.
- Printing was not sent to a printer. Help texts were not changed.

## Runtime correction (2026-12-29)

**Import failure.** The dev server answered 500 for the Overview: `Failed to resolve import "@lasyncro/floor-planning/map-filter"`. The two new
package exports were right, but `dist` had been built before them, and this dev server had run since 27 December without a rebuild.
The browser harness reads source files, so it could not show this. Fixed by building `modules/shared`, `modules/overview` and
`modules/floor-planning` with their own commands. No source changed. `npm run dev` builds these first; a server that is already running does not.

**Signed in, on the running dev app:** Overview with 33 real locations, the inspector, the print window with the location selected, the editor and
Done back to the same location. No import error or sideways scroll. Nothing was printed or saved.

**Location B-03.** No stored location has this code in the acceptance or the development database, so its own parent and group could not be read.
The acceptance database has no spatial groups at all (0298 not applied). The same code was run for a B-03 in seven arrangements:

| B-03 stands | Map | Inspector, preview and PDF | Barcode |
|---|---|---|---|
| under no aisle, or under aisle `B` | B-03 | B-03 | B-03 |
| under aisle `AISLE-02` | B-03 | AISLE-02-B-03, SCAN B-03 | B-03 |
| on rack `A-01` | B-03 | A-01-B-03, SCAN B-03 | B-03 |
| under no aisle or `B`, grouped with `AISLE-02` | B-03 | B-03 | B-03 |
| under `AISLE-02`, with its own barcode | B-03 | AISLE-02-B-03, SCAN RACK-778 | RACK-778 |

Preview, single label and Avery 5160 agree each time. MI-D22 to MI-D26 and C04 hold; no regression, nothing corrected. The spatial group is
never part of the address: only the operational parent is.

## Rollback

No data, migration or API is involved, so nothing in a warehouse changes either way.

1. **Only the menu entry:** remove `hidden: true` from `floor-planning` in `apps/frontend/src/runtime/navBootstrap.ts`.
2. **Everything:** from the repository root, check and then apply the reverse patch, and rebuild the three modules.

   ```
   git apply -R --check docs/evidence/launch-readiness/l2/release-d-unified-map-01/unified-map-01.patch
   git apply -R docs/evidence/launch-readiness/l2/release-d-unified-map-01/unified-map-01.patch
   ```

   Use the patch, not `git checkout`: several of these files hold other uncommitted Release D work, which the patch leaves in place.
   It was proven on copies to restore the previous files exactly. It needs the files as fingerprinted; later edits to them may need a merge.
