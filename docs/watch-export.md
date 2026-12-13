# Watch export: device tests

"For your watch" writes a stretch of route as a file a GPS watch can follow (`@lib/watch-export`, the web dialog in `src/web/trails/watch-export-ui.ts`).
This runbook holds what we have seen each brand do with those files, and how to test a brand.
The design, the research behind it and the full test checklist are in `plans/watch-export.md` (sections 2, 3 and 6).

**Nothing has been loaded on a watch by us yet.**
Every brand in `src/lib/watch-brands.ts` is `testedByUs: false`, so the dialog shows "Not yet tested by us" beside its steps.
The one test so far (2026-12-13, below) reached the COROS phone app's import screen and Android's hand-off, and no further: no route was saved to a COROS account and none was synced to a watch.
That is not enough to set `testedByUs` for COROS or any brand.
The steps and the starting figures come from the makers' documentation and other hikers' reports (`plans/watch-export/research-*.md`).

## Results

One row per brand, updated in the same PR as the code a test changes.
"Checklist" names the items of `plans/watch-export.md` section 6 that cover the brand.

| Brand | Status | Tested on (watch, firmware, app and version, phone) | Date | Checklist | What we saw |
|---|---|---|---|---|---|
| Garmin | Not yet tested | | | A5-A13, B3-B4, D1-D9 | The FIT files pass the Garmin FIT SDK's integrity check (below); none has been on a watch or in Garmin Connect. |
| COROS | App import screen only; not saved to an account, not on a watch | No watch. COROS app 4.12.8, moto g86 power 5G, Android 16 | 2026-12-13 | A5-A12, B1-B2, B5, E1-E3 | The app opens the GPX as a route with its waypoints as numbered checkpoints; see "Phone app test, 2026-12-13". Saving the route and syncing to a watch are not yet tested. |
| Suunto | Not yet tested | | | A5-A12, F1-F2 | |
| Polar | Not yet tested | | | A13, G1 | |
| Apple Watch | Not yet tested | | | C1-C5, H1 | |
| Samsung Galaxy Watch | Not yet tested | | | A5-A12, B9, H1 | |
| Amazfit | Not yet tested | | | A5-A12, H1 | |
| Huawei | Not yet tested | | | A5-A12, B9, H1 | |
| Other watch | Not yet tested | | | | |

Section 6's B items need the phone's hand-off screen (plan phase 1d, tested below from its branch), and its C items need an iPhone.
The web dialog covers every item that starts from a file: download it on a computer or in the phone's browser, then follow the brand's steps.

## Phone app test, 2026-12-13

A dev build of the phone's "For your watch" screen (plan phase 1d) on a moto g86 power 5G, Android 16, with COROS app 4.12.8 installed and **not signed in**.
Two runs and a re-test after fixes, all on the same day; the files were Six Foot Track day 1 (7.9 km, six waypoints), the whole Te Araroa (seven files) and the whole CDT.
No watch was involved, and no brand's `testedByUs` changes.

### COROS app

- **Open with:** with COROS picked as the brand, "Open with…" on a GPX goes straight to COROS's route import screen, with no chooser.
  COROS showed the route under the file's course name ("SFT D1 Old Ford Reserve", 7.94 km).
- **Waypoints:** each `<wpt>` is shown as a numbered checkpoint with its name, between COROS's own Start and End.
  Names arrived cut to the file's 16 characters ("Therabulat Looko").
  COROS's import screen has no list of checkpoints, only map markers and a leg-by-leg stepper.
- **Identical positions are merged:** two waypoints written at the same coordinates arrived as one checkpoint (Katoomba was lost beside Pulpit Hill).
  This is why the library now gives every course point its own position; in the re-test all six arrived (1 Pulpit Hill, 2 Katoomba, 3 Six Foot Tk Info, 4 Norths Lookout, 5 Therabulat Looko, 6 Old Ford Reserve).
- **First point:** in the first run only one of the two waypoints at the start of the route showed.
  With the waypoints moved in off the first point, and apart from each other, both show (at 0.02 km and a further 0.01 km).
- **Last point:** the day's night stop sits on the file's last track point, and COROS shows it as the last checkpoint with 0.00 km to End.
  An earlier build left it short of the end, which COROS showed as a stray 0.06 km leg.
- **Multi-segment GPX:** a GPX with two `<trkseg>` is accepted as one route.
  COROS joins the segments with a straight line and adds two checkpoints of its own named "Waypoint" at the join.
  Tracknotes writes one file per continuous stretch, so its files do not do this.
- **Long files:** the last Te Araroa file (3,601 points, 337 km) opened with its named checkpoints.
- **Climb:** COROS works out its own climb from the file: ↑ 29 m and ↓ 515 m where Tracknotes says ↑ 41 m and ↓ 527 m for the same day.
- **FIT:** COROS does not read a FIT course handed to it: it opens an empty map at 0°, 0° with no route.
- **Not yet tested: saving the route to a COROS account, and syncing it to a watch.**
  "Save Route" takes a name, then fails with "Save Failed" because the app is not signed in.

### Android hand-off

- **Open with, GPX, no brand app targeted (Garmin picked):** Android's chooser listed the phone's five GPX handlers (COROS, FarOut, Avenza Maps, CalTopo, OsmAnd), and not Tracknotes.
  It offers no "Just once / Always".
- **Open with, FIT:** no app on the phone declares a FIT type, so the only type to try was `application/octet-stream`, and the chooser listed apps that cannot read the file (a podcast app, a wallet, COROS).
  The FIT card therefore no longer offers "Open with" (`WATCH_FORMATS.fit.openWith` is false): a FIT is shared or saved.
