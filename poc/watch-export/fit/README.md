# FIT course encoder: proof of concept

A dependency-free TypeScript encoder for FIT course files (FIT file type 6), for "send route to GPS watch".
It is a proof of concept: nothing outside `poc/watch-export/fit/` uses it, and no device has loaded its output yet.
The encoder is written to move into `src/lib/` unchanged; the dependencies in this directory's `package.json` are validation tools only.

## Files

- `fit-course.ts` — the encoder (`encodeFitCourse`), the full `course_point` enum, and the FIT primitives (CRC, semicircles, hand-rolled UTF-8).
- `tracknotes-course.ts` — from a built trail JSON to the encoder's input: km slicing, break re-basing, and the waypoint type to course point type table.
- `gpx-tcx.ts` — small GPX 1.1 and TCX v2 course writers, for comparison only (production GPX should use the serialiser in `src/lib/gpx-parser.ts`).
- `generate-samples.ts` — writes `samples/` from `public/data/generated/*.json`.
- `fit-course.test.ts` — the vitest suite (33 tests).
- `samples/` — generated files and `manifest.json` (points, course points, bytes).
- `third-party/` — downloaded, untrusted, git-ignored: the FIT SDK zip, the XSDs, and two real course files.

## Running it

```bash
cd poc/watch-export/fit
npm install
npm test
npx tsc --noEmit -p .
npx tsx generate-samples.ts --data <path to public/data/generated> --speed-kmh 4
```

`--speed-kmh` has no default, because pace is the hiker's figure.
The samples here were written at 4 km/h from the main checkout's generated data (the worktree has none, as it is git-ignored).
The samples start at a fixed time (2027-01-01T20:00Z) so they are reproducible byte for byte.

## Design

`encodeFitCourse(input)` is a pure function from a course to a `Uint8Array`.
It uses only `Uint8Array`, `DataView` and `Float64Array`: no Node `Buffer`, no `TextEncoder`, no `crypto`, no `Date`.
The caller passes `startTime`, so the same input always gives the same bytes.
UTF-8 is encoded by hand, and a test checks it against `TextEncoder` byte for byte, including astral characters and lone surrogates.

The input is a course name, the route points (`lat`, `lon`, optional `ele`, cumulative `dist` in km), optional break indices, course points, a start time, and an optional timing.
`dist` need not start at zero: the encoder subtracts the first point's, so a day slice passes whole-trail km for both points and course points.
The encoder throws on fewer than two points, a non-finite coordinate, or distance running backwards.

## Message layout

All messages are little-endian, protocol 1.0, with a 14-byte header carrying its own CRC, and a file CRC at the end.
Each message kind has one local message type, defined once.

| #   | Message            | Fields                                                                                                                                                                           |
| --- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `file_id`          | `type` = 6 (course), `manufacturer` = 255 (development), `product` = 0, `serial_number`, `time_created`                                                                          |
| 2   | `course`           | `name` (string, at most 47 bytes plus NUL), `sport` = 17 (hiking), `sub_sport` if given                                                                                          |
| 3   | `lap`              | `timestamp`, `start_time`, start and end position, `total_distance`, then `total_elapsed_time` and `total_timer_time` if timed, then `total_ascent` and `total_descent` if given |
| 4   | `event`            | timer `start` at the start time                                                                                                                                                  |
| 5   | `record` × n       | `timestamp` if timed, `position_lat`, `position_long`, `distance`, `altitude` if any point has one, `speed` if timed                                                             |
| 5   | `course_point` × m | `message_index`, `timestamp` if timed, position, `distance`, `type`, `name`; interleaved, each after the first record at or past its distance                                    |
| 6   | `event`            | timer `stop_disable_all` at the end time                                                                                                                                         |

Units are FIT's: positions in semicircles (degrees × 2³¹ / 180), distance in centimetres (scale 100), altitude as (m + 500) × 5 in a uint16, speed in mm/s, lap times in ms, timestamps in seconds since 1989-12-31T00:00:00Z.
An unknown elevation is written as the FIT invalid value, and the altitude field is left out altogether when no point has one.
A lap climb that does not fit a uint16 of metres (the whole Te Araroa) is written as invalid rather than wrapped.
A timed record is 21 bytes and an untimed one 15.

This is the layout of Garmin's own recipe (`cs/Cookbook/CourseEncode/Program.cs` in the FIT SDK) and of Garmin's course document, which gives the order "File Id, Course, Lap, Event Timer Start, Record, Course Point, Event Timer Stop" and allows course points to be "interleaved with the Record message by timestamp".

## Decisions

### Timestamps

