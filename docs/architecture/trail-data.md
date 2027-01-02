# Trail data (`data/trails/`) and generated data

Moved out of `CLAUDE.md` (issue #160) so the per-module detail is read on demand rather than loaded into every session.
`CLAUDE.md` keeps the commands, the rules and a pointer here;
keep this file in step with the code it describes.

Each trail has its own directory containing:
- `*.gpx` - Original GPX track data
- `trail.json` - Trail metadata and build config (name, `country`/`states`, `gpxFile`, `dataSource`, `trackClassification`, climate locations, POI rules);
  the waypoints themselves come from the GPX (and, where `geojsonFile` is set, a CalTopo GeoJSON export, which types each GPX waypoint by the folder of the nearest marker of the same name: the guides pin a campsite and its water, or a hut and the camp beside it, under one name).
  A waypoint is renamed in both files, under the same prefix (`C `, `W `, `WT: `)
- `climate.json` - Climate data for locations along the trail
- `pois.json` - Optional OpenStreetMap points of interest along the trail, written by `fetch-pois.ts` and folded into the generated JSON's `pois` array by `build-trails.ts`.
  POIs are kept **separate from waypoints**: they are never merged into `waypoints` and never enter `data/waypoint-ids.json`.
  Shape: `{ source, attribution, fetchedAt, searchRadiusKm, endpoint, rejected, duplicates?, pois }`, where `pois` holds everything fetched (sorted by `distanceAlongTrail`, then key) and `rejected` is a hand-edited list of `<type>/<id>` keys the build drops — typically a place found closed on the ground that OSM still lists (Shikoku's FamilyMart `node/270408582`);
  every entry must be a `<type>/<id>` key (a malformed one fails the build rather than silently hiding nothing), and the build warns about a rejected key that matches no fetched POI, which is the cue to drop it.
  Only a fetch that replaces the file (a clean whole-trail run, or `--force-replace`) can trigger that: a merge (`--from-km`, including the `--from-km 0` maps.mail.ru recipe, or a run with failed chunks) keeps the stored copy, so the key keeps matching.
  JSON holds no comments, so the reasons for a trail's keys are kept here:
  Three Passes rejects its 17 `amenity=shelter` nodes and ways with no `shelter_type` (unnamed, or named `Roof - no walls`: trailside rest roofs where every village has lodges, which the catalog would otherwise ship as camping) and three permit checkposts OSM tags `amenity=police` (`way/1476662116` at Shivalaya, the Sagarmatha National Park entries `way/539969454` at Monjo and `way/344931638` below Namche), which would ship as emergency services and whose permit checks the Shivalaya and Monjo waypoints already describe (#366);
  its real police posts (Jiri, Kinja, Junbesi) stay.
  `duplicates` (optional, hand-edited) maps `<type>/<id>` to the waypoint id that POI is the same place as, for pairs no rule should match — a nickname (the AAWT's `Schlink Hilton` is Schlink Hut) or a campground's second name;
  the build flags them like a rule match, warns about a key that matches no POI (deleted from OSM, `rejected`, or dropped as noise) and about one that replaces a different rule match, and fails on a waypoint id the trail lacks.
  A re-fetch carries `rejected` and `duplicates` over unchanged, so review work survives a refresh.
  The file is the raw fetch: four build-time passes sit between it and the shipped JSON — `@lib/poi-noise` drops category-wide noise (bus stops other than walkers' shuttles, picnic shelters and pergolas, hospitals tagged `emergency=no`, help phones on motorways and in road tunnels),
  `@lib/poi-dedup` flags POIs a curated waypoint already covers — matched against every waypoint the trail has (`dedupCandidates`: main route, off-trail, alternates, side trips and termini),
  and against a generic `poi`-typed one only when the two are within 10 m with the same name,
  names are compared without diacritics (`Pāhautea`/`Pahautea`) and with `Mt`/`Nth`/`Sth`/`N`/`S`/`E`/`W` expanded,
  within 25 m a name score of 0.85 is enough (spelling drift: `Edmonsons`/`Edmondson Hut`),
  a name with a word the other lacks from `old`/`new`/`upper`/`lower`/north/south/east/west,
  or with different numbers on both sides,
  is never a match (`Old Aparima Hut` is not `Aparima Hut`),
  an unnamed `camping` POI within 30 m of a compatible waypoint (the tent area OSM maps beside a hut: the AAWT's Pockets Hut) counts as that waypoint's even with no name to compare (as does one named only with generic words, `Campsite`),
  unless a second,
  differently named compatible waypoint is no more than 30 m further away (the Overland's Waterfall Valley camp site, between the old hut and the group platform);
  other unnamed POIs never do, nor does a name in a script the matcher cannot read (Shikoku's `遍路小屋`), and `@lib/poi-urban` thins cities: where POIs run over 15 per km of trail (seeded there, grown out through suburbs at half that, at least 40 POIs) it keeps only the first and last of each category, anything flagged `duplicateOf`, and "anchors" — supermarkets, convenience stores (Japan's resupply: the Shikoku henro's konbini), outdoor shops, post offices, campgrounds, huts, hospitals with `emergency=yes`, stations, ferry terminals — one per kind per 2 km, branded first.
  That took Te Araroa from 8,790 shipped POIs to about 2,100 (Auckland 3,166 → 50), and also thins Albany (Bibbulmun), Albury (Hume and Hovell) and Jackson (CDT);
  small trail towns stay whole;
  and last, over what thinning kept, `@lib/poi-dedup` `markSelfDuplicatePois` flags OSM mapping one place twice (a fuel station and its shop, `Ampol` + `Ampol Foodary`; a building and a node for one pub) — the weaker record gets `duplicateOfPoi`, the kept one's `<type>/<id>` key, plus `duplicateOfPoiDistanceM`.
  Two named POIs are one place when their categories are compatible (the same, or resupply with restaurant: a store with a café record; two `emergency` records only when they are the same service, `amenity` or `emergency=phone`: Te Araroa's `Gonville Health` surgery is not its `Gonville Health Pharmacy`; two `camping` records only when both are roofed, `alpine_hut`/`wilderness_hut`/`amenity=shelter` but not a picnic roof, or neither is: a hut or shelter is never hidden under the camp site mapped round it, as `Karta Burnu` was under `Karta Burnu Camp Site` (#286)) and, compared **in word order** with generic words dropped and `Mt` = `Mount` as against waypoints but the ` - Suffix` kept (`Zane Grey's - The Dock` is not `- The Aquarium`), their names are the same within 50 m (200 m for two `camping` POIs: a campground is an area, Albany's `Cosy Corner (East)` a camp site and a caravan site 112 m apart), or one opens the other (`BP` / `BP Shop`) or differs by spelling drift (ratio ≥ 0.9) within 50 m;
  never when a name has a word the other lacks from `DISTINGUISHING_WORDS`, north/south/east/west-`bound`, in/outbound or `group` (`July Group Site` is not `July`), or different numbers on both sides.
  Transport and unnamed POIs are never flagged.
  The kept record is, in order: one already `duplicateOf` a waypoint (the other then shows on that waypoint too), a resupply over a restaurant, more tags, a longer name, the lower key;
  each record joins the nearest kept one it matches or is kept itself, so a hidden POI never points at another hidden one.
  About 90 POIs across the bundled trails (2026-11; `build:trails` prints the count per trail).
  All four run at build/import time, never at fetch time, so changing a rule is a rebuild rather than another slow Overpass run.
  A trail can add rules of its own in `trail.json` `pois` (`TrailPoiConfig`): `exclude` drops OSM `key=value` tags that are no use on that trail (Shikoku drops `amenity=post_office` and `amenity=fuel`; a POI that is also `shop=convenience`/`supermarket` is kept), and `keepInCities` exempts a tag within `withinKm` of the route from city thinning (Shikoku keeps every konbini within 500 m: one per 2 km hid 19 of the 40 a pilgrim walks past in Tokushima).
  `build-mobile-trails.ts` ships them to the app slimmed through `@lib/poi-display` `slimPoi` (display tag keys only, rounded coordinates, no `duplicateDistanceM` or `duplicateOfPoiDistanceM`).
  See `scripts/lib/trail-pois-file.ts`.
- `access.json` - Optional: where each off-route waypoint is walked to from, by waypoint id (`scripts/lib/trail-access-file.ts`), written by `fetch-access.ts` and applied by `build-trails.ts` with no network.
  `method` `osm` (found: `junction`, `junctionKm`, `offTrailKm`, climb in, the walk's `path`, and `straightLineM`/`nearestKm` — what the build did without it), `manual` (hand-written `junction` + `offTrailKm`; a re-fetch never touches it, so correct OSM here) or `none` (`reason`; the place keeps its nearest route point and is walked as the straight line).
  Any entry may also carry **`store`** — what a resupply place sells: `full` (supermarket or grocery), `limited` (general, convenience or camp store), `meals` (cafe, pub, lodge: food to eat there, perhaps a parcel, nothing to carry out) or `none` (no shop) — written by hand from the place's description and left out wherever the description does not make it clear (`StoreKind` in `src/lib/types.ts`; the planner's words are `storeLabel` in `resupply-display.ts`, "Box only" for a `none` place that takes boxes).
  A place with no walk to route (on the route, or given its distance by its source — every CDT turn-off and town) takes a **store-only** entry, `name` + `store` and no `method`;
  the build gives every row of the waypoint (main route, off-trail, alternate, side trip) its `store` through `buildTrail`'s `waypointStores` and nothing else, and `fetch-access` never routes one, keeps it through a re-fetch, and carries a re-fetched entry's `store` over.
  Te Araroa's `store` comes from upstream instead (`<tn:store>` in its GPX, beside `<tn:acceptsBoxes>`), so its file carries none.
  No file means `fetch-access` found no candidate (Overland), not that it was never run: a run with nothing to route writes none (and removes an old one, unless it holds store-only entries), and a run whose every query failed writes none and exits 1.
  The CDT's file holds store-only entries alone, which says nothing about routing.
  `fetchedAt` is the oldest Overpass answer the entries rest on, cached or kept.
  Review a re-fetch by its diff: a `junctionKm` far from `nearestKm` is a place that moved.
  An entry with `variant` (an alternate's name) is a place walked to from that alternate, not the main route — its `junctionKm`/`nearestKm` are km along the alternate from its start, and the build lists it in that alternate's `waypoints` at `startDistance` + `junctionKm` (Heysen's Quorn and Hawker places, Shikoku's Cotton Field Campground, two Te Araroa bypass campsites)
- `descriptions.json` - Optional curated waypoint descriptions (sources for every fact: `plans/waypoint-description-sources.md`), keyed by the stable ids in `data/waypoint-ids.json`.
  `build-trails.ts` applies them to the bundled trail JSON (overriding any GPX/GeoJSON text);
  `upload-descriptions.ts` pushes the same file to the comments API, where mobile syncs it as an override (`synced ?? bundled`).
  The prose is factual and non-prescriptive — it describes the place and its water, never instructs the walker or addresses them as "you".
  See `scripts/lib/waypoint-descriptions.ts`.
  The local waypoint editor (`docs/waypoint-editor.md`) edits these entries, and waypoint names, types and positions, from a map, and adds and deletes waypoints;
  the deployed live description editor (`src/web/admin-descriptions.html`) writes the synced text directly, for urgency, and exports it back into this file, which stays the source of truth: an upload overwrites synced text the file does not have.
  a move there carries the waypoint's registry entry with it, so the id survives a move of any distance.
- `camp-water.json` - What each hut's and campsite's own description says about water, read and classified by hand, keyed by waypoint id (`scripts/lib/camp-water.ts` has the shape).
  Every hut and campsite of every trail has an entry, on the route or off it: `water`, `unreliable` (seasonal, variable, limited or not guaranteed), `none`, or `unclear`.
  Only the first two put a `recordedWater` on the waypoint (`@lib/recorded-water`); its type and id never change.
  The build adds `doubtBeside` to it where every drinkable water waypoint at the place is doubtful and the place's own record is not; it is worked out, never written in this file.
  Claim water only when the record gives it at the place, or names the water its campers use: a creek or river merely nearby, water marked a short way off, a closed hut or a leaking tank is `unclear`, because a false claim is dangerous and a miss is only inconvenient.
  A facility list (DOC's, or the one in Te Araroa's upstream descriptions) is better evidence than prose, and OpenStreetMap is never evidence.
  `away` is the distance the description gives to water a walk from the camp.
  `evidence`, `note` and `away` are verbatim from the description, and `descriptionHash` is of the text that was read: when a description changes (an edit, a DOC refresh, a new `te-araroa-data`), the build warns and claims no water there, and `camp-water.test.ts` fails until somebody reads it again.
  `npm run review:camp-water` lists what needs reading, and `-- --accept <id>` keeps a verdict when the change was not about water.
  A live description edit on the comments API does not touch it until the text is committed here.
- `water-points.json` - How each `water`, `water-tank` and `teahouse` waypoint's own description speaks of its water, read and classified by hand in the same way (`scripts/lib/water-points.ts` has the shape): `doubtful` (seasonal, variable, limited, or liable to run low or dry), `not-drinkable`, or `unmarked`, which is not a promise.
  It becomes the waypoint's `waterRecord`; its type and id never change.
  `note` is verbatim from the description, or from that of the waypoint `noteFrom` names when another point says it of the same water (a creek's second crossing) or of a group this one belongs to (the tanks of one ridge).
  The entry is keyed by the place's first pass, and read against the finished trail, so a near-duplicate merged into a waypoint is part of the text.
  A stale or missing reading is warned of, falls back to the fixed wordings imports go by, and fails `water-points.test.ts`; `npm run review:camp-water` covers both files.
- `off-track.json` - Optional, hand-written: the stretches of the main route that are not a formed or marked track (`scripts/lib/trail-off-track-file.ts`, `@lib/off-track`), published as the trail JSON's `offTrackSections`.
  Shape: `{ note?, sections: [{ from, to, kind, note?, source? }] }`, where `kind` is one of `unmarked`, `cross-country`, `river`, `snow`, `glacier`, `scree`, `beach` and `rock-hop`, `note` is the text the apps show (factual, never addressed to the hiker) and `source` says where the tag comes from.
  Each end is a main-route waypoint's stable id (`{ "waypoint": "w_…", "offsetKm"?: n }`, a later pass as `w_…_2`), a coordinate snapped to the main route within 250 m (`{ "lat", "lon" }`, an end only ever after its start), or a km as built (`{ "km" }`);
  waypoint and coordinate ends survive a GPX edit that moves every km, so prefer them.
  `buildTrail` resolves them to km on the route it has just built, sorted by start and rounded to the metre, and fails the build on an end it cannot place (a retired id, a coordinate off the route) or a section that runs backwards.
  The built field is `offTrackSections: [{ startKm, endKm, kind, note?, source? }]` in main-route km as built (NOBO-absolute: the scale of waypoint km and of a fix snapped to `track.points`);
  main route only, since alternates and side trips carry none yet.
  A trail without the file gets no key, so its JSON is byte-identical.
  Three Passes (the Ngozumpa, Cho La and Khumbu glaciers and the Kongma La boulders), the Larapinta (Hugh Gorge) and the Thorsborne (Nina Bay headland, Mulligan Bay) have one;
  each file's `note` says what was left untagged and why.
  Te Araroa has none and must not: its sections belong upstream in `te-araroa-data`, like the rest of its data.

A trail may also carry `Terminus: <name>` tracks — alternative starts/finishes, declared with `trackClassification.terminusPatterns` and drawn junction-first, with a `<wpt>` of `<type>endpoint</type>` at the free end.
`buildTrail` attaches the one junction at whichever end is actually nearer the route (turning the line round if the generator drew it backwards), attaches the nearby waypoints including that endpoint to the variant, and keeps the endpoint out of `offTrailWaypoints` so a place the route reaches is never also listed as a place it misses.

A main route that doubles back on itself for 2 km or more makes the build warn (`detectSelfRetraces`).
A walk into town that is not the route is lifted out with `extractSpurs`;
start and end the range at the fork (where the out and back legs meet, not where the retrace warning starts), and to keep the town a stop give it an `access.json` `manual` entry (junction = the fork, `offTrailKm` = the spur's one-way length, climb as the build measures the spur) — the Bibbulmun's Collie, 2.2 km from the line, is set up this way.
A retrace that *is* the route as drawn goes in `knownRetraces` (`turnaroundKm` and `lengthKm` as the warning reports them, matched within 1 km and 15%, one entry per retrace, and a `note` the build logs instead): the Bibbulmun walks into Denmark on the official line to the Wilson Inlet ferry, then back out to wade the inlet mouth.

A route that passes the same place twice matches its waypoint twice, and the build fails on the repeated id (the minter runs before the fan-out, so it cannot tell a real second pass from a waypoint matched by mistake).
An out-and-back goes in `extractSpurs` as above.
A route that genuinely comes back the way it went, days later, lists those waypoints by name in `"revisitedWaypoints"`: every pass of a listed waypoint is kept, the later ones as `<id>_2`, `<id>_3`, as imported trails do, so each pass takes its own comments, and the build logs each one.
The comments API takes a comment under a later pass's id as it does under the first's (`commentTargetKind` in `src/lib/comment-targets.ts`, the worker's gate and the phone's), while what is authored once per place (the registry entry, the description) stays under the first pass's id (`src/lib/waypoint-passes.ts`).
A repeat of a waypoint that is not listed still fails the build (the error names the entry to add), and a listed name the route no longer repeats is warned about.
The list is by name, so a listed waypoint renamed in the GPX must be renamed in it too, or the build fails on the repeat: the waypoint editor does both in one save.
A curated description is applied to the source waypoint before its later passes are made, so it belongs to the place and shows on every pass: `descriptions.json` keys it by the first pass's id, and an entry under `<id>_2` matches no waypoint.
The synced copy on the comments API is keyed the same way, one row per place, and the app shows a later pass the first pass's row (`docs/waypoint-editor.md`, "Descriptions on the phone").
Everything that reads a pass id uses `src/lib/waypoint-passes.ts` (`firstPassIdOf`, `placeIdOf`): a later pass is a whole `w_…` or `uw_…` id followed by `_2` or more, so `w_00176641` is an id of its own.
Three Passes lists eight: it walks back down through Namche and the Dudh Koshi villages to Lukla, and passes Lobuche either side of Gorak Shep.
Its store-only `access.json` gives every teahouse village `meals`, Kharikhola and Jorsalle `limited`, and Jiri, Namche and Lukla `full`;
its `maxJunctionDistanceMeters` of 150 keeps the Ama Dablam Base Camp side trip, whose far end is 175 m across the valley from the route, from being read as a connector.

Te Araroa's file also carries waypoint types no other trail uses.
`gap` is the "Trail ends"/"Trail resumes" pair at each route break.
The **turn-offs** are points on the route at the km you leave it for a place that is somewhere else, typed `<servedType>-access` — `town-access`, `hut-access`, and so on — so one field says both what kind of place it is and that you are not there yet.

Two rules follow, both in `waypoint-taxonomy.ts`:
- `RESUPPLY_TYPES` lists `town-access`/`food-access`/`resupply-access`/`teahouse-access` **one by one** rather than stripping the suffix generically.
  A `water-access` must never satisfy `isWaterWaypoint` — that would tell the carry calculator there is water on the route when it is down a side road, and under-reporting a dry stretch is the dangerous way to be wrong.
- `baseWaypointType()` is the fallback for every map keyed by type: `MAP[type] ?? MAP[baseWaypointType(type)] ?? FALLBACK` gives a turn-off its served type's icon, colour and chip without seven more entries per map.
  Use it rather than enumerating;
  `isAccessWaypoint()` is there for the cases where a turn-off must behave *differently* from the place (you cannot sleep at one — see `overnightWaypoints`).

Changing a bundled waypoint's `type` re-keys it in `data/waypoint-ids.json`, which matches on type + 100 m proximity: the ids churn silently and any server-side comment keyed to them is orphaned.
Migrate the registry entries in the same commit.
The waypoint editor does this for a type changed there: it rewrites the entry's `type` in the same save.
It refuses any move, rename or type change after which the build would type the waypoint otherwise than meant (a rename to a known town, say), or the build's id matching would cost any waypoint its id.
A waypoint it adds gets no entry (the next build mints one), and one it deletes keeps its entry for the build to retire.
Until that build the entry is live, and the matching would hand its id to any waypoint of its type added within 100 m: the editor refuses such an add until a rebuild, unless it is the deleted waypoint put back under its name.
Edits to an added waypoint before that build stay in its `<wpt>`: there is no entry to migrate, and its description is its `<desc>` until it has an id.
A `<wpt>` the build merges into a near-duplicate (`dedupeWaypoints`) still gets an id and a live entry, since ids are minted before the merge, but no row: the survivor lists it in `mergedIds`, the survivor's description gains its description as a further paragraph, and nothing in the app shows the comments keyed to its id.
The editor lists it so it can be deleted (its entry is then retired like any other) or renamed apart.
A waypoint whose exact name is on a nearby entry claims it before any proximity match (nearest pair first across the trail), so a newcomer of the same type within 100 m of an existing waypoint mints its own id instead of taking that one's;
when it does, the build warns, naming the waypoints beside it (one place entered under two names looks the same), and repeats the warning at the end.
It warns only on the build that mints: from then on the newcomer claims its own entry by name, so check the warning before committing the registry.
A newcomer with the *same* type and name within 100 m stops the build — the registry cannot tell a second place from the first entered twice — so give two such places distinct names.
So does a pair of same-name waypoints that have both moved and are each in range of the other's entry, since nearest-first could swap their ids: set the entries' coordinates in the registry by hand.
An entry no waypoint matches in a build is kept but marked `retired: true`;
a retired entry is reclaimed only by a waypoint of the same type, within range, with the exact same name, so a new place built near a removed one never inherits its id, comments or description.

**Te Araroa is not curated here.**
Its route, waypoints and resupply points are built in [te-araroa-data](https://github.com/eamon-b/te-araroa-data), which commits its outputs;
this repo takes them as a devDependency pinned by `package-lock.json`.
`npm run sync:te-araroa` copies the file `trail.json` names as `gpxFile` (`te-araroa-sobo.gpx`) out of `node_modules` into `data/trails/te_araroa/`, where it is gitignored — only `trail.json`, `climate.json` and this repo's own fetched `pois.json` and `access.json` are committed.
`npm run build` runs the sync first, so a fresh clone (or Vercel) builds without a manual step.
`npm update te-araroa-data` takes a newer build (and updates the lockfile pin);
the weekly *Te Araroa data* workflow does that, rebuilds, and opens a PR when upstream has moved (`docs/deploys.md`).
The sync refuses, naming the fix, when the package is missing from this checkout's own `node_modules` (a parent checkout's copy no longer counts), or is installed at another git commit than `package-lock.json` pins (`npm ci`);
so `npm install --no-save te-araroa-data@<ref>` to try another upstream build now fails unless it matches the pin — update the pin with `npm install te-araroa-data@<ref>` instead, or install a local checkout by path (`npm install --no-save ../te-araroa-data`), which is not compared.
`build:trails` refuses a synced GPX that is missing or differs from the installed package's (`npm run sync:te-araroa`), since the gitignored copy survives `npm ci`.
Do not hand-edit the GPX: it will be overwritten, and the fix belongs upstream.

**Climb.**
A trail's climb is the sum of every step of its recorded heights, unless its `trail.json` has `climb: { smoothingMetres, thresholdMetres }` (`ClimbCountConfig`; counted by `distanceSmoothedClimb`, `core-library.md`).
The setting changes the count only: the recorded heights, the elevation profile and every distance stay as they are.
Each swing between a low point and the next high point counts whole once it reaches `thresholdMetres`, and not at all below it.
Nine trails have a setting, because a reference their heights do not come from reads closer to it than to the plain sum:

- Dense guidebook or recorded lines (Bibbulmun, Cape to Cape, Larapinta, Heysen, AAWT): 150 m, 2 m.
  Chosen on GLO-30 profiles of Te Araroa and the CDT, scored against LiDAR and the USGS 10 m DEM on the stretches left out.
  Checked against Geoscience Australia's SRTM DEM and DEM-S averaged over 150 m with no threshold, so a low reading shows: in total 1% under the first and 5% over the second, where the plain sum is 36% and 45% over.
  The two disagree by about a third on ground under 8 m/km, so the flat farmland stretches of the Heysen are unproven and may read low.
  The Cape to Cape is the least certain: 2,121 m is within 5% of those two models, but another SRTM copy gives 2,682 m, and a race organiser's figures are higher on both legs compared (380 m against our 302 m, and 280 or 330 m against 248 m), so it could be up to about 20% low.
- Sparse lines, vertices 60-90 m apart (CDT, Hume and Hovell, Shikoku): 100 m, 0 m, fitted on alternate stretches of the CDT and 1% over the USGS DEM on the rest (Hume and Hovell 2% under the SRTM DEM and 3% over DEM-S, Shikoku 7% over the GSI 10 m DEM).
- Te Araroa: 30 m, 0 m, fitted the same way against LINZ LiDAR and 6% over it on the stretches left out.
  Wider windows fit the total better but take real climb off gentle ground: at 75 m it read 15% low at 8-15 m/km, and at 30 m it reads 4% low there.
  Under 8 m/km it reads about 20% low, and 15% low with no averaging at all: most of the flattening is in the heights, which are upstream's (`te-araroa-data`); only the count is set here.

The rest keep the plain sum:

- The 38 DOC walks (LINZ 8 m DEM, bare earth, already averaged over five samples): 2% over LiDAR on average on the 22 walks that have it (median error 7%, worst the Paparoa at 23%), and smoothing again raises the median error.
- The Three Passes (SRTM): 5% under GLO-30.
- The eleven Australian open-data trails (GLO-30 averaged over five samples): a 2 m threshold reads closer to LiDAR on New Zealand ground, but in Australia the two SRTM models disagree on whether it helps, and its change is 6% at most.

Where two settings cannot be told apart the one that reads higher is used, because too little climb is the worse error for a hiker.
References are averaged over 150 m of our line with no threshold.
Climb has no single true figure: with less averaging the same LiDAR gives more, because a mapped line a few metres off the real track cuts across side slopes.
Against references averaged over 50 m instead of 150 m, the CDT reads 7% low and Te Araroa 13% low.
No Australian trail has been checked against LiDAR.
A new trail needs the same check before it gets a setting: compare its plain sum with a bare-earth DEM its heights do not come from, in bands of steepness as well as in total, and never count the reference with a threshold.

**Open-data trails.**
Eleven Australian trails come from open data rather than a guidebook, and each `trail.json` `dataSource` names its dataset and licence: the Great Ocean Walk and Great South West Walk from Great Trails Victoria (CC BY 4.0, waypoints included);
the Overland, Three Capes and South Coast tracks from the Tasmanian LIST Transport Segments layer (CC BY 3.0 AU) with OSM waypoints;
the Great North Walk, Six Foot Track, The Coast Track, Grampians Peaks Trail, Kep Track and Thorsborne Trail from OSM route relations (ODbL).
Their `<ele>` is Copernicus GLO-30 sampled every 30 m and smoothed over five samples before it was written, because raw surface-model samples read forest canopy as climb (the Great South West Walk read +6,220 m raw, +3,400 m smoothed); they have no `climb` setting (see "Climb").
The GPX files were generated once and are the source of truth here;
the generator is not committed.
Their waypoints have since been reviewed by hand (2026-10: towns and trail ends added, duplicates and non-public camps removed or retyped `poi`, names fixed), so a regeneration would lose that review — diff the waypoints against the committed file before replacing one.
Where their climate locations sit off the trail's height (a river camp under a slope, a range crossing the terrain model smooths down, a coastal point on a sea cell), `climateLocations[].elevation` makes `fetch-climate.ts` correct the temperatures to that height.
The six guidebook trails' locations were checked the same way in 2026-10: points on sea cells, up to 14 km off the line or hundreds of metres below the ground they stand for were moved onto the trail, and unrepresented high ground (Baw Baw, Paddys River Dam, Brinkley Bluff) was added.

**New Zealand open-data trails.**
The New Zealand walks other than Te Araroa are built from DOC's open data with heights from LINZ's 8 m DEM by `scripts/build-doc-trail.ts` (`docs/architecture/build-scripts.md`), and unlike the Australian ones their generator and recipe are committed: each folder has a `doc-source.json` naming the DOC segments of every route, the DOC places to add or drop and the hand waypoints (trailheads, towns, passes, private huts), each hand coordinate taken from DOC or OSM data.
Regenerate with `npm run build:doc-trail -- <id>` after a recipe change or when DOC's data moves, and diff the waypoints against the committed GPX before replacing it, since descriptions may since have been reviewed in the GPX.
A folder's `doc-api.json` is the snapshot of DOC's API the huts' and campsites' descriptions are built from (bookable or not, category, count, DOC page; the API's bunk or site count is preferred to the open data's, which is kept only where the API has none), refreshed only by `build:doc-trail -- <id> --doc-api`, which needs the API key.
Their `dataSource` credits DOC (Crown Copyright: Department of Conservation Te Papa Atawhai, CC BY 4.0) for the open data and the API, and LINZ (CC BY 4.0), and OpenStreetMap where a recipe uses OSM points.
The API's developer portal publishes no licence of its own, so the API's material falls under DOC's website copyright terms (https://www.doc.govt.nz/footer-links/copyright/), CC BY 4.0 like the open data.
The plan behind the list of walks is `plans/nz-walks.md`.
A main route stays off track DOC lists as closed:
Te Paki's runs only the open western half, Cape Reinga car park to Te Paki Stream, and the closed eastern half from Kapowairua (DOC's `TEPAKICT-TK04` and `TEPAKICT-TK05`, `CLSD` in the open data) is left out of the recipe rather than kept as a route, since a route has no way to say it is closed;
put those segments back from git history when DOC reopens them.
Hump Ridge is the exception: its line still crosses the Percy Burn and Edwin Burn viaducts, closed since February 2026, because the bypass tracks walkers use are in neither DOC's nor OSM's data and the 1 m LiDAR DEM does not cover the area, so the closure is in its description and on the two viaduct waypoints until a bypass line can be sourced.
`data/closure-baseline.json` is not trail data: it is what DOC listed as open or closed on these routes when a person last accepted it, which the nightly *Closure check* compares with (`docs/deploys.md`).
Date a closure in any trail's text ("As of December 2026 …"), since that check ages only sentences that carry a date.

**Heysen Trail: the Georgetown re-route (#301).**
Since January 2026 the Friends of the Heysen Trail route bypasses sections 34–36 while the Georgetown wind farm is built (expected to take 2–3 years), with section 35 and Curnows Hut closed.
The Friends' GPX files are now a members-only download with no licence we could find, so the bundled `Map 5A` track keeps its old points up to the divergence about 750 m north of Baderloo and from Georgetown on, and between them carries our own line, traced from the Friends' public [re-route map](https://heysentrail.asn.au/wp-content/uploads/2026/01/Georgetown-Re-route.pdf) (January 2026).
The trace is that PDF's blue line, georeferenced on its 1 km MGA zone 54 grid (the Lang Road/Cloverhill-Abbeville Road corner the Friends give as GR 067 050 sits on it), shifted 20 m to fit where it overlaps the old line (median 15 m off there after the shift), smoothed, and written every 40 m at most;
a 185 m straight join crosses the stretch the map's label hides.
Its `<ele>` is Copernicus GLO-30 smoothed over five samples, as for the open-data trails.
The re-route is 20.3 km where the old line was 37.4 km (the Friends say about 18 km shorter);
it follows public roads (a fire track west of Baderloo, Abbeville Road, Cloverhill-Abbeville Road and Lang Road into Georgetown).
Curnows Hut is now off-trail, keeping its id and its dated description, and the stored POIs were re-placed with `fetch:pois -- heysen --reposition` (Curnows Hut and its campsite dropped as beyond 2 km).
The six `access.json` walk-ins north of the re-route kept their junctions, so only their `junctionKm`/`nearestKm` moved, by the build's −16.9 km (Overpass was unreachable from the session that made the change, so `fetch:access` and a fresh `fetch:pois` for the new corridor are still to run).
When the wind farm is finished, put the old points back from git history rather than re-tracing.

## Generated Data (`public/data/generated/`)

Built at build time:
- `index.json` - Trail index (the landing page's list): `id`, `name`, `shortName`, `lengthKm`, `region`, `country`, `states`, `featured` when true, and `start` (the route's first point, 5 decimals) for the landing page's map overview.
  The mobile index copies only the fields it names, so `start` stays web-only
- `{trail-id}.json` - Processed trail data with simplified tracks, plus `offTrackSections` where the trail has an `off-track.json`

`data/track-files/` (gitignored, written by `npm run build:mobile-trails`):
- `{trail-id}.track.json` - The phone's full-resolution track file (`@lib/track-file`), from the same `{trail-id}.json`: every main-route, alternate and side-trip point and the indices into them.
  Not bundled in the app and not committed: `publish:trail-data` uploads it, the phone fetches it on demand, and `mobile/assets/trails/index.json` records its `trackMd5` and `trackBytes` (`docs/trail-data-updates.md`, "The full-resolution track file")
