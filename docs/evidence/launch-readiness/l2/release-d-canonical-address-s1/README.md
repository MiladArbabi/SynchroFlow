# Release D: canonical warehouse address, slice 1

Resolution and operational scanning. Same-session evidence (`SAME_SESSION_VERIFY`), 2026-12-29, `feat/release-d` on `d01d75493`, uncommitted.
**Independently certified, recorded by the owner on 2026-12-29, corrections B1, B2 and C2 included, and frozen** at `fingerprints.sha256`.
Slice 2 builds on it and changes some of the same files, so compare certified content with `slice-1.patch`. Rules: map decision contract v1.31, CA-1 to CA-12. This slice covers CA-3 to CA-8. No migration.

| File | What it shows |
|---|---|
| `red.txt`, `green.txt` | The tests before and after the change |
| `red-c1.txt`, `green-c1.txt` | The tests before and after the certification corrections B1 and B2 |
| `correction-c1.patch` | The corrections alone, against the reviewed slice |
| `red-c2.txt`, `green-c2.txt`, `correction-c2.patch` | The same for correction C2 |
| `slice-1.patch`, `fingerprints.sha256` | The whole slice including the corrections, and the SHA-256 of its files |

## Certification corrections B1 and B2 (2026-12-29)

The independent review found two blockers, both in how Count confirms a bin. Corrected, awaiting independent delta certification.

| | Before | Now |
|---|---|---|
| B1, web Count | The field typed in capitals, and another spelling of the expected code was sent as that code. `b-02` or `LOC-B-02`, when it named another location, confirmed `B-02` | The field keeps the value as scanned and the server is asked about exactly that value |
| B2, phone Count | With a server list, another spelling or `LOC-` before the code still confirmed the bin | The list decides alone, by exact match. An empty list, or a code left out as ambiguous, confirms nothing |

- The phone route list and the server code are unchanged. Two database tests were extended to prove that each spelling names its own location.
- Without a list (an older server) the phone still knows only the code, in its earlier forgiving spelling. The current server always sends a list.
- Consequence: on a phone, `LOC-` before a code no longer confirms the bin. On the web the server still accepts it when no location has that exact name.
- Spaces around a typed value were still ignored on the web. Corrected in C2, below.

## Certification correction C2 (2026-12-29)

Web Count removed spaces around the value before asking the server, so ` B-02` confirmed `B-02` (CA-4). It now sends the value unchanged, with the
button and with Enter. A value with extra spaces is refused as the wrong bin; exact codes, overrides and addresses still work. The resolver and the
server are unchanged and compare exactly. Corrected, awaiting independent delta certification.

**Integrated acceptance gate: matched versions.** Phone Count needs no further correction against its paired server, which always sends
`location_scans`. Acceptance and release must therefore run the frontend and the backend from the same source version. A phone page on an older server
gets no list and falls back to the earlier matching of the bin's own code. This gate is open: it has not been run.

## What changed

- **One resolver** (`locationIdentity.service.ts`) accepts code, override or full address, exactly as written, and returns the internal code.
  Two locations behind one value give 409. Pick, Stow, Free Stow, Free Scan, Scan Info, Problem Bin and Receive already used it or now do.
- **Count, web:** asks the server which bin was scanned. It tells a wrong bin, an ambiguous label and a lost connection apart.
- **Count, phone:** a phone may not call the location lookup, and that boundary (GH-1392) is unchanged. The count lines a phone already reads now
  carry `location_scans`, the values that name the bin and no other. A shared value is left out, so it confirms nothing.
- **Problem Bin settlement and presence:** the screen turns an address into the code before the operation exists. The database guards are unchanged.
  An address that reaches settlement unresolved is refused, and nothing is written.
- **Collisions** (`assertCanonicalAddressesAvailable`): checked after the write, in the same locked transaction, for create, copy, new parent,
  override and the orphan repair, with everything beneath. Refusal `LOCATION_ADDRESS_COLLISION`, 409, rolled back. Suggested names skip addresses.

## Superseded assertions

| Test | Was | Is now | Why |
|---|---|---|---|
| `location-address-labels-mi-d24`, two places | address resolves to nothing | address resolves to `B-02`; a partial address still to nothing | CA-3 replaces MI-D25 |
| `location-address.mi-d22`, suggestion | `A-01-PICK-02-B-02` | `A-01-PICK-02-B-03` | `B-02` already answers to the first, and the server now refuses it (CA-5) |

Label assertions (encoded value, SCAN line) are unchanged and pass.

## Deviations

- The phone test in `phone-count-1392` was written after the phone correction, so it has no recorded failure before it. The first phone version called
  the location lookup and passed against a stand-in API, but a real phone session would have been refused. It was replaced, and the new test
  asserts the 403.
- One database failure in run 1 was incomplete data in a new test (unit without a printed label). Corrected; no assertion changed.
- The database tests ran from an isolated copy, because the worktree's own runner holds the GH-1396 fixture. Its containers were removed afterwards.

## Limits

- **Collisions that already exist** are not repaired. Such a value is refused when scanned until one location is changed. Not checked: real shop data.
- Rows written by direct SQL bypass the collision check; the resolver still refuses the ambiguous value.
- The orphan repair calls the check, but has no collision test of its own.
- Stow, and Free Scan's shared lookups, show an ambiguous label as not recognised. It is refused, but not explained.
- Choosing a product's display barcode compares with codes and overrides, not addresses (`wms.controller.ts`, two queries).
- Codes, overrides and addresses match exactly, including case, on the web and on phones.
- Not checked in a signed-in browser, on a real phone or with a printed label. The acceptance runtime was not refreshed.

## Rollback

Reverse `slice-1.patch`. Nothing is stored in a new form, so no data needs to change.