- **Share:** the share sheet opens for GPX and for FIT, and the receiving app sees the file under its name with `.gpx` or `.fit` (checked in Drive's upload box).
- **Save to device:** Android's folder picker refuses the Download folder itself and the storage root ("Can't use this folder").
  A subfolder of Download works after a permission prompt, and the saved file has the right name and size.
  The card says so before the hiker presses Save.
- **Saving twice:** a second save into the same folder was first named `name.gpx (1)`, which no app reads as GPX.
  It is now numbered before the extension (`…-watch-2.gpx`), and the result line names the file as saved.
- **Backing out of the picker** gives "Not saved: no folder was picked."
- **Coming back from COROS:** the cards are still there, with a line saying Tracknotes cannot see whether the file was imported.

### FIT files

- The phone's FIT files pass the Garmin FIT SDK's integrity check with no errors: Six Foot Track day 1 (264 records, 6 course points), the whole CDT from the reduced track (5,301 records, 50 course points) and from the full track (9,945 records, 50 course points).
- The two CDT files are byte-identical to the same export run on Node.
- From the app's reduced track, record distances first stepped by 100 m, so runs of records shared one distance and timestamp.
  The library now takes distances from positions on a coarse track; in the re-test every record's distance increases and the six course points are at six distinct positions.
- A course longer than about 1,193 hours (the whole CDT at 4 km/h is 1,204 h) has no lap total time: the figure does not fit the field.

### Whole CDT timing

- Garmin FIT from the full track (71,737 points cut to 9,945, within 62 m): about 24 s from the tap to the card on this phone, including a 3.5 MB track download.
  The spinner kept turning and Android raised no "not responding" box.
- The same export on Node took 1.8 s.
- From the reduced track (5,300 points) the card appeared in under half a second.
- The whole Te Araroa gave seven files (one per continuous stretch), each with its own buttons.

## Figures still to settle

These are the starting values of the dialog's budget fields (`WATCH_PRESETS` in `src/lib/watch-route.ts`).
Only Polar's track point counts are documented by the maker; a device test replaces the rest.

| Brand | Track points | Waypoints | Route name | Waypoint name | Settled by a test |
|---|---:|---:|---:|---:|---|
| Garmin | 10,000 | 50 | 15 | 15 | No |
| COROS | 5,000 | 199 | 24 | 16 | No |
| Suunto | 2,000 | 100 | 24 | 16 | No |
| Polar | 1,500 | 50 | 15 | 10 | Track points documented by Polar; the rest no |
| Other watch | 1,000 | 50 | 15 | 10 | No |

Other things the files assume until a watch says otherwise (`plans/watch-export.md` section 3, the items marked **[device]**):

- GPX `<sym>` names do no harm and may pick an icon.
- A trail break's edge (`gap`) reads well as a FIT `alert` course point.
- Macrons draw correctly, so "Plain letters in names" starts off for GPX; it starts on for FIT.
- A GPX with no times imports in Garmin Connect.

## Making test files

1. `npm ci && npm run sync:te-araroa && npm run build:trails`, then `npm run dev`.
2. Open a trail page (`/trails/<id>/`) and press **For your watch**, or open its plan page, add a few stops and use **Export > For your watch…** or a day card's **For your watch**.
3. Pick the brand, so the fields start from its figures, and note every field you change.
4. Download the file, or each file when the stretch crosses a route break.

Files worth testing, which match the samples section 6 names:

- A plain day: Six Foot Track, km 0 to 25 (`six_foot_track`, "Between two waypoints").
- A whole short trail: Six Foot Track, "The whole trail".
- A stretch cut by a route break: Te Araroa (`te_araroa`), any two waypoints either side of a ferry, which gives lettered files.
- A whole long trail: Te Araroa, "The whole trail", to see what the app and the watch do with the most points and waypoints the fields allow.
- For Garmin, the same day as **Garmin by USB cable (FIT)** with your own pace.
- A name with a macron (Te Araroa) and one in Japanese (`shikoku`), with "Plain letters in names" off and then on.

## Testing a brand

1. Work through that brand's items in `plans/watch-export.md` section 6, in order.
2. For each, write down what the app and the watch showed, not what was expected: the name as displayed, how many waypoints arrived and under which names and icons, the distance and climb, and anything refused or changed.
3. Record the watch model and firmware, the app and its version, and the phone and its OS version.
4. Keep the files you tested with until the PR below is merged, so a result can be checked again.

## After a test

In one PR:

1. Fill the brand's row in **Results** above, and correct **Figures still to settle**.
2. In `src/lib/watch-brands.ts`, rewrite the brand's `steps`, `fallback` and `models` to match what happened, and set `testedByUs: true` only when a Tracknotes file was followed on that brand's watch.
   The "Not yet tested by us" line then goes from the web dialog and the phone screen on its own (`watchBrandTestedNote`).
3. In `src/lib/watch-route.ts`, change the brand's `WATCH_PRESETS` row where the test showed a real limit, and its `basis` to say so.
   A hiker's stored fields are their own and are not rewritten: the new figures reach them through **Reset to the … figures**.
4. If the test settles a **[device]** decision (symbols, ASCII folding, GPX times, FIT through Garmin Connect), change the code it governs and mark the decision settled in `plans/watch-export.md` section 3.
5. Update `src/lib/watch-export.test.ts` where it pins the brand table.

A brand whose path turns out not to work stays in the list with steps that say so, or moves to `UNSUPPORTED_WATCHES`, so nobody hunts for a way that is not there.
