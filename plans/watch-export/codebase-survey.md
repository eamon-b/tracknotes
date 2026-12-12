# Watch export: codebase survey (the Tracknotes side)

Surveyed 2026-12-13 at `858afec6`, read-only.
This is what exists today that a "send to watch" feature would build on, and what binds it.
The watch side (formats, device limits, course-point vocabularies) is researched separately.

## Headline findings

- There are four file exports today, all text: the plan GPX and calendar (`src/lib/plan-export.ts`, web and phone), the trail page's GPX and CSV (`src/web/trails/trail-export.ts`, web only), and the `.tracknotes.json` handoff (`src/lib/trail-handoff.ts`, web only).
- There is no binary writer, no CRC code and no `DataView` use anywhere in `src/`, `mobile/`, `scripts/`, `contours/scripts/` or `workers/`; a FIT writer starts from nothing.
- **The phone does not hold a full-resolution track.**
  Every bundled trail is thinned to about 5,000 points for the app (`scripts/build-mobile-trails.ts:43`), and an import is thinned to the same budget (`IMPORT_TARGET_POINTS`, `src/lib/gpx-import.ts:30`).
  On the CDT that is 1.1 points per km with gaps up to 11.8 km, so a 25 km day exported from the phone is about 28 points.
  The phone's existing plan GPX already has this problem.
  The web has the full track (CDT 71,737 points, 14.9 per km).
- The plan GPX carries only night stops and resupply stops as waypoints; none of the trail's own waypoints (water, huts, junctions) are in it, so there is no existing waypoint-to-course-point mapping to extend.
- No export is split per day or per section today; `planToGpx` writes one file from the first day's start to the last day's end.
- Route breaks, alternates and direction are already handled correctly by `planToGpx` and are the model to follow.

## 1. Existing export paths

### 1.1 Plan as GPX: `planToGpx` (`src/lib/plan-export.ts:250`)

