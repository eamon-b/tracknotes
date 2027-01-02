# Core library (`src/lib/`)

Moved out of `CLAUDE.md` (issue #160) so the per-module detail is read on demand rather than loaded into every session.
`CLAUDE.md` keeps the commands, the rules and a pointer here;
keep this file in step with the code it describes.

Shared processing modules (used by both web and mobile):
- `distance.ts` - `haversineDistance` and `EARTH_RADIUS_METERS`, the one copy of each
- `gpx-parser.ts` - Parse GPX XML into structured data;
  `parseGpx(xml, adapter?, limits?)` is platform-neutral (see XML adapters below) and parses coordinates strictly (throws instead of plotting 0,0);
  a track point with no usable `<ele>` reads as 0 and is marked `eleMissing`
- `xml-adapter.ts` - Minimal XML node interface (`querySelectorAll`/`querySelector`/`childElement`/`getAttribute`/`textContent`, tag selectors only) + the DOMParser adapter.
  `querySelector` searches every descendant, so a field that must be the element's *own* (`<wpt>`'s `<name>`/`<type>`, not its `<link>`'s) goes through `childElement`
- `xml-adapter-fxp.ts` - fast-xml-parser adapter (the React Native path — Hermes has no DOMParser)
- `parse-coordinate.ts` - Whole-string decimal parsing for coordinates (`parseFloat` alone accepts `-37.1abc` and `Infinity`)
- `track-spurs.ts` - Detects and extracts self-retraces ("spurs") folded into the main-route segment, e.g. the Larapinta's Mt Sonder summit return, which name-based classification cannot see
- `waypoint-dedupe.ts` - Merges near-duplicate waypoints (same cleaned name and type a few tens of metres apart) in built trail data
- `off-track.ts` - Off-track sections: stretches of the main route with no formed or marked track (`OffTrackKind`: `unmarked`, `cross-country`, `river`, `snow`, `glacier`, `scree`, `beach`, `rock-hop`).
  `parseOffTrackFile`/`resolveOffTrackSections` turn a trail's `off-track.json` (waypoint-id, coordinate or km ends) into `ProcessedTrail.offTrackSections` in main-route km, failing on any end they cannot place;
  everything that reads the built field goes through `readOffTrackSections`, which never throws, drops malformed entries and keeps an unknown kind (labelled "Off-track" by `offTrackKindLabel`), because the field reaches older and newer app builds over the air.
  `offTrackBetween`/`offTrackSummaryText` measure a stretch ("3.2 km off-track: glacier"), `offTrackAhead` finds the section a km is in or the next one ahead (no look-ahead cut-off: it is the next, like "Next water"), and `offTrackSectionPaths` cuts a section's line out of `points` or `displayPoints`, ends interpolated, split at route breaks.
  `createReversedTrail` mirrors sections (`mirrorOffTrackSections`) and `plannedRouteTrail` moves them to route km, dropping any part a taken alternate bypasses, so every consumer reads them in its own km.
  They describe the ground and never decide anything for the hiker.
- `trail-reverse.ts`, `variant-reverse.ts` - Direction reversal for a whole trail and for its variants (alternates, side trips), shared by web and mobile.
  A junction on a parent alternate (`parent`; the end has no `startTrackIndex`/`endTrackIndex`, which only a main-route junction carries) is carried along that alternate, not mirrored about the main route: `createJunctionMapper` gives `parentNew.startDistance + parent.distance - (km - parentOld.startDistance)` for a turned-round parent, `parentNew.startDistance + (km - parentOld.startDistance)` for a one-junction one, through any chain of parents.
  An end is taken to be on the named parent when its km is within the parent's length and its point beside the parent's line, else on whichever other alternate fits (the CDT's Lake Solitude cross-country rejoins a different alternate from the one it leaves), else it mirrors as before.
  Mirroring a child about the main route put the CDT's Storm Lake Creek Road about 150 km off and two Te Araroa bypasses about 15 km off;
  `trail-reverse.test.ts` holds every nested junction in the CDT and Te Araroa assets beside its km on its alternate in both directions.
  `transformSideTrips` takes the stored alternates for the same reason, and `mirrorPoiDistances` uses the same mapper
- `plan-direction.ts` - The only sanctioned conversion between stored NOBO-absolute plan km and the active direction's km
- `format-distance.ts` - Unit-aware distance formatting, the single choke point for km → display string
- `climate-aggregate.ts` - Aggregates Open-Meteo daily series into monthly averages for `fetch-climate.ts` (the app has no climate for imported trails)
- `escape.ts` - `escapeHtml` (see the hard rule in `CLAUDE.md`)
- `comments-api-types.ts` - Wire types for the comments API, imported by the app and the worker.
  Plain types only: no runtime imports, no DOM or Node globals
- `moderation-attention.ts` - `needsAttention`: which reported or reviewed comments and shared waypoints still need an admin, shared by the moderation page and the comments API's counts route (`GET /v1/admin/moderation/counts`, which the daily moderation check `scripts/moderation-queue.ts` reads, and whose tests check its SQL agrees)
- `gpx-optimizer.ts` - `douglasPeuckerIndices` (the one Douglas-Peucker, its distance inlined for speed and held to `perpendicularDistance` by a test; `community-checks` keeps a budgeted copy of its own) and its `perpendicularDistance` (metres from a point to a segment, exported so `watch-route` measures a simplification's error with the same function that made it), `fillMissingElevation` (a height for the points the parser marked `eleMissing`, between the known ones either side; imports only), elevation spike removal and smoothing, `calculateElevationStats`/`cumulativeElevationChange` (the hysteresis climb, as imports count it), `wholeSwingClimb` (each swing of at least the threshold counted whole, from its low point to its high point), `distanceSmoothedClimb` (`wholeSwingClimb` over heights averaged by metres walked, for a trail with a `climb` setting) and `GPX_OPTIMIZER_DEFAULTS` (spike threshold, smoothing window).
  The gpx-tools optimise/batch/serialise pipeline it was ported with is gone: nothing called it
- `track-simplify.ts` - Target-point-count simplification + coordinate truncation (the mobile point budget); `simplifyTrack` is `douglasPeuckerIndices` mapped back to the points, and `simplifyToTargetIndices` gives the kept indices with chosen ones pinned
- `track-file.ts` - The phone's full-resolution track file (`<id>.track.json`; `docs/trail-data-updates.md`): what the mobile point budget drops, as flat number arrays (`lat, lon, ele, dist` per main-route point at 6 decimals, 0.1 m and 0.1 m of km; `lat, lon, ele` per variant point) with the indices into them (`breaks`, `waypointIndices` and the matching `waypointIds`, each variant's junctions and waypoint indices).
  `buildTrackFile(id, trail)` writes it from a built trail and throws on an index that does not point into the trail's own points or a waypoint with no id;
  `parseTrackFile(raw, id)` is the reader's check (format, id, whole finite points, every index in range);
  `withFullTrack(trail, file)` lays it over the phone's thinned trail and returns a trail of the same shape (`track.points`, variant points and every index from the file; waypoint km, `displayPoints`, POIs and `totalDistance` the phone's own, point km clamped to that total, `cumAscent`/`cumDescent` carried over from the phone's points by km, so an export climbs what the plan does and not the noise in the file's heights), or null when the file was built from another copy (another id, a waypoint of the file's missing or out of order, another count of breaks or variants, a variant's name, or a length more than 0.1 km out).
  The file's waypoints are found among the trail's by id, so a trail with the hiker's own waypoints placed in it (`placeUserWaypoints`) still takes the track: those keep everything they have and take, of the full-resolution vertices at their km (within 0.06 km, and the one either side), the one nearest their own position, so a waypoint at a route break landing stays on its own side of the break.
  `trackFidelity(trail, fromKm, toKm)` gives the points in a stretch, its km and the longest run with no point, and `describeTrackFidelity` says it in one line in the hiker's units: the facts shown when an export has to use the thinned track.
- `track-classification.ts` - Classify main/alternate/side-trip/**terminus** tracks.
  A `terminus` (`terminusPatterns`, default `['^Terminus:', '\\bTerminus\\b']`, collected into `terminusTracks`) is an *alternative trail end*: it branches off the main line at one end and its other end is deliberately free, 10-31 km off the route (the CDT's Chief Mountain, Columbus and Antelope Wells).
  It is matched **after** alternate and side trip, so a track a trail already names `Alternate: …` keeps that class.
  Several main tracks are normally chained by `combineTracksGeographically`, which orders them by proximity and bridges every join.
  A trail whose `trackClassification.stretches` is set instead uses `concatenateStretches`, which keeps the file's order and records any join wider than `minGapMeters` as a **route break** — somewhere the walking route genuinely stops and resumes (a ferry, an unbridged river).
  Opt-in per trail: turning it on for a file whose tracks are not in walking order would silently reorder the route
- `route-breaks.ts` - Reading those breaks back out for anything that draws the route (`splitAtRouteBreaks`, `routeBreakCrossings`).
  Breaks leave `track.points` a single flat array — every other consumer wants one ladder of cumulative distance — so only line-drawing code needs this.
  Used by both maps: the web viewer's `drawMainRoute` and mobile's `buildTrailLine` (a MultiLineString, one stretch per line).
  Anything that draws or climbs *part* of the route uses the other two: `sliceAcrossRouteBreaks` (mobile custom-route spans, and through `route-ranges.ts` the plan's day and leg lines) and `routeBreakStarts`, the index set the elevation helpers take so a ferry's landing-to-landing height difference is never climbed
- `route-ranges.ts` - Drawing a km range of the route: `routeRunsBetweenKm` (the points nearest the two km and everything between, one run per stretch, single-point runs dropped) and `rangeLines` (a run list per range, over `points` or `displayPoints` with the breaks read against the same array, keeping each range's index).
  Callers pass the route as the plan walks it (`plannedRouteTrail`, direction applied), so a range on a taken alternate follows the alternate;
  neighbouring ranges share their boundary point.
  Used for the web plan page's day lines, its next-days preview and its Resupply tab's leg lines, and the phone's resupply legs (`use-resupply-leg-lines.ts`)
- `waypoint-classifier.ts` - Classify waypoint types (town, hut, water, etc.).
  Five tiers: CalTopo folder → `KNOWN_TOWNS` → name prefix (`C:`/`WT:`…, delimiter required) → `KEYWORD_RULES` word matching → `waypoint`.
  An import first reads the file's own words through `import-waypoint-types.ts`: `<type>` in our spelling (`Water Tank` → `water-tank`; `user` and `waypoint` count as no type), then, below prefixes and known towns, a Garmin `<sym>` that can only mean one type.
  A `<type>` ending in `-access` keeps its suffix there, so a turn-off to water stays out of the water family.
  The keyword tier is opt-in (`inferFromKeywords`) and is **on for user imports, off for the curated build** — guessing types for curated trails would churn `public/data/generated/*.json` for no gain
- `vegetation-cover.ts` - The vegetation view's source, drawn live from Digital Earth Australia's WMS: Fractional Cover Percentiles, green cover, 10th percentile (30 m Landsat, latest calendar year, CC BY 4.0), Australia only, and `isAustralianTrail`.
  It is satellite cover seen from above, so it cannot show scrub under a canopy; `bush-map.ts` can, where a LiDAR point cloud has been processed.
- `bush-map.ts` - The LiDAR bush map: `BUSH_AREAS` (each area's tiles build, trails, bounds, survey year and credit), `bushAreaFor(trailId)` and `bushSource`.
  The tiles are built by `scripts/lidar/` (`build-scripts.md`) and kept out of git: the site and the app both read them from `data.tracknotes.info/bush/<id>/<rev>/`.
- `basemap-style.ts` - The Tracknotes basemap, one MapLibre style in two themes: `light` (canopy topo: tree-canopy density in five greens on warm paper, soft relief, brown contours) and `dark` (the same map for night, which both apps use as their dark mode).
  `buildBasemapStyle({ theme, sources, glyphs, fonts })` builds it from one layer list and a palette per theme; each platform passes its own sources (z/x/y URLs online, `mbtiles://` files offline) and glyphs, and an optional source it leaves out (contours, canopy, relief) drops its layers.
  `view` swaps the land cover for one dataset: `relief` is bare ground lit from four sides over `LIDAR_DEM`, with only the 100 m contours (the finer ones come from 30 m heights and disagree with LiDAR), and `vegetation` draws the `vegetation` raster under faint relief.
  `bush` draws a `bush` source's vegetation thickness (`BUSH_CLASSES`, orienteering colours), cliffs, possible boulders and 5 m contours in place of the land cover and the world contours.
  `LIDAR_DEM` is Mapterhorn asked to z16 rather than z12: above z12 it holds Geoscience Australia's 5 m LiDAR model (to z14), Tasmania's 2 m, LINZ's 1 m and USGS 1 m, and answers 404 elsewhere, where MapLibre scales up the z12 tile (checked December 2026: no LiDAR on the Grampians Peaks, Larapinta or Three Passes trails, and only parts of the Heysen, AAWT and Kep).
  Land cover above z7 is OSM `landuse` kinds from the Protomaps basemap (`wood`, `scrub`, `bare_rock`, ...): its `landcover` layer stops at z7.
  Canopy comes from the `canopy` archive (`scripts/build-canopy.ts`, classes `CANOPY_CLASSES`); inside its `coverage` it is the only forest drawn, and outside it OSM wood/forest stands in.
  Contour layers step their interval with zoom (100 m from z9, 50 m for z11–13, 20 m from z13, 10 m fading in from z14), never starting before their data tier (`CONTOUR_TIERS`);
  these are MapLibre zooms, one less than the zoom Leaflet shows on the web for the same view.
  Labels follow what the tiles hold, not what a layer asks for: lake names are points in `pois` and `water`, never on the water polygons; track names start at z14; huts, shelters, saddles, springs and campsites are in the tiles only at z15.
  A name outside the Latin alphabet (Nepal, Japan) is drawn under its `name:en`, which is also all an offline pack can show of it, since the bundled font has no Devanagari or Japanese
- `map-glyphs.ts` / `waypoint-glyphs.ts` - The one map icon set for both platforms.
  `map-glyphs.ts` holds the shapes (`MAP_GLYPHS`: 96x96 SVG bodies inked with `currentColor`; no imports and erasable TypeScript only, because `mobile/scripts/build-map-icons.mjs` loads it straight through Node's type stripping to rasterise `mobile/assets/map-icons/*.png`).
  `waypoint-glyphs.ts` maps a waypoint type (`waypointGlyph`, turn-offs via `baseWaypointType`) or OSM POI category (`poiGlyph`) to a glyph, and the glyph to one of six colour families (`waypointFamily`/`poiFamily`: water, camp, town, shelter, hazard, neutral).
  The family is derived from the glyph, never listed per type, so an alias cannot get the water drop on a grey ring.
  A type the table does not list but the taxonomy counts as water or resupply (`WATER_TYPE_ALIASES`/`RESUPPLY_TYPE_ALIASES`: `well`, `soak`, `kiosk`, `roadhouse`, …) draws the water drop or the shop, read from those tables, so a place the calculators count never shows as the neutral dot;
  a turn-off draws as the place it serves, which is only the marker — whether it counts is the taxonomy's call (a `water-access` is never water).
  Mobile resolves a family to its `waypoint*` theme tokens (`elevation/waypoint-category.ts`, which also drives the list filter chips);
  the web inlines `glyphSvg` (`src/web/trails/waypoint-icons.ts`) and colours it with the `--wp-*` custom properties in `styles.css`.
  No emoji anywhere a waypoint type is drawn
- `waypoint-passes.ts` - The passes of a revisited place, by id: `firstPassIdOf` (the first pass's id for `<id>_2`, `<id>_3`, else null; a later pass is a whole `w_…` or `uw_…` id followed by a suffix from 2, so `w_00176641` and `osm_node_12` are ids of their own; an optional `isWaypointId` also requires the first pass to be a waypoint the caller holds) and `placeIdOf` (the id a place's registry entry, `descriptions.json` entry and synced description are keyed by).
  `resolveSyncedDescription` is the one rule for the synced description a waypoint shows: its own row's text, else for a later pass its first pass's, else none (the bundled text shows), with a cleared row (`''`) holding no text wherever it sits; `syncedDescriptionIds` is the lookup order.
  Read by the phone's `waypoint-meta-repo.getDescription`, the live description editor (`admin-descriptions-view.ts`) and the waypoint editor (`registryId` in `scripts/lib/waypoint-editor/trail-state.ts`, `laterPassOf` in `admin-waypoints-view.ts`)
- `recorded-water.ts` - Water our own data records at a hut or campsite: the optional `recordedWater` on a waypoint (`supply`, `treatment`, `unreliable`, and `note` in the record's words), put there by the build from the reviewed `camp-water.json` (`trail-data.md`).
  `isWaterPlace(waypoint)` is the one test for "water can be had here" (a water-family type, or a hut or camp with water recorded); the carry calculator, the day calculator's count, `nextPlaces`, the web's water filter and the phone's Water chip and distance strip all ask it, so a new consumer should too, never `isWaterWaypoint(type)` alone.
  A turn-off is never water, whatever it carries (`recordedWaterAt`).
  The wording (`recordedWaterText`, `recordedWaterPhrase`) says what is on record, never that the water is there, and an unreliable source always carries the record's own words.
  A gap between two sources is "no water recorded", never "dry": `WATER_CARRY_CAVEAT` is shown with every list of carries, because creeks between huts are mostly unrecorded.
  The type, glyph, map colour and watch symbol of such a place stay a hut's or a camp's.
  A `water`, `water-tank` or `teahouse` waypoint of a bundled trail carries `waterRecord` (`unmarked`, `doubtful` or `not-drinkable`, with the record's words), put there from the reviewed `water-points.json`.
  `waterDoubt(place)` is the one answer to "does the record call this seasonal, variable or unreliable?", with the words to quote: the review where there is one, and otherwise (an imported trail, or a reading gone stale) the fixed wordings of `doubtfulSentence`.
  `DOUBT_LABEL` is how that is said everywhere, always beside the quote: "the level varies" is never called unreliable.
  `ownWaterText(place)` is the same for the place being looked at: an opened row (web and phone) and the phone's waypoint screen show it, because "Next water 120 km" alone reads as none here.
  Water recorded as not drinkable is not a water place: it ends no carry, is not "next water" and is not under the water filter; `placeKindLabel` names it in lists and popups, `undrinkableNote` has its words, and a watch course gets it as "Not drinkable" with no water symbol.
  `away` is the record's own distance from the camp to the water ("about 600 m"); it is shown beside the water and not added to a carry.
  A supply this build has never heard of prints as "source not stated".
  `readRecordedWater` checks one read from a file we did not write (`trail-handoff`).
- `water-places.ts` - Which huts, camps and water waypoints are one place, and the one rule for when its water is doubtful (`waterPlaces`): when every drinkable water waypoint there is doubtful; a hut's or camp's own record is asked only where there is none.
  The planner (`extractWaterSources`) goes by it, and the build puts its answer on each hut or camp whose own record has no doubt (`markDoubtBeside`, `recordedWater.doubtBeside`, naming the waypoint each quote was said of), so lists and screens show what the planner counts.
  Places off the route with no km are grouped in a straight line.
- `waypoint-taxonomy.ts` - The waypoint type vocabulary (`WAYPOINT_TYPES`, `WAYPOINT_TYPE_LABELS`, `waypointTypeLabel`) and the water/resupply family predicates (`isWaterWaypoint`, `isResupplyWaypoint`, `matchesWaypointFamily`).
  These predicates are the single home of rules that used to be duplicated across `water-carry-calculator`, `day-calculator` and `resupply-calculator`;
  they also accept the type aliases real-world GPX uses (`spring`, `supermarket`, …), which our own classifier never emits.
  `teahouse` (a lodge on a teahouse trek: bed, meals and water) is the one type in both families and is an overnight type (`plan-editor` `isOvernightWaypoint`);
  its turn-off `teahouse-access` is resupply but never water.
  It has its own glyph (a steaming cup, shelter family), is a dedup match for OSM `camping` and `restaurant` POIs, and the phone's next-of-type strip counts it as the next shelter, town and water at once
- `trail-types.ts` - Shared `ProcessedTrail` / `TrackData` / `EnrichedWaypoint` / `RouteVariant` / `TrailConfig` — the shape of `public/data/generated/{id}.json`.
  `RouteVariant.type` is `'alternate' | 'side-trip' | 'terminus'`;
  **termini live in `sideTrips`**, not in an array of their own — every consumer of that list already means "routes that leave the trail and do not come back", so one array keeps the map lines, camera bounds, datasheet, reversal, mobile slimmer and handoff parser working unchanged, and anything that must tell them apart reads `type === 'terminus'`.
  A terminus has exactly one junction (`startDistance`, at `points[0]`) and never an `endDistance`
- `trail-ingest.ts` - `buildTrail(gpx, options)`: the whole GPX → `ProcessedTrail` pipeline (route selection, cumulative distance, display simplification, waypoint enrichment, variant junctions, off-trail split), with hooks for the build script's file-system/registry concerns.
  `track.displayPoints` aims at `DEFAULT_TARGET_DISPLAY_POINTS` (3,000) but `calculateAdaptiveTolerance` is capped at `MAX_TOLERANCE_METERS` (25 m), so a long trail overshoots that target rather than losing the shape of its line — the CDT keeps ~21,000 display points instead of drawing as straight chords beside its full-resolution alternates.
  A route break adds neither distance nor climb, is simplified around rather than across, and is published as `track.breaks`.
  `offTrackSections` (the build passes a trail's `off-track.json`; imports pass none) are resolved once the main-route waypoints are placed and published after `direction`, and add no key when there are none.
  **Waypoint km must stay on the track's own scale**: `enrichWaypoints`/`calculateSegmentStats` take the break indices and skip the same legs, or waypoints drift past the end of the trail they are measured along.
  With `elevation.ascentThreshold` (imports; `recomputeTrailElevation` for the elevation backfill) the hysteresis climb is also written onto every track point as `cumAscent`/`cumDescent` (whole metres), so `calculateElevationBetween`, the day calculator and the reversed first leg, which all prefer those fields, climb what the header total says rather than the raw steps;
  variants are cleaned and counted the same way (`buildVariant`, and the climb of the waypoints on them);
  The curated build leaves the recorded heights alone and counts climb by the trail's `climb` setting in `trail.json` (`TrailConfig.climb`, counted by `distanceSmoothedClimb`; which trails and why: `trail-data.md`, "Climb"): each height is averaged over `smoothingMetres` of track for the count only, then every swing of at least `thresholdMetres` is counted whole, from its low point to its high point (`wholeSwingClimb`).
  Imports keep `cumulativeElevationChange`, which drops up to its threshold again at every summit and dip: little on steep ground, a third of the climb on gentle ground.
  The totals, every waypoint's climb, the variants and their waypoints, and the points' `cumAscent`/`cumDescent` all come from that one count (`climbCounter`), and reversing swaps it, so the two directions agree.
  A trail without the setting is the plain sum of every step, and its web JSON carries no `cumAscent`.
  **Matching is not every point against every waypoint**: `findWaypointVisits` checks each track point only against the waypoints already being tracked and those a unit-sphere grid (`nearbyWaypoints`) says may be in range, in waypoint order, so its visits and their order are exactly the full scan's (`trail-ingest.test.ts` holds it to one);
  nearest-point lookups go through `nearestTrackPointFinder` (points sorted by latitude, searched outwards until the latitude difference alone is further than the best), which answers exactly as the scan, lowest index on a tie.
  Make one per call over a track that is not changing, never cache one on the array.
  **Variants read forwards**: `findVariantJunctions`/`attachVariantsToParents` turn a variant round (points reversed, ascent/descent swapped) when its source track was drawn against the trail, so `points[0]` is always the branch point at `startDistance`.
  Variant waypoint km and a child alternate's km along its parent both count from `points[0]`, so never swap the junction pair without reversing the points.
  **Off-route places**: a waypoint is attached to the route point nearest it in a straight line, unless `options.waypointAccess` (the build's `data/trails/<dir>/access.json`, by waypoint id) gives a junction found over OSM — then it is attached there, keeps its own position, and gets the walk in as `offTrailKm`, `offTrailAscentM`/`offTrailDescentM` (climb walking in), `accessMode: 'foot'` and, for an `osm` entry, the way itself as `offTrailPath` (`[lat, lon]` junction → place, only ever drawn: the web viewer and plan page dot it while the place's popup is open — the plan page also for as long as the place is a stop — through `src/web/trails/access-path.ts`; the phone's map after a marker tap or a "Show on map" from the waypoint screen or a Today, Day or Stops row (`features/guide/ShowOnMap.tsx`).
  GPX imports and community copies never carry it: GPX has no `tn:` field for it, and `community-checks` drops it — `docs/gpx-import.md` says so; a `.tracknotes.json` handoff keeps it, `trail-handoff`'s `readAccessPath`) (`matchAtJunctions`/`restoreJunctionPositions`).
  Its km is the junction's on the route *line* (`placeAtJunctionKm`), not at the nearest vertex — on a road walk vertices can be 800 m apart — and its vertex (`trackIndex`, elevation, running climb) is the nearer end of that segment, so neither steps backwards down the list.
  On a loop a junction-placed place goes to whichever end is nearer (Great South West Walk's Portland, walked to from km 253.5 of 253.7);
  every other waypoint in range of both ends stays at km 0.
  A `none` entry (no way found), or one the build ignored, is walked as the straight line to the route (`waypointAccessUnrouted` → `offTrailKm`, no `accessMode`).
  An entry is ignored, with a warning, when the place is beyond the match radius *and* further from its junction in a straight line than its walk in (+50 m) — the place moved, and a stale entry must never pull an off-trail place onto the route — or its junction is over 100 m from the route line (re-run `fetch-access`);
  an entry whose walk does reach the place applies however far off the route it is, so a long walk-in never needs a trail-wide `waypointMaxDistance`;
  `scripts/access-data.test.ts` fails CI when a committed entry names a retired id or the bundled trail does not put a routed place at its junction km.
  **Places off an alternate**: an entry with a `variant` (the alternate's name) never touches the main route;
  `options.variantWaypointAccess` hands it to `enrichVariantWaypoints`, which runs the same passes (`matchAtJunctions` → `placeAtJunctionKm` → `restoreJunctionPositions` → `straightLineAccess`, generic over the main route's and an alternate's rows) on that alternate's own line with the variant match radius (200 m), so the place joins the alternate's `waypoints` at its junction's km along it (`startDistance` + km from `points[0]`) with the walk in — Shikoku's Cotton Field Campground, 560 m off the Kamiyama alternative and 3 km from the main route, which before had no row on the alternate at all.
  Only alternates take entries (a side trip is the way to what is near it; a terminus ends the trail);
  an alternate with none is enriched exactly as before, and an entry naming an alternate the trail lacks is warned about and ignored.
  The place's off-trail row (it is still beyond the main route's radius) stays, as every alternate's waypoints always have
- `gpx-import.ts` - `importGpx(xmlText, options)`: runtime import for user-supplied GPX (elevation cleaning on, `u_`/`uw_` synthetic ids, `ImportReport`).
  The trail is built from every point in the file and thinned afterwards (`thinTrail`, `targetPoints` per source track): kept points keep the km and `cumAscent`/`cumDescent` measured on all of them, and every waypoint's and junction's own point is pinned (`simplifyToTargetIndices`).
  Thinning first made an imported Bibbulmun 25 km short with half its climb.
  `community-checks` rebuilds a shared route from the thinned points, so its km can be shorter than the import's; `distance-consistency` allows for that from 2,500 points up.
  `buildTrail` matches a waypoint to the nearest track *point*, so an import first adds one beside each waypoint on a long straight step (`waypoint-vertices.ts`), within a segment only.
  A jump of over 100 m between a track's segments is a report warning; the segments are still joined.
  The user-facing spec of the pipeline is `docs/gpx-import.md` — keep it in step with behaviour changes here and in `trail-ingest.ts`.
  It is rendered into the site as `how-import-works.html` at build time (the `gpx-import-doc` plugin in `vite.config.ts`)
- `elevation-backfill.ts` - Open-Elevation backfill for GPX without `<ele>` (`backfillElevation` batches of 100, ≤2000 samples interpolated by distance; `applyElevation` re-derives ascent/waypoint stats via `recomputeTrailElevation`);
  `trailHasElevation`/`trailElevationIsUsable` drive the "distance-only estimate" labels
- `comment-targets.ts` - The ids a comment may be filed under, by form (`commentTargetKind`): `w_` curated registry ids (and a revisited place's later passes, `<id>_2`), `uw_` a community route's own waypoint ids (what the import minted, `_<n>` suffix allowed), `hw_` shared hiker waypoints, `osm_…` POIs;
  `commentTargetFitsTrail` keeps `w_` to curated trails and `uw_` to `c_` routes.
  The comments API's `validateCommentTarget` and the phone's `CommentsSection` both use it, so the composer is offered only where the server takes the comment
- `contribution-licence.ts` - The licence line under everything a hiker makes public (CC0 + the terms of service, `contributionLicenceLine`) and the published `TERMS_URL`/`PRIVACY_POLICY_URL` (`public/terms.html`, `public/privacy.html`, drafted from `docs/terms-of-service.md` / `docs/privacy-policy.md`).
  `contributionPrivacyLine` is the second line beside it, linking the privacy policy (the notice at collection).
  Both show under every form that publishes something: the phone's comment composer, waypoint form ("Everyone") and route-share form (`ContributionLicence.tsx`), and the web's route-share and route Edit forms (`renderContributionLicence` in `src/web/community-ui.ts`).
- `community-types.ts` - Wire contract for **community routes** (spec: `plans/community-routes.md`): `c_` ids (`isCommunityRouteId`), statuses `unverified`/`verified`/`hidden`/`removed`, `CommunityRouteSummary`/`CommunityRouteDetail` (`hiddenReason` for the owner/admin of a hidden route; `statusNote` admin-only), the AI review shape, report reasons, `COMMUNITY_LIMITS`
- `user-waypoints.ts` - **Hiker waypoints**: places a hiker adds to a trail on the phone, `private` (SQLite only, never sent) or `shared` (the comments API, pulled by every phone on that trail — the missing water source or shop).
  One shape (`UserWaypoint`), `hw_<uuid>` ids (`isUserWaypointId`; the comments API takes comments on a shared one, and only while the server holds it on that trail), the offered types (`USER_WAYPOINT_TYPES`, a subset of `WAYPOINT_TYPES` the calculators already understand), `USER_WAYPOINT_LIMITS`, and `checkUserWaypointInput`, run by the form and again by the worker.
  `placeUserWaypoints` merges them into a trail *as stored* (before direction): each lands at the km of the nearest point on the main route (`placeOnTrack`, which is `position-on-trail`'s `snapToTrail` — the GPS snap — so a waypoint and a fix at one spot read the same km), the curated waypoint after it gets its arriving leg re-measured, one further than `onRouteMetres` (500 m, `buildTrail`'s match radius) of a water/campsite/hut/resupply/food/accommodation/town type is placed as a turn-off (`<type>-access` with the straight-line `offTrailKm`) so the water and resupply calculators never count a place down a side valley as on the route, and it carries a `userWaypoint` field (`userWaypointInfo`) that marks it apart.
  Another hiker's shared pin (`isOtherHikersWaypoint`: not `mine`) counts like any other place — its water shortens a carry — and the phone's list and waypoint screen say who reported it and when ("Reported by Jo · 12 Oct", `hikerReportLine` in `features/guide/waypoint-detail.ts`), so the hiker judges it;
  no hedging or advice is added to that line.
  They never enter the build, `data/waypoint-ids.json` or `public/data/generated/*.json`
- `region-detect.ts` / `region-shapes.ts` - Which country and states a route is in, offline: `detectRegion(points)` samples 256 points against Natural Earth outlines of every country and state in `trail-regions.ts`, plus the unlisted countries bordering them (`other`: a route in Lesotho or Andorra is LS or AD, never pulled into its neighbour).
  `region-shapes.ts` is generated by `npm run build:region-shapes`: land borders are simplified once for both neighbours (~500 m, so a point near one is in exactly one shape), coastlines to ~5-10 km (a point just off one takes the nearest shape within 30 km), small islands kept outside the Arctic.
  It returns the majority country, the states in route order (each holding ≥ 2 % of the samples), the majority `state`, and `seen` — every country and state any sample is in.
  It prefills the region on both community share forms (the hiker can change it; the phone only prefills a listed country), and `checkCommunityRegion` in `community-checks.ts` is the worker's `region` check, which warns only when the chosen country or state holds none of the samples — the hiker's choice is always stored as given.
  Every bundled trail detects as its `trail.json` `country`/`states` (`region-detect.test.ts`)
- `community-checks.ts` - `runCommunityChecks(trail, {name, description, gpxText?})`: the automatic checks for a shared community route — shape, length, points, distance-consistency, speed, elevation, gaps, metadata, waypoints.
  Run by the clients before upload and again by the worker, whose result counts.
  It never trusts its input.
  Coordinates, elevations, names, text and waypoint `trackIndex` are validated and kept;
  a `trackIndex` whose point is beyond `buildTrail`'s match radius of the waypoint (500 m route, 200 m variant) is re-placed as an import would place it (nearest point in range, else off-trail).
  Everything derived is rebuilt from that geometry the way `buildTrail` builds an import: point `dist`, length, `displayPoints` (Douglas-Peucker, budgeted, stride fallback), climb (3 m hysteresis), waypoint km/legs/climb, off-trail `distanceFromTrail`, and variant length, climb, junctions and `parent`.
  A variant must start within 500 m of the route or an attached alternate.
  Route breaks, POIs, the client's `cumAscent`/`cumDescent`, timestamps, climate and the client's direction labels are dropped;
  every main-route point's `cumAscent`/`cumDescent` is rewritten from the rebuilt 3 m climb, as `buildTrail` writes them on an import.
  The client's own km survive only for `distance-consistency`.
  The result is returned as `trail`, with `stats` for the row (`waypointCount` counts main, off-trail and variant waypoints).
  `speed` reads the raw GPX through `gpxMovingSpeedKmh` (a string scan, null under 10 timed points) and passes with a note when there is none.
  O(n log n) on real tracks;
  messages are plain English for the person sharing.
  OSM POI density is deliberately not a check — it varies by trail
- `nz-topo50.ts` - NZ Topo50 from the LINZ Data Service, for both platforms' background-map choice: `isNewZealandTrail` (`config.country` `NZ`, or for an import any displayed point inside `NZ_BOUNDS`), the layer (50767), its public key and `nzTopo50TileUrl(subdomain)` (Leaflet passes `{s}`, MapLibre the four subdomains), and the CC BY 4.0 credit text.
  The hiker's choice is not here: the web keeps it in `localStorage`, the app in its settings store.
  It also lists the optional offline Topo50 section packs a trail has (`nzTopo50Packs`: Te Araroa's North and South Island packs, each with its pack id `<trailId>.topo50-<section>`, island bounds and an estimated size), `isNzTopo50PackId`, and `nzIsland(lat, lon)`, which island a point is on (a line through Cook Strait).
  `types.ts` `TileManifest.kind` (`TilePackKind`, absent = `vector`) marks a Topo50 pack's manifest `raster`.
- `trail-regions.ts` - Countries (ISO alpha-2) and their state/region codes, `LENGTH_BANDS`, and `matchesFilter`/`sortTrails`/`groupTrails` (Country → State, first state wins, "Other" last).
  Shared by the web landing page, the app's My Guides and the community forms.
  `trail.json` carries `country`, `states` (route order) and an optional `featured`;
  `scripts/trail-regions-data.test.ts` enforces them.
  The web and mobile `index.json` and the R2 trail catalog carry them, the per-trail mobile JSON does not (`stripListOnlyConfig`), so a list-only edit never moves a trail's md5 or triggers an over-the-air download
- `trail-handoff.ts` - `<slug>.tracknotes.json` web → mobile handoff format (`wrapTrailForHandoff` / `serializeTrailHandoff(trail, { plan })`, strict `parseHandoff` → `{ trail, plan, warnings }`; `parseHandoffJson` is its trail).
  **Envelope versions**: a trail-only file is still written as version 1 (`HANDOFF_TRAIL_VERSION`), so every app opens it;
  a file with the hiker's `PlanDocument` as `plan` is version 2 (`HANDOFF_PLAN_VERSION`, = `HANDOFF_VERSION`, the highest read).
  The bump is on purpose: a version-1 reader ignores unknown keys and would drop the plan silently, whereas it refuses a version-2 file with "exported by a newer version".
  The plan is untrusted input: `isPlanDocument` then `assertPlanDocumentWithinLimits` (the shared checks, not a copy);
  a failing plan is dropped with `HANDOFF_PLAN_UNREADABLE` in `warnings` and the trail still imports.
  A readable plan whose stops the trail does not explain (`@lib/plan-stop-issues` `planStopIssues` against the imported trail: past an end, a place or alternate it lacks) is kept whole and named in one `warnings` line (`importedPlanStopsWarning`, up to five stops by name), so the import report says what the planner's stop-issues list will show (#285);
  the shared-plan views on both platforms already run `planStopIssues` on the plan they show.
  The trail is untrusted too: the readers spread each object and then re-check what something reads — a non-string waypoint `description` and any `userWaypoint` mark are dropped, `mergedIds` keeps only `uw_` ids, POI tags keep only string values, `direction` (trail and config) and `climate`/`climateLocations` are kept only when well formed (else null or absent), a waypoint `trackIndex` outside the points is re-read from its km (`findNearestByDistance`) and `variantTrackIndex`/`startTrackIndex`/`endTrackIndex` are clamped into their lines.
  `docs/gpx-import.md` says so.
  Only `PlanDocument` fields travel, both ways (`planDocumentOnly` drops anything else a record carries — never per-device prefs; its field lists are exhaustive records over `PlanDocument`/`PlanStop`, so a field added to either type fails to compile until it is listed there, rather than being dropped from every handoff).
  A usable plan is re-keyed to the trail's resolved id and its waypoint ids (stops, `resupplyStops`, `resupplyZeroDays` keys) are translated through whatever ids the parse re-minted.
  A version-2 file's re-minted trail id hashes the trail-only envelope of the same trail, so with/without/edited-plan exports of one trail land on one id;
  version 1 still hashes the file bytes
- `poi-display.ts` - The platform-neutral half of showing OSM POIs,
  shared by the web viewer and the app: category labels,
  `poiDisplayName`,
  `summarisePoiTags` (+ the `safeHttpUrl`/`safeTelUrl` guards every POI link must pass),
  `slimPoi` (what `build-mobile-trails.ts` and the mobile import store write),
  the `PoiFilterState` shape and its normaliser,
  `visiblePois`/`countPoisByCategory` (both skip `duplicateOf` and `duplicateOfPoi`, through `@lib/poi-dedup` `isDuplicatePoi`),
  `duplicatePoisFor` (the POIs flagged `duplicateOf` a waypoint id, plus any `duplicateOfPoi` one of those: the phone's waypoint screen and the web's waypoint popups show their tags as "From OpenStreetMap"),
  `selfDuplicatesOf`/`mergedPoiTags` (the records flagged `duplicateOfPoi` a POI, and that POI's tags with the gaps filled from them — never its own values or its primary tag: the web's POI popup and the phone's POI screen show the merged tags and an "Also in OpenStreetMap as" link per record),
  `poisBetween` (a km span, sorted),
  `interleavePoisByDistance`,
  `mirrorPoiDistances`,
  `poiVariantFinder` (for a trail's variants, the alternate or side trip a POI was found along, else null),
  the slash-free `poiRouteKey` (`type-id`) that names a POI in an Expo Router param,
  `poiCommentId` (`osm_<type>_<id>`, the id a POI's comments are filed under in the comments API, apart from `w_`/`hw_`) and `poiNoteUrl` (OSM's new-note page with its marker on the POI).
  `src/web/trails/trail-pois-ui.ts` re-exports it and keeps only the HTML/`localStorage` half
- `elevation-axis.ts` - `eleBounds`: an elevation profile's default y-axis, 0 m (or a below-sea-level low point) to just above the track's high point, never fitted to its low point.
  Shared by the phone's elevation pane (`features/elevation/geometry.ts` re-exports it) and both web profiles (trail page, plan page), so the same climb looks the same on each.
  `eleAxis` is the web's drawn axis over those bounds: nice tick steps, the top raised to the next line so the high point is never above the last label
- `text-links.ts` - `splitTextLinks`: free text → plain/link segments (`kind` `url`/`email`/`phone`).
  URLs go through `safeHttpUrl` (http(s) only), emails become `mailto:`, phone numbers `tel:` through `safeTelUrl`.
  A phone number needs 8-15 digits and a separator, a leading `+` or a `Tel:`/`Phone:` label, so OSM ids, coordinates, dates and `0800-1700` ranges in descriptions stay plain.
  Waypoint descriptions carry bare URLs (Shikoku's henro.org pages), inn emails and phone numbers;
  the web viewer renders them through `linkifyText` (`src/web/linkify-text.ts`, kept out of `web-utils` so the landing page does not load `poi-display`) and the app's waypoint detail screen with `mobile/src/features/guide/LinkifiedText.tsx`, which is selectable (long-press to copy) and opens a tapped link in the browser, mail app or dialler
- `access-routing.ts` - Where an off-route place is walked to from: `buildWalkNetwork` (OSM ways → graph joined at shared nodes, split into ≤ 25 m edges) and `findAccess`, a shortest-path search from the place (the ways within 60 m of the nearest one, reached cross-country at 1.5× cost; only if none of those leads to the route, any way within 300 m — without that, a road the route follows 200 m away across a river beat the place's own lane; and never straight to the route itself from more than 150 m — 500 m over ground no steeper than 1 in 5 — which drew Rainbow Falls 225 m down a cliff) to the first node within 35 m of the route line, never across a route break.
  The cost is the *round trip* by Naismith's rule (a metre of climb = 8.3 m of flat): with one junction the route is walked whole either way, so the round trip is all that differs between junctions, and it climbs every height difference along the path once, which makes edges symmetric.
  Shikoku's Maekawa Campground is why: 1.4 km from the top of the Temple 20 climb in a straight line, 2.8 km of flat road from the bottom.
  Returns the junction and its km, the walk's length, climb in (3 m hysteresis), cross-country part and path.
  Pure;
  the caller supplies ways and heights (`scripts/fetch-access.ts`)
- `poi-noise.ts` / `poi-dedup.ts` / `poi-urban.ts` - The build/import-time passes between a raw `pois.json` and the shipped `pois` array: drop category-wide noise, flag POIs that duplicate a curated waypoint, thin city stretches, then (`markSelfDuplicatePois`, last) flag POIs that duplicate another POI — OSM mapping one place twice (see `pois.json` under Trail Data).
  `markDuplicatePois` skips a waypoint on latitude alone before tokenising its name — exact, and what keeps POIs × waypoints cheap on a long route;
  `markSelfDuplicatePois` keeps its kept records in a lat/lon grid of 200 m cells for the same reason (the comments API's Worker runs it on up to 12,000 POIs).
  Its name comparison is order-sensitive (`nameTokens(name, keepGeneric, keepQualifier)` with the ` - Suffix` kept), unlike `nameScore`
- `osm-poi.ts` / `overpass-client.ts` / `poi-enrichment.ts` - The OpenStreetMap search itself, ported from `gpx-tools` so the phone can run it (that package is a root-only dependency Metro never bundles): `osm-poi` is the POI catalog (`POI_CATALOG`, `categorizePOI`), the Overpass QL builder, corridor chunking/packing and the exact point-to-route geometry;
  `overpass-client` the spaced, retrying `createOverpassFetcher` (only `fetch`/`AbortController`/timers; `onResponseBytes` counts what came back) and `createFallbackFetcher` (each query tried on several instances, starting with the last that answered);
  `poi-enrichment` keeps `enrichRoute` and also exposes its steps — `prepareCorridor`, `fetchCorridorGroups` (`only` re-asks just the failed groups), `placePois` (optional `pause` between slices; `indexed` places through `createRouteIndex`, a grid over the route that gives `nearestPointOnRoute`'s exact answer for every POI within the radius at a cost that does not grow with the route's length — about 25× faster on the Heysen, held to the full scan by `osm-poi.test.ts`; off by default, so `fetch-pois` and the phone keep gpx-tools' code path, and on for the comments API's community-route enrichment).
  `scripts/fetch-pois.ts`, the web's imported-trail search (`src/web/poi-enrich.ts`) and the phone all use these.
  `scripts/osm-poi-parity.test.ts` holds them byte for byte to `gpx-tools` (catalog, classification, chunks and query text on real trails, placement and `toTrailPOIs` output, the request a fetcher sends): a catalog change belongs in both, and the parity test says which one moved
- `trail-poi-search.ts` - A whole trail's search for an interactive client: `planTrailPoiSearch` (the build's route and corridor, `INTERACTIVE_MAX_VERTICES` 150 per query, and a `PoiSearchEstimate` — queries, km searched, upload, a download range of 0.5-15 KB per km measured on the bundled `pois.json` files) and `finishTrailPois` (placement, `toTrailPOIs`, then the build's passes in the build's order — noise, duplicates, city thinning — and `slimPoi`; `[]` when nothing was found, never `undefined`; `indexed` passes through to `placePois`).
  The phone and the comments API's community-route enrichment both finish through it.
  Also `POI_SEARCH_RADIUS_KM` (2, the build's) and `INTERACTIVE_OVERPASS_ENDPOINTS` (overpass-api.de, overpass.private.coffee, overpass.kumi.systems — `maps.mail.ru` left out on purpose: this list decides where a hiker's route outline goes)
- `position-on-trail.ts` - `snapToTrail(lat, lon, points, hintIndex?, breakStarts?)`: the one projection of a position onto a track — the nearest *segment* (not vertex; bundled tracks are thinned to ~900 m spacing on the CDT), a windowed scan around the hint with an exact full scan when that is not on the trail (the full scan wins if it alone is, so the other leg of a switchback or loop is found), route breaks never snapped across, antimeridian-safe.
  Returns the segment's start `index`, `currentKm` and `offTrailMeters`;
  `isOffTrail` / `OFF_TRAIL_THRESHOLD_M` (50 m).
  Used by the phone's GPS position (`useLocation`, `use-plan-route`), custom routes, waypoint detail and hiker-waypoint placement (`user-waypoints.ts`)
- `nav-geometry.ts` - Straight-line navigation for the phone's map tools: `initialBearing`/`bearingAndDistance` (great-circle initial bearing, the shared haversine), `relativeBearing` (to the way the phone faces), `compassPoint`/`formatBearing` ("045° NE"), `destinationPoint` (a bearing line's far end), and `pointAtKm`/`elevationAtKm` (the point and height at a km of a track, never on the line across a route break)
- `path-network.ts` - Walking routes along mapped OpenStreetMap paths, from the vector tiles the maps already draw (the basemap's `roads` layer), for the phone's route builder.
  `PathNetwork` joins the tiles' lines into a graph and `route` finds the way between two places (A*, distance weighted by `walkingCost`: paths first, big roads and private ways last; motorways, rail and ferries never).
  Tiles are simplified, so lines meet where an end lies within 3 m of another line and where two cross, except on a bridge or in a tunnel, which join only at their ends.
  The z14 tiles leave out flights of steps, so there a dead end meets another line within 20 m.
  `tilesForLeg` / `tilesAround` say which tiles to load (z15, or z14 for a long leg; none when it is too far); the caller fetches them and tries each wider area in turn.
- `vector-tile-lines.ts` - `decodeTileLines`: the line features of one layer of a Mapbox Vector Tile, dependency-free and RN-safe
- `decision-points.ts` - `nextDecisionPoint`: the next junction, ford or hazard waypoint (`DECISION_POINT_TYPES`, exact types: a gate shares the junction glyph but asks nothing) or alternate/side-trip junction ahead of a km on a direction-applied trail; termini and variants hanging off another alternate (`parent`) are left out
- `waypoint-legs.ts` - What the web's waypoint list and the phone's List pane say about the ground between their rows: `sectionBetween` (km and climb between two waypoints, in walking order, off the cumulative figures), `nextPlaces` (the first water, food and overnight place after a waypoint, one level with it if there is one, and otherwise the last one before it when that is nearer, each with its distance and no cut-off for "at the camp", by the planner's own predicates, so a turn-off is never water or a bed) and `stretchShape` (a stretch's elevation shape, thinned by each bin's low and high point and cut at route breaks).
  It measures and never judges: whether a stretch is long is the hiker's call
- `transverse-mercator.ts` - Transverse Mercator (Krüger series to n^6, Karney 2011) and the grids the phone shows: `toUtm` (WGS84, zone exceptions, band letter), `toMga2020` (GRS80, zone from longitude) and `toNztm2000`.
  GPS positions are used as-is for GDA2020/NZGD2000 (a metre or two, below GPS accuracy).
  Tested against the GDA2020 Technical Manual's Flinders Peak, LINZ's NZTM2000 example points, GeographicLib's GeoConvert example and PROJ 9.6 values
- `plus-codes.ts` - Open Location Code encoder from the Apache-2.0 specification (`encodePlusCode`, integer arithmetic as the reference does), tested on all 302 rows of the project's `encoding.csv`; 13 rows land one finest cell off from double rounding, as Google's reference JS does, and are pinned by index
- `sun-times.ts` - Sunrise and sunset as UTC instants (NOAA's solar calculator maths, each event recomputed at its own time): `sunTimesForSolarDay` and `daylightLeft` (day/night/polar, time to sunset, next sunrise).
  Unlike `daylight.ts`, which gives a day's length, it gives clock instants without a time zone, compared with `Date.now()`; within a minute of the US Naval Observatory at the trails' latitudes
- `point-index.ts` - Uniform-grid nearest-point lookup (`buildPointIndex`, `PointIndex.nearest`) in raw degree space, for answering "which track point is under the cursor?" without scanning a 20,000-point display copy on every mousemove.
  Platform-neutral, so the mobile map can reuse it;
  the web trail viewer rebuilds its index wherever `displayPoints` is set
- `types.ts` - TypeScript interfaces, incl. `WaypointAccess` (the off-trail `tn:` fields) and `StoreKind` (`full` | `limited` | `meals` | `none`, `isStoreKind`): what a resupply place sells, from GPX `<tn:store>` (Te Araroa's, upstream) or an `access.json` entry's `store` (`buildTrail`'s `waypointStores`, set on the source waypoint after ids are minted so every row of it carries it).
  Absent means the data does not say
- `plan-types.ts` - Plan data types shared with mobile.
  `PlanDocument` (id-keyed stops with `nights`, `note`, `booked`; `resupplyStops`; `resupplyZeroDays`, zero days per resupply stop by option id — half-day steps in 0.5..14, `isStoredZeroDays`, absent rather than empty; `startZeroDays`, zero days before day 1 on the same steps, absent when none; `PLAN_LIMITS`) is the one plan shape: the wire body of `PUT /v1/plans/:id`, mobile's `plans.document_json`, the web `localStorage` value and the shared-plan payload.
  `PlanState` is legacy, read only by the web migration (`migratePlanState`).
  `PLAN_SCHEMA` (the plan-field revision this build's clients send as `planSchema` on every `PUT /v1/plans/:id`) and `PLAN_FIELD_SCHEMA` (the revision each optional field is known from: `dataUpdatedAt`, `resupplyZeroDays`, `startZeroDays` are 1) let the worker keep a field an older client leaves out rather than read its absence as a clear (#283);
  a new optional field takes the next revision and raises `PLAN_SCHEMA` in the change that teaches the clients it.
- `plan-list.ts` - A trail's several named plans (#400), for both platforms' switchers: `planLabel` (the plan's name, or the trail's for an unnamed one), `sortPlans` (by label, numbers in order, then id), `newPlanName` and `copyPlanName` (a name no other plan of the trail has: "My Heysen plan 2", "Fast (copy)"), `nextActivePlan` (the most recently updated of the rest, opened after a delete) and `canAddPlan` (under `PLAN_LIMITS.plansPerTrailMax`, 20, which the API enforces too).
- `plan-editor.ts` - The pure plan editor both platforms drive (spec: `plans/day-planner.md`): `toggleStop`,
  `duplicatePlan(plan, name)` (a deep copy under a new id and a fresh clock, for "Duplicate" on both platforms; #400),
  `replaceStopsInRange` (applying a suggestion),
  `setNights`/`setStopNote`/`setStopBooked`,
  start date and direction,
  `overnightCandidates`,
  `computePlanDays` (nights cascade into dates and `restDays`; `startZeroDays` moves every date on by its whole days, `startZeroDateOffset` — a half day is spent on day 1's own date),
  `splitUnplannedTail` (the stretch after the last stop is "not planned yet" until it fits in a day),
  `servicesAtStop` over the trail's OSM POIs (1 km, `duplicateOf` included, a `duplicateOfPoi` repeat listed only when the record it repeats is outside the window but always counted towards the flags, `undefined` when the trail has no POI data),
  `refreshStopKms` (moves a stop to its waypoint's current km when a data update moved the place — by id, against the trail as stored, an alternate's stops against that alternate's waypoints; never onto another stop's km — run on every plan load and server copy by both planners: the phone's `GuideView`, the web `plan-viewer` init and `adoptServerPlan`, saving and syncing only a real change; never from trail data older than the plan's `dataUpdatedAt`, the newest data time any save stamped on it (`stampPlanData`/`planDataIsCurrent`) — the phone's copy's `updatedAt`, and on the web the generated JSON's `dataUpdatedAt`, which `build-trails.ts` sets to the app index's `updatedAt` while the committed app file is exactly this build's data and to the build time otherwise (`scripts/lib/web-data-time.ts`); the server refuses a stamp that is not a strict ISO time or is in the future, and clients read a far-future one as none),
  `setStartZeroDays(plan, days)` (zero days before day 1: 0 removes the field, same object back for a no-op, `RangeError` off the half-day steps 0..14; `startZeroDaysOf` reads it as 0 when absent),
  `setResupplyZeroDays(plan, optionId, days)` (0 removes the entry and the last removal removes the map; same object back for a no-op; `RangeError` off the half-day steps 0..14),
  `chooseResupplyOption(plan, groups, groupKey, optionId | null, everyOptionId)` (one resupply decision group's choice — exactly that option, or none — with every other group left as it was; an absent selection is materialised first to `everyOptionId`, every option on every route (`everyRouteResupplyOptionIds`), and the choice takes the group's first stored slot so re-choosing is a no-op; ids `groups` does not hold are kept),
  `migratePlanState`,
  `isPlanDocument`.
  Every editor returns a new document or the same object for a no-op;
  stop km stay NOBO-absolute
- `plan-alternates.ts` - Taking a trail's alternates in the day planner (spec: `plans/day-planner.md` "Alternates").
  `buildPlannedRoute`/`plannedRouteTrail` splice the chosen alternates (`PlanDocument.alternates`, by name; only `type: 'alternate'` with both junctions and no `parent` — `plannableAlternates`) into the main line, giving a trail of the same shape in **route km**, so every planner calculator runs on it unchanged.
  The document keeps its km contract: a main-route stop is NOBO main km, a stop on an alternate carries `alternate` and the alternate's own absolute km (branch km + km along it).
  Both planners hold the stored document and edit a route-km view of it (`planToRoute`/`planFromRoute`, `editPlanOnRoute`);
  a stored stop the view cannot show is carried back unchanged when `planFromRoute` is given the stored plan, so always pass it;
  `alternateKmToRoute` is null for a km past an end of its alternate (beyond `ALTERNATE_END_SLACK_KM`) rather than clamped to the branch or rejoin, so such a stop is listed by `planStopIssues` instead of drawn where it is not;
  `stopsHiddenOnRoute` is the stored stops a route view leaves out.
  `setPlanAlternate` is the one edit that changes the route (drops overlapped alternates and the stops it bypasses, moves a stop whose waypoint id both lines share; a stop the route already left out — past a shortened alternate's end or the trail's, or on an alternate the data no longer has — stays as stored).
  `planFromRoute` folds a hidden stop into a stop just ticked with its waypoint id: the new stop takes its nights, note and booking, so ticking a stop's own place moves it and never leaves two stops with one id.
  POIs move to route km too (`routePois`), whether or not the plan takes an alternate, since the fetch numbers a POI on a variant from its junction (`poiVariantFinder` in `poi-display.ts`, the same choice `mirrorPoiDistances` makes):
  one on a taken alternate is placed along it from its own km, as the alternate's waypoints are;
  one on an alternate the plan does not take, or on a variant with a `parent`, is left out (issue #309: the hiker chose not to pass it, and pinned to a junction it would read as a service there);
  one on a side trip or one-junction branch is pinned to its junction, with the walk out (km along it plus its cross-track distance) as its `distanceFromTrail`;
  the rest are read as main-route km, and those on a bypassed stretch are dropped.
  With no alternate taken and no POI moved, `plannedRouteTrail` returns the trail itself.
  `alternateMarkers` places the Stops list's branch/rejoin cards.
  `everyRouteResupplyOptionIds(trail)` is every resupply option on any route a plan could walk (the main route's, then each plannable alternate's), the list an absent selection stands for when an edit writes it out: the CDT, the Heysen and Three Passes have towns only an alternate reaches, and an explicit list without one reads as "not going there".
  Every resupply edit on both platforms starts from it.
  One stop per place is checked per line, client and server
- `plan-stop-issues.ts` - `planStopIssues`: the stored stops the current trail data no longer explains, each with a reason (`waypoint-missing` — its id is not on its line, main route or alternate; `waypoint-moved` — its place moved but another stop already sits at the new km; `off-route` — past an end of the trail; `alternate-missing`; `off-alternate` — past an end of its alternate, `ALTERNATE_END_SLACK_KM` 0.1 km allowed for the build's rounding; `not-on-route` — a bypassed stretch or an alternate the plan does not take; `duplicate`; `newer-data`, every issue when the device's data is older than the plan's `dataUpdatedAt`) and `routeKm`, the route km when it still ends a day there, else null.
  It never edits the plan: a placed stop keeps ending its day, an unplaced one is listed apart with its nights left out of the dates, and `removeStoredStop` (`plan-editor`) takes one out of the stored document, which a route view's `toggleStop` cannot reach (by waypoint id on its line, so a stop judged on a refreshed copy is still found).
  Hiker waypoints (`hw_`) are never reported missing — the web never loads them.
  `stopIssueText`/`stopIssueWhere`/`stopIssuesNotice`/`STOP_ISSUES_HINT` are the shared wording (the notice names a trail data update only when a data-derived reason is present);
  callers pass `dataUpdatedAt` exactly as they passed it to `refreshStopKms`;
  both planners show the notice above the days, each stop with its reason and Remove, and the reason on the day card a placed one ends
- `plan-export.ts` - A plan as files (spec: issue #233 "Exporting a plan"): `planToGpx` (GPX 1.1: one `<trk>` of the route as planned — the caller passes the active trail, alternates spliced in by `plannedRouteTrail` and reversed for SOBO, the same one it hands `computePlanDays` — from the first day's start to the end of the last or of the unplanned tail, one `<trkseg>` per stretch via `sliceAcrossRouteBreaks`; a `<wpt>` `night-stop` per stop a day ends at and a `<wpt>` `resupply` per passed `ResupplyStop`, at the place's own position when known, km/nights/booking/note/zero days in `<desc>`; all text through `xml-text`'s `xmlText`) and `planToIcs` (RFC 5545, null without a start date — `canExportIcs`: one all-day `VEVENT` per walking day, "Day N: A → B, X km", and one per rest day from the camp plan's `restDays`, dated exactly as `computePlanDays` dates them, plus one "Zero day before day 1" per whole start zero day from the start date (`startZeroDayDates`; a half day is said on day 1's event, and `startZeroDaysText` puts the figure in the GPX `<desc>` and the printed heading); CRLF, `foldIcsLine` at 75 octets without splitting a UTF-8 sequence, `icsText` escaping, UIDs from `hashString(trailId|planId)` + day so a re-import updates rather than duplicates, `DTSTAMP` passed in).
  A shorter re-export does not cancel the events that dropped out (nothing records what was exported before), so both export UIs show `ICS_REEXPORT_NOTE` beside the calendar export: delete the old events before importing a shorter plan (#284).
  A GPX night stop's `<desc>` starts "After day N" (with "(night of YYYY-MM-DD)" when the plan has a start date), never "Night N", which reads wrong once there are rest days.
  **Resupply zero days do not move the dates** (the same contract as `computeResupplyLegs`' `arrival`): the arriving day's description names the resupply and any zero days beyond the nights planned there, so the hiker can add nights.
  Both take the caller's formatters (`formatDistance`/`formatElevation`; metric by default).
  Takes computed days and legs, never re-derives them;
  `planExportFileName(name, extension, suffix?)` slugs the plan name for a `gpx`, `ics` or `fit` file, with an optional slugged suffix after it (the watch export's `-watch`).
  Web: `src/web/trails/plan-export-ui.ts`;
  phone: `features/plan/plan-export-share.ts`
- `xml-text.ts` - `xmlText`: text for an XML element or attribute, stripped of what XML 1.0 cannot carry and then escaped by `gpx-parser`'s `escapeXml`.
  Shared by the two hand-built GPX writers, `plan-export` and `watch-gpx`
- `watch-route.ts` - The format-neutral core of the watch export (spec: `plans/watch-export.md`): a km range of the route as pieces a watch file is written from.
  The caller passes the trail as walked — alternates spliced in by `plannedRouteTrail` and reversed for SOBO, exactly what `planToGpx` takes — and every km is that trail's active route km;
  nothing here reverses, splices or reads a stored km.
  `sliceRoute` cuts the range into one stretch per side of each route break (`sliceAcrossRouteBreaks`), with the two ends interpolated at the exact km so consecutive days share an endpoint, and never interpolates across a break.
  A boundary within 10 m of a break (`KM_EPSILON`, the rounding of stop and waypoint km, not a hiker's figure) is at the landing on the range's own side, and a stub that short at either end of a range cut by a break is dropped, so a day that ends or starts at a ferry landing is one stretch and never a second file a few metres long on the far shore.
  `simplifyToBudget` holds stretches to a hard point count (bisection over `douglasPeuckerIndices`, pinned points kept while the budget allows) and reports the measured error;
  `findLongSegments` reports the longest step of the source track and never adds a point.
  `chooseCoursePoints` takes the on-route waypoints in range (`trail.waypoints` only: `offTrailWaypoints` and POIs are not part of the input shape) that pass the caller's type checklist, plus the plan's night and resupply stops (`planStopsForExport`, always kept, whatever their type), and cuts them to the cap by priority tier, thinning the tier that overflows evenly along the route;
  `snapCoursePoints` puts each on a kept track point, so a `<wpt>` written from one sits exactly on the track.
  A place whose km is an end of its stretch (within `KM_EPSILON`) sits on that end's track point, because a trail's `dist` is rounded and several points can read the same km: a day's night stop is the last point of its file, not a few points short with a stray last leg after it.
  `liftOffFirstPoint` then moves a course point on a file's first track point 10 to 50 m along the route (`START_COURSE_POINT_MIN_M`/`MAX_M`), onto a track point in reach or one interpolated 25 m in, counted as moved: COROS's app shows no checkpoint for a `<wpt>` on the first track point (device test, 13 December 2026, where two at 0 m were dropped and one 58 m in was kept).
  `spreadCoursePoints` then gives every course point of a file a track point of its own, since COROS keeps one checkpoint per position: where several share a point the later ones move on to the next point 5 to 30 m along (`COURSE_POINT_APART_MIN_M`/`MAX_M`) or one interpolated 10 m on, and at a file's last point they are laid out backwards, the place the plan names keeping the end.
  A file too short or a budget too small for either reports it (`coursePointsOnFirstPoint`, `coursePointsSharingAPoint`; `WatchFileStats.waypointsOnFirstPoint`, `waypointsSharingAPosition`; `watchStatsText`'s `atStart` and `shared`) rather than counting a waypoint a watch may not show.
  A waypoint's `trackIndex` is used only when it names a point of the track handed in (its km within the two steps either side): the phone's thinned trails keep the full track's indices, and those are placed by km instead.
  The two landings of a route break share a km, so a waypoint there goes to the landing nearer the place itself, and a stretch never takes the far landing's waypoint.
  `placedWaypoints` is where a trail's waypoints are tidied, once for both platforms, whose trail types leave every waypoint field optional (`WatchWaypoint` does too): one with no finite position or km is left out, a missing type is `waypoint` (so the checklist's unclassified row covers it and nothing is counted under an empty type), the type is trimmed and lower-cased, and a missing or blank name is the type's label (`waypointTypeLabel`).
  A plan stop with no name is named by its role, so no course point is ever nameless.
  `WAYPOINT_SYMBOLS` is the one mapping table, a `Record` over `WaypointType` plus the two plan roles with a column per format (FIT `course_point`, its fallback for old firmware, Suunto's GPX `<type>`, Garmin's GPX `<sym>`), read through `symbolsForWaypointType`.
  A turn-off (`isAccessWaypoint`, decided before any family lookup) always takes the plain turn-off symbols, so a `water-access` is never water on a watch;
  `baseWaypointType()` is used for its cap priority only.
  The `fitLegacy` column is `fit-course`'s `legacyCoursePointType` of the `fit` column, held equal by a test.
  `shortenName` (bracketed asides, then what follows a spaced dash, then abbreviations, then a cut that never splits a character), `courseName` ("TA D012 Ōtaki→Waikanae", stepping down to "TA D012 Waikanae" and "TA D012", lettered a/b per stretch of a range cut by a break) and `distinctNames` (a numeric suffix on names that come out equal) fit names to a watch;
  with `ascii` a name is kept as written when folding would drop most of what it says (none or fewer than half of its letters survive: "第1番 霊山寺" is never "1"), and folded otherwise.
  `NameLimit.maxBytes` also holds a name to a UTF-8 byte count (a FIT string field), applied before names are made distinct.
  `WATCH_PRESETS` (Garmin 10,000 points / 50 waypoints, COROS, Suunto, Polar with its older-models figure, Other) and `DEFAULT_EXCLUDED_WAYPOINT_TYPES` (`waypoint`, `milestone`) are the initial values of visible, editable fields and are never read here on the hiker's behalf: the budgets and `excludeTypes` are required parameters.
  `buildWatchRoute` runs the steps in order, with the budget and cap applied per stretch
  Each `WatchRouteStretch` also carries `startName`/`endName` when a place sits at that end: a break landing's place ("Trail ends - Devonport" gives "Devonport"), else the nearest named town, hut, campsite, trailhead, crossing or the like within `END_NAME_KM`, else the place on the other side of the break it ends at.
  A tap, a tank, a toilet, a mile marker, a turn-off or an unclassified point never names an end, so Great North Walk's parts read Sydney, Brooklyn and Newcastle.
  The per-type counts are objects with no prototype and type-keyed lookups are own-property reads, because a type is text from someone else's file: `constructor` or `__proto__` is counted like any other type.
  `rangeOfDays` and `rangeOfResupplyLegs` (one of `computeResupplyLegs`' legs or several consecutive ones, turn-off to turn-off, with the stops' names) turn the plan's days and legs into the `KmRange` to export.
  `planStopsForExport` takes every day of the plan for a range that is no set of days (two waypoints, a resupply leg, the whole trail): `chooseCoursePoints` writes only the stops whose km is inside the range, so cutting the days to the range first changes nothing.
  `waypointTypesInRange` is the type checklist's rows (type, label, count, most frequent first) before anything is exported, counted by `chooseCoursePoints` itself so the rows add up to the files' `waypointsInRange`.
  `WATCH_PRESETS` is a `Record<WatchPresetId, WatchPreset>`, so `note` and `olderModels` read as optional fields on any row.
- `fit-course.ts` - `encodeFitCourse`: a dependency-free FIT course (file type 6) encoder following Garmin's course recipe — `file_id`, `course`, `lap`, timer start, records with each `course_point` where the route reaches it, timer stop.
  `Uint8Array` and `DataView` only: UTF-8 is encoded by hand (`utf8Truncated`), and there is no `TextEncoder`, `Buffer`, `crypto` or `Date`, so the same input always encodes to the same bytes.
  `COURSE_POINT_TYPE` is the profile's whole `course_point` enum (held to `@garmin/fitsdk`'s by a test; the SDK is a dev dependency, used only to read files back).
  Times come from `timing` (`speedKmh` or one `elapsedSeconds` per point) and `startTime`, both the caller's: the encoder has no default pace.
  A lap time past what its field holds (49.7 days: a whole long trail) is written as unknown, never clamped.
  It cuts names only to what the fields carry (47 and 31 bytes);
  fitting a name to a watch is `watch-route`'s.
  `gaps: 'timer-events'` and an untimed course stay for device experiments and are not reachable from `watch-export`
- `watch-gpx.ts` - `watchGpx`: one stretch of route as the GPX a watch app imports.
  Exactly one `<trk>` with one `<trkseg>`, `<ele>` where the point has one, no `<time>`, and one `<link>` to the trail page in `<metadata>` when it is an http(s) URL.
  Each `<wpt>` is written from the track point it sits on and through the same coordinate formatter (6 decimals), with Suunto's word in `<type>`, a Garmin symbol name in `<sym>` (`sym: false` leaves it out) and, in `<desc>`, the full name when the watch's was cut, the plan's role and the distance off the route.
  It is its own writer: `planToGpx` and the trail GPX are the planning and archive exports
- `watch-export.ts` - `exportForWatch(input)`: the one entry point both platforms call, from a trail, a km range (with the day number and end names the course name is built from), the screen's budget fields, the type checklist, the ASCII-names option and a format to one `{ fileName, mimeType, contents, courseName, stats }` per continuous stretch.
  A route break is always a file boundary, so a range cut by one gives lettered files, each with the whole budget.
  Each lettered part is named by its own ends: the range's `fromName`/`toName` on its first and last part, and the stretch's `startName`/`endName` everywhere else ("TA b Whangārei Heads→Devonport").
  A part with one end known keeps the arrow ("TA g Lake Wakatipu→"), so two parts that meet at a landing never share a name.
  `contents` is GPX text or FIT bytes (`WATCH_FORMATS`: GPX for every brand, FIT for Garmin by USB cable).
  `WATCH_FORMATS` also holds the types a file travels under on both platforms (`mimeType`, Android's `viewMimeTypes`, the iOS `uti`): a FIT goes as `application/octet-stream`, because no app on an Android test phone answered its registered `application/vnd.ant.fit`.
  `openWith` says whether a phone offers "Open with" for the format: true for GPX, false for FIT, which no app on the test phone registers for (octet-stream lists apps that cannot read one), so a FIT is shared or saved.
  A FIT's record distances are the trail's km, except from a track whose km are too coarse to tell its points apart (the phone's reduced tracks round to 0.1 km): there they are worked out from the positions and scaled to the route's own length (`fitKmLadder`), so every record moves on in distance and time.
  `WATCH_BUDGET_MIN` (2 track points, 0 waypoints, 1 character for each name) and `WATCH_BUDGET_MAX` (100,000 / 1,000 / 64 / 64: what the formats and the encoder can carry, not a view on what to choose) are what the budget fields, the stored settings and `exportForWatch` all hold a figure to (`usableWatchBudget`).
  `usableWatchPace` does the same for a FIT's pace (`WATCH_PACE_MIN_KMH` 0.1 to `WATCH_PACE_MAX_KMH` 200, the encoder's range).
  `watchPaceModelFor` is the timing rule: a range of plan days (`range.day`) over the climb, any other range flat.
  A whole-trail range is passed with no `fromName`/`toName`: a single file is then named by the trail, and lettered parts by their own ends.
  For FIT the names are also held to the fields' byte limits in `watch-route`, so the encoder never cuts one again and `courseName` is the name in the file.
  FIT requires `pace` (`baseKmh` with `model: 'flat'`, or `'climb'` for the day calculator's `hoursBetweenIndexed` over the trail's own climb, so a plan day's course ends at the day card's hours) and `startTime`, and throws without them;
  GPX carries no times.
  `stats` are facts for the screen with no threshold applied: source and written points, the measured maximum error, the longest gap between source points, waypoints in range (in total and by type, the rows of a screen's type checklist) and written, what the checklist and the cap left out by type, and distance and climb from the trail's own figures (`calculateElevationBetween`) rather than the thinned line.
  `watchStatsText` is the shared wording of those lines, and `WATCH_WAYPOINTS_NOTE`/`WATCH_PACE_NOTE`/`WATCH_OFF_ROUTE_NOTE` the notes both screens show.
  The off-route walk to a stop is not part of the course: the course point sits at the turn-off
- `watch-brands.ts` - `WATCH_BRANDS`: per brand (Garmin, COROS, Suunto, Polar, Apple Watch, Samsung, Amazfit, Huawei, Other), the `WATCH_PRESETS` row that fills the budget fields, the formats offered, the usual hand-off on each platform and the steps that remain in the vendor's app, with a fallback and a note on models.
  Every brand is `testedByUs: false` until its device test (`plans/watch-export.md` section 6), and `watchBrandTestedNote` gives the "Not yet tested by us" line a UI shows beside the steps.
  `UNSUPPORTED_WATCHES` lists the watches with no route import.
  The brand is the hiker's choice, kept per device, never guessed from installed apps
- `watch-prefs.ts` - `WatchExportPrefs` (brand, budget, unticked types, format): the export screen's settings as both platforms store them, one set per device (the web under its `tracknotes:watch-export` storage key, mobile in `plan-inputs-store` outside `byTrail`) and never in the synced `PlanDocument`.
  `watchBudgetFor(brand)` is the brand's preset row as the fields' initial values;
  `watchPrefsForBrand` is what picking a brand does (budget refilled, checklist kept, format kept only if the brand takes it);
  `sanitiseWatchExportPrefs` scrubs whatever storage returns: null without a known brand, an unusable figure back to the preset's, an unknown format to the brand's first
- `day-suggest.ts` - `suggestDays`: the N best alternative plans for the next K nights from a km, over caller-supplied candidates.
  It runs a k-best DP ranked by mean squared, range-scaled deviation from distance/ascent/hours targets, and a final walk out to the range end is held to maximums only.
  The criteria are the hiker's: `assertSearchable` refuses a set with no maximum rather than capping it.
  Both planners use it: the phone's Next days card and the web plan page's "Plan the next few days" section
- `plan-suggest.ts` - What both planners put around `day-suggest`, so they cannot drift:
  - the hiker's inputs (`SuggestPrefs`: mode, days, options, distance/ascent/hours ranges), their pace-derived starting values (`defaultSuggestPrefs`) and shape check (`isSuggestPrefs`);
  - the two modes as criteria (`suggestionCriteria`);
  - where a suggestion starts (`suggestionStart`: location, else last stop, else section start);
  - `applySuggestedPlan`;
  - the hour bands: `planWindowHours`, `planFloorHours`, and `finalDayMaxHours`, the most hours a plan's last day may take before it is "not planned yet".
- `track-geometry.ts` - Nearest-point lookup and elevation gain/loss between km positions.
  `calculateElevationBetween` (and `buildTimeIndex` in `day-calculator.ts`) take an optional `breakStarts` set — pass `routeBreakStarts(track.breaks, 'points' | 'displayPoints')` for whichever array you hand them, or a trail with route breaks climbs the gap between landings.
  When the points carry `cumAscent`/`cumDescent` (`annotateCumulativeElevation`, written into the mobile assets before thinning, and by `buildTrail` on an import or a trail with a `climb` setting) both read the difference of the two ends instead of walking the steps between them, and `breakStarts` is not consulted — the break step was already left out of the sums.
  Summing a thinned track's own steps reported 65-86% of its real climb
- `day-calculator.ts` - Hiking time estimation and day splitting;
  with no section, `computeDays` names day 1's start and the last day's end by `trailEndName`: the waypoint nearest the trail end within `END_NAME_KM` (0.5 km), else "<trail> Start"/"<trail> End" (the AAWT's first waypoint, O'Sheas Mill Site, is 13.2 km in) — the rule the phone's `plan-section` `trailEndName` applies;
  `buildTimeIndex` reads the points' `cumAscent`/`cumDescent` when they carry them, so it keeps matching `calculateElevationBetween` to the metre on thinned and full-resolution tracks alike.
  **Stops off the route are walked to**: `placeWalk(waypoint)` is the walk to a place (`offTrailKm` with its climb in, `offTrailAscentM`/`offTrailDescentM`) or null — on the route, a turn-off, or a ride (`hitch`/`shuttle`/`boat`, or an unsaid distance over `WALKED_WHEN_UNSAID_MAX_KM`, 5 km; `resupply-plan` re-exports it).
  A `PlanStopInput` carrying `walk` adds the walk in to the day that ends there and the walk back out (climb and descent swapped) to the next: `distanceKm`, `ascentM`, `descentM` and `estimatedHours` include it, and the day carries `offTrailKm` and `walkIn`/`walkOut` (absent when it stays on the route; `startKm`/`endKm` stay route km).
  `computePlanDays` looks each stop's walk up by `waypointId` through `stopWalk`, which gives none to a stop no longer at its waypoint's km (saved before a data update moved the place: that day already walks the old way there).
  `day-suggest` counts a candidate's `walk` and `fromWalk` (the last stop's walk out, via `SuggestStart.waypointId` and `stopWalk`) the same way, keeping the shortest walk where places share a junction km, and the phone's Stops-list legs (`plan-stops.stopLegs`, walks looked up in the trail's waypoints, not the candidates shown) and Today rows (`today-plan.todayRows`) add up to the same day.
  All four add walks through `addPlaceWalks`, the one home of the out/in sum
- `daylight.ts` - Hours of daylight on a planned day, set beside its estimated walking time.
  `daylightHours(latitude, isoDate)` is the sunrise equation with NOAA's declination series: sunrise to sunset in hours, 0 in polar night and 24 under the midnight sun, undefined for an unusable latitude or date.
  It gives a length and never a clock time, because a length needs no time zone and a clock time does (half-hour zones on Heysen and Larapinta, daylight saving, a phone abroad).
  It has no dependency; against suncalc over a whole year it stays within about two minutes at the trails' latitudes (worst around the equinoxes).
  `dayDaylight(day)` reads a `ComputedDay`'s `date` and `latitude` and returns `{ daylightHours, shortfallHours }`, or null without a start date;
  both are to 0.1 h, the precision `estimatedHours` is given to, and `shortfallHours` is the difference of the two figures as shown (0 when the walk fits), so a card never disagrees with its own arithmetic.
  Show the daylight in the same form as the estimate beside it.
  `computeDays` writes `latitude` (the mean of the route's latitude at the day's two ends, two decimals) from the same points and km space as the rest of the day, so a reversed or section-scoped trail needs no special case, and `computePlanDays` moving a date for rest days needs no recompute.
  It states two figures and their difference and sets no threshold: whether to start before dawn is the hiker's call.
  `plan-export` adds it to a dated day's description ("9.5 h of daylight.").
- `resupply-calculator.ts` - Town resupply points and the km between them, and food carry weight (grams per day required, never defaulted);
  days and the long-carry flag are worked out per leg in `resupply-plan.ts`;
  which waypoints count comes from `isResupplyWaypoint` in `waypoint-taxonomy.ts`
- `water-carry-calculator.ts` - Water carry distance calculations (the dry-stretch km is the hiker's and required);
  which waypoints count comes from `isWaterPlace` in `recorded-water.ts`.
  A hut or camp and the water within 250 m of it are one place (`extractWaterSources`), doubtful when every water waypoint there is; the camp's own record is asked only where there is none.
  Two figures, neither called the right one: `longest` between any two places with water recorded, and `longestIfEmpty` when every doubtful place is empty.
  `isDryStretch` (the red flag, `dryStretchCount`) and the phone's order go by gaps between any two places; a shorter gap that reaches the hiker's threshold only once doubtful neighbours are empty carries `ifEmpty`, naming the fewest that it takes.
  `doubtful` lists those places, the longest carry past one first, each with its quotes and the carry if it alone is empty; `undrinkable` lists the water not counted.
  An unmarked source is never called reliable, and a doubtful one never makes an unmarked one redundant when sources are de-duplicated.
  A carry is measured as walked: the route km between sources plus the walk back out of the source it starts at and in to the one it ends at (`placeWalk`; the gap's `fromOffTrailKm`/`toOffTrailKm`), and a source another one beats for walking (at the same km nearer the route, or on the route a short way along from a tap down a side valley) is dropped rather than listed as a carry nobody walks
- `water-carry-text.ts` - How the carries read on the web plan page, the trail page and the phone: the two headlines (`waterHeadlines`), the two marks (`waterGapMark`, never worded alike), a doubtful place's line and a not-drinkable one's.
- `resupply-plan.ts` - Resupply *planning*: `resupplyCandidates` (the main route's waypoints plus every town a **side trip** leads to — on the side trip, or an off-route town within 1 km of its far end — offered at the junction with the side trip's length as `offTrailKm`, `accessMode: 'foot'` and its climb in `accessRoute`; call sites pass `resupplyCandidates(trail)`, never `trail.waypoints`) → `listResupplyOptions` (every resupply-family waypoint, grouped by the turn-off you leave the route at) → `resolveResupplyStops` (the ticked ids → stops; `undefined` = every option) → `computeResupplyLegs` (real ascent, Naismith hours, days, food per leg; **requires** `dailyHours` and `baseKmh` and throws rather than defaulting them).
  Each stop carries its `access` (`StopAccess`: the longest *walk* among its ticked places, else the longest ride), and the walk to a stop **and back** is one side trip counted whole on the leg that *arrives* there (as the hiker's planning spreadsheet does): `sideTripKm` (twice the one-way walk), `sideTripAscentM`/`sideTripDescentM` (the climb in plus the climb back out), so a UI can say "incl. 2.8 km to Salida and back" (`legSideTripText`);
  the leg out of the stop then starts at the turn-off.
  A section that starts at a stop does not count its walk out again (the section before, arriving there, already did), so adjacent sections add up to the whole trail;
  only a stop at the trail's own start (km 0), which no leg arrives at, has its walk back out counted on the leg leaving it.
  `distanceKm` stays trail km, `offTrailWalkKm`/`walkedKm` add the walking (in the hours, days and food), and `rides` lists the hitch/shuttle/boat km — and a distance whose way the data does not give (all of Te Araroa's) past `WALKED_WHEN_UNSAID_MAX_KM` (5 km; shorter unsaid ones are walked) — which are reported, never timed.
  **Zero days**: `ComputeResupplyLegsOptions.zeroDays` (the hiker's, by option id, whole or half days ≥ 0; only a stop resolved to one place takes its figure — an undecided stop takes none) puts `zeroDays` on the leg arriving at the stop and counts it in `summariseResupplyPlan`'s `totalDays` — never in `estimatedDays` or `food`, which cover walking days only.
  A stop no leg arrives at in the view (where the walk starts: the trail's start, or a section's) takes none, whatever is stored;
  `legArrivesAtStop(legs, km)` says so, and both UIs ask it (`legsArrivingAtStops(legs)` is every leg but the run in to the range end — not simply all but the last, since a stop at the range end has no run-in), showing `resupply-display`'s `ZERO_DAYS_AT_START_NOTE` in place of the input.
  The figure stays stored, because the same stop can be the far end in the other direction (Albany on the Bibbulmun).
  Days at the start of the walk are the plan's own `startZeroDays`, which no leg carries: `summariseResupplyPlan(legs, dailyHours, { startZeroDays })` adds them to `totalDays` and `zeroDays` (once there is a leg), and both UIs pass the plan's figure, whatever the section.
  **Zero days and the camp plan are independent inputs**: with a camp plan passed (`days`), `arrival` comes from that plan alone — `date` is its date (its stops' extra nights already push it back) and `day` the calendar day that date falls on (walking days plus the rest days before it, so day and date agree) — and resupply zero days are not added on top, which would count the same rest twice.
  In the editor, zero days follow the selection: `setResupplyStops` with an explicit list (and so `chooseResupplyOption`, for the places a choice leaves out, none included) drops the zero days of every option no longer ticked, `undefined` keeps them, and `resetResupplyPlan` clears the selection and the zero days together.
  The hiker's figures are stored in `PlanDocument.resupplyZeroDays` (synced; the comments API validates and keeps it — deploy the worker before shipping clients that write it, or the server drops it) and passed straight in as `zeroDays`.
  `resupply-display`'s `legDistanceText`/`legRidesText`/`legSideTripText`/`stopAccessText` are the shared wording ("52.3 km + 4.0 km off trail") → `summariseResupplyLegs`, and `summariseResupplyPlan` (the planner's headline figures: `stopsChosen`, `longestLegKm` as walked, `mostClimbM`, `longestCarryDays`, `heaviestFoodKg`, `totalWalkingKm` incl. side trips and never rides, `totalDays` = `ceil(Σ walkingHours / dailyHours) + zeroDays` (the stops' plus `opts.startZeroDays`); it takes the hiker's `dailyHours` and throws without a usable one).
  A leg's `estimatedDays` is rounded up because that leg's food has to last the part-day;
  `walkingHours` is its unrounded hours, and the total is worked from those so it does not grow by a day per stop.
  So the total can be fewer than the legs' days added up (`TOTAL_DAYS_NOTE` says so on both UIs), while food stays per leg: `summariseResupplyLegs`' `totalFoodKg` is the sum of the carries, not the total days' worth.
  Hours are not quite stop-free: Tranter's allowance for descent is per leg, and side trips are walked, so the total still moves a little with the selection.
  Also `allResupplyOptionIds` and `plannedResupplyIds` (a ticked option plus the point on the route that serves it — the km the food has to reach — and *only* that point: at the CDT's Monarch Pass, ticking Salida must never plan Poncha Springs, the other town on the same hitch), which is what every mobile "planned" surface highlights.
  A group is **one decision** (go to one of its places, or none): `resupplyGroupChoice(group, selectedIds)` reads it from the stored selection as `{ kind: 'undecided' }` (more than one of its options ticked, the absent every-option default included), `{ kind: 'chosen', optionId }` or `{ kind: 'none' }`;
  a single-option group is a Yes/No, so the default reads as `chosen`.
  `chooseResupplyOption` in `plan-editor` writes it
- `resupply-display.ts` - The platform-neutral text of a resupply option: `firstSentence` (abbreviation-aware), `accessSummary` and `resupplySummaryText`, each taking the caller's distance/weight formatter so the web (metric) and the phone (unit preference) share one set of words;
  `resupplyOptionShortName(option, group)` (drops the trailing "(access: …)" — "Chama (access: Cumbres Pass (CO 17))" → "Chama" — and, inside a decision group, a prefix repeating the group's place — "Monarch Pass (Monarch Crest Store)" → "Monarch Crest Store", only when what follows is one balanced parenthetical, so "Wanaka (Four Square) (closed Sun)" stays whole; UIs keep the full name as the tooltip / accessibility label), `resupplyTurnOffText(group)` (a one-place group's secondary line, "turn-off at Cumbres Pass (CO 17)", from the group label — the data's `accessName` — never parsed from the name), `resupplyGroupName`, `legEndpointNames(leg, groups, selectedIds)` (an end with more than one place still ticked is "<turn-off> (not decided)" — or, with no turn-off label, the ticked places' short names, never an unticked one — instead of every place joined, and a stop at one place goes by its short name; `legSideTripText` takes that name, or `null` for "incl. 0.4 km off trail and back");
  `storeLabel(option)` (`STORE_KIND_LABELS`: "Full resupply", "Small store", "Meals / parcel only", "No shop", and "Box only" for a `none` place with `acceptsBoxes`; null when the data does not say)
- `name-filter.ts` - The planners' filter boxes, shared by the web planner's Stops and Resupply tabs and the phone's Stops list, resupply screen and guide waypoint list: `foldForMatch` (NFD with the combining Latin marks stripped, then NFC so a kana voicing mark stays on its letter; lower case; ø/ł/ß/æ-type letters NFD keeps whole folded by a table; curly quotes and dashes folded to ASCII; whitespace runs to one space), `nameMatches` / `filterByName` (substring; an empty or all-space query keeps everything), `filterGroupsByName` (a matching turn-off keeps all its places, otherwise a group keeps only its matching places) and `groupMatchesName` (whole-group test, for the phone's radios).
  A view only: nothing here reads or changes a selection

**XML adapters:** GPX parsing is injected, not hard-wired, so one parser serves three runtimes.
`parseGpx` defaults to `DOMParser` (web);
build scripts pass `jsdomXmlAdapter` (`scripts/lib/xml-adapter-jsdom.ts` — jsdom must never reach `src/lib`);
mobile passes `fxpXmlAdapter` (`src/lib/xml-adapter-fxp.ts`).
A parity test (`src/lib/xml-adapter.test.ts`) asserts the fast-xml-parser and DOMParser backends produce deep-equal `GpxData` for every fixture.

**Ingestion is shared, not forked:** `scripts/build-trails.ts` and `importGpx` both call `buildTrail`, so a GPX file produces the same trail in the build, on the web and on the phone.
The build script keeps only what needs a file system: CalTopo GeoJSON, the CSV waypoint fallback, climate, curated descriptions, the `data/waypoint-ids.json` registry, and HTML generation — each passed in as a hook.
Any change to `trail-ingest.ts` must leave `public/data/generated/*.json` byte-identical unless the change is intentional.
`npm run check:data-unchanged` checks it: `-- --baseline` builds `origin/main` (or `--ref <ref>`, or `--current`) into a snapshot, then a plain run rebuilds this tree and lists every file, key and array that moved, and exits 1 if anything did (see `build-scripts.md`).

**Shared calculators:** `track-geometry.ts`, `day-calculator.ts`, `resupply-calculator.ts`, `resupply-plan.ts`, `resupply-display.ts` and `water-carry-calculator.ts` are the single implementations used by both web and mobile.
Mobile imports them via the `@lib` alias (Metro `watchFolders` + tsconfig paths + Jest `moduleNameMapper`).
Parameter types are structural (e.g. `PlanWaypoint`, `PlanStopInput`) so each platform's own trail/waypoint/stop shapes are accepted without conversion.
On mobile the Plan screen edits a saved `PlanDocument` through `@lib/plan-editor` (SQLite `plans`, `state/plans-store.ts`);
nothing writes stops on its own.
The Next days card (`features/plan/NextDaysCard.tsx` + `plan-suggest.ts`, over `@lib/day-suggest`) offers ranked alternatives for the next few nights from the GPS km or the last stop, by hours & pace or by distance/climb/hours ranges (per-trail inputs in `plan-inputs-store` `suggest`).
Applying one replaces only the stops inside its window.
Pace and daily hours stay per trail in `plan-inputs-store.ts` (device-local, not part of the document — a shared plan should not say how fast its author walks);
the resupply selection is `PlanDocument.resupplyStops`, edited through `setResupplyStops`, with a legacy `plan-inputs-store` selection read only while the document has none.
The adapters live in `mobile/src/features/plan/plan-adapters.ts`.
Pace presets (`Pace`, `PACE_KMH`) live in `plan-types.ts` so the two platforms cannot drift.
