# MAP-05 P6-A, correction C1 (2026-12-30)

**Status: corrected locally, uncommitted, returned for independent delta certification.** Rules: map decision contract v1.44, P6-4, P6-6 and P6-9. Evidence class: `SAME_SESSION_VERIFY`; browser `SIMULATED_TEST` (stand-in API, not signed in). No migration, API, permission, geometry or camera rule changed.

| Finding | Cause | Correction |
|---|---|---|
| P6-4: red faded on an obstructing rack | The mark was drawn inside the faded group, at 0.2 | Red marks of a faded rack, of one level or on the ground are drawn beside that group, once, at full strength. Also where a search or filter dims the rack |
| P6-6: exact level | A zone filter hid the rack of the level, the Bins layer hid everything, and a search elsewhere dimmed it | The link shows the rack and its layer again; other filters stay. The selected level and its rack are never dimmed |
| P6-6: no place on the map | Redirect to Floor Planning; an unplaced selection dimmed the whole map | Details open on Overview with the placement stated. Nothing is drawn or dimmed for it |
| Blue in the light theme | `--space-azure` #1FA8FF reaches 2.1:1 on the map floor | #0B84D8 in light, at least 3:1 on floor and shelf. Dark already passes and is unchanged. Two fixed blue operator dots now use the token. Blue stays still |

## Results

- **RED** (`red.txt`): 12 failed, 55 passed. The blue case failed there for a wrong reason: the test could not read one colour format. After repairing the test it was run again with the old colour: 2.12:1 (`red-blue.txt`). The case of an inactive level in a placed rack was added with the correction and has no RED.
- **GREEN** (`green.txt`): 137 suites, 1805 passed, 1 failed: `ProblemCenterPage.role-composition-gh1222`, the same case as before C1.
- **Assertion replaced:** `visual-semantics-map01`, "a search marks its results", required the red mark to fade in a search. It now requires red to stay and other work to fade.
- **Types:** shared 0, floor planning 0. Web reports 20 against the local build of floor planning (`tsc-web.txt`): the new `placement` property is not in that older `dist`. Against types made from the current source it reports the 19 of the baseline (`tsc-web-current-types.txt`). `dist` was not rebuilt here.
- **Browser and speed:** `browser-c1.txt`. Camera, pulses, keyboard, roles and plans as before C1.

## For the reviewer

- `--space-azure` also colours work in progress in Warehouse Operations and the opening count, and a password meter; they get the darker blue in the light theme too.
- A code that the layout does not hold still selects nothing.
- Pictures: `red-*` before and after, `blue-*`, `search-*`. The pictures one folder up show the state before C1.
- `c1.patch` is the difference against P6-A as returned. `fingerprints.sha256` covers P6-A with C1; the list one folder up is the state before C1.
