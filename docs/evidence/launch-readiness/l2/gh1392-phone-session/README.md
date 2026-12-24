# GH-1392 physical phone session: runbook and checklist

- **State:** prepared 2026-12-24, not run. Branch `feat/release-b`, HEAD `5dc58dd85` plus uncommitted work.
- **Purpose:** the owner tries pairing, Scan Info, Pick and Count on a real iPhone (Safari) and a real Android phone (Chrome).
- **Not covered:** security certification, the real production release, racks whose levels are stored as shelves (deferred).
- No product fixes during the session. Note what happens and go on.

## 1. The secure address

Phone browsers allow the camera only on a secure (HTTPS) page. `session.sh open` starts a temporary Cloudflare address that points at this Mac. No account or purchase is needed.

| Question | Answer |
|---|---|
| What can someone with the address reach? | The phone page, and the server calls a phone is allowed to make. The list is read from the product's own source. Sign-in, orders, team and everything else answer "Not found" |
| What data is behind it? | Invented test data in a throwaway database. No real shop, no Shopify, no order #1011 |
| Who can find it? | It has a random name and exists only between `open` and `close`. Do not post it anywhere |
| Who else sees the traffic? | Cloudflare carries it, including the test passwords |
| Why not the normal development server? | It hands out source files from this folder to anyone who asks. The session uses a built copy of the app instead |

The built copy differs from the product in one way: Pick and Count are opened for the phone. The product file stays closed.

The copy was built on 2026-12-24 with the owner's OK and is kept outside the project. **Opening the address (`open`) still needs the owner's OK.** Build the copy again only if the app's code changes first.

## 2. Set up (about 15 minutes, before anyone picks up a phone)

**You need:** the iPhone, the Android phone, this Mac on its charger, a printer, scissors, and six spots on a table to act as bins.

**Put the Mac on normal Wi-Fi, not on the iPhone's hotspot.** Otherwise cutting the iPhone's connection in step 8 cuts the Mac off too. On 24 December the Mac's address was in the range iPhone hotspots use.

Run from the repository folder, in this order:

```bash
docs/evidence/launch-readiness/l2/gh1392-phone-session/session.sh up
```

```bash
docs/evidence/launch-readiness/l2/gh1392-phone-session/session.sh open
```

1. `up` takes about 4 minutes. It prints where the labels and the sign-in details are (`~/.lasyncro/gh1392-phone-session/`). It stops by itself after 4 hours.
2. Print `labels.pdf` at **100%, not "fit to page"**. A bin label must measure 10.2 cm wide. The codes are the same every time, so one print can be reused.
3. Cut out the labels. Lay each bin label on its spot with its products (table below).
4. On the Mac, open `http://127.0.0.1:5491/login` and sign in as **Sam**. In a second browser, sign in as **Dana**.
5. If `open` is run again, the address changes. Make new codes after that.
6. Only if the app's code changed: run `session.sh bundle` before `open` (15 seconds).

### Test data

| Bin | Contents | Used for |
|---|---|---|
| A-01 | Bag 25, Beanie 60 | Pick |
| B-07 | Sweater 24, each with its own unit label | Pick, label required |
| C-03, C-04 | Mug 4, Bowl 3 | Sam's Count |
| D-05, D-06 | Mug 4, Bowl 3 | Alex's Count |

- **Dana** is the owner. **Sam** uses the iPhone, **Alex** the Android phone.
- Sam and Alex each start with one Pick (2 bags, 2 sweaters, 1 beanie) and one Count.
- More work: `session.sh pick Sam`, `session.sh count Alex`. The checklist uses eight Picks in all; there are sweaters for twelve.
- What the server recorded: `session.sh stock`, `session.sh result <pick>`, `session.sh counts`.

## 3. Checklist

Write **P** (pass), **F** (fail) or **–** (not tried). Do steps 1 to 13 on the iPhone, then on the Android phone.

**Before you start on the iPhone:** pair the Android phone as Alex (step 1), then put it down untouched and write down the time: ______. Step 14 needs it idle for more than 30 minutes.

iPhone model and iOS: ____________________  Android model, version and Chrome: ____________________