Garmin's course document lists `timestamp` as required on `record`, `course_point`, `lap` and `event`, and says the start time is arbitrary so long as every time in the file is relative to it.
Every real course file examined carries timestamps, and Garmin Connect's also carries `speed`.
So a conforming course needs a pace, and the encoder takes it as a parameter with no default: `timing.speedKmh`, or `timing.elapsedSeconds` (one entry per point) when the caller has a better model such as the shared day calculator's time index.
Timestamps are whole seconds and may repeat on close points, as they do in Garmin's recipe.
`speed` is the speed over the step arriving at each record, and 0 on the first.
With `timing` omitted the encoder still writes a file, with no record or course point timestamps, no speed and no lap times.
That file decodes cleanly but does not follow Garmin's document, so it is for device experiments only (`samples/*.notime.fit`).

### Route breaks

`src/lib/route-breaks.ts` models a break as the index of the first point after it, with route km that does not advance across it.
The encoder takes those indices as `breaks`.
Nothing found describes a discontinuity in a FIT course: not Garmin's documents, not gpsbabel's writer, not any exporter's output.
The default, `gaps: 'line'`, therefore writes nothing special: the records continue, the distance stays level across the break, and a device will probably draw a straight line.
`gaps: 'timer-events'` is the experiment: a timer `stop_all` after the last record before the break and a timer `start` before the first after it, with zero speed on the step across.
gpsbabel's reader starts a new segment on a timer start, which is the only precedent.
In that mode a course point at the break's km is written on whichever side of the break it is nearer to, so "Trail ends" precedes the events and "Trail resumes" follows them.
The Te Araroa data already has `gap` waypoints at its breaks, so the hiker is told either way.
The other option, one course per continuous stretch, needs no encoder support.

### Course points

`COURSE_POINT_TYPE` is the whole enum from profile 21.223 (0–25 and 27–53; 26 is unassigned), and a test compares it with the SDK's.
`tracknotes-course.ts` maps every `WaypointType` to one, as a `Record` so a new waypoint type fails to compile until it is mapped.

| Waypoint type                             | Course point |
| ----------------------------------------- | ------------ |
| `campsite`, `caravan-park`                | `campsite`   |
| `hut`, `accommodation`, `teahouse`        | `shelter`    |
| `water`, `water-tank`                     | `water`      |
| `town`                                    | `service`    |
| `resupply`                                | `store`      |
| `food`                                    | `food`       |
| `mountain`                                | `summit`     |
| `milestone`                               | `mileMarker` |
| `road-crossing`, `inlet-crossing`         | `crossing`   |
| `gap`                                     | `alert`      |
| every `-access` type, and everything else | `generic`    |

A turn-off is never given the icon of the place it leads to, in keeping with "a `water-access` turn-off is never water"; its name carries the meaning.
POIs are not read at all.
Each course point is placed at the route point the waypoint projects to (`trackIndex`), because a watch counts down to a course point along the course; `snapToRoute: false` keeps the waypoint's own position.
Its distance is that route point's, which matters: with a zero distance Garmin's Up Ahead drops the points once recording starts.
Names are cut at a UTF-8 code point boundary to 15 bytes by default, the cap Garmin Connect applies, and all share one field width.
That is short: "Whangārei Heads turn-off" becomes "Whangārei Head".
`legacyCoursePointTypes` maps the types added after the original set to their nearest original (`store` to `food`, most to `generic`), for firmware that does not know them.

### Identity

`manufacturer` is `development` (255) and `product` 0, as Garmin's recipe writes for third parties.
Garmin Connect and RideWithGPS both write manufacturer 1 (garmin) and product 65534 (connect); the encoder has options for both fields if a device turns out to care.

## Validation

- **Garmin FIT JavaScript SDK** (`@garmin/fitsdk` 21.223): every test decodes with `isFIT`, `checkIntegrity()` true and an empty `errors` list.
  The round-trip test checks every field: positions within half a semicircle, distances within 5 mm, altitudes within 0.1 m, timestamps, speed, lap totals, names including "Te Araroa – Ōtaki" and Japanese, all 53 course point types, and message order.
- **`fit-file-parser`** 1.21, an independent decoder, reads the same values.
- **Garmin FitCSVTool** (Java, FIT SDK 21.188, OpenJDK 21): all ten sample `.fit` files convert with exit code 0 and no error output, including the untimed and timer-gap variants.
- **Real files**: FitCSVTool output of a Garmin Connect course export and a RideWithGPS one (from the public `mshroyer/coursepointer` repository) was compared with ours.
- **GPX and TCX**: all eight sample XML files validate with `xmllint --schema` against the official GPX 1.1 and TCX v2 XSDs.

### Against a Garmin Connect export

