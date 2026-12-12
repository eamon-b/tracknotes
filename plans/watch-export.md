# Watch export

Status: the decisions in sections 3 and 4 are approved; phase 1a (`src/lib`: `watch-route`, `fit-course`, `watch-gpx`, `watch-export`, `watch-brands`) and phase 1b (the web's "For your watch" dialog, `src/web/trails/watch-export-ui.ts`) are implemented, and no file has been loaded on a watch.
The POCs cited below (`poc/watch-export/`) stay on the research branch and are not part of the repository.
Decisions marked **[proposed]** need the maintainer's approval before implementation; those marked **[device]** are provisional until the test plan in section 6 settles them.
Sources: `plans/watch-export/research-garmin.md` (RG), `research-coros-suunto-polar.md` (RCSP), `research-other-brands.md` (ROB), `codebase-survey.md` (CS), and the POCs in `poc/watch-export/` (`fit/`, `core/`, `mobile-handoff/`).
URLs are in those files and are repeated here only in section 7.

## 1. Summary

Hikers want the route on their wrist: a line to follow, an off-course alert, and the next water or hut counted down.
We build a "For your watch" export on web and phone that writes one watch-sized file per day, per section or per stretch of trail, and hands it to the watch vendor's phone app.
Priority is Garmin, then COROS, Suunto, Polar, then everything else.
No vendor lets us push a route without a partner agreement, so phase 1 is a well-made file plus the shortest hand-off each platform allows and per-brand instructions.
Phase 2 adds one-tap "Send to Garmin / Suunto / COROS" through partner APIs, if the applications in section 7 are accepted.
The phone cannot export a navigable track today because its bundled trails are thinned to about 5,000 points; section 4 fixes that and is a precondition for the phone half.

## 2. What we learned

Nothing below was tested on a watch.
"Verified" means read in the vendor's own documentation or, for COROS on Android, in the installed app's manifest; "reported" means forums, press or third-party help pages.

| Brand | Best path today | Formats | Limits | Waypoints | Verified | Unverified |
|---|---|---|---|---|---|---|
| Garmin | "Open with" Garmin Connect on Android, share sheet on iOS, else Connect web Courses > Import; USB copy to `GARMIN/NewFiles` is the most faithful | GPX, FIT, TCX (TCX loses course points) | No published point limit, lag reported above 10-14k points; course points capped at 50 (older) or 200 | GPX `<wpt>` within about 35 m of the track become course points; only FIT carries typed icons | FIT profile and course point enum, Courses API tiers, OAuth flow | Every import behaviour, every limit, iOS share sheet, `<sym>`/`<type>` mapping |
| COROS | "Open with" COROS (Android) or "Copy to COROS" (iOS), then a manual "Sync with your watch" | GPX (KML by manifest; FIT not documented) | 10-30 routes on a watch; under 200 waypoints advised for DURA only | `<wpt>` become checkpoints; arrival notice may read "Check point N" | Android intent filters (4.12.8), GPX import flow | Point limits, icon mapping, multi-segment tracks, Hike-mode alerts |
| Suunto | Save the file, then Suunto app > Map > + > Import route, then "Use in watch" | GPX only | 10-15 routes on a watch; nothing published on points | `<wpt>` must sit exactly on a track point; icon from `<type>` (documented list) | Route API's GPX handling and type list, in-app import steps | Whether in-app import matches the Route API, share-sheet support, point limits |
| Polar | Flow website > Favorites > Import route, then add it in the Flow app | GPX, TCX | Resampled to 500 points (older) or 1500 (Grit X2, Vantage V3/M3); 100 favourites | Assume dropped | The 500/1500 figures, web import, no route API | Waypoints, phone-browser import |
| Amazfit (Zepp) | "Open with" Zepp | GPX, TCX, KML | None published | Unknown | Import flow | Everything else |
| Samsung, Huawei | Save to device, then the health app's own file picker | GPX (Huawei also KML, TCX) | Samsung: Watch5 Pro and Ultra only | Unknown | Import flows | Limits, waypoints |
| Apple Watch | No native import; a third-party app (WorkOutDoors, Footpath, Gaia) through the share sheet | GPX | Unknown | WorkOutDoors keeps them | No Apple API carries a planned route | Which apps appear in the sheet |
| Pixel Watch, Wahoo RIVAL, Xiaomi | None | - | - | - | - | Treated as unsupported |

Other findings that shape the design:

- GPX is the only format every brand takes, and only Garmin documents FIT (RCSP summary, ROB "What the route file should look like").
- Garmin Connect's FIT course import was reported broken from early July 2026 ("Invalid course" on Edge units), with no fix recorded; FIT by USB is unaffected (RG 1c, 4).
- A file for Garmin Connect must hold exactly one `<trk>`; a multi-track file imports only its first track, and the treatment of several `<trkseg>` is unknown (RG 4).
- Nobody sends a long trail as one course; per day and per section are the shapes in use (RG 5).
- Strava cannot create a route by API, Komoot is partner-only and paywalled, Polar AccessLink is read-only (ROB, RCSP).
- On Android "Open with" (`ACTION_VIEW`) is the hand-off that works; today's Share button sends `ACTION_SEND`, which only COROS is known to accept (mobile-handoff README).
- A day's slice is cheap everywhere (the densest day fits 500 points within 3.6 m), and a whole long trail is not navigable in one Polar-sized file (core README, Results).
- The CDT, Te Araroa and Hume and Hovell source tracks are themselves sparse (single steps of 1.7 to 10 km), which no export setting recovers (CS 2.2).

## 3. Decisions

### Format

- **[proposed] GPX is the default for every brand, Garmin included.**
  It is the only format all of them take, Connect turns near-track `<wpt>` into course points since about July 2025, and the FIT import path has an open bug report.
- **[proposed] FIT is offered for Garmin only, labelled "Garmin by USB cable (FIT)", beside the GPX.**
  It reaches the watch byte for byte, with typed icons and exact distances, and is what a Connect IQ app would need later.
  It is not offered for Connect import until a device test shows the July 2026 bug is gone, and never for other brands unless a device test shows they read it.
- **[proposed] No TCX.**
  It strips course points on Garmin, caps names at 15 and 10 characters, and is twelve times the size of FIT; `poc/watch-export/fit/gpx-tcx.ts` stays a POC.
- **[proposed] The watch GPX is its own writer**, not `planToGpx` or `buildGpx`: exactly one `<trk>` with one `<trkseg>`, `<ele>` on every point that has one, no `<time>`, each `<wpt>` at the exact coordinates of a track point with Suunto's word in `<type>` and a Garmin symbol name in `<sym>`, and one `<link>` to the trail page in `<metadata>`.
  All text goes through `xmlText`.
  The existing plan GPX and trail GPX stay as they are (they are the archive and planning exports) and gain a line saying they are not meant for a watch.

### Slicing

- **[proposed] The unit is a km range on the trail the caller already oriented and spliced** (web `activeTrail()`, phone `usePlanRoute().trail`), exactly as `planToGpx` takes it; the export never reverses, splices or reads a stored km.
- **[proposed] Ranges offered:** one plan day, several consecutive plan days, one resupply leg, between two waypoints the hiker picks, and the whole trail.
- **[proposed] Per-day export exists only from the hiker's own plan.**
  With no plan the choices are "between two waypoints" and "whole trail"; the app never invents days.
- **[proposed] The whole trail stays available but is labelled as unsuitable for navigation on long trails**, with the measured error shown ("simplified to 1,500 points, up to 308 m off the track") instead of a refusal.
- **[proposed] One file per press on the phone** (`Sharing.shareAsync` takes one file); the web may download a range's files one after another.
  A zip of many days is left for later (open question 5).
- **[proposed] The off-route walk to a stop is not part of the course.**
  The course point sits at the turn-off and its description gives the distance off route; the export screen says the day card's distance includes that walk and the watch's will not.

### Route breaks

- **[proposed] A route break is always a file boundary: one file per continuous stretch.**
  A ferry is never a line the watch measures or navigates, which is the hard rule, and one `<trk>` with one `<trkseg>` is the only GPX shape known to import on Garmin.
  A range cut by a break gives lettered files (`TA D12a`, `TA D12b`), each with the full budget.
- The FIT encoder's `gaps: 'timer-events'` mode stays in the code as a device experiment only and is not reachable from the UI.
- Simplification runs per stretch, so both edges of a break always survive.
- Header distance and climb in a file come from the trail's own figures for that stretch (`calculateElevationBetween`), not from summing the thinned points.

### Budgets and presets

- **[proposed] The hiker picks a watch brand once per device; the brand sets the initial values of three visible, editable fields: track points, waypoints, and name length.**
  The brand, and any figure the hiker changes, are kept per device (web `tracknotes:watch-export` in `watch-export-prefs.ts`, one record for the browser; phone `plan-inputs-store`), never in the synced `PlanDocument`, and never guessed from installed apps.
- **[device] Initial values** (from `WATCH_PRESETS` in the core POC; only Polar's point counts are vendor-documented):

| Preset | Track points | Waypoints | Course name | Waypoint name | Basis |
|---|---:|---:|---:|---:|---|
| Garmin | 10,000 | 50 | 15 | 15 | Lag reported above 10-14k; 50 on older watches. The screen notes that newer watches take 200. |
| COROS | 5,000 | 199 | 24 | 16 | "Fewer than 200 waypoints" (DURA); the rest assumed. |
| Suunto | 2,000 | 100 | 24 | 16 | Nothing published. |
| Polar | 1,500 | 50 | 15 | 10 | Documented; a "Grit X / Vantage V2 and older" switch sets 500. |
| Other watch | 1,000 | 50 | 15 | 10 | Under every known limit. |

- The POC's `garmin-safe` and `garmin-modern` presets collapse into the one Garmin row, because the difference is one editable field.
- The point budget is hard (`simplifyToBudget`), unlike `simplifyToTarget`; the screen shows points in, points out and the measured maximum error.
- The screen also shows the longest gap between source points in the range, as a fact with no threshold: how far is too far is the hiker's judgement.

### Waypoints

- **[proposed] Only on-route waypoints (`trail.waypoints`) become course points, each placed on the track point where the route passes it (`trackIndex`).**
  Suunto needs an exact match, Garmin Connect drops anything further than about 35 m, and a FIT course point is on the course by definition.
  `offTrailWaypoints` and POIs are never read; a POI option is not part of this plan.
- **[proposed] Type filter:** a visible checklist of the types present in the range, with `waypoint` (unclassified) and `milestone` unticked initially (`DEFAULT_EXCLUDED_WAYPOINT_TYPES`), 611 of about 2,230 bundled waypoints.
- **[proposed] Cap:** when more pass the filter than the cap, whole priority tiers are kept and the overflowing tier is thinned evenly along the route.
  The initial order is plan stops, water, resupply and trail breaks, huts and camps, trailheads and crossings, junctions, scenery, then the rest.
  The screen says what was left out ("20 of 35: 15 mile markers left out"); the hiker changes the result through the checklist and the cap, and a reorderable priority list is not built in phase 1.
- A place the plan names (night stop, resupply stop) is always included and keeps its own symbol; a stop that is no waypoint gets a course point at its km.
- The screen says once that a watch may drop or rename waypoints, so the watch is not the record of where water is.

### One mapping, one design (resolving the POCs)

- **[proposed] `watch-route.ts` (core POC) produces format-neutral pieces and writers only serialise.**
  `poc/watch-export/fit/tracknotes-course.ts` is deleted: its slicing, break re-basing and `COURSE_POINT_FOR_WAYPOINT` table duplicate the core.
- `WAYPOINT_SYMBOLS` in `watch-route.ts` is the single table (FIT type, FIT legacy type, Suunto `<type>`, GPX `<sym>`), a `Record` over `WaypointType` so a new type fails to compile until mapped.
  The two POC tables already agree on every FIT row; the core's wins because it also carries the Suunto and GPX columns and the plan-stop rows.
- `fit-course.ts` keeps the encoder, the `COURSE_POINT_TYPE` enum and `legacyCoursePointType`; the core's legacy column is checked against that function by a test, so the two cannot drift.
- Where the POCs differ, the core's behaviour wins:
  - Slice ends are interpolated at the exact km (core), not cut at the nearest existing point (FIT POC), so consecutive days share an endpoint.
  - Course points are always on the route; the FIT POC's `snapToRoute: false` option is not exposed.
  - Other people's type words (`spring`, `supermarket`) take the water and resupply rows through `isWaterWaypoint`/`isResupplyWaypoint` (core); the FIT POC mapped them to generic.
  - Names are shortened by the core (`shortenName`, `courseName`) to the preset's length; the encoder only enforces what the field can carry (47 and 31 bytes), and its 15-byte default goes.
- **Turn-offs:** every `-access` type gets the plain turn-off symbols (FIT `generic`, Suunto `Crossroads`), decided by `isAccessWaypoint` before any other lookup, so a `water-access` is never water; `baseWaypointType()` is used for cap priority only.
  This overrides the research notes' suggestions (`navaid`, or the served place's icon).
- **Town** is FIT `service` and **resupply** is `store`, as both POCs chose, over the Garmin note's "store or food".
- **`gap`** (a trail break's edge) is FIT `alert` **[device]**; `transport` or `info` may read better.
- **[device]** The `<sym>` column is from memory and unverified; it ships only if a device test shows it does no harm.

### Timestamps and pace

- **[proposed] GPX carries no times.**
  Connect's course importer and the other brands take a plain planned track, and a time is a pace claim.
  If the test plan shows Connect's mobile import needs them, GPX follows the FIT rule below.
- **[proposed] FIT is always timed, from the hiker's own pace, and the writer has no default.**
  Garmin's course document requires timestamps; the encoder takes `timing.elapsedSeconds` from the shared day calculator's time index when exporting a plan day, else `timing.speedKmh` from the hiker's `baseKmh`.
  Where there is no pace on the device (the trail page with no plan inputs), the FIT option shows an empty, required pace field.
  The screen says the watch's ETA and Virtual Partner come from that figure.
- The start time is passed in by the caller (an injected clock, as `planToIcs` does), so output is reproducible.

### Names

- **[proposed] The distinguishing part goes first:** `TA D012 Ōtaki→Waikanae`, stepping down to `TA D012 Waikanae` and `TA D012` as the limit tightens; the day number is zero-padded to the plan's day count so a watch's list sorts.
- The prefix is `config.shortName` when at most 5 characters, else the name's initials.
- File names follow the course name through one widened `planExportFileName` (`'gpx' | 'ics' | 'fit'`, plus a suffix).
- **[device]** ASCII folding (`Ōtaki` to `Otaki`) is an option that starts off for GPX and on for FIT until a watch shows macrons draw correctly; a name with no Latin letters is never folded to nothing.
- Duplicate short names after cutting get a numeric suffix.

## 4. The phone's coarse track

### The problem

- `scripts/build-mobile-trails.ts` thins every bundled trail to about 5,000 points (`TARGET_POINTS`), and an import is thinned to the same budget (`IMPORT_TARGET_POINTS`).
- That is 1.1 points per km on the CDT and 1.5 on Te Araroa: a 25 km day exported from the phone is about 28 and 38 points, with gaps up to 11.8 km (CS 2.2).
- The existing phone plan GPX ("Share GPX") already has this problem, and nothing on the screen says so.
- The web is unaffected: it reads the full track from `public/data/generated/<id>.json`.

### Options

| Option | For | Against |
|---|---|---|
| A. Fetch the web's full `<id>.json` from the site at export time | No new build output | 2 to 16 MB a trail (it carries POIs, display points and descriptions); not versioned against the phone's over-the-air copy, so km can disagree with the plan's; needs signal at export time |
| B. Publish a watch-grade track file per trail beside the trail data, downloaded on demand and cached | Small (points and breaks only); built from the same build as the phone's trail, so its km ladder matches by construction; reuses the catalog, hashing and cleanup that exist | A new build output, catalog field and cache to maintain; first export needs signal unless fetched ahead |
| C. Ship a denser track in the app | Works offline with no extra step | Bundle size, slower trail load on every screen, and every installed app re-downloads every trail |
| D. Ship a track per day | - | Days are the hiker's, so they cannot be prebuilt |

### Proposal

- **[proposed] Option B.**
  `build:mobile-trails` also writes `<id>.track.json`: the full-resolution main-route points (`lat`, `lon`, `ele`, `dist`, 6 decimals and 0.1 m), `breaks` indexed into them, each alternate's and side trip's full points, and each waypoint's `trackIndex` into the full array (Te Araroa has 11 waypoints whose km and `trackIndex` disagree by more than 20 m, so the index is shipped, not recomputed).
- The files are not bundled in the app and not committed under `mobile/assets/`; `publish:trail-data` uploads them to the `tracknotes-data` R2 bucket (`https://data.tracknotes.info`) as `trails/v1/<id>.track.<md5>.json`, immutable, with `trackKey`, `trackMd5` and `trackBytes` added to that trail's entry in `trails/v1/catalog.json` (`docs/trail-data-updates.md`, `docs/deploys.md` *Publish trail data*).
  An old app ignores the new fields.
- The phone downloads the track the first time an export needs it, and also as part of the trail's Offline Maps download (`downloads.tsx`), so a hiker who prepared for no signal has it.
  It is cached under the trail's local data and removed by `deleteLocalTrailData`.
- At export the phone builds a full-resolution trail object (its own trail with `track.points`, variant points and waypoint indices swapped in), then runs the same `plannedRouteTrail` and `createReversedTrail` it already runs, off the interaction path.
- The track file is used only when its build matches the phone's copy of the trail (`dataUpdatedAt`); otherwise the phone refreshes both or falls back.
- **Fallback, with no track file and no signal:** the export still works from the thinned copy and the screen shows the facts ("28 points over 25 km, longest gap 11.8 km") and offers to download the full track.
- The existing "Share GPX" on the Plan screen uses the full track when it is cached and otherwise gains the same line.
- **Imports and community routes have no denser source:** the original is thinned on the way in and not kept.
  Phase 1 shows the same facts for them; keeping an import's original track in a sidecar is a follow-up (open question 3).
- Size is to be measured in the first PR: the CDT is 71,737 main-route and about 25,700 variant points, roughly 3 MB of JSON as arrays and well under 1 MB compressed (estimate).
- This changes no `public/data/generated/*.json` byte and does not touch `trail-ingest.ts`; CI's trail-data job needs the new output added to what it rebuilds.

## 5. Phased implementation

### Phase 1: files and hand-off (no approvals needed)

Rough size: five PRs, about three weeks of work, plus the device tests.

**1a. `src/lib` (about 2,500 lines with tests, mostly moved from the POCs).**

- `watch-route.ts` from `poc/watch-export/core/`: slicing, `simplifyToBudget`, `chooseCoursePoints`, `snapCoursePoints`, names, `WAYPOINT_SYMBOLS`, `WATCH_PRESETS`, `buildWatchRoute`.
  Export `perpendicularDistance` from `gpx-optimizer.ts` and delete the POC's local copy; there stays one Douglas-Peucker.
- `fit-course.ts` from `poc/watch-export/fit/`: `encodeFitCourse` and the enum, hand-rolled UTF-8, no `TextEncoder`, `crypto`, `Buffer` or `Date`.
  It uses `DataView`, which nothing in the app uses yet, so it is in the device check.
- `watch-gpx.ts`: the GPX writer described in section 3, from a `WatchRoute` stretch.
- `watch-export.ts`: the one entry point both platforms call, from (trail, range, preset values, format, pace) to `{ fileName, contents, stats }[]`.
- Move `xmlText` out of `plan-export.ts` so both writers share it; widen `planExportFileName`.
- Tests: the POC suites move with the code (20 core, 33 FIT); `@garmin/fitsdk` becomes a root dev dependency for the round-trip tests; a GPX suite re-parses with the repo's parser and asserts one `<trk>`, one `<trkseg>`, every `<wpt>` on a track point, breaks as separate files, direction and a spliced alternate.

**1b. Web UI (about 800 lines).**

- A "For your watch" dialog, opened from the plan page's Export menu (`plan-shell.html`, `plan-export-ui.ts`), from each day card (`renderDayList`) and from the trail page's `.export-buttons` row (`trail-template.html`, `my-trail.html`, `community-route.html`).
- The dialog holds: watch brand, range, the three budget fields, the waypoint type checklist, format (FIT only under Garmin), pace when FIT, the stats line, the download button and the brand's instructions.
- `downloadBytes` beside `downloadText`; every name through `escapeHtml`; settings per browser in `watch-export-prefs.ts`.
- A read-only shared plan can export, as it can today.
- A jsdom page test in the pattern of `plan-export-page.test.ts`.

**1c. Full-resolution track for the phone (section 4; about 600 lines across build, publish and app).**

**1d. Phone UI and hand-off (about 1,200 lines).**

- `handoff.ts` from `poc/watch-export/mobile-handoff/` into `mobile/src/features/watch-export/`: `writeHandoffFile`, `shareFile`, `openWith`, `saveToDevice`, `handoffActions`, `FORMAT_TYPES`, `WATCH_APPS`, without the TCX rows.
- Entry points: the Plan screen's Export section (`PlanExportCard`), the Day screen and the Today screen ("this day"); no new header icon.
- Android offers **Open with…**, **Share**, **Save to device**, ordered by the chosen brand (Samsung, Huawei and Polar get Save first); iOS offers **Share** only.
- The result line says what the layer knows ("Passed to Android to open in another app", "No other app on this phone opens GPX files this way"), never "Sent to your watch".
- **Share and Save need no native change; Open with needs the app's own local Expo module, `mobile/modules/watch-handoff/`** (about seventy lines of Kotlin, Android only, autolinked from `modules/`; `npx expo prebuild --clean`, a new dev build and the device check in `mobile/CLAUDE.md`).
  Ship them in one store build, since there are no OTA updates either way.
  It replaced `expo-intent-launcher` in review of PR 1d, before any device test: Tracknotes' own GPX `VIEW` filter makes a bare implicit intent resolve to the app itself, so the module confines the intent to a maker's package or shows Android's chooser with Tracknotes left out.
  It reports "no other app" as its own error code and any other refusal as what Android said.
- Settings in `plan-inputs-store`; the export file is deleted with the plan export file on account deletion.
- Jest tests with the native modules mocked (22 exist in the POC), and the screens use the `navigation/` scroll containers and theme tokens.

**1e. Instruction copy and docs.**

- One short block per brand, shared by web and phone from one `src/lib` table: the taps that remain after the hand-off, the supported and unsupported models, and the fallback.
  Garmin: Open with Connect, pick a course type, Save, sync; fallback Connect web Courses > Import; USB for FIT.
  COROS: Save, then Sync with your watch.
  Suunto: save the file, Map > + > Import route, turn on Use in watch.
  Polar: flow.polar.com > Favorites > Import route, then add it in the Flow app.
  Apple Watch, Samsung, Amazfit, Huawei and "not supported" (Pixel Watch natively, Wahoo RIVAL, Xiaomi) as in ROB's recommendation 5.
- Copy is written only after the device test for that brand, and marked "not yet tested by us" where it was not.
- Docs: `docs/architecture/core-library.md` (new modules), `web-ui.md` (dialog), `mobile.md` (feature folder, `@lib` list, track cache, account deletion), `build-scripts.md` and `trail-data.md` (track file), `docs/trail-data-updates.md` (catalog fields), and a new runbook `docs/watch-export.md` holding the per-brand test results.
- Delete `poc/watch-export/` once its code has moved; keep `plans/watch-export/` as the cited research.

### Phase 2: partner APIs (needs approvals; about two to three weeks per first brand, one week for each after)

- Build only for a brand whose application is accepted; order by acceptance, with Garmin worth the most, Suunto the best documented, and COROS saving only one tap.
- **Worker:** a new small Worker (`workers/watch-link/`) rather than routes on the comments API, so vendor secrets and a vendor outage stay away from comments and plans.
  It hosts the redirect URI, holds each vendor's client secret, exchanges the code (Garmin's token endpoint requires the secret and refuses CORS, so this cannot run in the browser), and forwards a course.
  It needs its own deploy workflow, staging environment and probe, per `docs/deploys.md`.
- **[proposed] Tokens stay on the hiker's device and the Worker stores nothing per user.**
  The Worker returns the token pair to the app; each send passes the token and the route through the Worker, which adds the secret where the vendor requires it.
  This keeps new server-side personal data at zero, at the cost of the hiker linking each device separately; the alternative (tokens in D1 against the device identity) is open question 8.
- **Payload:** Garmin's Courses API takes JSON built from the same `WatchRoute` pieces; Suunto's Route API and COROS `route/push` take the phase 1 GPX unchanged.
- **Privacy:** sending a route to a vendor is a disclosure to a third party outside Australia, made only on the hiker's explicit tap.
  `docs/privacy-policy.md`, `docs/data-residency.md` and `docs/content-legal-posture.md` are read and updated in the same PR: what is sent (the route and waypoint names, never the plan document, comments or identity), to whom, where the token lives, and how Disconnect revokes it (Garmin requires a `DELETE` of the registration).
  A community route's track is another hiker's contribution; whether it may be pushed to a vendor account is settled there.
- Garmin's Starter tier is reported free to 1,000 connected users with billing for larger partners from April 2027; the feature must degrade to the phase 1 file if access is withdrawn.

### Phase 3: optional

- **Connect IQ app**, only if Garmin refuses the API: a Monkey C app that downloads our FIT by URL, about four to six weeks plus upkeep across device families, and it needs a public per-plan FIT URL (new server surface).
- **Apple Watch app**: native Swift on an experimental Expo target, a separate product of months, not weeks.
- **A zip of many days**, and keeping an import's original track.
- Not planned: Strava, Komoot, Ride with GPS or Terra bridges (ROB 6-8, RCSP 5).

## 6. Device test plan

Record every result in `docs/watch-export.md`, with app and firmware versions.
Samples are in `poc/watch-export/fit/samples/`: `six_foot_track-day-0-25km` (`.gpx`, `.fit`, `.notime.fit`, `.tcx`), `six_foot_track-full`, `te_araroa-day-395-420km` (one break; also `.timer-gaps.fit`) and `te_araroa-full` (35,441 points, 598 course points).
Before any watch test of waypoints, regenerate the GPX samples with the phase 1a writer (one `<trkseg>`, snapped `<wpt>`, `<type>` and `<sym>`); the current GPX samples come from the comparison writer.

### A. Phone only, now, no build (moto g86, Android 16, COROS 4.12.8, attached over adb)

- [ ] A1. Install Garmin Connect, Suunto, Zepp, Polar Flow, Huawei Health and Samsung Health from Google Play (no account or watch needed).
- [ ] A2. For each, save `adb shell dumpsys package <package>` (Activity Resolver Table) under `poc/watch-export/mobile-handoff/evidence/`; record action, schemes, MIME types, path patterns and activity class.
- [ ] A3. Re-run the nine `cmd package query-activities` commands from the hand-off README and record which vendor apps resolve each.
- [ ] A4. `adb push` the three `six_foot_track-day-0-25km` files to `/sdcard/Download/`.
- [ ] A5. In Files, tap the `.gpx`: record every watch app in the "Open with" list and whether Tracknotes is in it.
- [ ] A6. Open it in COROS: record distance, elevation profile, checkpoints and their names, and whether it saves to the Route Library.
- [ ] A7. Repeat A6 for each vendor app listed (Garmin Connect: does it ask for a course type, does a GPX with no times import, how many course points does the saved course show).
- [ ] A8. Long-press the `.gpx`, Share, COROS (`ACTION_SEND`, what today's button sends): import, home screen, or error.
- [ ] A9. Repeat A8 for each vendor app in the share sheet; record which are absent.
- [ ] A10. Repeat A5-A9 with the `.fit` and `.tcx`: listed, imports, errors, or opens and ignores.
- [ ] A11. Import `te_araroa-day-395-420km.gpx` in COROS and Garmin Connect: is the break a gap, a straight line, or a truncated route.
- [ ] A12. Import `te_araroa-full.gpx` in each: refused, truncated, simplified (to how many points), and how many waypoints survive.
- [ ] A13. In the phone's browser, try Garmin Connect web Courses > Import and Polar Flow's Import route.

### B. Phone only, needs a dev build (arm64, with the local `watch-handoff` module and `HandoffExampleScreen`)

- [ ] B1. GPX, app COROS, **Open with…**: COROS opens directly; the log says `launched` with a `target`.
- [ ] B2. Return to Tracknotes: when the promise settled, and whether app state survived.
- [ ] B3. App Garmin Connect, **Open with…**: the apps listed, whether Tracknotes is among them, whether "Just once / Always" is offered.
- [ ] B4. Choose "Always", repeat: does it skip the list (the default-handler limit); then clear the default.
- [ ] B5. Disable COROS, app COROS, **Open with…**: falls back to the list.
- [ ] B6. FIT, **Open with…** with no FIT reader installed: the list, or `no-handler` and its `lastError`.
- [ ] B7. **Share** GPX, then FIT: watch apps in the sheet, and the file name the receiver saw (must end `.fit`).
- [ ] B8. **Save to device**: can Downloads be chosen, the saved name (no `day.gpx.gpx`, no `.bin`), the size; Back gives `cancelled`.
- [ ] B9. Pick the saved file from inside Samsung Health or Huawei Health.
- [ ] B10. A FIT written on the phone is byte-identical to the same input encoded on Node (the `DataView` and UTF-8 check under Hermes).
- [ ] B11. A whole-CDT export on the phone: time taken, and no dropped frames on the screen.

### C. iPhone only (any build; none is available on the dev machine)

- [ ] C1. Plan screen, **Share GPX**: every "Copy to <app>" entry that is a watch app, including behind "More"; iOS version.
- [ ] C2. Copy to COROS, then to Connect, Suunto and Zepp where listed: what each shows and saves.
- [ ] C3. Save to Files, then share from Files: does the list differ; can Suunto, Huawei Health and Polar Flow pick the file in their own import.
- [ ] C4. **Share** FIT from the POC screen: the name shown (must end `.fit`) and which apps take it.
- [ ] C5. On an iPad: the sheet appears and is anchored.

### D. Needs a Garmin watch (ideally one current and one older model)

- [ ] D1. GPX via Connect: the course syncs; waypoints show in Up Ahead with correct distances; which icon; whether `<sym>` or `<type>` changes it.
- [ ] D2. How far from the track a `<wpt>` may be and survive; two waypoints on one track point; a place passed twice.
- [ ] D3. FIT by USB into `GARMIN/NewFiles` with manufacturer `development`: accepted; icons for `campsite`, `shelter`, `store`, `crossing`, `alert`, `mileMarker`; what older firmware does with types above 25.
- [ ] D4. FIT via Connect import: accepted, or "Invalid course" (the July 2026 bug).
- [ ] D5. `.notime.fit`: loads or not; what ETA and Virtual Partner show for the timed file, and whether a flat pace on steep ground reads as a promise.
- [ ] D6. `te_araroa-day-395-420km.fit` against `.timer-gaps.fit`: what is drawn at the break, and whether either is rejected.
- [ ] D7. Name lengths shown for a course and a course point; macrons and Japanese; a 31-byte name.
- [ ] D8. 50, 200 and 598 course points; 10,000, 25,000 and 35,441 track points: load time, map lag, ClimbPro.
- [ ] D9. How much Connect simplifies a long import and whether it replaces our elevations; ClimbPro from our altitude.

### E. Needs a COROS watch

- [ ] E1. Sync from the Route Library: name shown on arrival (the waypoint's, or "Check point N"); which GPX field picks an icon.
- [ ] E2. Track point and waypoint counts before the app or watch refuses or simplifies; the route-count limit.
- [ ] E3. Off-course alert and turn arrows in Hike mode; name lengths; does it read a FIT course.

### F. Needs a Suunto watch

- [ ] F1. In-app import keeps `<wpt>` and `<type>` icons as the Route API documents; a `<wpt>` 1 m off a track point.
- [ ] F2. Share-sheet or "Open with" import on each platform; point, waypoint and route-count limits; name lengths.

### G. Needs a Polar watch

- [ ] G1. Web import of a day and of a whole trail: are `<wpt>` dropped; how the 500 or 1500 point resampling treats a winding day.

### H. Others, as devices can be borrowed

- [ ] H1. Samsung Health (Watch Ultra or Watch5 Pro), Zepp, Huawei Health, WorkOutDoors: imports, keeps waypoints, keeps elevation, largest file taken.

## 7. Actions for the maintainer

1. **Approve or amend the [proposed] decisions in section 3 and the track-file design in section 4.**
2. **Apply to the Garmin Connect Developer Program, Starter tier, Courses API only**: <https://developer.garmin.com/gc-developer-program/overview> (programme and request form), details at <https://developer.garmin.com/gc-developer-program/enterprise/courses-api/>.
   The form reportedly asks for an organisation, a website, a privacy policy URL, a business model and expected users; eligibility of a free one-maintainer project is the main unknown (RG 2).
3. **Apply to the Suunto Partner Program, selecting "Suunto Cloud API"**: <https://www.suunto.com/welcomepartners>; non-commercial organisations are eligible, personal use is not, and a reply is expected within two weeks (RCSP).
4. **Apply for the COROS Partner API**: email api@coros.com and submit the form at <https://support.coros.com/hc/en-us/articles/17085887816340-Submit-an-API-Application>; ask whether pushed waypoints become checkpoints and whether a pushed route still needs the manual sync tap.
5. **Decide which entity applies** (a person, or an organisation name for Tracknotes), since two of the three programmes exclude individuals.
6. **Run test part A** on the attached phone (an hour), and say which watches can be bought or borrowed for parts D to G; a Garmin and a COROS decide most of section 3's [device] items.
7. **Find an iPhone tester** for part C.
8. **Approve adding the local `watch-handoff` native module** (native code in `mobile/modules/`, no new package, so a new dev build and store build) and `@garmin/fitsdk` as a dev dependency.

## 8. Open questions

1. Does the first release wait for a Garmin watch test, or ship GPX with "not yet tested by us" on the untested brands?
2. Is "one file per stretch" right for short breaks (the Great North Walk's two 4 km breaks), or should a break under some hiker-set distance be allowed in one file once D6 and A11 show what watches draw?
3. Should an import keep its original track (a sidecar on the phone, and on the web) so imported and community routes can export at full resolution, and what does that do to community-route storage?
4. Is the full-resolution track downloaded with Offline Maps by default, or only on first export?
5. A zip of many days on the phone, or a "next N days" list of single files?
6. Are hikers' own `hw_` waypoints included (they are whenever the trail object handed in carries them), and should they outrank bundled waypoints under the cap?
7. A place the route passes twice gets a plan role on its first pass in range; is that acceptable on out-and-backs?
8. Phase 2: tokens on the device (proposed) or in D1 against the device identity, which would let a link follow the hiker across devices but stores a vendor credential server-side?
9. Phase 2: one new Worker, or routes on the comments API?
10. Does the FIT option appear in phase 1's first release at all, or only after D3 passes?
11. Should the Polar and "Other watch" presets leave waypoints out by default, since those watches probably drop them?
12. Is `gap` better as FIT `alert`, `transport` or `info`, and should the `<sym>` column ship before it is verified?
