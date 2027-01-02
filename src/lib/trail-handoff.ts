/**
 * The web → mobile trail handoff format.
 *
 * A trail imported in the browser lives only in that browser's IndexedDB. This
 * module is how it gets out: `wrapTrailForHandoff` produces the envelope the
 * web page downloads as `<slug>.tracknotes.json`, and `parseHandoffJson` is the
 * mobile (or web) side reading one back.
 *
 * The payload is a {@link ProcessedTrail} verbatim — the same object the build
 * pipeline writes to `public/data/generated/{id}.json` and the same object the
 * mobile guide renders — so no conversion happens at either end. Only the
 * envelope (`format` + `version`) is new, and it exists so that a file which is
 * *not* one of ours, or is one of ours from a future release, fails with a
 * sentence the user can act on rather than a `TypeError` three layers deep.
 *
 * The envelope can also carry the hiker's {@link PlanDocument} for the trail
 * (`plan`), so a trail planned in the browser arrives on the phone planned.
 * Only the document travels — pace, hours per day and the planning thresholds
 * are per-device inputs and are never written here. A file with a plan is
 * envelope version 2; a file without one is still written as version 1, so a
 * trail-only export opens on every app that ever read one. An app that reads
 * only version 1 refuses a version-2 file with "exported by a newer version of
 * Tracknotes" rather than importing the trail and silently dropping the plan.
 *
 * Everything here is validation, not repair. A handoff file is untrusted input
 * that arrives from a share sheet or a file manager, so every field a consumer
 * later assumes is numeric is checked to actually be numeric here — silently
 * defaulting `dist` to 0, say, would produce a trail whose every km reading is
 * wrong instead of a file that refuses to import.
 *
 * Platform-neutral: no Node, DOM or React Native imports.
 */

import { hashString, type ImportReport } from './gpx-import';
import { assertPlanDocumentWithinLimits, isPlanDocument } from './plan-editor';
import { importedPlanStopsWarning } from './plan-stop-issues';
import { findNearestByDistance } from './track-geometry';
import type { PlanDocument, PlanStop } from './plan-types';
import { readRecordedWater, readWaterPointRecord } from './recorded-water';
import { isAccessMode, isStoreKind, type WaypointAccess } from './types';
import type {
  ClimateLocationConfig,
  DirectionConfig,
  EnrichedWaypoint,
  OffTrailWaypoint,
  ProcessedTrail,
  RouteBreak,
  RouteVariant,
  TrackPoint,
  TrailConfig,
  TrailPOI,
  TrailPOICategory,
  VariantWaypoint,
} from './trail-types';

/** Envelope discriminator. Present so a stray `.json` fails loudly. */
export const HANDOFF_FORMAT = 'tracknotes-trail';

/**
 * The highest envelope version this build reads.
 *
 * - **1** — `{ format, version, trail }`. Still what a trail-only export
 *   writes ({@link HANDOFF_TRAIL_VERSION}), so an older app opens it.
 * - **2** — version 1 plus an optional `plan` ({@link HANDOFF_PLAN_VERSION}).
 *   Written only when a plan is included. The bump is deliberate: a version-1
 *   reader ignores unknown keys, so without it an older app would import the
 *   trail and drop the plan without a word. With it, that app says "update the
 *   app" instead, and the hiker can re-export without the plan.
 */
export const HANDOFF_VERSION = 2;

/** Envelope version of a file that carries only a trail. */
export const HANDOFF_TRAIL_VERSION = 1;

/** Envelope version of a file that carries a trail and its plan. */
export const HANDOFF_PLAN_VERSION = 2;

/** Shown (as an import warning) when a file's plan is unusable; the trail still imports. */
export const HANDOFF_PLAN_UNREADABLE = 'The plan in this file could not be read, so only the trail will be imported.';

/** Double extension used for downloaded handoff files. */
export const HANDOFF_EXTENSION = '.tracknotes.json';

/**
 * Track-point ceiling for a handoff file.
 *
 * The GPX branch of the importer is bounded by `GPX_MAX_POINT_COUNT`; without
 * this the JSON branch would be the way around it, and it is the branch that
 * takes files straight off a share sheet. The web exporter simplifies to 20k
 * and the mobile importer to 5k, so anything past this was not written by us.
 */
export const HANDOFF_MAX_POINTS = 100000;

/** The name `@lib/gpx-import` falls back to when a file names nothing. */
const GENERIC_NAME = 'Imported trail';

export interface TrailHandoff {
  format: typeof HANDOFF_FORMAT;
  version: number;
  trail: ProcessedTrail;
  /** The hiker's plan for this trail. Version 2 only; absent when none was included. */
  plan?: PlanDocument;
}

export interface HandoffOptions {
  /**
   * The plan to carry with the trail, or null/undefined for none. Its
   * `trailId` need not match the trail's: the reading side re-keys it to the
   * id it gives the imported trail.
   */
  plan?: PlanDocument | null;
}

/** Wrap a built trail (and, optionally, its plan) in the handoff envelope. */
export function wrapTrailForHandoff(trail: ProcessedTrail, options: HandoffOptions = {}): TrailHandoff {
  if (!options.plan) return { format: HANDOFF_FORMAT, version: HANDOFF_TRAIL_VERSION, trail };
  return { format: HANDOFF_FORMAT, version: HANDOFF_PLAN_VERSION, trail, plan: planDocumentOnly(options.plan) };
}

/** The exact bytes a handoff download should contain. */
export function serializeTrailHandoff(trail: ProcessedTrail, options: HandoffOptions = {}): string {
  return JSON.stringify(wrapTrailForHandoff(trail, options));
}

