// GPX Types
export interface GpxPoint {
  lat: number;
  lon: number;
  ele: number;
  time: string | null;
  /** The file gave this point no usable `<ele>`: its `ele` of 0 is a placeholder, not sea level. */
  eleMissing?: true;
}

/**
 * How you leave the route to reach an off-trail place: on foot, by hitching, by
 * a booked shuttle, by boat, or `on-trail` for a place the route runs through.
 */
export const ACCESS_MODES = ['foot', 'hitch', 'shuttle', 'boat', 'on-trail'] as const;

export type AccessMode = (typeof ACCESS_MODES)[number];

/** Narrows untrusted text (GPX extensions, handoff JSON) to an {@link AccessMode}. */
export function isAccessMode(value: unknown): value is AccessMode {
  return typeof value === 'string' && (ACCESS_MODES as readonly string[]).includes(value);
}

/**
 * What a resupply place sells, as far as the trail data says:
 *
 * - `full` — a supermarket or a grocery you can buy a whole carry at;
 * - `limited` — a general store, a convenience store or a camp store: enough
 *   to top up, not to plan a long carry around;
 * - `meals` — food to eat there (a cafe, a pub, a lodge's dining room) and
 *   perhaps a parcel to collect, but nothing to carry out;
 * - `none` — no shop at all (a box drop, a trailhead, a locality).
 *
 * Absent means the data does not say — never "none".
 */
export const STORE_KINDS = ['full', 'limited', 'meals', 'none'] as const;

export type StoreKind = (typeof STORE_KINDS)[number];

/** Narrows untrusted text (GPX extensions, handoff JSON, access.json) to a {@link StoreKind}. */
export function isStoreKind(value: unknown): value is StoreKind {
  return typeof value === 'string' && (STORE_KINDS as readonly string[]).includes(value);
}

/**
 * Where an off-trail place sits relative to the route, carried in GPX
 * `<extensions>` under the `tn:` namespace and preserved all the way to the
 * planner. Every field is optional: a waypoint without them is an ordinary
 * on-route waypoint, which is what every trail looked like before the
 * generators started emitting the extensions.
 *
 * One shared interface rather than four copies of the same four fields, so the
 * names cannot drift between the parsed, built, handed-off and planned shapes.
 */
export interface WaypointAccess {
  /** One-way distance from the route to the place, in km. */
  offTrailKm?: number;
  /** How that distance is covered. */
  accessMode?: AccessMode;
  /** Whether the place holds a mailed resupply box. */
  acceptsBoxes?: boolean;
  /** What the place sells ({@link StoreKind}); absent when the data does not say. */
  store?: StoreKind;
  /** Name of the turn-off itself (e.g. "Monarch Pass (US 50)"). */
  accessName?: string;
  /**
   * Climb walking in, from the route to the place, in metres (the way back
   * climbs `offTrailDescentM`). Only meaningful with a walked `offTrailKm`.
   */
  offTrailAscentM?: number;
  /** Descent walking in, from the route to the place, in metres. */
  offTrailDescentM?: number;
  /**
   * The way walked in, as `[lat, lon]` pairs from the junction on the route to
   * the place — the path `fetch-access` found over OSM. Only for drawing: every
   * figure above is measured already. Absent when the walk was not routed.
   */
  offTrailPath?: Array<[number, number]>;
}

export interface GpxWaypoint extends WaypointAccess {
  /**
   * Stable waypoint id assigned by the build pipeline from the committed
   * registry (`data/waypoint-ids.json`). Absent for freshly-parsed GPX that
   * has not been through id assignment.
   */
  id?: string;
  lat: number;
  lon: number;
  ele: number;
  name: string;
  desc: string;
  /**
   * Explicit GPX `<type>` when the source file provides one (e.g. files
   * exported by the mobile app). Consumers prefer it over name-based
   * classification so an export→import round trip preserves the type.
   */
  type?: string;
  /** The `<sym>` text when the file gives one. Only an import reads it. */
  sym?: string;
}

export interface GpxSegment {
  points: GpxPoint[];
}

export interface GpxTrack {
  name: string;
  segments: GpxSegment[];
}

export interface GpxRoute {
  name: string;
  points: GpxPoint[];
}

export interface GpxData {
  tracks: GpxTrack[];
  routes: GpxRoute[];
  waypoints: GpxWaypoint[];
  /**
   * `<metadata><name>` when the file provides one. Optional so hand-built
   * `GpxData` values (tests) stay valid.
   */
  metadataName?: string | null;
}

// Track Classification Types
export interface TrackClassificationConfig {
  mainRoutePatterns?: string[]; // Regex patterns for main route tracks
  alternatePatterns?: string[]; // Regex patterns for alternate routes
  sideTripPatterns?: string[]; // Regex patterns for side trips/spurs
  /**
   * Regex patterns for *alternative trail ends* - a route that branches off the
   * main line at one end and whose other end is deliberately free, somewhere
   * off the route entirely (the CDT's Chief Mountain border crossing, the
   * Columbus and Antelope Wells southern termini).
   *
   * They are not alternates: an alternate rejoins, and asking
   * `findVariantJunctions` for a rejoin that does not exist leaves one junction
   * undefined and the UI showing a route with no endpoint. They are not side
   * trips either: you do not walk back.
   *
   * Matched *after* `alternatePatterns` and `sideTripPatterns`, so an
   * explicitly-named alternate whose name happens to contain "terminus" keeps
   * the class its file gave it. Defaults to
   * {@link TRACK_CLASSIFICATION_DEFAULTS.terminusPatterns}.
   */
  terminusPatterns?: string[]; // Regex patterns for alternative trail ends
  ignorePatterns?: string[]; // Regex patterns to ignore completely
  fallbackToLongest?: boolean; // Use longest track if no patterns match (default: true)
  /** The main tracks are consecutive walkable stretches - see {@link RouteStretchConfig}. */
  stretches?: RouteStretchConfig;
  /**
   * How far (metres) a variant's end may sit from the route it branches off and
   * still count as a junction. Defaults to 500 - what every trail built before
   * this option existed used.
   *
   * Raise it for a source whose alternates are drawn as loose ends: CalTopo
   * files often stop short of the route rather than touching it. Without a
   * junction a variant has no place on the trail's km scale at all - its
   * waypoints fall back to variant-relative km, it is dropped from the waypoint
   * table, and direction reversal has to leave it alone.
   */
  maxJunctionDistanceMeters?: number;
}

