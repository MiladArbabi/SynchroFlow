# Release D: canonical warehouse address, slice 2

Label generation and label state. `SAME_SESSION_VERIFY`, simulated tests, 2026-12-29, `feat/release-d` on `d01d75493`, uncommitted.
**Independently certified, as recorded by the owner on 2026-12-29, and frozen.** Later slices may change these files; `slice-2.patch` holds the certified content. Rules: map decision contract v1.32 (CA-1, CA-2, CA-9 to CA-11) and final audit A1, A2, L1 to L6.

| File | What it shows |
|---|---|
| `red.txt`, `green.txt` | Tests before and after the change |
| `barcode-decode.txt` | Generated PDFs, drawn at 600 dpi and read back with an independent barcode reader |
| `slice-2.patch`, `fingerprints.sha256` | The slice against certified slice 1, and the SHA-256 of its files |

## What changed

- **Label:** the printed address is the encoded one, in every format and in the preview. No SCAN line, and the override is not printed. It stays
  stored and still scans. Order, alignment, dimensions and wrapping are unchanged.
- **One generation path** (`locationLabels.service.ts`) for one label and for sheets. It reads, makes the PDF without a lock, then takes the location
  lock, reads again and records address and date for the whole selection, or refuses all of it.
- **Refusals, nothing recorded:** 409 `LABEL_SELECTION_STALE` for a changed, inactive or missing location; 422 when text or bars do not fit; 409
  `LOCATION_ADDRESS_COLLISION` when another location answers to the address. The browser sends the addresses it shows.
- **Migration 0299:** one nullable column, no backfill. Going back locks first and refuses while an address is stored.
- **Label state:** Current, Reprint or Not generated, calculated by one shared function, returned by the layout API and shown in the inspector.
- **Reservation (CA-10):** no other location can take an address that stands on a last generated label. A new label or removing the location frees it.

## Label lengths at 0.25 mm (CA-11, provisional)

Most characters an address can have, for letters; long runs of digits take less room.

| Placard A4 | Zebra 4×6 | Avery 5163 | Single 4×2 in | Avery 5160 | Dymo 1×2.125 |
|---|---|---|---|---|---|
| about 62 | 32 | 31 | 27 | 19 | **4** |

**Dymo 1×2.125 is now refused for nearly every real address.** Its barcode is 22.6 mm wide. Bars along the long side would fit about 14 letters
(calculated, not built), but that is another layout and an owner decision.

## Superseded assertions

| Test | Was | Is now | Why |
|---|---|---|---|
| `location-address-labels-mi-d24`, `warehouse-label-layout-c04`, `warehouse-label-long-address`, `PrintPreviewPanel.layout-c04`, `address-mi-d23` | SCAN line; code or override encoded | the address alone, encoded | A1, A2 |
| `barcode-print` GH1305 | the label encodes the override | it encodes the address; the override stays stored | A1 |
| The same files and `barcode-print` BE2d | long addresses, and Dymo with ordinary codes, accepted | refused; shorter fixtures prove the format | CA-11 |
| `OverviewFT2Page.unified-map-01` | "Label last printed" | "Label: Reprint · last generated" | L6 |

The search result still says `SCAN <code>`, and the inspector `Scan <code>`: they are not labels, and the code still scans.

## Deviations

- `PrintPreviewPanel.layout-c04` passed before the change, because the panel shows what it is given. It guards; it is not RED evidence.
  The tests for the stale notice and the browser hook were written after the code and have no recorded failure.
- The frontend test project reads the shared package from `dist`. UI tests ran with a temporary configuration that reads the source, so nothing was
  built here. The running development app needs the shared and floor-planning packages rebuilt.
- The first full-page read of the Avery 5163 sheet missed one of seven barcodes. Read label by label, all were correct.
- Database tests ran from an isolated copy; its containers, volumes and network were removed. GH-1396 was not touched.

## Limits

- **No label has been printed and scanned.** 0.25 mm stays provisional.
- 0299 is on no shared database, and neither are 0295 to 0298 on the acceptance database. The backend needs 0299 before it starts serving:
  the layout and every location change read the new column.
- The format check leaves out the single label. If it does not fit, the refusal comes when generating, with a message.
- A stale tab without addresses in its request is only protected against changes during generation.
- Rows written by direct SQL bypass the reservation.
- Every sheet label now completes the "labels printed" onboarding step, as the audit announced.
- Help article "Print location labels" still says that the barcode holds the code and that inactive locations are left out. Update it with the release.

## Rollback

Reverse `slice-2.patch`. If 0299 was applied, going back refuses while label addresses are stored; keeping the column is harmless.
