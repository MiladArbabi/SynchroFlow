# Release B scope proposal and backlog reconciliation (2026-12-22)

**Status: RATIFIED WITH AMENDMENTS 2026-12-22.** The authoritative scope and order are item 5 of
"Owner-ratified roadmap" in [the milestone ledger](milestone-ledger.md). Where the tables below
differ (order, D5, activation events), the ledger wins. The analysis is kept as the basis. "Release C" below means Release D since 2026-12-24. Owner decisions of 2026-12-24: #1050, #1081 and #1259 (B2) are deferred to Release D, and D4 (B3) is conditionally deferred.

Filter: does leaving it unresolved materially threaten security, inventory truth, financial integrity, Shopify compliance or a critical merchant workflow? Evidence is from issue text and a source check at `5dc58dd85` unless a row says otherwise. Only the items under "evidence" were checked against source; the rest are classified from their titles and summaries.

## Minimal Release B

| Step | Work | Required | Review blocking | Evidence |
|---|---|---|---|---|
| B1 | AMD-1 (#1387), then AMD-2 (#1388) | REQUIRED | YES | Reproduced in production; scope already ratified and frozen |
| B1 | D6 `orders/fulfilled` rejected | REQUIRED: corrected, with review settlement | YES | Corrected 2026-12-22 and 2026-12-23 (GH-1391), uncommitted. Independent review outstanding; see the ledger, "Release B: D6 review settlement", which also records an AMD-1 erasure defect found then, corrected 2026-12-23 in migration 0285 (GH-1387) |
| B2 | #1024 paid draft orders | REQUIRED: live acceptance only | Draft-specific defect not established; pre-certification acceptance passed 2026-12-24, post-deployment fulfilment outstanding | Owner, 2026-12-23; see the ledger, "Release B: GH-1024 paid draft orders". No recovery implementation authorized |
| B2 | #1234 one approval could cover other short lines | REQUIRED: confirmed and corrected | YES | Reproduced on a real database and corrected 2026-12-23, uncommitted. Independent review and release outstanding; see the ledger, "Release B: GH-1234 line-level shortage approval" |
| B2 | #1050, #1081, #1259 | REQUIRED to prove | NO | Old reports; not re-verified |
| B3 | D1 false registration failure, D2 registration recovery not running | REQUIRED | YES | Ledger L2-D; owner-approved for Release B |
| B3 | D4 overage delivery not running | REQUIRED | YES | No dispatcher starts in production; Help says usage is billed |
| B3 | D5 false stall warning | NOT REQUIRED | NO | Owner approved it earlier; recommend moving out unless it shares code with D2 |
| B4 | Smartphone: one real-phone browser pass of receive, stow, count, pick, pack | REQUIRED | NO | Camera scanning exists only in Pick (`BarcodeScanSurface` has one user). Fix only what blocks the loop |
| B5 | Activation events: location chosen, warehouse mapped, opening count done, first pick, first pack | NOT REQUIRED | NO | Fails the filter. Recommended as a small last slice; analytics is already on in production |

Not in Release B: CI/CD Milestone B, native app distribution (not treated as a submission prerequisite), #1289, #1340, #1277 and #1202 (appear fixed), #1072 (new installs are covered; 6 installed test shops still use the legacy model).

## Sequence

1. Probe B2 (read and disposable tests only) and find the D6 cause. This fixes the scope before code.
2. AMD-1, then D6, then AMD-2.
3. Confirmed B2 items.
4. D1, D2, D4.
5. Phone pass and its fixes, then activation events.
6. One independent review for inventory and money changes, one certification, one deployment.
7. Production acceptance, then repair order #1011 and historical line IDs as a separate authorized operation.

## Duplicates and overlaps

| Issues | Recommendation |
|---|---|
| #1210, #1229 | Same blank-load finding: keep #1229 |
| #1169, #1195 | Same Problem Bin banner: keep #1195 |
| #1163, #1187, #1355 | Opening inventory progress: fold into #1355 |
| #1099, #1199 | Location barcode: keep both, plan together |
| #1141, #1262 | Roadmaps superseded by the launch roadmap: close or mark deferred |
| #1254, #1255, #1305 | Titles say ACTIVE; the launch roadmap supersedes that: mark deferred |
| #1282 | Completed: closed with this release |

## All 164 open issues at audit time

**Release B core: order and webhook integrity** (2): REQUIRED; App Review blocking YES. Release B, B1.
#1387 #1388

**Release B: intake, correctness to prove first (one bounded RED each)** (2): REQUIRED; App Review blocking YES. Release B, B2; drop if the probe shows it is safe. #1024 audited 2026-12-23: defect not established; pre-certification acceptance passed 2026-12-24; stays open for the post-deployment fulfilment. #1234 confirmed and corrected 2026-12-23; stays open for independent review and release.
#1024 #1234

**Release B: intake, correctness to prove first (one bounded RED each)** (3): REQUIRED; App Review blocking NO. Release B, B2; drop if the probe shows it is safe.
#1050 #1081 #1259

**Billing umbrella (carries D1, D2, D4, D5)** (1): REQUIRED; App Review blocking YES. Keep open; D1, D2, D4 in Release B.
#1065

**Likely already fixed: verify acceptance and close** (6): NOT REQUIRED; App Review blocking NO. Close after the owner confirms.
#1072 #1102 #1145 #1202 #1235 #1277

**Release A acceptance still open** (3): REQUIRED; App Review blocking YES. Parallel acceptance; no new work unless it fails.
#979 #1372 #1381

**Mandatory before submission (Release C)** (4): REQUIRED; App Review blocking YES. Release C.
#1138 #1369 #1370 #1379

**Verify inside the reviewer journey (Release C)** (8): NOT REQUIRED; App Review blocking NO. Check during #1138; promote only if it reproduces.
#1125 #1126 #1173 #1203 #1210 #1218 #1229 #1341

**Smartphone** (5): NOT REQUIRED; App Review blocking NO. #1289 and #1340 deferred; Release B phone acceptance covers the web loop.
#1233 #1289 #1331 #1338 #1340

**Deferred inventory, safe direction (holds or blocks rather than corrupts)** (9): NOT REQUIRED; App Review blocking NO. Post-launch; owner already deferred several.
#1091 #1096 #1104 #1212 #1240 #1373 #1375 #1377 #1378

**CI, release, test and developer hygiene** (17): NOT REQUIRED; App Review blocking NO. Post-launch (CI/CD Milestone B and later).
#1064 #1074 #1118 #1131 #1151 #1174 #1194 #1204 #1205 #1232 #1236 #1244 #1249 #1250 #1342 #1347 #1362

**Security hardening and observability** (5): NOT REQUIRED; App Review blocking NO. Post-launch; reopen on new evidence.
#1220 #1225 #1251 #1252 #1265

**Paused or retired product areas** (7): NOT REQUIRED; App Review blocking NO. Post-launch.
#1030 #1066 #1067 #1116 #1117 #1142 #1146

**Docs** (3): NOT REQUIRED; App Review blocking NO. Ride with the next documentation change.
#1181 #1200 #1292

**Post-launch product and UX** (89): NOT REQUIRED; App Review blocking NO. Post-launch.
#988 #1005 #1054 #1056 #1063 #1075 #1077 #1078 #1079 #1080 #1082 #1084 #1087 #1093 #1094 #1095 #1097 #1098 #1099 #1105 #1106 #1107 #1110 #1112 #1113 #1114 #1115 #1119 #1120 #1121 #1122 #1123 #1134 #1141 #1144 #1148 #1154 #1155 #1157 #1161 #1162 #1163 #1167 #1169 #1170 #1178 #1182 #1185 #1187 #1195 #1196 #1197 #1199 #1211 #1213 #1214 #1217 #1228 #1241 #1248 #1253 #1254 #1255 #1261 #1262 #1282 #1287 #1304 #1305 #1317 #1318 #1328 #1330 #1332 #1334 #1335 #1336 #1337 #1339 #1350 #1354 #1355 #1356 #1357 #1376 #1382 #1383 #1384 #1385