/**
 * Declares that a trail's main `<trk>`s are consecutive stretches of one route,
 * already in walking order, separated by places the walking route genuinely
 * stops and resumes somewhere else: a ferry, a river with no crossing, a lake.
 *
 * Without it several main tracks are chained by
 * `combineTracksGeographically`, which orders them by proximity and bridges
 * whatever is left over. That is right for a file split by map sheet or by day,
 * where the pieces do join up. It is wrong for a route with real breaks in it:
 * the bridge becomes a straight line the map draws and the distance counts, so
 * Te Araroa measured 3,159.5 km - its 3,056.8 km of trail plus 102.7 km of
 * Cook Strait, two ferries and three unbridged rivers.
 *
 * Opt-in per trail, because turning it on for a file whose tracks are *not*
 * in order would silently reorder the route.
 */
export interface RouteStretchConfig {
  /**
   * A join at least this far apart (metres) is a break in the route rather than
   * something to bridge. Defaults to {@link GAP_WARNING_THRESHOLD_METERS}.
   */
  minGapMeters?: number;
}

export interface ClassifiedTrack {
  name: string;
  type: 'main' | 'alternate' | 'sideTrip' | 'terminus' | 'ignored' | 'unclassified';
  points: GpxPoint[];
  distance: number;
}

export interface TrackClassificationResult {
  mainTracks: ClassifiedTrack[];
  alternateTracks: ClassifiedTrack[];
  sideTripTracks: ClassifiedTrack[];
  /** Alternative trail ends - see {@link TrackClassificationConfig.terminusPatterns}. */
  terminusTracks: ClassifiedTrack[];
  ignoredTracks: ClassifiedTrack[];
  unclassifiedTracks: ClassifiedTrack[];
}

export interface CombineTracksWarning {
  type: 'gap';
  fromTrack: string;
  toTrack: string;
  gapMeters: number;
}

export interface CombineTracksResult {
  combinedPoints: GpxPoint[];
  orderedNames: string[];
  warnings: CombineTracksWarning[];
  /**
   * Joins left unbridged because they are breaks in the route. Always empty
   * unless the trail declares {@link RouteStretchConfig}.
   */
  breaks: TrackBreak[];
}

/** A join between two main tracks that the route does not cross. */
export interface TrackBreak {
  /** Index into `combinedPoints` of the first point after the break. */
  index: number;
  fromTrack: string;
  toTrack: string;
  gapMeters: number;
}

// Tile Pipeline Types

export interface TileManifestFile {
  /** Logical filename — also the on-device filename (e.g. "base.mbtiles"). */
  name: string;
  size: number;
  sha256: string;
  /**
   * MD5 hex digest of the file. Verified on-device after download via the
   * expo-file-system `File.md5` property (sha256 is kept for tooling, but
   * hashing a 100MB file in JS is too slow to check on-device).
   */
  md5?: string;
  /**
   * Content-addressed remote object key under the trail prefix, e.g.
   * "base.58ce65fc4290.mbtiles" (first 12 hex chars of the sha256). Uploads
   * write new objects at new keys and swap the manifest last, so a client
   * holding the old manifest keeps downloading the old (still present)
   * objects — the manifest write is the atomic commit point. Absent in
   * manifests produced before content addressing; fall back to `name`.
   */
  key?: string;
}

/**
 * What a tile pack holds. `vector` (the default, and every manifest written
 * before kinds existed, which has no `kind`) is a trail's basemap +
 * contours pair, `base.mbtiles` and `contours.mbtiles`; `raster` is an NZ
 * Topo50 section pack, one `topo50.mbtiles` of 256 px PNG tiles
 * (`plans/mobile-nz-topo50.md`).
 */
export type TilePackKind = 'vector' | 'raster';

export interface TileManifest {
  /** The pack id, which is also its prefix on the tile host: a trail id, or e.g. `te_araroa.topo50-north`. */
  trailId: string;
  version: string;
  /**
   * What the pack holds ({@link TilePackKind}). Absent (every manifest before
   * #414) means `vector`. `raster` is an NZ Topo50 pack
   * (`scripts/build-topo50.ts`): one `topo50.mbtiles` of 256 px palette PNGs.
   */
  kind?: TilePackKind;
  files: TileManifestFile[];
  totalSize: number;
  bounds: [number, number, number, number]; // [west, south, east, north]
  zoomRange: [number, number]; // [minZoom, maxZoom]
}

export interface TrailTileConfig {
  /** Metric CRS the corridor is buffered in (MGA 28349-28356 in Australia, NZTM 2193, UTM 326xx/327xx). */
  epsg: number;
}