/** What a handoff file holds once read: the trail, and its plan when it carried a usable one. */
export interface ParsedHandoff {
  trail: ProcessedTrail;
  /**
   * The file's plan, validated, re-keyed to `trail.config.id` and with its
   * waypoint ids following any the trail's were re-minted to. Null when the
   * file carried none, or carried one that could not be used (then `warnings`
   * says so).
   */
  plan: PlanDocument | null;
  /** Things the hiker should know that did not stop the import. */
  warnings: string[];
}

/**
 * File-name slug for a trail, matching the trail viewer's export naming: the
 * trail id for bundled trails (stable and already slug-shaped), a slug of the
 * user-chosen name for imports (whose ids are opaque hashes).
 */
export function trailSlug(config: { id?: string; name?: string }): string {
  const id = config.id ?? '';
  if (id && !id.startsWith('u_')) return id;
  const slug = String(config.name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || id || 'trail';
}

/** Download file name for a trail: `<slug>.tracknotes.json`. */
export function handoffFileName(trail: ProcessedTrail): string {
  return `${trailSlug(trail.config)}${HANDOFF_EXTENSION}`;
}

/**
 * Cheap "is this JSON rather than GPX?" sniff, for callers that have the text
 * but no trustworthy file name (an opaque Android `content://` URI names
 * nothing).
 *
 * Deliberately shallow — it only has to pick a branch. `parseHandoffJson` is
 * what decides whether the file is actually usable.
 */
export function looksLikeHandoffJson(text: string): boolean {
  return text.trimStart().startsWith('{');
}

/**
 * Read a handoff file back into a trail.
 *
 * The returned trail is always import-shaped: its id is `u_`-prefixed and
 * `config.source` is `'imported'`, so it can never be mistaken for a bundled
 * trail or reach the comments API. A file whose `config.id` is not already a
 * `u_` id (a bundled trail someone re-exported, or a hand-written file) gets a
 * fresh id minted from the content hash, which keeps re-importing the same file
 * idempotent.
 *
 * @throws {Error} with a user-facing sentence for every rejection.
 */
export function parseHandoffJson(text: string): ProcessedTrail {
  return parseHandoff(text).trail;
}

/**
 * Read a handoff file back into a trail and, for a version-2 file, its plan.
 *
 * The trail is read exactly as {@link parseHandoffJson} describes. The plan is
 * untrusted input like the rest of the file and goes through the same checks a
 * stored or shared plan does (`isPlanDocument`, then
 * `assertPlanDocumentWithinLimits`); one that fails them is dropped with a
 * warning rather than costing the hiker a perfectly good trail. A usable plan
 * comes back re-keyed to the trail's id, and with every waypoint id that the
 * trail's re-minting changed changed the same way, so its stops still name
 * places on this trail.
 *
 * @throws {Error} with a user-facing sentence for every rejection of the trail.
 */
export function parseHandoff(text: string): ParsedHandoff {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (err: unknown) {
    fail(`This file is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!isRecord(parsed)) {
    fail('This is not a Tracknotes trail file: expected a JSON object at the top level.');
  }
  if (parsed.format !== HANDOFF_FORMAT) {
    fail('This is not a Tracknotes trail file ' + `(format ${describe(parsed.format)}, expected "${HANDOFF_FORMAT}").`);
  }

  const version = parsed.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    fail(`This Tracknotes trail file has an invalid version (${describe(version)}).`);
  }
  if (version > HANDOFF_VERSION) {
    fail(
      `This trail was exported by a newer version of Tracknotes (file version ${version}, ` +
        `this app reads up to ${HANDOFF_VERSION}). Update the app and try again.`
    );
  }

  const trail = parsed.trail;
  if (!isRecord(trail)) fail('This Tracknotes trail file is missing its "trail" object.');

  const config = trail.config;
  if (!isRecord(config)) fail('This Tracknotes trail file is missing "trail.config".');

  const track = trail.track;
  if (!isRecord(track)) fail('This Tracknotes trail file is missing "trail.track".');

  const rawPoints = track.points;
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) {
    fail('This Tracknotes trail file has no track points.');
  }
  if (rawPoints.length > HANDOFF_MAX_POINTS) {
    fail(
      `This Tracknotes trail file has ${rawPoints.length} track points, ` +
        `more than the ${HANDOFF_MAX_POINTS} this app will load.`
    );
  }
  const points = rawPoints.map((p, i) => readTrackPoint(p, `track.points[${i}]`));

  if (!Array.isArray(trail.waypoints)) {
    fail('This Tracknotes trail file is missing its "waypoints" array.');
  }

  // displayPoints is the map-rendering copy; regenerating it is out of scope
  // here, so a file without one simply draws the full-resolution track.
  const rawDisplay = track.displayPoints;
  const hasDisplayPoints = Array.isArray(rawDisplay) && rawDisplay.length > 0;
  const displayPoints = hasDisplayPoints
    ? rawDisplay.map((p, i) => readTrackPoint(p, `track.displayPoints[${i}]`))
    : points;

  // Route breaks: the places the walking route stops and resumes somewhere
  // else. Dropping them here would have the phone join the stretches back into
  // one line and draw the ferry as trail.
  //
  // `displayIndex` indexes `displayPoints`. When the file carries none we fall
  // back to `points` above, so the two indices become the same one — carrying
  // the stored `displayIndex` through unchanged would point into the wrong
  // array.
  const rawBreaks = track.breaks;
  const breaks = Array.isArray(rawBreaks)
    ? rawBreaks
        .map((b, i) => readRouteBreak(b, `track.breaks[${i}]`))
        .map(b => (hasDisplayPoints ? b : { ...b, displayIndex: b.index }))
    : undefined;

  const pois = readPOIs(trail.pois);
  const name = readName(config.name) ?? readName(config.shortName) ?? GENERIC_NAME;
  const totalDistance = finiteOr(track.totalDistance, points[points.length - 1].dist);
  // The id a re-exported (non-`u_`) trail is given hashes the file — for a
  // version-2 file, the file as a trail-only export of the same trail would
  // have been. Hashing the plan in would give the same trail a new id each
  // time its plan was edited and re-exported (a second guide on the phone, not
  // an update), and a different one from its trail-only export.
  const idSource = version >= HANDOFF_PLAN_VERSION ? trailOnlyText(trail) : text;
  const trailId = isImportedId(config.id) ? config.id : `u_${hashString(idSource)}`;

  const resolvedConfig: TrailConfig = {
    ...(config as Partial<TrailConfig>),
    id: trailId,
    name,
    shortName: readName(config.shortName) ?? name,
    region: typeof config.region === 'string' ? config.region : 'Imported',
    lengthKm: finiteOr(config.lengthKm, totalDistance),
    gpxFile: typeof config.gpxFile === 'string' ? config.gpxFile : '',
    source: 'imported',
  };
  // The config is spread like a waypoint is, so the two fields a reader
  // dereferences are re-checked: kept when well formed, dropped when not.
  delete resolvedConfig.direction;
  delete resolvedConfig.climateLocations;
  const configDirection = readDirection(config.direction);
  if (configDirection) resolvedConfig.direction = configDirection;
  const configClimateLocations = readClimateLocations(config.climateLocations);
  if (configClimateLocations) resolvedConfig.climateLocations = configClimateLocations;

  // A waypoint is one source object seen from several lists - the main route,
  // a variant, off-trail - and keeps one id across them, so a re-minted id is
  // re-minted the same way everywhere it appears.
  const remintedIds = new Map<string, string>();
  const waypoints = trail.waypoints.map((w, i) => readWaypoint(w, i, trailId, remintedIds, points));
  // Every source id that came out as a different local id, from any list —
  // what the plan's waypoint ids are translated through. Seeded with the main
  // route's, which is where a stop or resupply option almost always is.
  const planIds = new Map(remintedIds);
  const ids: WaypointIdContext = { trailId, reminted: remintedIds, planIds };

  const resolvedTrail: ProcessedTrail = {
    config: resolvedConfig,
    track: {
      points,
      displayPoints,
      totalDistance,
      totalAscent: finiteOr(track.totalAscent, 0),
      totalDescent: finiteOr(track.totalDescent, 0),
      ...(breaks && breaks.length > 0 ? { breaks } : {}),
    },
    waypoints,
    offTrailWaypoints: readList(trail.offTrailWaypoints, 'offTrailWaypoints', (w, where) =>
      readOffTrailWaypoint(w, where, ids)
    ),
    alternates: readList(trail.alternates, 'alternates', (v, where) => readVariant(v, where, ids, points.length)),
    // Side trips and alternative termini share this array (told apart by
    // `type`), so a handoff written by a newer web build carries its termini
    // across untouched and an older one simply has none.
    sideTrips: readList(trail.sideTrips, 'sideTrips', (v, where) => readVariant(v, where, ids, points.length)),
    climate: readClimate(trail.climate),
    climateLocations: readClimateLocations(trail.climateLocations),
    direction: readDirection(trail.direction),
    ...(pois ? { pois } : {}),
  };

  // A version-1 file never carried a plan; a `plan` key on one was not written
  // by us and is not read.
  const warnings: string[] = [];
  let plan: PlanDocument | null = null;
  if (version >= HANDOFF_PLAN_VERSION && parsed.plan !== undefined && parsed.plan !== null) {
    plan = readPlan(parsed.plan, trailId, planIds);
    if (!plan) warnings.push(HANDOFF_PLAN_UNREADABLE);
  }
  // The plan's shape and limits are checked above; whether its stops fit the
  // trail they arrive with is not, and a hand-edited or older file can carry
  // a km past either end (#285). Kept and named, as the planner keeps them.
  if (plan) {
    const stopsWarning = importedPlanStopsWarning(plan, resolvedTrail);
    if (stopsWarning) warnings.push(stopsWarning);
  }

  return { trail: resolvedTrail, plan, warnings };
}

/**
 * An {@link ImportReport} for a trail that arrived already built.
 *
 * The import review screen renders a report regardless of where the trail came
 * from, so a handoff has to produce one too. The fields that describe *parsing*
 * (tracks found/combined, simplification, gap warnings) are reported as
 * already-settled: that work happened on the other device, and re-litigating it
 * here would invent numbers. `hasElevation` is the one thing still worth
 * checking, because it changes how the plan calculator's day estimates read.
 */
export function handoffImportReport(trail: ProcessedTrail, warnings: readonly string[] = []): ImportReport {
  const pointCount = trail.track.points.length;
  return {
    trailId: trail.config.id,
    name: trail.config.name,
    hasElevation: trail.track.points.some(p => Number.isFinite(p.ele) && p.ele !== 0),
    elevationLooksNoisy: false,
    sourcePointCount: pointCount,
    pointCount,
    waypointCount: trail.waypoints.length,
    offTrailWaypointCount: trail.offTrailWaypoints.length,
    // Classification happened on the other device, so there is no inference to
    // report — but how many waypoints are still untyped is visible from the
    // trail itself and is worth showing.
    keywordTypedWaypointCount: 0,
    unclassifiedWaypointCount: trail.waypoints.filter(w => !w.type || w.type === 'waypoint').length,
    tracksFound: 1,
    tracksCombined: 1,
    alternateCount: trail.alternates.length,
    sideTripCount: trail.sideTrips.filter(v => v.type !== 'terminus').length,
    terminusCount: trail.sideTrips.filter(v => v.type === 'terminus').length,
    gapWarnings: [],
    // What the app will actually show: a POI flagged as duplicating a curated
    // waypoint is drawn nowhere, so counting it here would promise markers that
    // never appear — nor is a second OSM record of a place another one shows.
    poiCount: trail.pois?.filter(poi => !poi.duplicateOf && !poi.duplicateOfPoi).length ?? 0,
    simplified: false,
    warnings: [...warnings],
  };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

function fail(message: string): never {
  throw new Error(message);
}

/**
 * The bytes a trail-only export of `trail` would have been — the id-hash input
 * for a version-2 file. Exact for anything this module wrote, since JSON
 * re-serializes a parsed `JSON.stringify` output unchanged.
 */
function trailOnlyText(trail: unknown): string {
  return JSON.stringify({ format: HANDOFF_FORMAT, version: HANDOFF_TRAIL_VERSION, trail });
}

/**
 * A copy of a plan holding the `PlanDocument` fields and nothing else.
 *
 * `isPlanDocument` checks the fields it knows and lets others through, which
 * is right for a stored document but not for one crossing devices: whatever
 * else a `localStorage` record or a crafted file carries — a pace, an hours
 * figure, a blob — must not ride along into the phone's plan store. The plan
 * is the hiker's document; their inputs stay on the device they were set on.
 */
function planDocumentOnly(plan: PlanDocument): PlanDocument {
  const doc: Record<string, unknown> = {};
  for (const key of PLAN_DOCUMENT_FIELDS) {
    const value = plan[key];
    if (value === undefined) continue;
    doc[key] = key === 'stops' ? plan.stops.map(stopOnly) : shallowCopy(value);
  }
  doc.version = 1;
  return doc as unknown as PlanDocument;
}

function stopOnly(stop: PlanStop): PlanStop {
  const out: Record<string, unknown> = {};
  for (const key of PLAN_STOP_FIELDS) {
    if (stop[key] !== undefined) out[key] = stop[key];
  }
  return out as unknown as PlanStop;
}

/**
 * Every `PlanDocument` and `PlanStop` field: what {@link planDocumentOnly}
 * copies. Exhaustive records, so a field added to either type fails to compile
 * here until it is listed. A hand-written copy would instead drop the new field
 * from every handoff, on export and on import, without a word.
 */
const PLAN_DOCUMENT_FIELD_TABLE = {
  id: true,
  trailId: true,
  name: true,
  direction: true,
  startDate: true,
  stops: true,
  resupplyStops: true,
  resupplyZeroDays: true,
  startZeroDays: true,
  alternates: true,
  updatedAt: true,
  dataUpdatedAt: true,
  version: true,
} as const satisfies Record<keyof PlanDocument, true>;

const PLAN_STOP_FIELD_TABLE = {
  waypointId: true,
  km: true,
  name: true,
  nights: true,
  note: true,
  booked: true,
  alternate: true,
} as const satisfies Record<keyof PlanStop, true>;

const PLAN_DOCUMENT_FIELDS = Object.keys(PLAN_DOCUMENT_FIELD_TABLE) as (keyof PlanDocument)[];
const PLAN_STOP_FIELDS = Object.keys(PLAN_STOP_FIELD_TABLE) as (keyof PlanStop)[];

/** A copy of a validated plan field, so arrays and maps are not shared with the source. */
function shallowCopy(value: unknown): unknown {
  if (Array.isArray(value)) return [...(value as unknown[])];
  if (isRecord(value)) return { ...value };
  return value;
}

/**
 * Validate a file's plan and make it this trail's, or null when it is unusable.
 *
 * The checks are the shared ones, not a second copy: `isPlanDocument` for the
 * shape, `assertPlanDocumentWithinLimits` for the limits the editor and the
 * server enforce. They run on the translated document, so a translation that
 * produced something the limits refuse (two stops on one id) is refused too.
 */
function readPlan(value: unknown, trailId: string, planIds: ReadonlyMap<string, string>): PlanDocument | null {
  if (!isPlanDocument(value)) return null;
  const local = (id: string): string => planIds.get(id) ?? id;
  const doc = planDocumentOnly(value);
  doc.trailId = trailId;
  doc.stops = doc.stops.map(stop =>
    stop.waypointId === undefined ? stop : { ...stop, waypointId: local(stop.waypointId) }
  );
  if (doc.resupplyStops !== undefined) doc.resupplyStops = doc.resupplyStops.map(local);
  if (doc.resupplyZeroDays !== undefined) {
    doc.resupplyZeroDays = Object.fromEntries(
      Object.entries(doc.resupplyZeroDays).map(([id, days]) => [local(id), days])
    );
  }
  try {
    assertPlanDocumentWithinLimits(doc);
  } catch {
    return null;
  }
  return doc;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * An id this build could itself have minted: `u_` followed by the base36
 * alphabet `hashString` emits, and nothing else.
 *
 * The alphabet is the security-relevant part, not a tidiness preference. On
 * mobile the trail id becomes a *path* — `{documentDir}/trails/{id}.json` in
 * `services/imported-trail-store` — and a handoff file arrives from a share
 * sheet, i.e. from whoever sent it. A permissive "starts with `u_`" check would
 * accept `u_../../../databases/tracknotes.db` and let a crafted file write
 * outside the trails directory. Anything that fails this test is re-minted from
 * the content hash below, so the file still imports; it just cannot choose
 * where it lands.
 */
const IMPORTED_ID_PATTERN = /^u_[a-z0-9]{1,40}$/;

function isImportedId(value: unknown): value is string {
  return typeof value === 'string' && IMPORTED_ID_PATTERN.test(value);
}

/**
 * Whether an id is a locally-minted imported *waypoint* id: `uw_` + a hash,
 * optionally followed by the `_2`, `_3`… an import adds when the route passes
 * one waypoint twice. Refusing the suffix re-minted those ids on every handoff.
 */
function isImportedWaypointId(value: unknown): value is string {
  return typeof value === 'string' && /^uw_[a-z0-9]{1,40}(?:_[0-9]{1,6})?$/.test(value);
}

function readName(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * An optional list: absent is empty, but a list that is there has every entry
 * checked by `read`, the way the waypoints are.
 */
function readList<T>(value: unknown, where: string, read: (entry: unknown, where: string) => T): T[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail(`This Tracknotes trail file has a malformed ${where} (expected a list).`);
  return value.map((entry, i) => read(entry, `${where}[${i}]`));
}

/** Render an unexpected value for an error message without dumping a blob. */
function describe(value: unknown): string {
  if (value === undefined) return 'missing';
  if (typeof value === 'string') return JSON.stringify(value.slice(0, 40));
  if (value === null || typeof value !== 'object') return String(value);
  return Array.isArray(value) ? 'an array' : 'an object';
}

/**
 * Every track point must carry four real numbers. `ele` and `dist` are not
 * defaulted on purpose: a zeroed `dist` silently breaks every distance, day
 * split and waypoint position downstream, which is far worse than refusing the
 * file.
 */
function readTrackPoint(value: unknown, where: string): TrackPoint {
  if (!isRecord(value)) fail(`This Tracknotes trail file has a malformed ${where}.`);
  const lat = requireFinite(value.lat, `${where}.lat`);
  const lon = requireFinite(value.lon, `${where}.lon`);
  const ele = requireFinite(value.ele, `${where}.ele`);
  const dist = requireFinite(value.dist, `${where}.dist`);
  if (lat < -90 || lat > 90) fail(`This Tracknotes trail file has an out-of-range ${where}.lat (${lat}).`);
  if (lon < -180 || lon > 180) fail(`This Tracknotes trail file has an out-of-range ${where}.lon (${lon}).`);
  return { lat, lon, ele, dist };
}

/** The six OSM POI families `@lib/trail-pois` produces. */
const POI_CATEGORIES: readonly TrailPOICategory[] = [
  'water',
  'camping',
  'resupply',
  'restaurant',
  'transport',
  'emergency',
];

/**
 * Read the optional `pois` array.
 *
 * Deliberately the loosest validator here, and deliberately non-fatal: POIs are
 * decoration. They carry no registry id, drive no calculation and can be
 * re-fetched or removed from the trail page in a click, so a malformed entry is
 * dropped rather than allowed to reject a file whose *trail* is perfectly good.
 * Contrast `readTrackPoint`, where a bad number silently corrupts every
 * distance downstream and refusing the file is the kinder answer.
 *
 * The fields that are checked are the ones a consumer would otherwise crash on:
 * finite coordinates and distances, and a category from the known set (an
 * unknown one would render as an unstyled or missing map icon).
 *
 * @returns undefined when the file has no usable POIs, so `pois` stays absent —
 * which is what "never fetched" looks like everywhere else.
 */
function readPOIs(value: unknown): TrailPOI[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const pois: TrailPOI[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { id, type, category, lat, lon, distanceAlongTrail, distanceFromTrail } = entry;
    if (typeof id !== 'number' || !Number.isFinite(id)) continue;
    if (typeof type !== 'string') continue;
    if (!POI_CATEGORIES.includes(category as TrailPOICategory)) continue;
    if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) continue;
    if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) continue;

    pois.push({
      id,
      type,
      category: category as TrailPOICategory,
      lat,
      lon,
      name: typeof entry.name === 'string' ? entry.name : null,
      tags: readTags(entry.tags),
      distanceAlongTrail: finiteOr(distanceAlongTrail, 0),
      distanceFromTrail: finiteOr(distanceFromTrail, 0),
      // Carried through so an exported trail keeps hiding the POIs its own
      // waypoints already cover. Only the shape is checked: a duplicateOf
      // naming a waypoint that is not in this file simply hides one POI.
      ...(typeof entry.duplicateOf === 'string' && entry.duplicateOf.length > 0
        ? { duplicateOf: entry.duplicateOf }
        : {}),
      ...(typeof entry.duplicateDistanceM === 'number' && Number.isFinite(entry.duplicateDistanceM)
        ? { duplicateDistanceM: entry.duplicateDistanceM }
        : {}),
      ...(typeof entry.duplicateOfPoi === 'string' && entry.duplicateOfPoi.length > 0
        ? { duplicateOfPoi: entry.duplicateOfPoi }
        : {}),
      ...(typeof entry.duplicateOfPoiDistanceM === 'number' && Number.isFinite(entry.duplicateOfPoiDistanceM)
        ? { duplicateOfPoiDistanceM: entry.duplicateOfPoiDistanceM }
        : {}),
    });
  }

  // A `duplicateOfPoi` naming a POI this file does not carry, or one that is
  // itself hidden as a repeat, would hide a place with nothing left to show
  // it, so it is dropped: the POI shows on its own. (`markSelfDuplicatePois`
  // never chains; a hand-edited or foreign file can.)
  const shown = new Set(pois.filter(poi => poi.duplicateOfPoi === undefined).map(poi => `${poi.type}/${poi.id}`));
  for (const poi of pois) {
    if (poi.duplicateOfPoi !== undefined && !shown.has(poi.duplicateOfPoi)) {
      delete poi.duplicateOfPoi;
      delete poi.duplicateOfPoiDistanceM;
    }
  }

  return pois.length > 0 ? pois : undefined;
}

/**
 * Validate one route break.
 *
 * Same treatment as a track point, and for the same reason: these indices are
 * fed straight to `splitAtRouteBreaks`, so a NaN would silently produce one
 * continuous line again — the bug the breaks exist to prevent — rather than a
 * rejected file. Out-of-range indices are left to `splitAtRouteBreaks`, which
 * already ignores them.
 */
function readRouteBreak(value: unknown, where: string): RouteBreak {
  if (!isRecord(value)) fail(`This Tracknotes trail file has a malformed ${where}.`);
  return {
    index: requireFinite(value.index, `${where}.index`),
    displayIndex: requireFinite(value.displayIndex, `${where}.displayIndex`),
    km: requireFinite(value.km, `${where}.km`),
    straightLineKm: requireFinite(value.straightLineKm, `${where}.straightLineKm`),
    fromTrack: typeof value.fromTrack === 'string' ? value.fromTrack : '',
    toTrack: typeof value.toTrack === 'string' ? value.toTrack : '',
  };
}

/**
 * Validate one waypoint, and guarantee its id is local-only.
 *
 * The numeric fields get the same treatment as track points, and for the same
 * reason: `lat`/`lon` reach a MapLibre GeoJSON source and `totalDistance`
 * reaches the Skia elevation profile and every plan calculator, so a NaN here
 * surfaces as a blank or crashed pane rather than as a rejected file.
 *
 * The id is *re-minted* rather than rejected when it isn't already a `uw_` one.
 * A handoff file can legitimately carry a bundled trail someone re-exported,
 * whose waypoints hold registry (`w_…`) ids; those must not survive into a
 * local-only guide, because the whole id-discipline story is that a `u_` trail
 * contains nothing the server has ever heard of. Re-minting is deterministic on
 * (trail id, index, name, position), so re-importing the same file is idempotent.
 */
function readWaypoint(
  value: unknown,
  index: number,
  trailId: string,
  reminted: Map<string, string>,
  points: readonly TrackPoint[]
): EnrichedWaypoint {
  const where = `waypoints[${index}]`;
  if (!isRecord(value)) fail(`This Tracknotes trail file has a malformed ${where}.`);

  const { lat, lon } = readLatLon(value, where);

  const name = readName(value.name) ?? `Waypoint ${index + 1}`;
  const id = isImportedWaypointId(value.id)
    ? value.id
    : `uw_${hashString(`${trailId}|${index}|${name}|${lat}|${lon}`)}`;
  if (typeof value.id === 'string' && value.id !== id && !reminted.has(value.id)) {
    reminted.set(value.id, id);
  }

  const waypoint: EnrichedWaypoint = {
    ...(value as Partial<EnrichedWaypoint>),
    id,
    name,
    lat,
    lon,
    type: typeof value.type === 'string' ? value.type : 'other',
    // Cumulative stats drive the profile, the list and every day split; a
    // missing one is a zero, not a NaN, so the guide still renders.
    elevation: finiteOr(value.elevation, 0),
    distance: finiteOr(value.distance, 0),
    totalDistance: finiteOr(value.totalDistance, 0),
    ascent: finiteOr(value.ascent, 0),
    descent: finiteOr(value.descent, 0),
    totalAscent: finiteOr(value.totalAscent, 0),
    totalDescent: finiteOr(value.totalDescent, 0),
    trackIndex: 0,
  };
  // The point it sits at: indexes `points` in the elevation backfill and the
  // stop editors, so one past the end is re-read as the point at its km.
  waypoint.trackIndex =
    Number.isInteger(value.trackIndex) &&
    (value.trackIndex as number) >= 0 &&
    (value.trackIndex as number) < points.length
      ? (value.trackIndex as number)
      : findNearestByDistance(points as TrackPoint[], waypoint.totalDistance);
  dropUntrustedFields(waypoint);
  applyAccessFields(waypoint, value);
  return waypoint;
}

/**
 * Re-check the off-trail access fields, which the spread above copied over
 * untouched along with every other unknown key.
 *
 * They are not defaulted the way the cumulative stats are: a waypoint with no
 * `offTrailKm` is one that is *on* the route, so a bad value has to disappear
 * rather than become 0 km away.
 */
function applyAccessFields(waypoint: WaypointAccess, value: Record<string, unknown>): void {
  delete waypoint.offTrailKm;
  delete waypoint.accessMode;
  delete waypoint.acceptsBoxes;
  delete waypoint.store;
  delete waypoint.accessName;
  delete waypoint.offTrailAscentM;
  delete waypoint.offTrailDescentM;
  delete waypoint.offTrailPath;

  if (typeof value.offTrailKm === 'number' && Number.isFinite(value.offTrailKm)) {
    waypoint.offTrailKm = value.offTrailKm;
  }
  if (isAccessMode(value.accessMode)) waypoint.accessMode = value.accessMode;
  if (typeof value.acceptsBoxes === 'boolean') waypoint.acceptsBoxes = value.acceptsBoxes;
  if (isStoreKind(value.store)) waypoint.store = value.store;
  const accessName = readName(value.accessName);
  if (accessName !== null) waypoint.accessName = accessName;
  for (const key of ['offTrailAscentM', 'offTrailDescentM'] as const) {
    const metres = value[key];
    if (typeof metres === 'number' && Number.isFinite(metres) && metres >= 0) waypoint[key] = metres;
  }
  const path = readAccessPath(value.offTrailPath);
  if (path !== null) waypoint.offTrailPath = path;
}

/** The longest walk-in path kept from a file; the build's longest is well under 100 points. */
const MAX_ACCESS_PATH_POINTS = 2000;

/** A drawable walk-in path, or null — a bad one is dropped, like the other access fields. */
function readAccessPath(value: unknown): Array<[number, number]> | null {
  if (!Array.isArray(value) || value.length < 2 || value.length > MAX_ACCESS_PATH_POINTS) return null;
  const path: Array<[number, number]> = [];
  for (const pair of value) {
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [lat, lon] = pair;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon))
      return null;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    path.push([lat, lon]);
  }
  return path;
}

/** Finite, in-range coordinates, or a rejected file. */
function readLatLon(value: Record<string, unknown>, where: string): { lat: number; lon: number } {
  const lat = requireFinite(value.lat, `${where}.lat`);
  const lon = requireFinite(value.lon, `${where}.lon`);
  if (lat < -90 || lat > 90) fail(`This Tracknotes trail file has an out-of-range ${where}.lat (${lat}).`);
  if (lon < -180 || lon > 180) fail(`This Tracknotes trail file has an out-of-range ${where}.lon (${lon}).`);
  return { lat, lon };
}

/** What a waypoint outside the main list needs to be given a local-only id. */
interface WaypointIdContext {
  trailId: string;
  /** Source id → the id `readWaypoint` gave it on the main route. */
  reminted: Map<string, string>;
  /** Source id → the first local id it was given anywhere; see `parseHandoff`. */
  planIds: Map<string, string>;
}

/**
 * The id of a waypoint listed outside the main route. One the main route also
 * lists takes the id it was given there; one it does not is minted from where
 * it appears, as `readWaypoint` does.
 */
function localWaypointId(
  value: Record<string, unknown>,
  where: string,
  name: string,
  lat: number,
  lon: number,
  ids: WaypointIdContext
): string {
  if (isImportedWaypointId(value.id)) return value.id;
  if (typeof value.id === 'string') {
    const known = ids.reminted.get(value.id);
    if (known) return known;
  }
  const id = `uw_${hashString(`${ids.trailId}|${where}|${name}|${lat}|${lon}`)}`;
  if (typeof value.id === 'string' && !ids.planIds.has(value.id)) ids.planIds.set(value.id, id);
  return id;
}

/**
 * Validate one off-trail waypoint. Same rules as a main-route one: real
 * coordinates are required (they are drawn on the map), the distance from the
 * trail is zeroed rather than left NaN.
 */
function readOffTrailWaypoint(value: unknown, where: string, ids: WaypointIdContext): OffTrailWaypoint {
  if (!isRecord(value)) fail(`This Tracknotes trail file has a malformed ${where}.`);
  const { lat, lon } = readLatLon(value, where);
  const name = readName(value.name) ?? 'Waypoint';
  const waypoint: OffTrailWaypoint = {
    ...(value as Partial<OffTrailWaypoint>),
    id: localWaypointId(value, where, name, lat, lon, ids),
    name,
    lat,
    lon,
    type: typeof value.type === 'string' ? value.type : 'other',
    distanceFromTrail: finiteOr(value.distanceFromTrail, 0),
  };
  dropUntrustedFields(waypoint);
  applyAccessFields(waypoint, value);
  return waypoint;
}

/**
 * The readers spread the file's own object, so a field they do not re-check
 * arrives as written. These are the ones something reads:
 * - `description` is read as text by the water calculator and the link
 *   splitter, which throw on anything else;
 * - `userWaypoint` marks a hiker's own pin (`placeUserWaypoints` adds it on the
 *   phone at run time, and the phone's list and waypoint screen say who
 *   reported it): a file's waypoint is never one, so it never keeps the mark;
 * - `recordedWater` is counted by the water calculators: kept only when it reads
 *   as one (`readRecordedWater`), and `waterRecord` the same way;
 * - `mergedIds` names the near-duplicates folded into a waypoint: kept only as
 *   local `uw_` ids (what an import mints), since a `u_` trail carries no id
 *   the server has heard of.
 */
function dropUntrustedFields(waypoint: {
  description?: unknown;
  mergedIds?: unknown;
  recordedWater?: unknown;
  waterRecord?: unknown;
}): void {
  if (waypoint.description !== undefined && typeof waypoint.description !== 'string') delete waypoint.description;
  delete (waypoint as { userWaypoint?: unknown }).userWaypoint;
  if (waypoint.recordedWater !== undefined) {
    const water = readRecordedWater(waypoint.recordedWater);
    if (water) waypoint.recordedWater = water;
    else delete waypoint.recordedWater;
  }
  if (waypoint.waterRecord !== undefined) {
    const record = readWaterPointRecord(waypoint.waterRecord);
    if (record) waypoint.waterRecord = record;
    else delete waypoint.waterRecord;
  }
  if (waypoint.mergedIds !== undefined) {
    const kept = Array.isArray(waypoint.mergedIds) ? waypoint.mergedIds.filter(isImportedWaypointId) : [];
    if (kept.length > 0) waypoint.mergedIds = kept;
    else delete waypoint.mergedIds;
  }
}

/** A POI's tags, keeping only string values: every reader formats them as text. */
function readTags(value: unknown): Record<string, string> {
  const tags: Record<string, string> = {};
  if (!isRecord(value)) return tags;
  for (const [key, tag] of Object.entries(value)) {
    if (typeof tag === 'string') tags[key] = tag;
  }
  return tags;
}

/** Direction labels, or null unless both are strings. */
function readDirection(value: unknown): DirectionConfig | null {
  if (!isRecord(value) || typeof value.default !== 'string' || typeof value.reversed !== 'string') return null;
  return { default: value.default, reversed: value.reversed };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isClimateLocation(value: unknown): value is ClimateLocationConfig {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    isFiniteNumber(value.lat) &&
    isFiniteNumber(value.lon) &&
    Math.abs(value.lat) <= 90 &&
    Math.abs(value.lon) <= 180 &&
    (value.waypointName === undefined || typeof value.waypointName === 'string')
  );
}

/** The climate places, or null unless every entry is a named, real position. */
function readClimateLocations(value: unknown): ClimateLocationConfig[] | null {
  if (!Array.isArray(value) || !value.every(isClimateLocation)) return null;
  return value as ClimateLocationConfig[];
}

/**
 * The climate block (`fetch-climate.ts`'s shape: `locations`, each a named
 * position with twelve-ish `monthly` rows of numbers), or null when it is not
 * that shape — a hand-edited one is dropped whole rather than half read.
 */
function readClimate(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value) || !Array.isArray(value.locations)) return null;
  const ok = value.locations.every((location: unknown) => {
    if (!isClimateLocation(location)) return false;
    const monthly: unknown = (location as unknown as Record<string, unknown>).monthly;
    return (
      Array.isArray(monthly) &&
      monthly.every(
        (row: unknown) => isRecord(row) && Object.values(row).every(field => field === null || isFiniteNumber(field))
      )
    );
  });
  return ok ? value : null;
}

/** Validate one waypoint on an alternate, side trip or terminus. */
function readVariantWaypoint(
  value: unknown,
  where: string,
  ids: WaypointIdContext,
  pointCount: number
): VariantWaypoint {
  if (!isRecord(value)) fail(`This Tracknotes trail file has a malformed ${where}.`);
  const { lat, lon } = readLatLon(value, where);
  const name = readName(value.name) ?? 'Waypoint';
  const waypoint: VariantWaypoint = {
    ...(value as Partial<VariantWaypoint>),
    id: localWaypointId(value, where, name, lat, lon, ids),
    name,
    lat,
    lon,
    type: typeof value.type === 'string' ? value.type : 'other',
    elevation: finiteOr(value.elevation, 0),
    distance: finiteOr(value.distance, 0),
    totalDistance: finiteOr(value.totalDistance, 0),
    ascent: finiteOr(value.ascent, 0),
    descent: finiteOr(value.descent, 0),
    totalAscent: finiteOr(value.totalAscent, 0),
    totalDescent: finiteOr(value.totalDescent, 0),
    variantTrackIndex: indexWithin(value.variantTrackIndex, pointCount),
  };
  dropUntrustedFields(waypoint);
  applyAccessFields(waypoint, value);
  return waypoint;
}

const VARIANT_TYPES: readonly RouteVariant['type'][] = ['alternate', 'side-trip', 'terminus'];

/**
 * Validate one alternate, side trip or terminus.
 *
 * Its line gets the track's treatment - every point three real numbers - since
 * it is drawn on both maps and measured along for POIs. A junction km that is
 * there must be a number: `startDistance` is what the variant's waypoint km
 * count from, and a NaN one would put every waypoint on it at NaN. Absent, it
 * stays absent (a variant that never reached the route).
 */
function readVariant(value: unknown, where: string, ids: WaypointIdContext, mainPointCount: number): RouteVariant {
  if (!isRecord(value)) fail(`This Tracknotes trail file has a malformed ${where}.`);
  if (!VARIANT_TYPES.includes(value.type as RouteVariant['type'])) {
    fail(`This Tracknotes trail file has an unknown ${where}.type (${describe(value.type)}).`);
  }
  if (!Array.isArray(value.points)) {
    fail(`This Tracknotes trail file has no point list on ${where}.`);
  }
  if (value.points.length > HANDOFF_MAX_POINTS) {
    fail(
      `This Tracknotes trail file has ${value.points.length} points on ${where}, ` +
        `more than the ${HANDOFF_MAX_POINTS} this app will load.`
    );
  }
  const points = value.points.map((p: unknown, i: number) => {
    const at = `${where}.points[${i}]`;
    if (!isRecord(p)) fail(`This Tracknotes trail file has a malformed ${at}.`);
    const { lat, lon } = readLatLon(p, at);
    return { lat, lon, ele: requireFinite(p.ele, `${at}.ele`) };
  });

  const elevation = isRecord(value.elevation) ? value.elevation : {};
  const variant: RouteVariant = {
    ...(value as Partial<RouteVariant>),
    name: readName(value.name) ?? 'Unnamed route',
    type: value.type as RouteVariant['type'],
    points,
    distance: finiteOr(value.distance, 0),
    elevation: { ascent: finiteOr(elevation.ascent, 0), descent: finiteOr(elevation.descent, 0) },
  };
  for (const key of ['startDistance', 'endDistance', 'startOffsetMeters', 'endOffsetMeters'] as const) {
    if (value[key] !== undefined) variant[key] = requireFinite(value[key], `${where}.${key}`);
  }
  for (const key of ['startTrackIndex', 'endTrackIndex'] as const) {
    if (value[key] === undefined) continue;
    if (!Number.isInteger(value[key])) {
      fail(`This Tracknotes trail file has a non-integer ${where}.${key} (${describe(value[key])}).`);
    }
    // Kept (its presence says the junction is on the main route, which the
    // direction reversal reads), but inside the main track.
    variant[key] = indexWithin(value[key], mainPointCount);
  }
  if (value.parent !== undefined) {
    const parent = value.parent;
    if (!isRecord(parent) || typeof parent.name !== 'string' || !Number.isInteger(parent.index)) {
      fail(`This Tracknotes trail file has a malformed ${where}.parent.`);
    }
    variant.parent = { name: parent.name, index: parent.index as number };
  }
  if (value.waypoints !== undefined) {
    variant.waypoints = readList(value.waypoints, `${where}.waypoints`, (w, at) =>
      readVariantWaypoint(w, at, ids, points.length)
    );
  }
  return variant;
}

/** An integer index into a list of `length`, clamped into it (0 for a non-integer or an empty list). */
function indexWithin(value: unknown, length: number): number {
  if (!Number.isInteger(value) || length === 0) return 0;
  return Math.min(Math.max(value as number, 0), length - 1);
}

function requireFinite(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(`This Tracknotes trail file has a non-numeric ${where} (${describe(value)}).`);
  }
  return value;
}
