# Watch export: format-neutral core (proof of concept)

`watch-route.ts` turns a Tracknotes trail and a km range into the pieces every watch format needs: stretches of track within a point budget, course points sitting on track points, and names that fit.
It writes no file format; the FIT encoder (`../fit/`) and a GPX writer consume its output.
It is pure TypeScript with no DOM, Node, `crypto` or `TextEncoder` use, typechecks with `lib: ["ES2022"]` alone, and imports only from `src/lib`, so it can move to `src/lib/` as it stands.
Nothing outside `poc/watch-export/core/` was changed.

## Running the tests

```bash
npx vitest run --config poc/watch-export/core/vitest.config.ts               # 20 tests
npx vitest run --config poc/watch-export/core/vitest.config.ts --silent=false  # also prints the results table
```

The root Vitest config only collects `src/`, `scripts/` and `contours/scripts/`, so the PoC has a config of its own.
The suite reads the built trails from this checkout's `public/data/generated/` when it exists, else from the main checkout at `/home/eamon/projects/tracknotes/public/data/generated/` (read-only), else from `TRACKNOTES_GENERATED_DIR`; without any of them the real-data cases are skipped.
This worktree has no `node_modules`, so here the suite was run with the main checkout's binary (`/home/eamon/projects/tracknotes/node_modules/.bin/vitest`).

## API

The trail handed in must already be oriented in the hiker's direction with the plan's alternates spliced in, exactly as `planToGpx` requires: the web's `activeTrail()`, the phone's `usePlanRoute().trail`.
This module never reverses or splices, and every km it takes or returns is active-direction route km.

| Function | What it does |
|---|---|
| `sliceRoute(trail, fromKm, toKm)` | The route between two km as one stretch per side of each route break (`sliceAcrossRouteBreaks`), with endpoints interpolated at the exact km. |
| `rangeOfDays(days)` | The km range of one or several consecutive `ComputedDay`s. |
| `rangeBetweenWaypoints(trail, idA, idB)` | The km range between two waypoints, in either order. |
| `simplifyToBudget(stretches, { maxPoints, mustKeep, minToleranceM })` | Simplifies to a hard point count and reports the tolerance used and the error introduced. |
| `findLongSegments(stretches, thresholdM)` | The longest step of a source slice and every step over the threshold. |
| `chooseCoursePoints(trail, slice, options, stretches?)` | The on-route waypoints in range that pass the type filter, plus the plan's stops, cut to a cap by priority. |
| `mustKeepFor(slice, chosen)` | The slice indices those course points sit on, for `simplifyToBudget`. |
| `snapCoursePoints(slice, simplified, chosen)` | Each course point on the nearest kept track point of its stretch. |
| `planStopsForExport({ plan, trail, days, resupplyStops })` | Night stops and resupply stops chosen the way `planToGpx` chooses them. |
| `symbolsForWaypointType(type)` | FIT course point type (current and legacy), Suunto `<type>` and GPX `<sym>` for any type string. |
| `shortenName(text, limit)`, `courseName(parts, limit)`, `foldToAscii`, `trailCode`, `utf8Length` | Names. |
| `buildWatchRoute(trail, options)` | All of the above in order: slice, choose, simplify around the chosen points, snap, name. |

Data exported alongside: `WAYPOINT_SYMBOLS` (the mapping table), `TURN_OFF_SYMBOLS`, `SUUNTO_WAYPOINT_TYPES`, `DEFAULT_EXCLUDED_WAYPOINT_TYPES`, `DEFAULT_TYPE_PRIORITY`, `WATCH_PRESETS`, `GARMIN_GPX_WAYPOINT_SNAP_M`.

`buildWatchRoute` returns `{ fromKm, toKm, stretches, coursePoints, stats }`.
Each stretch has `points` (`lat`, `lon`, `ele`, `dist`, and `src`, the index in `trail.track.points`, or -1 for an interpolated end), its km range, `inputPoints`, `toleranceM` and `maxErrorM`.
Each course point has `name`, `shortName`, `type`, `baseType`, `isTurnOff`, `roles`, `symbols`, the position of the track point it sits on, `stretch` and `index` into `stretches[].points`, `km`, `kmFromStart`, the place's own position (`place`), `offRouteM` and `snapM`.
A stretch's `points` and a course point's `lat`/`lon`/`km` (as `dist`) are the FIT encoder's `FitTrackPoint` and `FitCoursePoint` shapes, on the same km ladder, so one stretch maps onto one `FitCourseInput` without conversion.

