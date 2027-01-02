/**
 * The shape of a processed trail — the single definition shared by the build
 * pipeline (`scripts/build-trails.ts`), the runtime GPX importer
 * (`gpx-import.ts`), the web viewers and the mobile app.
 *
 * These types used to live as locals in `scripts/build-trails.ts` and were
 * hand-duplicated as `TrailJson` on mobile and as two `interface Trail`s in the
 * web viewers. The generated `public/data/generated/{id}.json` is exactly a
 * serialized {@link ProcessedTrail}.
 *
 * Platform-neutral: no Node, DOM or React Native imports.
 */

import type { OffTrackSection } from './off-track';
import type { RecordedWater, WaterPointRecord } from './recorded-water';
import type { TrackClassificationConfig, WaypointAccess } from './types';

/** Where a trail's climate data was sampled. */
export interface ClimateLocationConfig {
  name: string;
  waypointName?: string;
  lat: number;
  lon: number;
}

/** Display labels for the two hiking directions (e.g. Northbound/Southbound). */
export interface DirectionConfig {
  default: string;
  reversed: string;
}

/**
 * An out-and-back section folded into the main-route track that should be
 * lifted out into a side trip. `fromKm`/`toKm` are in the *built* km space,
 * i.e. after `reverseTrack` has been applied, and `toKm` defaults to the end of
 * the track (the common case: a summit spur off a terminus).
 */
export interface SpurExtractionConfig {
  name: string;
  fromKm: number;
  toKm?: number;
}

/**
 * A retrace that is the route as drawn, not a spur to lift out: the build logs
 * `note` in place of the self-retrace warning. `turnaroundKm` and `lengthKm`
 * are the figures the warning reports (km after `reverseTrack` and
 * `extractSpurs`), matched to within 1 km and 15% (at least 0.5 km), one entry
 * per retrace.
 */
export interface KnownRetraceConfig {
  turnaroundKm: number;
  lengthKm: number;
  note: string;
}

/**
 * Where a trail's GPX track came from. `text` is the sentence shown to
 * readers; `url` links back to the guide when the track is someone else's.
 */
export interface TrailDataSource {
  text: string;
  url?: string;
  linkText?: string;
}

/**
 * What one trail does differently with its OSM POIs. Tags are written as OSM
 * `key=value` strings (`amenity=fuel`).
 */
export interface TrailPoiConfig {
  /**
   * Tags whose POIs this trail does not ship: services that are no use to a
   * walker on this particular trail (a Shikoku pilgrim has no need of a fuel
   * station or a post office). A POI that is also a convenience store or
   * supermarket is kept — a service station's konbini is still a konbini.
   */
  exclude?: string[];
  /**
   * POIs that city thinning (`@lib/poi-urban`) never drops: those carrying
   * `tag` within `withinKm` of the trail. For the service that *is* the
   * resupply here — the henro walks past a konbini every few hundred metres
   * through Tokushima, and one every 2 km hides the ones on the route.
   */
  keepInCities?: { tag: string; withinKm: number }[];
}

/**
 * How the build counts a trail's climb (`distanceSmoothedClimb`), for a trail
 * whose recorded heights carry noise that a plain sum would count as climb.
 * Which trails need it, and how the figures were chosen, is in
 * docs/architecture/trail-data.md ("Climb").
 */
export interface ClimbCountConfig {
  /** Metres of track each height is averaged over before counting (0: none). */
  smoothingMetres: number;
  /**
   * Swings between a low point and the next high point smaller than this many
   * metres are not counted; a larger one is counted whole (0: count all).
   */
  thresholdMetres: number;
}

