# Release D, MAP-05 Package 2, slice 3: spatial grouping

Same-session evidence (`SAME_SESSION_VERIFY`), 2026-12-29, branch `feat/release-d` on `d01d75493`, uncommitted. **No independent review; a migration needs one.**
Rules S3-1 to S3-5: decision contract, "Storage for S2-1".

| File | What it shows |
|---|---|
| `red-integration.txt` | Database and API contracts on the old source: 23 failed, 1 passed (an unknown rack already gave 404) |
| `red-editor.txt` | Editor contracts on the old source: 7 failed, 35 passed (33 older ones and 2 that only check the control is absent) |
| `integration-run-1-failures.txt.gz` | First run after the change: 9 failed, 124 passed. Causes below |
| `green-integration.txt.gz` | Final source, seven suites in a throwaway PostgreSQL 16 database: 134 passed |
| `green-editor-focused.txt`, `green-contract.txt` | The editor contracts (42) and the plan contract (38) |
| `editor-full-run.txt`, `green-page-suites.txt` | All 38 floor-planning suites on the final source: 662 passed, 21 failed in two page suites because their stand-in for the hooks file lacked the new hook. With that name added, those 21 pass |
| `tsc-web.txt`, `tsc-web-source.txt`, `tsc-backend.txt` | Backend 0 errors. Web 20: the known 19 and one because the ignored build output of the module predates the new prop. Checked against the module's source: the known 19 |
| `browser.txt`, `s3-*.jpg` | Real editor, desktop and phone, light and dark: group, move together, move alone, failed save |
| `harness/` | The browser scripts; made-up layouts and a stand-in for saving |
| `source-fingerprints.txt` | SHA-256 of the changed files |

**What the first run found**

- The foreign key was checked at commit. That would stop a later migration that writes a location and then alters the table. It is now checked at once, after the release trigger; a test covers it.
- The guard trigger named `rack_level`, which blocked the accepted rollback of 0268. It no longer does; that test is unchanged by this slice.
- The 0229 migration test rebuilds a table from before 0229 and has to remove newer objects first, as it already did for 0251. One line was added for 0298; its assertions are unchanged.
- Two mistakes in the new tests: a location role that cannot be copied, and groups of other tests that were still in use.

Two expectations in the new editor tests were also corrected before RED was recorded: a shelf position opens its rack (09.4), and a drag moves everything that is still selected.

**Limits:** not checked in the signed-in page, in a shared database or against the production PostgreSQL version. The browser check uses a stand-in for saving; saving and reloading are proven through the real API in the integration tests.
