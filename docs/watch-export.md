# Watch export: device tests

"For your watch" writes a stretch of route as a file a GPS watch can follow (`@lib/watch-export`, the web dialog in `src/web/trails/watch-export-ui.ts`).
This runbook holds what we have seen each brand do with those files, and how to test a brand.
The design, the research behind it and the full test checklist are in `plans/watch-export.md` (sections 2, 3 and 6).

**Nothing has been loaded on a watch by us yet.**
Every brand in `src/lib/watch-brands.ts` is `testedByUs: false`, so the dialog shows "Not yet tested by us" beside its steps.
The steps and the starting figures come from the makers' documentation and other hikers' reports (`plans/watch-export/research-*.md`).

## Results

One row per brand, updated in the same PR as the code a test changes.
"Checklist" names the items of `plans/watch-export.md` section 6 that cover the brand.

| Brand | Status | Tested on (watch, firmware, app and version, phone) | Date | Checklist | What we saw |
|---|---|---|---|---|---|
| Garmin | Not yet tested | | | A5-A13, B3-B4, D1-D9 | |
| COROS | Not yet tested | | | A5-A12, B1-B2, B5, E1-E3 | |
| Suunto | Not yet tested | | | A5-A12, F1-F2 | |
| Polar | Not yet tested | | | A13, G1 | |
| Apple Watch | Not yet tested | | | C1-C5, H1 | |
| Samsung Galaxy Watch | Not yet tested | | | A5-A12, B9, H1 | |
| Amazfit | Not yet tested | | | A5-A12, H1 | |
| Huawei | Not yet tested | | | A5-A12, B9, H1 | |
| Other watch | Not yet tested | | | | |

Section 6's B items need the phone's hand-off screen, which is not built yet (plan phase 1d), and its C items need an iPhone.
The web dialog covers every item that starts from a file: download it on a computer or in the phone's browser, then follow the brand's steps.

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