export interface TrailConfig {
  id: string;
  name: string;
  shortName: string;
  region: string;
  /**
   * ISO 3166-1 alpha-2 country code, for grouping on the trail list
   * (`@lib/trail-regions`). Required on curated trails; an import omits it.
   */
  country?: string;
  /**
   * State/region codes from `@lib/trail-regions` the trail passes through, in
   * route order. The list groups a trail under the first. Empty or absent for
   * a country with no listed states.
   */
  states?: string[];
  /** Pin the trail to the Featured row of the trail list. */
  featured?: boolean;
  lengthKm: number;
  gpxFile: string;
  /** CalTopo GeoJSON file for alternates/side trips (build script only). */
  geojsonFile?: string;
  trackClassification?: TrackClassificationConfig;
  /** Reverse the source track so km 0 is the trail's canonical start. */
  reverseTrack?: boolean;
  /** Out-and-back sections to lift out of the main route. */
  extractSpurs?: SpurExtractionConfig[];
  /** Retraces that are part of the route, each with why (silences the build's warning). */
  knownRetraces?: KnownRetraceConfig[];
  /**
   * Names of the waypoints the route genuinely passes more than once, not as an
   * out-and-back `extractSpurs` could lift out (Three Passes walks back down
   * through Namche to Lukla days after walking up). Every pass of a listed
   * waypoint is kept, the later ones as `<id>_2`, `<id>_3` (as imports do), and
   * the build logs each one. A repeat of any waypoint *not* listed still fails
   * the build, so an accidental double match is fixed rather than shipped, and a
   * listed name the route no longer repeats is warned about.
   */
  revisitedWaypoints?: string[];
  /** Merge near-duplicate waypoints (same name + type within radius, default 150m). */
  dedupeWaypoints?: boolean | { radiusMeters?: number };
  /** Max distance (meters) from track to match waypoints (default 500). */
  waypointMaxDistance?: number;
  /** How climb is counted; absent: every step of the recorded heights is summed. */
  climb?: ClimbCountConfig;
  waypointsFile?: string;
  climateFile?: string;
  climateLocations?: ClimateLocationConfig[];
  description?: string;
  direction?: DirectionConfig;
  /**
   * Provenance of the GPX track: who made it and, when it is someone else's
   * work, where to find the guide it came from. Rendered as an attribution
   * note on the trail page.
   */
  dataSource?: TrailDataSource;
  /**
   * Per-trail rules for the OSM POIs in `pois.json`, applied at build time on
   * top of the rules every trail gets (`@lib/poi-noise`, `@lib/poi-urban`).
   */
  pois?: TrailPoiConfig;
  /**
   * Marks a trail produced by the runtime GPX importer rather than the build:
   * `'imported'` for a user's own import, `'community'` for a shared community
   * route (`plans/community-routes.md`).
   */
  source?: 'imported' | 'community';
  /**
   * Where the track's elevations came from: the source file (`'gpx'`), a
   * terrain-API backfill (`'backfilled'`), or nowhere at all (`'none'` — the
   * profile is flat and day estimates are distance-only).
   *
   * Optional, and only written by the runtime importer: bundled trails omit it,
   * which is what keeps `public/data/generated/*.json` byte-identical.
   */
  elevationSource?: 'gpx' | 'backfilled' | 'none';
}

/**
 * A raw source waypoint, before it is matched against the track.
 *
 * {@link WaypointAccess} adds the optional off-trail fields (`offTrailKm`,
 * `accessMode`, `acceptsBoxes`, `accessName`) carried in from GPX
 * `<extensions>`; they describe a place you leave the route to reach.
 */
export interface TrailWaypoint extends WaypointAccess {
  /** Stable id assigned from the committed registry, or minted for imports. */
  id?: string;
  name: string;
  lat: number;
  lon: number;
  type: string;
  description?: string;
  /** Water recorded at a hut or campsite (`recorded-water.ts`); absent when none is recorded. */
  recordedWater?: RecordedWater;
  /** The reviewed reading of a water waypoint's own text (`recorded-water.ts`); absent on an import's. */
  waterRecord?: WaterPointRecord;
  /** Ids of near-duplicate waypoints merged into this one (see dedupeWaypoints). */
  mergedIds?: string[];
}

/** A waypoint matched to the main route and enriched with cumulative stats. */
export interface EnrichedWaypoint extends TrailWaypoint {
  elevation: number;
  /** Segment distance from previous waypoint (km). */
  distance: number;
  /** Cumulative distance along route (km). */
  totalDistance: number;
  /** Segment ascent from previous waypoint (m). */
  ascent: number;
  /** Segment descent from previous waypoint (m). */
  descent: number;
  totalAscent: number;
  totalDescent: number;
  /** Index in the track points array. */
  trackIndex: number;
}

/** One proximity episode of the route passing a waypoint. */
export interface WaypointVisit {
  waypoint: TrailWaypoint;
  trackIndex: number;
  distanceFromTrack: number;
}

/**
 * A waypoint matched to an alternate/side-trip rather than the main route.
 * Carries the same optional off-trail fields as a main-route waypoint: a CDT
 * alternate passes turn-offs for towns too.
 */
export interface VariantWaypoint extends WaypointAccess {
  /** Stable id, shared with the same waypoint on the main route. */
  id?: string;
  name: string;
  type: string;
  lat: number;
  lon: number;
  elevation: number;
  /** Segment distance from previous waypoint (variant-relative). */
  distance: number;
  /** Absolute trail km: junction startDistance + distance along the variant. */
  totalDistance: number;
  ascent: number;
  descent: number;
  totalAscent: number;
  totalDescent: number;
  variantTrackIndex: number;
  description?: string;
  /** Water recorded at a hut or campsite (`recorded-water.ts`); absent when none is recorded. */
  recordedWater?: RecordedWater;
  /** The reviewed reading of a water waypoint's own text (`recorded-water.ts`); absent on an import's. */
  waterRecord?: WaterPointRecord;
  mergedIds?: string[];
}