- Shared by web and phone; RN-safe (no DOM, Node or crypto), stated in the module comment.
- Input is `PlanExportInput` (`plan-export.ts:69`): the plan in route km, the trail **already oriented and spliced by the caller**, the computed `days`, the optional `unplanned` tail, `resupplyStops`, `resupplyLegs`, and the caller's `formatDistance`/`formatElevation`.
- It never plans anything: it takes `computePlanDays` output and `resolveResupplyStops`/`computeResupplyLegs` output as given.
- Writes GPX 1.1, `creator="Tracknotes"`, default namespace only (no `tn:` extensions, no `xsi:schemaLocation`).
- `<metadata>`: `<name>` (plan name, else trail name) and a `<desc>` of trail, direction, start date, start zero days, day count and distance.
- One `<trk>` (not `<rte>`) named after the plan, from the first day's `startKm` to the last day's (or the unplanned tail's) `endKm`.
- `<trkpt>` carries `lat`, `lon` and `<ele>` rounded to 0.1 m when finite; no `<time>`, no extensions, no per-point distance.
- Waypoints: a `<wpt>` with `<type>night-stop</type>` per stop a day ends at, and a `<wpt>` with `<type>resupply</type>` per planned resupply stop in range.
- A stop's position is its waypoint's own coordinates when the trail has that id (`placePosition`, `plan-export.ts:141`), else the nearest track point at its km; so an off-route town is placed in the town, not on the line.
- `<name>` is the stop's name; `<desc>` is "After day N (night of DATE) · km X · N nights · booked" plus the note, or "Resupply · km X · N zero days · not decided yet".
- `<wpt>` gets `<ele>` only when the position came from a track point.
- Text goes through `xmlText` (`plan-export.ts:118`), which strips characters XML 1.0 cannot carry and then calls `escapeXml`.
- **Route breaks:** the range is cut with `sliceAcrossRouteBreaks(points, from, to, routeBreakStarts(trail.track.breaks, 'points'))` and each piece of two or more points is its own `<trkseg>` (`plan-export.ts:311`).
- **Alternates:** handled by the caller passing `plannedRouteTrail(...)`, so an alternate the plan takes replaces the main route it bypasses in the one track.
- **Direction:** handled by the caller passing the reversed trail for SOBO; stops are mirrored inside with `stopsToActive` (`plan-export.ts:130`); every km in the file is active-direction route km.
- Tests: `src/lib/plan-export.test.ts` (23 cases; the GPX ones re-parse the output with the repo's own parser and cover breaks, direction, alternates, escaping, zero days).

### 1.2 Plan as calendar: `planToIcs` (`src/lib/plan-export.ts:427`)

- RFC 5545 text, CRLF, folded at 75 octets without splitting a UTF-8 sequence (`foldIcsLine`, `plan-export.ts:358`, which counts UTF-8 bytes by hand).
- One all-day event per walking day and per rest day, plus start zero days; null without a start date (`canExportIcs`).
- UIDs come from `hashString(trailId|planId)` plus the day, so a re-import updates events; `DTSTAMP` is passed in so output is reproducible.
- Relevant to watch export only as the precedent for stable, derived identifiers and for an injected clock.

### 1.3 Web plan page: `src/web/trails/plan-export-ui.ts`

- The Export menu is `<details id="plan-export">` in `src/web/trails/plan-shell.html:65-74`, with `#export-gpx`, `#export-ics`, `#export-print`.
- The shell is shared by the bundled plan pages, `my-plan.html` and `shared-plan.html`, so all three have the menu.
- `initPlanExport` (`plan-export-ui.ts:183`) binds the buttons; the input comes from `planExportInput()` in `src/web/trails/plan-viewer.ts:647`.
- `planExportInput` passes `activeTrail()` (`plan-viewer.ts:443`: the planned route, reversed for SOBO), `currentDays`, `unplannedDay`, and resupply only when the hiker has an explicit selection.
- Handover: `downloadText` (`plan-export-ui.ts:63`) makes a `Blob`, an object URL and a temporary `<a download>`.
- MIME types: `application/gpx+xml;charset=utf-8` and `text/calendar;charset=utf-8`.
- File name: `planExportFileName(title, 'gpx' | 'ics')` (`plan-export.ts:198`).
- `downloadText` takes a string; a binary download needs a sibling that takes bytes (the `Blob` constructor accepts a `Uint8Array` directly).
- Tests: `src/web/trails/plan-export-page.test.ts` (jsdom page test: GPX download split at a break, calendar gating, print summary).

### 1.4 Web trail page GPX: `buildGpx` (`src/web/trails/trail-export.ts:84`)

- Web only, and lives in `src/web`, not `src/lib`; the phone has no whole-trail export.
- Writes GPX 1.1 with the default namespace only.
- `<metadata>`: trail name and "region - total km".
- Every on-route waypoint as a `<wpt>` with `<ele>`, `<name>`, `<type>` (the raw Tracknotes type string) and `<desc>` (the full description).
- Every off-trail waypoint as a `<wpt>` without `<ele>`.
- No POIs: `GpxExportTrail` (`trail-export.ts:59`) has no `pois` field, which is the rule.
- No `tn:` access extensions, so `offTrailKm`, `accessMode` and `store` are lost in this export.
- Main route: one `<trk>`, one `<trkseg>` per stretch via `splitAtRouteBreaks(points, breaks, 'points')`; full resolution, `<ele>` unrounded.
- Alternates and side trips (termini included): one `<trk>` each with `<type>` `alternate`/`side-trip`/`terminus`, a single `<trkseg>`.
- Text goes through `escapeXml` only, not `xmlText`, so a control character in an imported name is not stripped here.
- **Direction:** the click handler passes `trailState.currentTrail` (`trail-viewer.ts:2871`), which is the reversed trail when the page is reversed (`trail-viewer.ts:256`), so the file follows the direction on screen.
- UI: `#export-gpx-btn` in the `.export-buttons` row of the Waypoints section header, `src/web/trails/trail-template.html:91-96`; wired at `trail-viewer.ts:2860-2873`; written by `exportGpx` (`trail-viewer.ts:2499`).
- The same viewer and the same buttons serve imported trails (`src/web/my-trail.html:218-220`) and community routes (`src/web/community-route.html:183-185`).
- Handover: `Blob` of type `application/gpx+xml;charset=utf-8;`, `<a download>`.
- File name: `exportBaseName(config)` (`trail-viewer.ts:2490`): the trail id for a bundled trail, a slug of the name for a `u_` import.
- Tests: `src/web/trails/trail-export.test.ts` (one `<trkseg>` per stretch, continuous route in one, variants as typed tracks).

### 1.5 Web trail page CSV: `exportDatasheet` (`src/web/trails/trail-viewer.ts:2364`)

- The datasheet as on screen: same filter (all, water, food and resupply), same recomputed leg column.
- `csvQuote` (`trail-export.ts:30`) quotes every free-text field and neutralises spreadsheet formulas.
- Button `#export-csv-btn`, beside the GPX button; file `<base>-datasheet[-filter].csv`, `text/csv;charset=utf-8;`.
- Precedent for "the file is what is on screen": the active filter decides which waypoints are written.

### 1.6 Tracknotes handoff: `src/lib/trail-handoff.ts`, `src/web/tracknotes-export.ts`

- `.tracknotes.json`, the whole `ProcessedTrail` (optionally with the `PlanDocument`) for the phone to import; never `PlanUiPrefs`.
- Button `#export-tracknotes-btn` on `my-trail.html:223` and `community-route.html:187`; built at click time because a full track serialises to megabytes (`tracknotes-export.ts:54`).
- Not a model for watch files, but its "Include my plan" checkbox is the precedent for an option beside an export button.

### 1.7 GPX authoring: `generateGpx` (`src/lib/gpx-parser.ts:241`)

- Used only by build scripts (`scripts/process-three-passes.ts:197`, `scripts/process-shikoku-caltopo.ts:488,598`) to write source GPX.
- It is the only writer that emits the `tn:` waypoint extensions (`TN_WAYPOINT_NAMESPACE`, `gpx-parser.ts:209`).
- It writes one `<trkseg>` per track and does not know about route breaks, so it is not a base for a user export.

### 1.8 Phone plan export: `mobile/src/features/plan/`

- `plan-export-share.ts`: `buildPlanExport(kind, input, now)` (line 30) returns `{ fileName, contents }` from `planToGpx`/`planToIcs`; `sharePlanExport` (line 44) writes and shares it.
- `plan-export-file.ts`: `writePlanExportFile(fileName, contents)` (line 20) empties and recreates `{Paths.cache}/plan-export/`, writes with `File.writeSync` (synchronous on purpose, so the sheet never opens on a half-written file) and returns the URI; `deletePlanExportFile` is called by account deletion.
- Handover: `Sharing.shareAsync(uri, { mimeType, UTI, dialogTitle })` (`plan-export-share.ts:52`).
- Types today (`plan-export-share.ts:24`): GPX is `application/gpx+xml` with UTI `com.topografix.gpx`; calendar is `text/calendar` with UTI `public.calendar-event`.
- A file is shared, not text, because a long trail's GPX is far over what an Android share intent carries.
- `expo-sharing` does not report whether the sheet was used or dismissed, so the UI never says "exported".
- `PlanExportCard.tsx`: two buttons ("Share GPX", "Share calendar (.ics)"), a busy state per kind, and an inline error line.
- Placement: `<Section title="Export">`, the last section of the Plan screen, `mobile/app/guide/[trailId]/plan.tsx:830-835`.
- The input is assembled in `exportPlan` (`plan.tsx:432-460`): `trail` is `usePlanRoute().trail` (alternates spliced, direction applied), `plannedDays`, `unplanned`, resupply computed on press, and the hiker's unit formatters.
- That `trail` is the thinned phone copy, so the GPX it writes is about 5,000 points for the whole trail whatever its length.
- Tests: `mobile/src/features/plan/__tests__/plan-export-share.test.ts`, `plan-export-file.test.ts`, `PlanExportCard.test.tsx` (Jest, with `expo-sharing` and `expo-file-system` mocked).

### 1.9 Other phone exports

- Settings' "Export my comments" (`mobile/src/features/settings/CommentExportSection.tsx:58`, `comment-export-file.ts`): JSON to a cache file, shared as `application/json` / `public.json`; the same pattern as the plan export.
- The phone has no trail GPX export, no export of an imported trail and no export of a community route; "Share to community" (`mobile/app/share-route.tsx`) is an upload to the comments API, not a file.

## 2. The data available

### 2.1 Trail shape (`src/lib/trail-types.ts`)

- `public/data/generated/<id>.json` is a serialised `ProcessedTrail` (`trail-types.ts:397`): `config`, `track`, `waypoints`, `offTrailWaypoints`, `alternates`, `sideTrips`, `climate`, `climateLocations`, `direction`, `pois`, `dataUpdatedAt`.
- `track` (`TrackData`, `trail-types.ts:299`): `points`, `displayPoints`, `totalDistance` (km), `totalAscent`, `totalDescent`, optional `breaks`.
- `TrackPoint` (`trail-types.ts:270`): `lat`, `lon`, `ele` (m), `dist` (cumulative km); the phone's copies also carry `cumAscent`/`cumDescent`.
- There are no timestamps on any point; a format that wants time per point has to synthesise it.
- Every point of every bundled trail has an elevation (100% in the table below).
- An import may have none: `config.elevationSource` is `'gpx'`, `'backfilled'` or `'none'` (`trail-types.ts:159`), and with `'none'` every `ele` is 0.
- `RouteBreak` (`trail-types.ts:320`): `index` (first point after the break, into `points`), `displayIndex`, `km`, `straightLineKm`, `fromTrack`, `toTrack`.
- `EnrichedWaypoint` (`trail-types.ts:184`): `id`, `name`, `lat`, `lon`, `type`, `description`, `elevation`, `distance` (leg km), `totalDistance` (route km), leg and cumulative climb, `trackIndex`.
- `trackIndex` is an index into the full `points` array, which is what a course point needs to be attached to a position along the course.
- Waypoints also carry the access fields (`WaypointAccess` in `src/lib/types.ts`): `offTrailKm`, `accessMode`, `offTrailAscentM`, `offTrailDescentM`, `offTrailPath`, `acceptsBoxes`, `accessName`, `store`.
- A waypoint's `lat`/`lon` is the place itself, which can be off the line; `trackIndex`/`totalDistance` say where on the route it is passed.
- `RouteVariant` (`trail-types.ts:226`): `name`, `type` (`alternate`, `side-trip`, `terminus`), `points` (no `dist`), `distance`, `elevation`, `startDistance`/`startTrackIndex`, `endDistance`/`endTrackIndex` (alternates only), optional `parent`, own `waypoints`.
- `direction` is a pair of display labels (`default`, `reversed`), which vary by trail: NOBO/SOBO, Northbound/Southbound, Eastbound/Westbound, Clockwise/Anticlockwise.
- The stored track is always in the `default` direction; "NOBO" in code means "as stored", whatever the trail calls it (the CDT and Te Araroa are stored southbound).
- The web JSON is gitignored (`.gitignore:15`) and built by `npm run build:trails`; the phone's thinned copies are committed in `mobile/assets/trails/`.

### 2.2 Trail sizes

Computed with a node script over the generated JSON.
The web columns are from `public/data/generated/` as built on 2026-12-12 in the main checkout (this worktree has no build); the phone columns are from the committed `mobile/assets/trails/` in this worktree.
Distances, waypoints, breaks and alternates are identical in both.
"Max gap" is the longest step between consecutive main-route points.

| Trail | Web points | km | Web pts/km | Web max gap (m) | Phone points | Phone pts/km | Phone max gap (m) | Waypoints | Off-trail waypoints | Breaks | Alternates (points) | Side trips and termini (points) | POIs | Longest waypoint name |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| aawt | 17,855 | 688.3 | 25.9 | 426 | 4,973 | 7.2 | 1,000 | 176 | 59 | 0 | 2 (1,396) | 40 (2,526) | 239 | 28 |
| bibbulmun | 53,523 | 976.3 | 54.8 | 533 | 4,934 | 5.1 | 1,700 | 77 | 1 | 0 | 1 (79) | 2 (1,169) | 357 | 40 |
| cape_to_cape | 4,661 | 126.9 | 36.7 | 795 | 4,661 | 36.7 | 800 | 30 | 0 | 0 | 3 (274) | 0 | 39 | 31 |
| cdt | 71,737 | 4,817.0 | 14.9 | 10,370 | 5,300 | 1.1 | 11,800 | 500 | 199 | 0 | 59 (23,554) | 8 (2,165) | 1,058 | 86 |
| grampians_peaks | 8,233 | 157.4 | 52.3 | 202 | 5,373 | 34.1 | 200 | 67 | 2 | 0 | 0 | 1 (41) | 133 | 34 |
| great_north_walk | 8,439 | 257.0 | 32.8 | 761 | 4,942 | 19.2 | 1,700 | 112 | 2 | 2 | 0 | 1 (430) | 395 | 33 |
| great_ocean_walk | 6,518 | 96.6 | 67.5 | 104 | 3,877 | 40.1 | 200 | 67 | 0 | 0 | 7 (1,420) | 0 | 76 | 45 |
| great_south_west_walk | 14,715 | 253.7 | 58.0 | 218 | 4,699 | 18.5 | 600 | 49 | 0 | 0 | 0 | 0 | 108 | 35 |
| heysen | 58,454 | 1,082.0 | 54.0 | 2,328 | 4,714 | 4.4 | 4,700 | 128 | 108 | 0 | 7 (1,412) | 10 (2,408) | 430 | 55 |
| hume-and-hovell | 5,878 | 426.0 | 13.8 | 1,735 | 4,627 | 10.9 | 2,200 | 41 | 5 | 0 | 0 | 0 | 152 | 29 |
| kep_track | 1,548 | 72.5 | 21.4 | 751 | 1,548 | 21.4 | 800 | 10 | 0 | 0 | 0 | 0 | 93 | 37 |
| larapinta | 11,720 | 215.8 | 54.3 | 174 | 5,234 | 24.3 | 300 | 58 | 2 | 0 | 2 (1,197) | 1 (614) | 123 | 31 |
| overland | 10,026 | 62.1 | 161.6 | 40 | 3,722 | 59.9 | 100 | 32 | 7 | 0 | 0 | 9 (5,368) | 70 | 46 |
| royal_coast_track | 1,443 | 25.3 | 57.1 | 154 | 1,443 | 57.0 | 200 | 6 | 0 | 0 | 0 | 0 | 32 | 22 |
| shikoku | 2,470 | 154.1 | 16.0 | 1,267 | 2,470 | 16.0 | 1,200 | 167 | 1 | 0 | 1 (628) | 1 (48) | 336 | 39 |
| six_foot_track | 1,734 | 44.5 | 39.0 | 247 | 1,734 | 39.0 | 300 | 11 | 0 | 0 | 1 (64) | 0 | 44 | 34 |
| south_coast_track | 5,135 | 85.5 | 60.0 | 452 | 2,771 | 32.4 | 600 | 19 | 0 | 0 | 0 | 0 | 28 | 39 |
| te_araroa | 35,441 | 3,056.8 | 11.6 | 5,793 | 4,646 | 1.5 | 9,700 | 598 | 58 | 6 | 13 (3,133) | 0 | 2,097 | 49 |
| thorsborne | 444 | 28.8 | 15.4 | 654 | 444 | 15.4 | 700 | 8 | 0 | 0 | 0 | 0 | 7 | 27 |
| three_capes | 2,209 | 22.7 | 97.4 | 55 | 2,209 | 97.3 | 100 | 11 | 3 | 0 | 0 | 2 (1,666) | 15 | 24 |
| three_passes | 5,042 | 215.4 | 23.4 | 352 | 5,029 | 23.3 | 400 | 62 | 21 | 0 | 3 (1,268) | 11 (1,048) | 419 | 21 |

- Whole-trail web point counts run from 444 (Thorsborne) to 71,737 (CDT); eight trails are over 10,000.
- A 25 km day on the web track is about 290 points on Te Araroa, 345 on the Hume and Hovell, 370 on the CDT, 1,350 on the Heysen and Bibbulmun and 4,000 on the Overland.
- The same day from the phone's copy is about 28 points on the CDT, 38 on Te Araroa, 110 on the Heysen and 128 on the Bibbulmun.
- So per-day web exports of the long trails mostly need no simplification, whole-trail exports always do, and phone exports of the long trails are too coarse to navigate by until the phone can get the full track.
- The source tracks of the CDT, Te Araroa and the Hume and Hovell are themselves sparse (11 to 15 points per km, with single steps of 1.7 to 10 km), so no simplification setting recovers detail there.
- The Great North Walk's two breaks are 4.0 km and 4.1 km across; Te Araroa's six are 1.1, 2.9, 52.7, 12.6, 7.0 and 26.5 km across (harbours, Cook Strait, rivers and lakes).
- Waypoint density runs from 8 per 100 km (Bibbulmun) to 108 per 100 km (Shikoku).
- The longest waypoint name is 86 characters (CDT); most trails peak between 21 and 55.
- The CDT's 59 alternates hold 23,554 points between them, a third as many again as its main route.

### 2.3 Waypoint type taxonomy (`src/lib/waypoint-taxonomy.ts`)

- `WAYPOINT_TYPES` (`waypoint-taxonomy.ts:27`), 30 canonical types in display order:
  `campsite`, `hut`, `water`, `water-tank`, `town`, `resupply`, `food`, `accommodation`, `caravan-park`, `teahouse`,
  `town-access`, `resupply-access`, `food-access`, `hut-access`, `campsite-access`, `accommodation-access`, `caravan-park-access`, `teahouse-access`,
  `trailhead`, `road-crossing`, `inlet-crossing`, `gap`, `junction`, `milestone`, `side-trip`, `mountain`, `beach`, `endpoint`, `poi`, `waypoint`.
- Labels are in `WAYPOINT_TYPE_LABELS` (`waypoint-taxonomy.ts:64`); `waypointTypeLabel` (line 155) prettifies any unknown slug.
- The eight `-access` types are turn-offs: a point on the route where the hiker leaves it for a place somewhere else.
- `baseWaypointType(type)` (`waypoint-taxonomy.ts:115`) strips the suffix (`town-access` to `town`); `isAccessWaypoint` (line 122) tests for it.
- A type-keyed map (such as type to course-point symbol) should be read as `MAP[type] ?? MAP[baseWaypointType(type)]`, the pattern the icon and colour maps use.
- **A turn-off must not inherit "water".**
  `WATER_TYPES` (line 177) is `water`, `water-tank`, `teahouse`; there is no `water-access` in it and `teahouse-access` is deliberately not water.
  `RESUPPLY_TYPES` (line 209) lists `town`, `food`, `resupply`, `teahouse` and the four turn-offs `town-access`, `food-access`, `resupply-access`, `teahouse-access` one by one.
  So a course-point map must not give a turn-off a water symbol through the `baseWaypointType` fallback; use `isWaterWaypoint`/`isResupplyWaypoint` (lines 266, 271) for the families.
- Types are not a closed set: an imported GPX can name anything, and `WATER_TYPE_ALIASES`/`RESUPPLY_TYPE_ALIASES` (lines 183, 238) recognise other people's words (`spring`, `tap`, `store`, `cafe`, …).
- Foreign types in curated data: `ley-note`, `ley-waypoint`, `camp-2018` (`FOREIGN_TYPE_LABELS`, line 136), and one `maker-note` in the built data.
- Counts of on-route waypoints across the bundled trails: campsite 342, waypoint 307, milestone 304, water 225, hut 169, accommodation 154, junction 141, poi 135, town 80, town-access 50, teahouse 47, resupply-access 37, mountain 27, water-tank 26, resupply 25, trailhead 22, food 20, caravan-park 20, gap 19, hut-access 17, campsite-access 13, beach 12, road-crossing 11, food-access 7, accommodation-access 6, inlet-crossing 4, endpoint 4, caravan-park-access 4, maker-note 1.
- `waypoint` (unclassified) and `milestone` (mile markers) are 611 of about 2,230: a watch export will want a way to leave them out.
- The `poi` *waypoint type* is a curated waypoint and is not the same thing as an OSM POI.
- Hikers' own waypoints (`src/lib/user-waypoints.ts`) have ids starting `hw_` and their own short type list (`USER_WAYPOINT_TYPES`, line 38); `placeUserWaypoints` (line 303) merges them into the trail's waypoint arrays, so an export that reads `trail.waypoints` may or may not see them depending on which trail object it is handed.

### 2.4 POIs

- `trail.pois` is an array of `TrailPOI` (`trail-types.ts:345`): OSM `id` and `type`, `category` (`water`, `camping`, `resupply`, `restaurant`, `transport`, `emergency`), `lat`, `lon`, `name` (may be null), `tags`, `distanceAlongTrail`, `distanceFromTrail`.
- A POI flagged `duplicateOf` (a waypoint id) or `duplicateOfPoi` is hidden by the UI because something else already marks that place.
- POIs are uncurated OSM data (ODbL) and by rule are never waypoints: they stay out of `waypoints`, `data/waypoint-ids.json` and the plan calculators.
- Neither existing GPX writer exports them.
- If a watch export ever offers them, they must be a separate, clearly opt-in list that is never merged into the waypoint list or fed to a calculator, and the file would need the OSM attribution.

### 2.5 Day plans

- `computePlanDays(trail, plan, opts)` (`src/lib/plan-editor.ts:915`) returns `ComputedDay[]`; `opts` (`ComputePlanDaysOptions`, line 877) requires `dailyHours` and `baseKmh` and takes an optional `section`.
- `splitUnplannedTail(days, maxFinalHours)` (`plan-editor.ts:1103`) separates the planned days from the stretch after the last stop.
- `ComputedDay` (`src/lib/plan-types.ts:122`): `dayNumber`, `date?`, `startName`, `endName`, `startKm`, `endKm`, `distanceKm`, `ascentM`, `descentM`, `estimatedHours`, `waterSources`, `latitude?`, `offTrailKm?`, `walkOut?`, `walkIn?`, `restDays?`.
- `startKm`/`endKm` are active-direction route km on the trail handed to `computePlanDays`, so a day's slice of the track is `findNearestByDistance(points, startKm)` to `findNearestByDistance(points, endKm)`, cut with `sliceAcrossRouteBreaks`.
- `distanceKm` includes `offTrailKm` (the walk to an off-route stop and back); the route line between `startKm` and `endKm` does not, so a per-day course will be shorter than the day card says whenever a stop is off the route.
- A waypoint's `offTrailPath` (the walked line to an off-route place, where `access.json` has one) is the only geometry for that walk.
- A rest day is not a `ComputedDay`; it is `restDays` on the day that ends at that stop.
- `PlanDocument` (`plan-types.ts:283`): `id`, `trailId`, `name`, `direction`, `startDate`, `stops`, `resupplyStops?`, `resupplyZeroDays?`, `startZeroDays?`, `alternates?`, `updatedAt`, `dataUpdatedAt?`, `version`.
- `PlanStop` (`plan-types.ts:167`): `waypointId?`, `km` (NOBO-absolute, or the alternate's own km when `alternate` is set), `name`, `nights`, `note?`, `booked?`, `alternate?`.
- Pace (`baseKmh`), hours per day and the `PlanThresholds` are per-device inputs (web `PlanUiPrefs`, phone `plan-inputs-store`), not part of the synced document.
- The phone also has a per-device section (`SectionConfig`, `plan-types.ts:114`; `mobile/app/guide/[trailId]/plan.tsx:216`), which is the nearest existing thing to "export this section".

### 2.6 Resupply

- `resolveResupplyStops(groups, selectedIds)` (`src/lib/resupply-plan.ts:588`) returns `ResupplyStop[]` (line 193): `km` (active), `name`, `optionIds`, optional `access` (`StopAccess`: `place`, `walkKm`, climb, `via`, `rideKm`, `rideMode`).
- `computeResupplyLegs(trail, stops, opts)` (`resupply-plan.ts:792`) returns `ResupplyLeg[]` (line 238): from/to km and names, walked km, estimated days, food weight, zero days, arrival.
- Its options require `dailyHours`, `baseKmh`, `longThresholdDays` and `gramsPerDay`: all hiker inputs.
- The legs are the natural unit for a "per resupply section" split, and the stops for resupply course points.
- An absent `plan.resupplyStops` means "every option", which plans nothing, and both existing exports write no resupply in that case.

## 3. Reusable pieces

### 3.1 Geometry and simplification

- `douglasPeuckerIndices(points, toleranceMetres)` (`src/lib/gpx-optimizer.ts:83`): iterative (no recursion, safe at 70,000 points), returns ascending kept indices, always keeps both ends.
- Returning indices is what a watch export needs: `dist`, `ele` and waypoint `trackIndex` can be carried or remapped across the simplification.
- It is documented as "the one Douglas-Peucker" (`docs/architecture/core-library.md:30`); do not add another.
- `simplifyTrack(points, tolerance)` and `simplifyToTarget(points, targetCount)` (`src/lib/track-simplify.ts:26,36`): the target version binary-searches the tolerance between 1 m and 500 m and stops within 10% of the target, so it can return **more** than `targetCount`.
- A hard device limit therefore needs its own search or a final guard; `simplifyToTarget` alone does not guarantee it.
- Neither function knows about route breaks: simplify one stretch at a time, as `scripts/build-mobile-trails.ts:225` does (`simplifyMainTrack`), or Douglas-Peucker can drop a break's boundary points and cut the corner across the water.
- `truncatePoint` (`track-simplify.ts:75`) rounds to 6 decimal places, 0.1 m and 0.1 km.
- `haversineDistance(lat1, lon1, lat2, lon2)` in metres (`src/lib/distance.ts:7`).
- `findNearestByDistance(points, km)` (`src/lib/track-geometry.ts:53`): binary search on `dist`, the way every consumer turns a km into a point index.
- `calculateElevationBetween` (`track-geometry.ts:95`) and `annotateCumulativeElevation` (line 143): climb over a span, skipping the step into each break.
- `calculateElevationStats`/`cumulativeElevationChange` (`gpx-optimizer.ts:261,276`): the hysteresis climb.
- `routeRunsBetweenKm`/`rangeLines` (`src/lib/route-ranges.ts:33,70`): km ranges as drawable lines.
- `PointIndex` (`src/lib/point-index.ts:56`) and `snapToTrail` (`src/lib/position-on-trail.ts:183`): nearest-point lookup, for placing a course point on the line.

### 3.2 Route breaks (`src/lib/route-breaks.ts`)

- `splitAtRouteBreaks(points, breaks, which)` (line 33): the whole route as stretches; `which` names the array (`'points'` or `'displayPoints'`) the break indices are in.
- `routeBreakStarts(breaks, which)` (line 66): the set of first-point-after-a-break indices.
- `sliceAcrossRouteBreaks(points, from, to, breakStarts)` (line 90): a range as one piece per stretch; a piece can be a single point, which callers that need a line filter out.
- `routeBreakCrossings` (line 131): the straight lines a break implies, with `straightLineKm`.
- `reverseRouteBreaks` (`src/lib/trail-reverse.ts:57`) mirrors breaks for the reversed trail; `createReversedTrail` (line 232) does it for the caller.
- After any simplification the break indices must be re-anchored to the new array, as `build-mobile-trails.ts` does.
- GPX can say "break" with a second `<trkseg>`; a format with one continuous course cannot, which makes a break a forced file boundary or a deliberate, labelled straight line, a decision for the plan.

### 3.3 Direction and alternates

- `createReversedTrail(trail)` (`src/lib/trail-reverse.ts:232`): track, waypoints, variants, POIs and breaks reversed together.
- `toActiveKm`, `toNoboKm`, `stopsToActive`, `KM_EPSILON` (`src/lib/plan-direction.ts:66,71,82,63`).
- `plannedRouteFor(trail, plan)` and `plannedRouteTrail(trail, route)` (`src/lib/plan-alternates.ts:845,509`): the trail with the plan's alternates spliced in.
- `planToRoute`/`planFromRoute` (`plan-alternates.ts:747,757`): the stored plan to route km and back.
- Both platforms already hold the finished object: web `activeTrail()` (`plan-viewer.ts:443`), phone `usePlanRoute(plan).trail` (`mobile/src/features/plan/use-plan-route.ts:173`).
- A watch writer should take that object, exactly as `planToGpx` does, and never splice or reverse for itself.

### 3.4 Text, names and identifiers

- `escapeXml` (`src/lib/gpx-parser.ts:195`): the one XML escaper.
- `xmlText` (`src/lib/plan-export.ts:118`): strips what XML 1.0 cannot carry, then escapes; a TCX or GPX writer should use this one.
- `planExportFileName(name, extension)` (`plan-export.ts:198`): NFKD, diacritics dropped, lower case, non-alphanumerics to `-`, 60 characters, fallback `tracknotes-plan`.
- Its `extension` parameter is typed `'gpx' | 'ics'`; a watch export widens the union (`'fit'`, `'tcx'`) and probably needs a suffix for the day or section.
- `trailSlug` and `handoffFileName` (`src/lib/trail-handoff.ts:143,155`) and the viewer's `exportBaseName` are two more slug helpers; there is no single one.
- `hashString` (`src/lib/gpx-import.ts:293`): a small non-cryptographic string hash, used for ids and calendar UIDs.
- Byte-accurate UTF-8 length without `TextEncoder`: `utf8ByteLength` in `src/lib/plan-editor.ts:1254` (private) and `utf8Length` in `plan-export.ts:346` (private, per character).
- There is no shared helper that truncates a name to N bytes or N characters for a device; `foldIcsLine` is the nearest (it never splits a UTF-8 sequence).
- `formatDistance`/`formatElevation` in `src/lib/format-distance.ts` for the hiker's units.

### 3.5 Binary writing: what exists and what is safe

- **No binary serialiser exists.**
  A search for `crc`, `DataView`, `TextEncoder`, `ArrayBuffer` and `Buffer.` across `src/lib`, `mobile/src`, `mobile/app`, `scripts`, `contours/scripts` and `workers/*/src` finds no CRC and no `DataView` at all.
- `Uint8Array` is already used in `src/lib` (`community-checks.ts:741,797`, as flag arrays), so typed arrays in shared code are established.
- On the phone `Uint8Array`/`ArrayBuffer` are used for uploads (`mobile/src/api/client.ts:266`), tiles (`mobile/src/services/corridor-pack.ts:435`, `mbtiles-writer.ts:26`) and UUIDs (`mobile/src/api/uuid.ts:35`).
- **`TextEncoder` is contested.**
  `src/lib/plan-editor.ts:1250` says it is not reliably present under Hermes and counts bytes by hand; `mobile/src/features/community/share-form.ts:115` says it is built into Hermes from RN 0.74 and feature-detects it with a hand-counted fallback.
  The app is on RN 0.88.1, so it is very likely there, but nothing in `src/lib` relies on it.
  The safe course for a `src/lib` writer is to encode UTF-8 by hand (a dozen lines), which also keeps `src/lib` free of an environment assumption the rule forbids.
- `DataView` is standard JavaScript and Hermes implements it, but nothing here uses it, so it is unproven in this app; writing little-endian fields with shifts into a `Uint8Array` avoids the question.
- Mobile Jest runs on Node, not Hermes, so a passing test does not prove a typed-array or encoder call works on the device; a binary export needs a device check.
- `fflate` is a phone dependency (`mobile/package.json`, used for `gzipSync` in `corridor-pack.ts:66`) and can also zip; it is not a dependency of the web app or of `src/lib`.
- FIT uses its own 16-bit CRC, so no zip or gzip CRC helper would serve it anyway.
- `src/lib`'s only runtime package import is `fast-xml-parser` (`xml-adapter-fxp.ts:21`); a new one (a FIT SDK) would have to be RN-safe, in both `package.json` files and resolvable through `mobile/metro.config.js`'s `@lib` mapping, so a small hand-written encoder fits the codebase better.

### 3.6 Writing a binary file on the phone

- `mobile/package.json` pins `expo` `~58.0.26`, `expo-file-system` `~58.0.10`, `expo-sharing` `~58.0.23`, `react-native` `0.88.1`.
- The code uses the current object API (`import { Directory, File, Paths } from 'expo-file-system'`), not the legacy `writeAsStringAsync`.
- `File.writeSync` accepts a `Uint8Array` as well as a string, and the app already does it: `file.writeSync(emptyPbf)` with `new Uint8Array(0)` at `mobile/src/services/tile-service.ts:187`.
- So a binary export is `new File(dir, name).writeSync(bytes)` followed by `Sharing.shareAsync(file.uri, …)`; no base64 round trip is needed.
- `writePlanExportFile(fileName, contents: string)` (`plan-export-file.ts:20`) only needs its `contents` type widened to `string | Uint8Array`.
- Its folder holds exactly one file and is emptied before each export; several files at once (one per day) needs either a zip or a change to that contract and to `deletePlanExportFile`'s test.
- `Sharing.shareAsync` shares one file per call, which argues for one file per press (a single day, or a zip) on the phone.
- The `mimeType` and `UTI` for each watch format are for the watch-side research; for a FIT file a generic `application/octet-stream` / `public.data` pair is the fallback if no registered type exists.
- Whether Garmin Connect, Coros, Suunto and the rest appear in the Android and iOS share sheets for that type is the open question that decides whether "share" is enough on the phone.

## 4. Where "Send to watch" would live

### 4.1 Web

- **Plan page Export menu**, `src/web/trails/plan-shell.html:65-74`: a new item beside "GPX (route and stops)"; bound in `initPlanExport` (`src/web/trails/plan-export-ui.ts:183`); input from `planExportInput()` (`plan-viewer.ts:647`).
  This is the natural home: the plan knows the direction, the alternates and the days, and the menu is on bundled, imported (`my-plan.html`) and shared (`shared-plan.html`) plan pages at once.
- **Per day**, on the day cards rendered by `renderDayList` (`plan-viewer.ts:1475`, card markup at line 1550, `data-day-index`) or in the selected day's datasheet (`renderDayDatasheet`, `plan-viewer.ts:2001`).
  A per-day button needs the day's index and the same `PlanExportInput`.
- **Per resupply section**, in the resupply datasheet (`renderResupplyDatasheet`, `plan-viewer.ts:2090`) or the leg rows.
- **Trail page**, the `.export-buttons` row at `src/web/trails/trail-template.html:91-96`, wired at `trail-viewer.ts:2860-2873`, for a whole trail or whole-trail-in-N-files export with no plan.
  The same row exists on `src/web/my-trail.html:218` and `src/web/community-route.html:183`, and all three are driven by `trail-viewer.ts`.
  The whole-trail case is where point limits bite hardest (see the table), and where the direction comes from the page's reverse toggle (`trailState.currentTrail`).
- A shared plan page is read-only (`applyReadOnlyChrome`, `plan-viewer.ts:2857`); exporting someone else's shared plan already works for GPX and should for a watch file.
- A watch export needs options (which watch or format, which days, which waypoint types), which the current one-click `<details>` menu has no room for; a small dialog or a dedicated panel is a design decision.
- Every label built from a trail, plan, stop or waypoint name must go through `escapeHtml` (`src/web/web-utils`), as `planPrintHtml` does.

### 4.2 Phone

- **Plan screen Export section**, `mobile/app/guide/[trailId]/plan.tsx:830-835` (`PlanExportCard`), with the input built in `exportPlan` (`plan.tsx:432-460`).
  `PlanExportKind` (`plan-export-share.ts:22`) is the union to extend, and `SHARE_TYPES` (line 24) the table of types.
- **Day screen**, `mobile/app/guide/[trailId]/day.tsx:83-84` (title "Day N", body `DayWaypointList`): the natural place for "send this day", since a hiker on trail loads one day at a time.
- **Today screen**, `mobile/app/guide/[trailId]/today.tsx:63`: the same list for the day dated today, so "send today to my watch" fits there too.
- **Trail screen header**, `mobile/app/guide/[trailId]/_layout.tsx:51-106` (`HeaderActions`): already up to seven icons (about, share to community, today, routes, plan, offline maps, settings), so another icon there is hard to justify.
- **Resupply screen**, `mobile/app/guide/[trailId]/resupply.tsx`, for a per-leg export.
- Screens must use the `navigation/` scroll containers and theme tokens (lint-enforced, `mobile/CLAUDE.md`).
- Before any of these is worth building, the phone needs a track fine enough to follow (section 2.2).
  The options are: ship a denser track in the app (bundle size, and every installed app re-downloads every trail when the asset's md5 moves), fetch the full web JSON on demand at export time (needs a network connection, which a hiker on trail often lacks), or cache a per-trail full-resolution track alongside the offline map download (`mobile/app/guide/[trailId]/downloads.tsx`).
  Imported trails have no denser source at all: the import is thinned on the way in and the original file is not kept.

## 5. Constraints from `CLAUDE.md` that bind this feature

- **`src/lib` is platform-neutral and RN-safe.**
  The writers (FIT, TCX, any new GPX flavour), the splitting, the simplification-to-a-limit and the waypoint-to-course-point mapping belong in `src/lib` as one implementation for web and phone, never forked.
  No DOM, no `DOMParser`, no Node `Buffer`, no `crypto` (so no `crypto.randomUUID` for file ids and no `crypto.subtle` for checksums), and no reliance on `TextEncoder`.
  The platform halves stay thin: a download on the web, a cache file and the share sheet on the phone.
- **Route breaks.**
  Anything that draws or climbs the route must respect `track.breaks` through `@lib/route-breaks` and `routeBreakStarts`.
  A watch file must never join the two sides of a ferry with a line the watch will measure and navigate; distance and climb written into a file's header must skip the step into each break.
  Simplification runs per stretch and break indices are re-anchored afterwards.
- **Stored plan km are NOBO-absolute.**
  A stored `PlanStop.km` is main-route km as stored, or an alternate's own km.
  Export code reads the route-km plan and the active trail it is handed; it never interprets a stored km itself, and anything that converts back passes the stored plan to `planFromRoute`.
- **The app informs the hiker's decisions; it never makes them.**
  Pace and hours per day stay hiker inputs: if a file needs a speed or a time per point (a virtual partner, an estimated duration), it comes from the hiker's `baseKmh`, passed in, or is left out; a shared writer requires the figure and never substitutes one.
  The same goes for anything that reads as a judgement: which waypoint types become course points, a "warn me N metres before" distance, how many points to simplify to.
  A device's hard limit is a fact about the device and can be a constant in `src/lib`; a choice within it is a visible, editable input, kept per device (web `PlanUiPrefs`, phone `plan-inputs-store`) and not in the synced `PlanDocument`.
  Wording stays factual: the file says where the water is, not that the hiker should fill up.
- **POIs are never waypoints.**
  OSM POIs stay out of the waypoint list and the plan calculators; if they are ever offered in a watch file it is as a separate, opt-in list.
- **A `water-access` turn-off is never water.**
  The course-point mapping uses `isWaterWaypoint` for water and reads `baseWaypointType` only for icon-like fallbacks, never to promote a turn-off into the water family.
- **Waypoint ids are stable.**
  An export reads ids and types and must not change either; nothing in this feature should touch `data/waypoint-ids.json`.
- **One ingestion pipeline, and commit rebuilt data.**
  A watch export should not need a change to `trail-ingest.ts`.
  If it does (a denser phone track means changing `scripts/build-mobile-trails.ts`), `public/data/generated/*.json` must stay byte-identical unless intended, and the rebuilt `mobile/assets/trails/` must be committed because CI rebuilds and compares.
- **Escape everything user-supplied on the web** with `escapeHtml`, and in files with `xmlText`; imported trails and community routes carry other people's names and descriptions.
- **Te Araroa is not curated here, and open-data trails' waypoints were reviewed by hand.**
  A waypoint that exports badly is fixed upstream or in the reviewed data, never patched in the export.
- **Privacy and legal notes.**
  A file built in the browser or on the phone and handed to the hiker stores nothing new on the server.
  A direct integration with a watch vendor's cloud would send a hiker's route to a third party and needs `docs/privacy-policy.md`, `docs/data-residency.md` and `docs/content-legal-posture.md` read first; it would also need a server-side secret, and the only servers here are the Cloudflare Workers.
  A community route's track is another hiker's contribution; the web already lets anyone download it as GPX.
- **No OTA updates on the phone.**
  Every change, JS included, ships as a new build, so a format fix cannot be pushed to installed apps; the web can be fixed on merge.
- **Docs to update with the feature** (one sentence per line, in the area notes, not `CLAUDE.md`):
  `docs/architecture/core-library.md` for the new `src/lib` modules (beside the `plan-export.ts` entry at line 251);
  `docs/architecture/web-ui.md` for the menu or dialog (beside `plan-export-ui.ts` at line 84 and `trail-export.ts` at line 54);
  `docs/architecture/mobile.md` for the plan feature files (line 207), the `@lib` modules-in-use list (line 72) and account deletion's cleanup of export files (line 108);
  `docs/architecture/build-scripts.md` if the phone's track budget changes (lines 15-19);
  `docs/gpx-import.md` only if import behaviour changes.
- **Tests.**
  Shared writers get colocated Vitest suites in `src/lib` (the `plan-export.test.ts` pattern: build a small trail with a break and an alternate, write, re-parse, assert); the web page gets a jsdom page test like `plan-export-page.test.ts`; the phone gets Jest tests in `__tests__/` with `expo-sharing` and `expo-file-system` mocked.
  `npx tsc --noEmit`, `npm run lint`, `npm run format:check` and `npm run check` all run in CI.
  There is no existing FIT or TCX reader in the repo to re-parse against, so a binary writer's tests need either golden bytes or a decoder brought in as a dev dependency.

## 6. Open questions this survey raises for the plan

- How does the phone get a track dense enough to follow: denser bundled data, a fetch at export time, or a download with the offline maps?
- What does a route break become in a format with one continuous course: a file boundary, or a labelled straight line?
- Is the off-route walk to a stop (`offTrailPath`, `walkIn`/`walkOut`) part of a day's course, given that the day's `distanceKm` already counts it?
- Does a per-day export exist without a plan (fixed-length chunks would be the app choosing the hiker's days), or only from the hiker's own stops and resupply legs?
- Which waypoints become course points by default, given 611 of about 2,230 are unclassified or mile markers, and where is that choice stored?
- Are a taken alternate's waypoints, and hikers' own `hw_` waypoints, included?
- One file per press on the phone, or a zip of days?