| # | Do this | Should happen | iPhone | Android |
|---|---|---|---|---|
| 1 | On the Mac choose **Use phone**. Scan the code with the phone's own camera app, once with the Mac in light and once in dark theme | The page opens without a warning and names the right worker. **Start** leads to the task list. Used codes are refused | | |
| 2 | Tap **Start camera** and refuse permission. Then allow it in the browser and try again | It says camera access is off and how to allow it. After allowing, the picture appears | | |
| 3 | Scan Info: mug, a sweater label, a bin, the unknown label | Mug shows 8 in stock. The unknown label is not found. No label is taken for another | | |
| 4 | Scan 5 product cards and 5 small sweater labels at 10 to 25 cm, then two of them in dim light | Each is read within about 2 seconds, never as a different code. Slow ones: ____ | | |
| 5 | Count, first bin: hold the mug card still for 10 seconds. Then take it away and show it again, 10 times | Holding adds 1. Each new showing adds 1. Total after: ____ (expect 11) | | |
| 6 | Finish the Count: correct the mug to 4, **Type a number** for the bowl (3), **Finish count** | The correction is kept. `counts` shows 4 and 3. No screen ever tells you the expected number | | |
| 7 | Pick: scan the wrong bin first, then the right one. Take 2 bags, 2 sweaters (scan the same sweater label twice), 1 beanie. **Finish picking** | Wrong bin and repeated label are refused. The map lights the right bin, then the product picture shows. `result` shows 2, 2 and 1 | | |
| 8 | New Pick. Switch on airplane mode, press **Confirm**, wait, switch it off, press **Try again** | It never says saved while offline. `result` shows each item once | | |
| 9 | With the camera on: lock the phone for a minute, switch apps, reload the page, close and reopen the browser | The camera is off and needs a tap. Confirmed work is still there. Nothing is recorded twice | | |
| 10 | Report a problem: confirm 1 of 2 bags and report 1 missing | `result` shows 1 picked and 1 missing. The missing bag stays reserved (known, GH-1240) | | |
| 11 | Look at every screen in light and dark, and with large system text. Use one hand, and gloves if you have them | No scrolling during a task. Nothing sits under the notch, the home bar or the keyboard. Buttons are easy to hit | | |
| 12 | Sound on, sound off, and the iPhone mute switch. Turn on VoiceOver or TalkBack for one bin and one item | Success and refusal sound different. Android vibrates; the iPhone does not (Safari cannot). Buttons are read aloud with sensible names | | |
| 13 | You page: **Stop using this phone**, then **Stop** | "This phone is signed out". The old page can do nothing more | | |

**When you move to the Android phone, do this before anything else on it:**

| # | Do this | Should happen | Result |
|---|---|---|---|
| 14 | Pick up the Android phone that has been idle for more than 30 minutes | "Your phone session ended", and it says how to go on. Now pair it again and do steps 1 to 13 | |

**Both phones together.** Pair each phone again if needed.

| # | Do this | Should happen | Result |
|---|---|---|---|
| 15 | iPhone: start a Pick and save one item. Mac: open the same Pick and choose **Continue here** | Before: the Mac shows that a phone has it. After: at its next save the phone says "This task moved to the computer", and that save is not recorded. The saved item is kept. (Until then it can still check a bin, which records nothing) | |
| 16 | iPhone has a Pick open. Pair the Android phone as Sam and open the same Pick | "This task is on another phone. Take it back on the computer first." | |
| 17 | Dana: **Use phone**, choose Alex, **Show code**. On the phone type a wrong password, then the right one | Wrong is refused with the tries left. Right leads to **Start**. The keyboard does not hide the field or button | |
| 18 | Run `session.sh pick Sam`. On the Mac, as Sam, open that Pick, choose **Start Picking**, then **Continue on phone**. Start it on the phone and stop at the first bin. Then run `session.sh cancel <pick>`: the customers cancel all its orders | Within a moment of the next action the phone says "This task was cancelled". `stock` shows its units free again | |

### Already known: do not report again

- **F1.** After the last item of a Pick, "Picked 2" is not shown. The save is correct.
- **F2.** On narrow phones with large text, "Start camera" and "Type a number" break over two lines, and the Scan Info sheet scrolls a little.

### Proposed rule for judging (the owner decides)

- **Blocks launch:** wrong stock, a save recorded twice or lost, a wrong label accepted, someone else's work visible, or pairing or camera that does not work on one of the phones.
- **Can wait:** wording, spacing, or a slow scan that still succeeds.

If something blocks launch: take a screenshot, note the time and step, run `session.sh stock`, and stop that phone's run.

## 4. Finish

```bash
docs/evidence/launch-readiness/l2/gh1392-phone-session/session.sh stock
```

```bash
docs/evidence/launch-readiness/l2/gh1392-phone-session/session.sh counts
```

```bash
docs/evidence/launch-readiness/l2/gh1392-phone-session/session.sh down
```

Save the results first: `down` closes the address and deletes the test database, containers and passwords. It must end with `TEST_DB_CLEANUP_OK` and "left: 0 containers, 0 volumes, 0 networks".

Plan about 90 minutes: 15 to set up, 25 for each phone, 15 for both together, 10 to finish.

## 5. What was checked while preparing

Evidence class `SIMULATED_TEST`: on this Mac only, with the built copy, the real server, a throwaway database and a simulated camera. No phone was used and nothing was opened to the internet. Results: [check-result.txt](check-result.txt). Screens: [screens.png](screens.png).

| Part | State |
|---|---|
| Built copy of the app | Works. No keys, passwords or source maps in it. The product file stays closed |
| Steps 1 to 3, 5 to 8, 10, 13 and 15 to 18 | Worked with the simulated camera. All 10 repeat scans counted |
| What the secure address lets through | 20 forbidden requests refused with the built copy behind it. Nothing the phone page needs is refused |
| Pairing codes | 25 of 25 read by Apple's own decoder, from the picture, not through a camera |
| Printable labels | All 36 codes read from the drawn sheet. Not printed |
| First opening on a phone | 33 files, 3.1 MB, about 0.9 MB when compressed. It includes parts of the computer app (known limit). The scanner loads only when the camera starts |
| `up` and `down` | Work; the database is dropped and nothing is left behind |
| `open` (Cloudflare address) | **Not run.** Needs the owner's OK |
| Steps 4, 9, 11, 12 and 14 | Only a real phone, or more time, can show these |

**If the secure address does not work:** the Mac can serve the page on the local Wi-Fi with its own certificate. Both phones then show a warning to click through, and this has not been tried.