/**
 * An alternate route, side trip or alternative terminus hanging off the main
 * route. After `findVariantJunctions` the variant reads forwards: `points[0]`
 * is the branch point (`startDistance`) and the last point the rejoin,
 * whichever way the source track was drawn.
 *
 * A `terminus` is an alternative start or finish - the CDT's Chief Mountain
 * border crossing, or the Columbus and Antelope Wells southern ends. It has
 * exactly one junction (`startDistance`, at `points[0]`) and its last point is
 * the free end, 10-31 km off the route, where an `endpoint` waypoint sits. It
 * never gets an `endDistance`: there is nothing to rejoin, and a search for one
 * is what used to leave these routes drawn with no endpoint at all.
 */
export interface RouteVariant {
  name: string;
  type: 'alternate' | 'side-trip' | 'terminus';
  points: { lat: number; lon: number; ele: number }[];
  distance: number;
  elevation: { ascent: number; descent: number };
  /** km along the main route where the variant branches. */
  startDistance?: number;
  startTrackIndex?: number;
  /** km where an alternate rejoins the main route. */
  endDistance?: number;
  endTrackIndex?: number;
  /**
   * How far the branch end really sits from what it attached to, in metres.
   * Only recorded past the standard 500 m tolerance - i.e. only for a trail
   * that raised `trackClassification.maxJunctionDistanceMeters` to take in a
   * loose end - so the junction km can be read together with the gap it papers
   * over rather than pretending the alternate touches the route.
   */
  startOffsetMeters?: number;
  /** The same residual for the rejoin end. */
  endOffsetMeters?: number;
  /**
   * The alternate this variant hangs off, when a junction is on that alternate
   * rather than on the main route: the one its branch point is on, or failing
   * that the one its rejoin is on. `index` is into the trail's `alternates`
   * array. `startDistance`/`endDistance` stay ordinary absolute trail km (the
   * parent's junction km plus the walk along the parent), so every consumer
   * reads a parent-attached variant like any other.
   */
  parent?: { name: string; index: number };
  waypoints?: VariantWaypoint[];
}

/** A source waypoint that never came within the match threshold of the route. */
export interface OffTrailWaypoint extends TrailWaypoint {
  /** Distance to the nearest track point, in meters. */
  distanceFromTrail: number;
}

/** One point of the built main route, carrying its cumulative km. */
export interface TrackPoint {
  lat: number;
  lon: number;
  ele: number;
  /** Cumulative distance from the start of the route, in km. */
  dist: number;
  /**
   * Cumulative ascent from the start of the route to this point, in metres,
   * measured on the *full-resolution* track (the step into a route break is not
   * climbed, as for `TrackData.totalAscent`).
   *
   * Every reader takes the climb over a span as the difference of its two
   * ends. Carried wherever summing the point-to-point steps would give another
   * figure than the trail's totals: the phone's thinned copies
   * (`scripts/build-mobile-trails.ts`), imports, and built trails with a
   * `climb` setting in `trail.json`. Absent on the generated web JSON of every
   * other trail, whose full-resolution steps add up to the totals.
   */
  cumAscent?: number;
  /** Cumulative descent to this point, in metres. Present iff `cumAscent` is. */
  cumDescent?: number;
}

/** The built main route: full resolution plus a simplified display copy. */
export interface TrackData {
  points: TrackPoint[];
  displayPoints: TrackPoint[];
  totalDistance: number;
  totalAscent: number;
  totalDescent: number;
  /**
   * Places the walking route stops and resumes somewhere else. Absent for the
   * trails whose route is continuous — only a trail declaring
   * `trackClassification.stretches` can have any.
   */
  breaks?: RouteBreak[];
}

/**
 * A place where the walking route ends and starts again somewhere else: a
 * ferry, a river with no crossing, a lake. The route does not cross it, so it
 * contributes no distance and no climb, and `points` either side of it are two
 * separate lines rather than one.
 */
export interface RouteBreak {
  /** Index into `TrackData.points` of the first point after the break. */
  index: number;
  /** Index into `TrackData.displayPoints` of that same point. */
  displayIndex: number;
  /** Route km, which is the same on both sides — the route does not advance. */
  km: number;
  /** Straight-line distance across the break, in km. Not part of `totalDistance`. */
  straightLineKm: number;
  /** Name of the stretch that ends here, and of the one that resumes. */
  fromTrack: string;
  toTrack: string;
}