|                | Garmin Connect                                                                          | RideWithGPS                          | This encoder                                      |
| -------------- | --------------------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------------- |
| Byte order     | big-endian                                                                              |                                      | little-endian                                     |
| Order          | file_id, course, lap, start, records with course points interleaved, stop, file_creator | course points all before the records | as Garmin Connect, without file_creator           |
| `file_id`      | manufacturer 1, product 65534, `number` 1                                               | same                                 | manufacturer 255, product 0                       |
| `course`       | name, sport, sub_sport, one unknown field                                               |                                      | name, sport                                       |
| `lap`          | also ascent, descent, bounding box, `avg_speed` 0, `message_index`                      |                                      | ascent and descent only if given; no bounding box |
| `record`       | position, timestamp, speed, distance, altitude, two unknown fields                      | no speed                             | position, timestamp, speed, distance, altitude    |
| `course_point` | message_index, timestamp, type, position, distance, name (16 bytes)                     | names cut to 10, no message_index    | same fields as Garmin Connect                     |
| Final event    | timer, type 9                                                                           | type 9                               | type 9                                            |

Garmin Connect resamples its records to about one every 5 s at constant speed; ours keeps the trail's own points.
Garmin's recipe ends with `stop_all` (4), but its document, Garmin Connect, RideWithGPS and gpsbabel all use `stop_disable_all` (9), so the encoder does.

## File sizes

Bytes, at 4 km/h.

| Sample                            | km      | Points | Course points | FIT     | FIT untimed | GPX       | TCX       |
| --------------------------------- | ------- | ------ | ------------- | ------- | ----------- | --------- | --------- |
| Six Foot Track, whole             | 44.5    | 1,734  | 11            | 37,045  | 26,574      | 127,274   | 451,875   |
| Six Foot Track, km 0–25           | 25.0    | 1,054  | 8             | 22,663  | 16,284      | 77,418    | 274,958   |
| Te Araroa, km 395–420 (one break) | 24.9    | 254    | 8             | 5,865   | 4,286       | 19,461    | 68,528    |
| Te Araroa, whole (six breaks)     | 3,056.8 | 35,441 | 598           | 766,019 | 550,958     | 2,613,758 | 9,382,497 |

FIT is about a third the size of GPX and a twelfth of TCX.
The GPX here has no times; the TCX must have them, because its schema requires `Time` on every trackpoint and course point.
TCX also caps a course name at 15 characters and a course point name at 10, and knows only course point types 0–15.
The whole-trail Te Araroa XML samples are git-ignored for their size.

Size is not the limit on the whole Te Araroa; the device is.
Users report watches lagging or freezing above roughly 10,000 track points, and course points are capped at about 200 on recent watches and Edges and 50 on older Forerunners, with the excess dropped.
A whole long trail therefore needs simplifying (the trail's `displayPoints` are 12,017) and its course points thinning, or the export should be per day or per section, which is also what a hiker navigates.

## Open questions only a device can settle

1. Does a Garmin watch accept the file at all, by USB into `GARMIN/NewFiles` and through Garmin Connect import, with manufacturer `development`?
   One 2026 forum report has Connect-imported FIT courses showing "Invalid course" on Edge units, cause unknown.
2. What does the watch draw at a route break in the default file, and does `timer-gaps` change it, break navigation, or get the file rejected?
3. Does the untimed file load, and if so what do ETA and Virtual Partner show?
4. Does the synthetic pace show anywhere the hiker would take for a promise (ETA, time to next), and does a flat pace on steep ground mislead there?
5. Do `campsite`, `shelter`, `store`, `crossing`, `alert` and `mileMarker` show their own icons on the target watches, and what does older firmware do with them: generic, or dropped?
6. How many bytes of a course point name does the watch show and accept, are macrons and other non-ASCII drawn, and would a 31-byte name be rejected?
7. Do course points snapped to the route behave better in Up Ahead than ones left at the waypoint's own position?
8. Does the watch recompute distance, and does a level distance across a break upset it?
9. How many track points and course points do the target watches take before they lag or truncate?
10. Does ClimbPro work from our altitude?
11. Do Coros, Suunto and Polar take this FIT at all?
    Their documentation only promises GPX (Coros, Suunto) and GPX or TCX (Polar, which also thins routes to 500 or 1,500 points), so GPX with `wpt` stays the fallback for them.

## Not done

- No bounding box, `file_creator`, `sub_sport` default or course `capabilities`; none is required and Garmin Connect's own `capabilities` field is absent.
- No ASCII folding of names; question 6 decides whether it is needed.
- Slices cut at existing points; they do not interpolate a point at the exact km.
- Alternates and side trips are not exported.