## Decisions

### Slicing

- A route break inside the range ends one stretch and starts the next; nothing ever joins them.
- A km boundary between two track points gets a point interpolated on the straight line between them (position, elevation and km), so consecutive days share an endpoint exactly.
- A boundary closer than 1 m to an existing point uses that point.
- A boundary that falls in the unwalked step across a break moves to the break's near edge: nothing is interpolated across water.
- Interpolated endpoints are the only points this module ever creates, and at most two per slice (`src === -1`); the tests check that every other output point is an untouched point of the trail.
- A stretch of fewer than two points is dropped, as `planToGpx` does.
- On Te Araroa a sliced end can sit on a step several hundred metres long; the interpolated point is on the drawn line, which is all the data knows.

### Simplification

- It uses the repo's one Douglas-Peucker, `douglasPeuckerIndices`, bisecting the tolerance; no second simplifier was added.
- The budget is hard: the search only ever returns a tolerance whose count it has measured to fit (Douglas-Peucker's count is not strictly monotone in the tolerance), and the count is checked once more before returning.
- A track already under budget is returned untouched unless `minToleranceM` is given.
- It runs per stretch, so the points either side of a break always survive and no corner is cut across one.
- `budgetPer: 'stretch'` (the default in `buildWatchRoute`) gives each stretch the whole budget, for one file per stretch, which is what all three research notes recommend; `'route'` shares one budget across the stretches at one common tolerance, for a single multi-segment file.
- Course points are pinned: each stretch is cut at the pinned indices and each run simplified on its own, so a course point's track point always survives.
- If the pins alone exceed the budget, the ones that fit are kept, spread evenly, and the rest of those course points move to the nearest kept point; `droppedMustKeep`, `snapM` and `stats.coursePointsMoved` say so.
- A budget that cannot hold two points per stretch throws `RangeError`.
- `maxErrorM` is measured (the farthest any dropped point lies from the simplified line), not assumed from the tolerance, and is what "accurate to within N m" should quote.
- It is the error against the Tracknotes track, and says nothing about how good that track is.
- `distanceToSegmentM` is a local copy of the equirectangular point-to-segment distance because `gpx-optimizer`'s `perpendicularDistance` is not exported; when this moves to `src/lib`, export that one and delete the copy.
- Speed: the whole CDT (71,737 points) to 10,000 takes under 2 s including reading the JSON, and the whole of Te Araroa three ways under 3 s.
- The search re-runs Douglas-Peucker up to about 40 times, so a pathological track (a 1,000-point zig-zag, in the tests) costs most of a second per call; a real track does not behave that way, but the phone should run a whole-trail export off the interaction path.

### Sparse sources

- `findLongSegments` reports the longest step of the source slice and, when the caller gives a threshold, each step over it with its km range.
- There is deliberately no default threshold: how far between points is too far to follow is the hiker's judgement, not a constant.
- Nothing is densified: a 10 km step on the CDT stays a 10 km straight line, and the export screen should say so, because a watch's off-course alarm measures against that line.
- Run it on the slice, not the simplified output: a long segment after simplification lies within `maxErrorM` of the source and is not a data problem.

### Course points

- Only `trail.waypoints` is read: on-route waypoints.
- `pois` and `offTrailWaypoints` are not in the input type at all.
- A course point sits on the route where the route passes the place (`trackIndex`), never at the place's own coordinates: Suunto needs a `<wpt>` exactly on a track point, Garmin Connect drops one further than about 35 m from the track, and a FIT course point is by definition on the course.
- The place's own position and its distance from the route are kept in `place` and `offRouteM` for a writer that wants to say "400 m off route" in a description.
- Type filter: `excludeTypes` defaults to `DEFAULT_EXCLUDED_WAYPOINT_TYPES` (`waypoint`, `milestone`), exported so the UI shows it as the initial value of an option; `excludeTypes: []` includes everything and `includeTypes` narrows.
- A place the plan names (night stop, resupply stop) is always included whatever its type, and is kept first under a cap.
- A plan stop that is a trail waypoint becomes that waypoint's course point with a `roles` entry, keeping the waypoint's symbol (a hut stays a hut); one that is not becomes a course point of its own at its km.
- Cap: when candidates exceed `maxCoursePoints`, whole priority tiers are kept in order and the tier that overflows is thinned evenly along the route; `stats.cappedByType` and `excludedByType` say what was left out, so the screen can read "20 of 35: 15 mile markers left out".
- `DEFAULT_TYPE_PRIORITY`: plan stops, then water, then resupply and trail breaks, then huts and camps, then trailheads and crossings, then junctions, then scenery, then unclassified and mile markers.
- With `budgetPer: 'stretch'` the cap applies per stretch, like the point budget.
- Two course points may share one track point (a hut and its water tank); no writer has been tested against that yet.

### Type mapping

`WAYPOINT_SYMBOLS` is a `Record` over `WaypointType`, so a new waypoint type is a compile error until it has a row.

| Tracknotes type | FIT | FIT legacy (0-25) | Suunto `<type>` | GPX `<sym>` |
|---|---|---|---|---|
| `campsite` | campsite | generic | Camping | Campground |
| `hut` | shelter | generic | Lodging | Lodge |
| `water`, `water-tank` | water | water | Water_point | Drinking Water |
| `town` | service | generic | Building | City (Small) |
| `resupply` (and a planned resupply stop) | store | food | Food | Shopping Center |
| `food` | food | food | Restaurant | Restaurant |
| `accommodation` | shelter | generic | Hotel | Lodging |
| `caravan-park` | campsite | generic | Camping | RV Park |
| `teahouse` | shelter | generic | Hostel | Lodge |
| every `*-access` turn-off | generic | generic | Crossroads | Flag, Blue |
| `trailhead` | generic | generic | Parking | Trail Head |
| `road-crossing` | crossing | generic | Road | Crossing |
| `inlet-crossing` | crossing | generic | River | Crossing |
| `gap` (trail break) | alert | generic | Info | Information |
| `junction` | generic | generic | Crossroads | Waypoint |
| `milestone` | mileMarker | generic | Waypoint | Mile Marker |
| `side-trip` | generic | generic | Trail | Waypoint |
| `mountain` | summit | summit | Peak | Summit |
| `beach` | generic | generic | Beach | Beach |
| `endpoint` | generic | generic | Waypoint | Flag, Green |
| `poi` (the curated waypoint type) | generic | generic | Sight | Scenic Area |
| `waypoint`, and anything unknown | generic | generic | Waypoint | Waypoint |
| a night stop that is no waypoint | checkpoint | generic | Camp | Flag, Green |

- **A turn-off never takes the served place's symbol.**
  `symbolsForWaypointType` decides `isAccessWaypoint` before any other lookup, so `water-access` (in the data, not in the taxonomy), `hut-access` and an imported `spring-access` are all a plain turn-off.
  A water symbol on the route is a claim that there is water on the route.
- `baseWaypointType()` is used for a turn-off's cap priority (`PRIORITY[type] ?? PRIORITY[base]`, so a town turn-off ranks with towns) and for `baseType` on the course point; it is never used to pick a symbol.
- Other people's type words (`spring`, `supermarket`) borrow the water and resupply rows through `isWaterWaypoint` and `isResupplyWaypoint`, after the turn-off check.
- The FIT names are the keys of `COURSE_POINT_TYPE` in `../fit/fit-course.ts`, and a test reads that file to check each one exists and each legacy one is in the 0-25 range.
- The table agrees with the FIT PoC's `COURSE_POINT_FOR_WAYPOINT` on every row; the feature should keep one table, and this one carries the Suunto and GPX columns.
- The Suunto values are all from Suunto's published list (tested); the `<sym>` values are Garmin symbol names from memory and are not verified against a device.

### Names

- `shortenName` leaves a name that fits alone; otherwise it drops bracketed asides ("Waterton Park (Alberta) (access: …)" becomes "Waterton Park"), then applies English abbreviations one at a time (Junction to Jct, Mount to Mt, Track to Tk), then cuts, never inside a character, keeping the start.
- The limit counts characters (code points) or UTF-8 bytes (`unit: 'bytes'`, for a FIT string field), counted by hand.
- `ascii: true` folds first: Ōtaki to Otaki, the arrow to `>`, typographic dashes and quotes to plain ones, anything else non-ASCII removed.
- `courseName` puts the distinguishing part first and steps down as the limit tightens:

| Limit | Result |
|---:|---|
| 32 | `TA D012 Ōtaki→Waikanae` |
| 32, ASCII | `TA D012 Otaki>Waikanae` |
| 16 | `TA D012 Waikanae` |
| 15, day unpadded | `TA D12 Waikanae` |
| 13 | `TA D012 Waika` |
| 8 | `TA D012` |
| 5 | `D012` |

- The day number is zero-padded to the plan's day count when `day.of` is given, so a watch's alphabetical list sorts.
- Several days read `TA D12-14 Ōtaki→Waikanae`; a slice cut by a break into several files gets a letter, `TA D12b Waikanae`.
- A day keeps its destination when both ends do not fit; a section without a day keeps both ends, each cut to half the room (`CDT Lords→Silve`).
- The prefix is `config.shortName` when it is at most 5 characters (`CDT`), else the initials of the name (`TA`, `GNW`).

### Presets

`WATCH_PRESETS` holds starting figures, each with a `basis` string saying where it comes from.

| Preset | Track points | Course points | Course name | Point name | Basis |
|---|---:|---:|---:|---:|---|
| `any-watch` | 1000 | 50 | 15 | 10 | Under Polar's 1500 and Garmin's 50. |
| `polar-legacy` | 500 | 50 | 15 | 10 | Polar documents 500 points. |
| `polar` | 1500 | 50 | 15 | 10 | Polar documents 1500 points. |
| `coros` | 5000 | 199 | 24 | 16 | COROS advises fewer than 200 waypoints (DURA); points assumed. |
| `suunto` | 2000 | 100 | 24 | 16 | Nothing published; all assumed. |
| `garmin-safe` | 10000 | 50 | 15 | 10 | 50 course points on older watches (reported); lag reported above 10-14k points. |
| `garmin-modern` | 10000 | 200 | 15 | 15 | 200 course points on fenix 5 Plus to 7, Forerunner 945/955, Edge (reported). |

Only Polar's two point counts are vendor-documented.
**Every name length in the table is an assumption**: none of the four research notes found a documented figure, and 15 and 10 are the old Garmin Edge figures from memory.
The FIT PoC's field defaults (47 and 31 bytes) bound what the file can carry, not what a watch shows.

## Results

Real built trails (main checkout build of 2026-12-12), from the test run.
"Max error" is the farthest a dropped point lies from the simplified line.
"Longest source step" is the longest gap between consecutive points of the source inside the slice.
"Course points" is kept / candidates after the type filter, with the default filter unless noted.

| Trail and slice | km | Budget | Points in | Points out | Stretches | Max error (m) | Longest source step (m) | Course points |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| Te Araroa, 11.5 km across the first break | 11.5 | 1000 | 99 | 99 | 2 | 0 | 1,141 | 4/4 (all types) |
| CDT, a 25 km day over its sparsest step | 25.0 | 1000 | 37 | 37 | 1 | 0 | 10,370 | 0/0 |
| Overland, plan day 2 (Windermere Hut to Kia Ora Hut) | 23.6 | 1000 | 3,546 | 998 | 1 | 1.5 | 32 | 9/9 |
| Overland, plan day 2 | 23.6 | 500 | 3,546 | 497 | 1 | 3.6 | 32 | 9/9 |
| Overland reversed, plan day 1 | 28.6 | 1000 | 3,507 | 994 | 1 | 2.2 | 40 | 17/17 |
| Overland, whole trail | 62.1 | 1500 | 10,026 | 1,494 | 1 | 3.3 | 40 | 32/32 |
| Overland, whole trail | 62.1 | 10000 | 10,026 | 9,623 | 1 | under 0.05 | 40 | 32/32 (all types) |
| Heysen, km 300 to 325 | 25.0 | 1500 | 567 | 567 | 1 | 0 | 1,742 | 7/7 |
| Heysen, km 300 to 325 | 25.0 | 500 | 567 | 490 | 1 | 0.2 | 1,742 | 7/7 |
| Te Araroa via the Omahuta-Puketī Forest bypass (alternate spliced) | 35.3 | 1000 | 482 | 482 | 1 | 0 | 698 | 1/1 (all types) |
| CDT section, St. Mary to Lincoln | 366.5 | 10000 | 6,028 | 6,028 | 1 | 0 | 554 | 20/35 (cap 20, mile markers on) |
| CDT, whole trail | 4,817.0 | 10000 | 71,737 | 9,948 | 1 | 62 | 10,370 | 50/196 (cap 50) |
| Te Araroa, whole trail, 7 files with the budget each | 3,056.8 | 1500 | 35,441 | 9,860 | 7 | 108 | 5,793 | 293/293 (cap 199 each) |
| Te Araroa, whole trail, one file of 7 segments | 3,056.8 | 1500 | 35,441 | 1,491 | 7 | 308 | 5,793 | 199/293 (cap 199) |
| Te Araroa, whole trail, one file of 7 segments | 3,056.8 | 500 | 35,441 | 489 | 7 | 1,023 | 5,793 | 50/293 (cap 50) |

What the numbers say:

- A day is cheap everywhere: the densest day in the data (Overland, 150 points per km) fits Polar's old 500 points within 3.6 m, and 1000 within 1.5 m.
- A day on Te Araroa, the CDT or the Heysen is already under every budget, so simplification is not their problem; the source spacing is (steps of 1.1 to 10.4 km in these slices).
- The whole of Te Araroa in 1500 points is off by up to 308 m, and in 500 points by over 1 km: a whole long trail in one Polar route is not navigable, and the screen should show that figure rather than refuse.
- The budget is used, not wasted: outputs land within 1% of the budget on a dense track.
- The whole CDT at Garmin's 10,000 points is within 62 m, but only 50 of its 196 default course points fit the safe cap, which is the stronger reason to export by section.

## Open questions

- **Name lengths are unknown for every brand.** The presets guess; a device check of course-name and course-point-name truncation on one watch per brand replaces the guesses.
- **Is the default cap priority acceptable as a default, and where is the hiker's choice stored?** By the "the app informs, never decides" rule the excluded types and the order belong to the hiker, per device (`PlanUiPrefs`, `plan-inputs-store`); this PoC only exports the initial values.
- **A route break in a one-course format.** The core returns stretches and takes no position; the FIT writer's timer-event gap and "one file per stretch" both work from the same output, and the lettered course names (`D12a`, `D12b`) are ready for the second.
- **The off-route walk to a stop** (`offTrailPath`, `walkIn`/`walkOut`) is not in the course, so a day's course is shorter than its day card when a stop is off the route; the course point sits at the turn-off with `offRouteM` saying how far away the place is.
- **Hikers' own `hw_` waypoints and a taken alternate's waypoints** are included exactly when the trail object handed in has them in `waypoints` (`plannedRouteTrail` does merge an alternate's); nothing here treats them specially.
- **A place the route passes twice** appears once per pass in `trail.waypoints`; a plan role attaches to the first pass in range, which may be the wrong one on an out-and-back.
- **Names with no Latin letters** (Shikoku's temple names in Japanese, if any are stored that way) fold to an empty string under `ascii`; `buildWatchRoute` then keeps the unfolded name, and the writer needs a rule.
- **Duplicate short names** after cutting ("Windy Ridge Jct" twice) are not made unique.
- **`gap` as FIT `alert`** follows the FIT PoC; `transport` or `info` may read better on a watch for a ferry landing.
- **The `<sym>` column is unverified**, and Garmin Connect's treatment of `<sym>`/`<type>` on GPX import is undocumented.
- **The phone's thinned track** (about 5,000 points a trail) makes every figure above worse there: this core reports it honestly through `longestSourceSegmentM`, but cannot fix it.
- **Elevation after simplification** is not budgeted: Douglas-Peucker here is horizontal only, so a watch's ascent total from 500 points will read lower than the trail's; a writer should carry the trail's own climb figures (`calculateElevationBetween`) in the file header rather than let the watch sum the thinned profile.
- **Te Araroa has 11 waypoints whose `totalDistance` differs from their `trackIndex` point's km by more than 20 m**; this core trusts `trackIndex`.