/** A fully processed trail — the serialized form of a generated trail JSON. */
/** The six OpenStreetMap POI families the enrichment catalog produces. */
export type TrailPOICategory = 'water' | 'camping' | 'resupply' | 'restaurant' | 'transport' | 'emergency';

/**
 * An OpenStreetMap point of interest near the trail, found by `scripts/fetch-pois.ts`
 * (bundled trails), by the in-browser enrichment (imported trails) or by the
 * comments API's scheduled enrichment (community routes). Kept separate
 * from waypoints: POIs are uncurated, carry no registry id, and can be hidden or
 * rejected without touching the waypoint data. Data is © OpenStreetMap contributors (ODbL).
 */
export interface TrailPOI {
  /** OSM element id. Only unique together with `type`. */
  id: number;
  /** OSM element type: 'node' | 'way' | 'relation'. */
  type: string;
  category: TrailPOICategory;
  lat: number;
  lon: number;
  name: string | null;
  tags: Record<string, string>;
  /** km along the trail, on the same scale as `track.points[].dist` and `waypoints[].totalDistance`. */
  distanceAlongTrail: number;
  /** Cross-track distance from the trail, km. */
  distanceFromTrail: number;
  /**
   * Set when this POI describes a place a curated waypoint already covers; holds
   * that waypoint's stable id. Derived at build/import time by
   * `@lib/poi-dedup`, never stored in `data/trails/<dir>/pois.json`.
   *
   * Flagged rather than removed so the OSM detail (`website`, `opening_hours`,
   * `operator`) stays available to show on the waypoint it duplicates. The UI
   * hides these: the curated waypoint is the one marker for that place.
   */
  duplicateOf?: string;
  /** Metres between this POI and the waypoint it duplicates. Review aid. */
  duplicateDistanceM?: number;
  /**
   * Set when OSM maps this place twice and this POI is the weaker record: the
   * `<type>/<id>` key (`@lib/trail-pois` `poiKey`) of the POI kept for it.
   * Derived at build/import time by `@lib/poi-dedup` `markSelfDuplicatePois`,
   * never stored in `pois.json`.
   *
   * A separate field from `duplicateOf` because it names a POI, not a waypoint:
   * `duplicateOf` is "a curated waypoint is this place" everywhere it is read
   * (the waypoint's "From OpenStreetMap" section, the planner's services, the
   * hand-edited overrides), and a POI key there would be a waypoint id nothing
   * has. The UI hides these like `duplicateOf` ones and shows their tags on the
   * POI they point at (or, when that POI is itself `duplicateOf` a waypoint,
   * on the waypoint).
   */
  duplicateOfPoi?: string;
  /** Metres between this POI and the one in `duplicateOfPoi`. Review aid. */
  duplicateOfPoiDistanceM?: number;
}

export interface ProcessedTrail {
  config: TrailConfig;
  track: TrackData;
  waypoints: EnrichedWaypoint[];
  offTrailWaypoints: OffTrailWaypoint[];
  alternates: RouteVariant[];
  /**
   * Side trips *and* alternative termini, distinguished by `type`.
   *
   * One array rather than two because every consumer of a variant - the map
   * lines, the camera bounds, the datasheet, direction reversal, the mobile
   * slimmer, the handoff parser - wants "the routes that leave the trail and do
   * not come back", and a terminus is exactly that plus a name for its far end.
   * A separate `termini` array would have meant teaching all of them a third
   * list, and every older asset would have been missing it. Anything that needs
   * to tell them apart reads `type === 'terminus'`.
   */
  sideTrips: RouteVariant[];
  climate: Record<string, unknown> | null;
  climateLocations: ClimateLocationConfig[] | null;
  direction: DirectionConfig | null;
  /** OSM points of interest near the trail, sorted by `distanceAlongTrail`. Absent when never fetched. */
  pois?: TrailPOI[];
  /**
   * Stretches of the main route that are not a formed or marked track (a
   * glacier, a gorge walked by rock-hopping, a beach), in main-route km as
   * built, sorted by `startKm`. Resolved by `buildTrail` from the trail's
   * `off-track.json` (`@lib/off-track`); absent when the trail has none.
   */
  offTrackSections?: OffTrackSection[];
  /**
   * Web build only: when this data was published, on the clock the web page
   * and the phone share for "which data is newer" — stamped on a plan as
   * `PlanDocument.dataUpdatedAt`. The app index's `updatedAt` while the app's
   * committed file is exactly this data, else the build time
   * (`scripts/lib/web-data-time.ts`). Absent for imports. The mobile build
   * drops it (it would move the md5).
   */
  dataUpdatedAt?: string;
}
