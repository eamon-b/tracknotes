/**
 * Pure GeoJSON builders for the guide map's GeoJSONSources.
 *
 * React-free and side-effect-free so every geometry transform is unit-testable.
 * Marker colours are injected via a `colorForType` resolver rather than read
 * from a theme here — that keeps this module pure while still routing every
 * colour through the theme tokens at the call site.
 */

import type { Feature, FeatureCollection, LineString, MultiLineString, Point } from 'geojson';
import { poiDisplayName, poiRouteKey } from '@lib/poi-display';
import { offTrackSectionPaths, readOffTrackSections } from '@lib/off-track';
import { routeBreakCrossings, routeBreakStarts, splitAtRouteBreaks } from '@lib/route-breaks';
import type { RouteBreak, TrailPOICategory } from '@lib/trail-types';
import { calculateTrailBounds, type TrackPoint } from '../../services/trail-bounds';
import { poiIconName, waypointIconName } from './waypoint-icons';
import { metresPerPoint } from './map-scale';

/** Minimal track-point shape used for polyline geometry. */
export interface LatLon {
  lat: number;
  lon: number;
}

/**
 * Camera fit bounds as MapLibre's flat `[west, south, east, north]` tuple —
 * the GeoJSON RFC ordering that MapLibre RN 11 takes everywhere bounds appear
 * (`Camera.initialViewState.bounds`, `CameraRef.fitBounds`). v10's
 * `{ ne, sw }` corner object is gone.
 */
export type CameraBounds = [west: number, south: number, east: number, north: number];

/**
 * Fit bounds for the initial camera, derived from the trail's own points via
 * the shared `calculateTrailBounds`. Returns null when there is no geometry to
 * fit (the caller then falls back to a continental default view). The buffer is
 * left at zero here; the camera adds pixel padding instead.
 */
export function trailCameraBounds(points: LatLon[]): CameraBounds | null {
  if (points.length === 0) return null;
  // Bounds only reads lat/lon; widen structurally to the richer TrackPoint the
  // shared helper expects (display points carry ele/dist, LatLon may not).
  const b = calculateTrailBounds(points as unknown as TrackPoint[], 0);
  return [b.west, b.south, b.east, b.north];
}

/**
 * Which class of variant a collection holds. Also the feature-id prefix.
 *
 * A `terminus` is an alternative start or finish - one junction on the main
 * line and a far end that is deliberately off the route (the CDT's Chief
 * Mountain crossing, Columbus, Antelope Wells). It arrives inside the trail's
 * `sideTrips` array, told apart by the variant's own `type`.
 */
export type VariantKind = 'alternate' | 'side-trip' | 'terminus';

/**
 * A route variant (alternate or side trip) with its own point list. Everything
 * past `points` is the read-out the info card shows when the line is tapped; all
 * of it is optional because the bundled data omits what the pipeline could not
 * compute (see variant-info for the per-field notes).
 */
export interface MapVariant {
  name?: string;
  type?: string;
  points?: LatLon[];
  /** The variant's own length, km. */
  distance?: number;
  elevation?: { ascent?: number; descent?: number };
  /** Km along the main track where the variant leaves it. */
  startDistance?: number;
  /** Km along the main track where it rejoins (absent for out-and-back spurs). */
  endDistance?: number;
  /** How far the branch/rejoin ends really sit from what they attached to (m). */
  startOffsetMeters?: number;
  endOffsetMeters?: number;
  /** The alternate this variant branches off, when it is not the main route. */
  parent?: { name?: string };
  /** Waypoints that sit on the variant rather than the main track. */
  waypoints?: unknown[];
}

/** The waypoint fields a terminus's free end is read from. */
interface TerminusEndWaypoint {
  name?: string;
  type?: string;
}

/**
 * The free end of a terminus: the `endpoint` waypoint the generator places
 * there, or failing that the last waypoint attached to the line.
 */
export function terminusEndWaypoint(variant: MapVariant): TerminusEndWaypoint | undefined {
  const wps = (variant.waypoints ?? []) as TerminusEndWaypoint[];
  return wps.find((wp) => wp?.type === 'endpoint') ?? wps[wps.length - 1];
}

/**
 * Markers for the far end of each terminus - the one thing about these lines
 * that has to read off the map is that they *stop* somewhere rather than
 * rejoining. The point is the line's last coordinate (the ingest pass
 * guarantees `points[0]` is the junction), and the label is the endpoint
 * waypoint's name when the track brought one.
 *
 * `id` matches the line's feature id, so tapping the marker selects the same
 * variant the line does.
 */
export function buildTerminusEndCollection(termini: MapVariant[]): FeatureCollection<Point> {
  const features = termini
    .map((v, index) => ({ v, index }))
    .filter(({ v }) => (v.points?.length ?? 0) >= 2)
    .map(({ v, index }): Feature<Point> => {
      const end = v.points![v.points!.length - 1];
      const endWaypoint = terminusEndWaypoint(v);
      return {
        type: 'Feature',
        id: `terminus-end-${index}`,
        geometry: { type: 'Point', coordinates: [end.lon, end.lat] },
        properties: {
          id: variantFeatureId('terminus', index),
          kind: 'terminus',
          name: endWaypoint?.name ?? v.name ?? '',
          icon: waypointIconName(endWaypoint?.type ?? 'endpoint'),
        },
      };
    });
  return { type: 'FeatureCollection', features };
}

/**
 * Aggregated water status per bundled waypoint id, as produced by the guide's
 * `useWaterStatus`. Declared structurally (only `status` is read) so this module
 * stays free of the guide feature's types.
 */
export type WaterStatusLookup = ReadonlyMap<string, { status: string }>;

/** Minimal waypoint shape needed to place and colour a marker. */
export interface MapWaypoint {
  /** Stable bundled id (e.g. "w_766c3fd2"); falls back to name when absent. */
  id?: string;
  name: string;
  lat: number;
  lon: number;
  type: string;
}

/**
 * Main-track polyline, or null when there is not enough geometry to draw one.
 *
 * A MultiLineString rather than a LineString because a route can stop and
 * resume somewhere else — Te Araroa does it six times, at two ferries, Cook
 * Strait and three unbridged rivers. One coordinate list would have MapLibre
 * join the stretches up and draw 52 km of open water as trail. A trail with no
 * breaks yields a single-element multi-line, which renders identically to the
 * LineString this replaced, so both layers are unchanged.
 *
 * `breaks` are indexed against `displayPoints`, which is what the map draws.
 */
export function buildTrailLine(
  points: LatLon[],
  breaks?: RouteBreak[],
): Feature<MultiLineString> | null {
  if (points.length < 2) return null;
  const stretches = splitAtRouteBreaks(points, breaks, 'displayPoints')
    .filter((stretch) => stretch.length >= 2)
    .map((stretch) => stretch.map((p) => [p.lon, p.lat]));
  if (stretches.length === 0) return null;
  return {
    type: 'Feature',
    geometry: { type: 'MultiLineString', coordinates: stretches },
    properties: {},
  };
}

/** A display point with its km along the line, for cutting it by km. */
export interface KmLatLon extends LatLon {
  dist: number;
}

/** The main line of a plan that takes alternates, split by what the plan walks. */
export interface PlannedTrailLines {
  /** The main route the plan walks: drawn as the trail. */
  walked: Feature<MultiLineString> | null;
  /** The main route a taken alternate bypasses: drawn dashed. */
  bypassed: Feature<MultiLineString> | null;
}

function lerpAtKm(a: KmLatLon, b: KmLatLon, km: number): KmLatLon {
  const span = b.dist - a.dist;
  const t = span > 0 ? (km - a.dist) / span : 0;
  return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t, dist: km };
}

/**
 * Cut one stretch at the km ranges, interpolating a point at every boundary so
 * the walked and bypassed pieces meet exactly at the junction even where the
 * thinned line has no vertex there.
 */
function cutStretch(
  stretch: KmLatLon[],
  ranges: readonly (readonly [number, number])[],
): { inside: KmLatLon[][]; outside: KmLatLon[][] } {
  const inRange = (km: number) => ranges.some(([from, to]) => km > from && km < to);
  const inside: KmLatLon[][] = [];
  const outside: KmLatLon[][] = [];
  let current: KmLatLon[] = [];
  let currentInside: boolean | null = null;
  const flush = () => {
    if (current.length >= 2) (currentInside ? inside : outside).push(current);
  };
  for (let i = 1; i < stretch.length; i++) {
    const prev = stretch[i - 1];
    const point = stretch[i];
    const lo = Math.min(prev.dist, point.dist);
    const hi = Math.max(prev.dist, point.dist);
    // The segment's pieces between every range boundary inside it, in
    // walking order; each piece is wholly inside a range or wholly outside.
    const kms = ranges
      .flatMap(([from, to]) => [from, to])
      .filter((km) => km > lo && km < hi)
      .sort((x, y) => (point.dist >= prev.dist ? x - y : y - x));
    const stops = [prev, ...kms.map((km) => lerpAtKm(prev, point, km)), point];
    for (let j = 1; j < stops.length; j++) {
      const isInside = inRange((stops[j - 1].dist + stops[j].dist) / 2);
      if (isInside !== currentInside) {
        flush();
        current = [stops[j - 1]];
        currentInside = isInside;
      }
      current.push(stops[j]);
    }
  }
  flush();
  return { inside, outside };
}

/**
 * The main line split where a plan's alternates leave it: the stretches the
 * plan walks, and the ones a taken alternate bypasses (`bypassedKm`, ranges in
 * the points' own km). Route breaks still split both, as in `buildTrailLine`.
 */
export function buildPlannedTrailLines(
  points: KmLatLon[],
  breaks: RouteBreak[] | undefined,
  bypassedKm: readonly (readonly [number, number])[],
): PlannedTrailLines {
  const walked: number[][][] = [];
  const bypassed: number[][][] = [];
  const toCoords = (line: KmLatLon[]) => line.map((p) => [p.lon, p.lat]);
  for (const stretch of splitAtRouteBreaks(points, breaks, 'displayPoints')) {
    const { inside, outside } = cutStretch(stretch, bypassedKm);
    walked.push(...outside.map(toCoords));
    bypassed.push(...inside.map(toCoords));
  }
  const feature = (lines: number[][][]): Feature<MultiLineString> | null =>
    lines.length === 0
      ? null
      : {
          type: 'Feature',
          geometry: { type: 'MultiLineString', coordinates: lines },
          properties: {},
        };
  return { walked: feature(walked), bypassed: feature(bypassed) };
}

/** One resupply leg's line, as `@lib/route-ranges` `rangeLines` cuts it. */
export interface LegLineInput {
  index: number;
  runs: LatLon[][];
}

/**
 * The resupply legs as one collection, a MultiLineString per leg (a leg that
 * crosses a route break is several runs, never one line across the water),
 * each coloured from `palette` in turn so neighbouring legs differ. `leg` is
 * the leg's 1-based number, as the resupply screen counts them. A leg too
 * short to draw is left out.
 */
export function buildResupplyLegCollection(
  lines: readonly LegLineInput[],
  palette: readonly string[],
): FeatureCollection<MultiLineString> {
  const features = lines
    .filter((line) => line.runs.length > 0)
    .map((line): Feature<MultiLineString> => ({
      type: 'Feature',
      id: `resupply-leg-${line.index}`,
      geometry: {
        type: 'MultiLineString',
        coordinates: line.runs.map((run) => run.map((p) => [p.lon, p.lat])),
      },
      properties: {
        leg: line.index + 1,
        color: palette.length > 0 ? palette[line.index % palette.length] : '#000000',
      },
    }));
  return { type: 'FeatureCollection', features };
}

/**
 * The crossings between stretches, as straight two-point lines to be drawn
 * dashed — a ferry or a river is a link, not trail. Empty for every trail whose
 * route is continuous.
 *
 * `straightLineKm` rides along as a property so a tap can report the width
 * without the caller re-deriving it.
 */
export function buildRouteBreakCollection(
  points: LatLon[],
  breaks?: RouteBreak[],
): FeatureCollection<LineString> {
  const features = routeBreakCrossings(points, breaks, 'displayPoints').map(
    (crossing, index): Feature<LineString> => ({
      type: 'Feature',
      id: `route-break-${index}`,
      geometry: {
        type: 'LineString',
        coordinates: [
          [crossing.from.lon, crossing.from.lat],
          [crossing.to.lon, crossing.to.lat],
        ],
      },
      properties: { straightLineKm: crossing.straightLineKm },
    }),
  );
  return { type: 'FeatureCollection', features };
}

/**
 * The trail's off-track sections (`@lib/off-track`) as lines over the main
 * route, cut where a route break falls inside one: one feature per section,
 * carrying its `kind` for a style or a tap to read. `sections` is read loosely
 * (`readOffTrackSections`), so malformed data draws nothing rather than
 * throwing on the map. Empty for a trail with none.
 */
export function buildOffTrackCollection(
  points: KmLatLon[],
  breaks: RouteBreak[] | undefined,
  sections: unknown,
): FeatureCollection<MultiLineString> {
  const breakStarts = routeBreakStarts(breaks, 'displayPoints');
  const features = readOffTrackSections(sections).flatMap(
    (section, index): Feature<MultiLineString>[] => {
      const runs = offTrackSectionPaths(points, section, breakStarts);
      if (runs.length === 0) return [];
      return [
        {
          type: 'Feature',
          id: `off-track-${index}`,
          geometry: {
            type: 'MultiLineString',
            coordinates: runs.map((run) => run.map((p) => [p.lon, p.lat])),
          },
          properties: { kind: section.kind, startKm: section.startKm, endKm: section.endKm },
        },
      ];
    },
  );
  return { type: 'FeatureCollection', features };
}

/**
 * The walk in to an off-route place (`offTrailPath`: `[lat, lon]` pairs from
 * the junction to the place) as one line; empty when there is no way to draw.
 */
export function buildAccessPathCollection(
  path: readonly (readonly [number, number])[] | null | undefined,
): FeatureCollection<LineString> {
  if (!path || path.length < 2) return { type: 'FeatureCollection', features: [] };
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'access-path',
        geometry: { type: 'LineString', coordinates: path.map(([lat, lon]) => [lon, lat]) },
        properties: {},
      },
    ],
  };
}

/**
 * A breadcrumb being recorded (`[lat, lon]` pairs, oldest first) as one line;
 * empty with fewer than two points.
 */
export function buildBreadcrumbCollection(
  path: readonly (readonly [number, number])[] | null | undefined,
): FeatureCollection<LineString> {
  if (!path || path.length < 2) return { type: 'FeatureCollection', features: [] };
  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        id: 'breadcrumb',
        geometry: { type: 'LineString', coordinates: path.map(([lat, lon]) => [lon, lat]) },
        properties: {},
      },
    ],
  };
}

/**
 * Stable feature id for a variant line. The index is the variant's position in
 * its *own* class list, so the id round-trips a tap back to the source object
 * (`alternates[2]` → "alternate-2") without depending on names being unique.
 */
export function variantFeatureId(kind: VariantKind, index: number): string {
  return `${kind}-${index}`;
}

/**
 * Variant polylines (alternates or side trips) as a FeatureCollection. Each
 * variant needs at least two points to form a line; degenerate variants are
 * dropped so the dashed overlay never renders a zero-length artefact.
 *
 * Ids are assigned from the *unfiltered* index so a dropped degenerate variant
 * never shifts the ids of the ones after it — the id is how a tap finds its
 * variant again.
 *
 * `takenIds` names the alternates the hiker's plan takes; they stay in the
 * collection (still tappable) but are flagged so the map draws them solid.
 */
export function buildVariantCollection(
  variants: MapVariant[],
  kind: VariantKind,
  takenIds?: ReadonlySet<string>,
): FeatureCollection<LineString> {
  const features: Feature<LineString>[] = variants
    .map((v, index) => ({ v, index }))
    .filter(({ v }) => (v.points?.length ?? 0) >= 2)
    .map(({ v, index }) => {
      const id = variantFeatureId(kind, index);
      return {
        type: 'Feature' as const,
        id,
        geometry: {
          type: 'LineString' as const,
          coordinates: v.points!.map((p) => [p.lon, p.lat]),
        },
        // Only identity travels through the map: the tap handler resolves `id`
        // back to the variant object, so the numeric read-out never has to
        // survive a round trip through native feature properties.
        // `taken`: an alternate the plan walks, drawn as the trail itself.
        properties: {
          id,
          kind,
          name: v.name ?? '',
          type: v.type ?? '',
          taken: takenIds?.has(id) ?? false,
        },
      };
    });
  return { type: 'FeatureCollection', features };
}

/**
 * Whether any variant in the list can actually be drawn (same >= 2 point rule
 * `buildVariantCollection` applies). Drives the map key: a class that renders no
 * line must not appear in the legend.
 */
export function hasDrawableVariant(variants: MapVariant[] | undefined): boolean {
  return (variants ?? []).some((v) => (v.points?.length ?? 0) >= 2);
}

/**
 * Stable feature id for a waypoint. Prefers the bundled id; falls back to a
 * name+index composite so tap-routing and clustering still have a unique key
 * for legacy data without ids.
 */
export function waypointFeatureId(wp: MapWaypoint, index: number): string {
  return wp.id ?? `${wp.name}-${index}`;
}

/**
 * Waypoint markers as a FeatureCollection. Every feature carries:
 *  - a top-level `id` (the stable waypoint id) so MapLibre keeps identity
 *    across cluster/label re-layouts and tap events resolve back to it;
 *  - a `color` property (resolved from the theme via `colorForType`) so a
 *    single data-driven circle layer can paint every category correctly;
 *  - an `icon` property (the glyph name from waypoint-icons) so a single
 *    data-driven symbol layer can draw every type's marker glyph via
 *    `iconImage: ['get', 'icon']`;
 *  - a `favorite` boolean (true when the id is in `favoriteIds`) so the same
 *    circle layer can enlarge/ring starred markers via a `case` paint
 *    expression, without a second source or breaking clustering;
 *  - a `plannedResupply` boolean (true when the id is in `plannedIds`) so the
 *    same layer can ring a ticked resupply stop. `plannedIds` is absent until
 *    the hiker has made a plan, and an absent set flags nothing — "no plan" is
 *    never "everything is planned";
 *  - a `waterStatus` string ('flowing' | 'low' | 'dry', or '' when unknown) so
 *    the same circle layer can tint a water source's ring by its aggregated
 *    status via a `match` expression. Empty string rather than null keeps the
 *    property's type stable through the native bridge;
 *  - a `plannedStop` boolean (true when the id is in `plannedStopIds`) so a
 *    second circle layer can draw the plan ring UNDER the badge without a
 *    second source — the markers are clustered, and a parallel source would
 *    cluster differently and drift out of register while panning.
 */
export function buildWaypointCollection(
  waypoints: MapWaypoint[],
  colorForType: (type: string) => string,
  favoriteIds?: ReadonlySet<string>,
  waterStatusById?: WaterStatusLookup,
  plannedResupplyIds?: ReadonlySet<string>,
  plannedStopIds?: ReadonlySet<string>,
): FeatureCollection<Point> {
  const features: Feature<Point>[] = waypoints.map((wp, i) => {
    const id = waypointFeatureId(wp, i);
    return {
      type: 'Feature',
      id,
      geometry: {
        type: 'Point',
        coordinates: [wp.lon, wp.lat],
      },
      properties: {
        id,
        name: wp.name,
        type: wp.type,
        color: colorForType(wp.type),
        icon: waypointIconName(wp.type),
        favorite: favoriteIds?.has(id) ?? false,
        plannedResupply: plannedResupplyIds?.has(id) ?? false,
        // Keyed by the *bundled* waypoint id, because that is the id reports are
        // filed against — a legacy waypoint with only a name+index fallback id
        // can never have any.
        waterStatus: (wp.id ? waterStatusById?.get(wp.id)?.status : undefined) ?? '',
        plannedStop: plannedStopIds?.has(id) ?? false,
      },
    };
  });
  return { type: 'FeatureCollection', features };
}

/**
 * Minimal OpenStreetMap POI shape needed to place and colour a marker.
 *
 * Structural, like `MapWaypoint`: `TrailPOI` satisfies it, so the pane can hand
 * the trail's own POIs straight in, and a test can build one from four fields.
 * `category` is a plain `string` rather than `TrailPOICategory` so a trail JSON
 * carrying a category this build does not know about still gets a marker (the
 * icon and colour resolvers both fall back).
 */
export interface MapPoi {
  /** OSM element id. Only unique together with `type`. */
  id: number;
  /** OSM element type: 'node' | 'way' | 'relation'. */
  type: string;
  category: string;
  name: string | null;
  lat: number;
  lon: number;
}

/**
 * POI markers as a FeatureCollection, one feature per POI.
 *
 * The shape mirrors `buildWaypointCollection` — a top-level `id`, plus `color`
 * and `icon` properties so one data-driven circle layer and one symbol layer
 * paint every category — with two differences that matter:
 *
 *  - the id is `poiRouteKey(poi)` (`"node-123"`), the slash-free form the POI
 *    detail route takes as a param, so a tap can push the route with the value
 *    it read off the feature and nothing has to re-derive it;
 *  - `name` is `poiDisplayName(poi)`, because most OSM water points carry no
 *    `name` at all and an unlabelled marker is a marker nobody can talk about.
 *
 * Duplicates of curated waypoints are already gone by here (`visiblePois`
 * drops them), and there is no clustering: POIs simply do not draw below the
 * layer's minzoom.
 */
export function buildPoiCollection(
  pois: MapPoi[],
  colorForCategory: (category: string) => string,
): FeatureCollection<Point> {
  const features: Feature<Point>[] = pois.map((poi) => {
    const id = poiRouteKey(poi);
    return {
      type: 'Feature',
      id,
      geometry: {
        type: 'Point',
        coordinates: [poi.lon, poi.lat],
      },
      properties: {
        id,
        // The shared helper is typed against the narrow category union; this
        // module deliberately takes a plain string (see MapPoi), and every
        // helper it reaches only ever compares the value, so narrowing back for
        // the call is safe and keeps the unknown-category fallback working.
        name: poiDisplayName({ name: poi.name, category: poi.category as TrailPOICategory }),
        category: poi.category,
        color: colorForCategory(poi.category),
        icon: poiIconName(poi.category),
      },
    };
  });
  return { type: 'FeatureCollection', features };
}

/**
 * Single-point feature for the user-location puck. Carries the fix's accuracy
 * (metres) so the accuracy-circle layer can size itself in map pixels, and the
 * direction the phone is facing (degrees from north) when the compass has one.
 * `heading` is left off the feature, not set to null, when there is none: the
 * puck's layers switch between arrow and dot on `['has', 'heading']`.
 */
export function buildUserLocationGeoJSON(
  lat: number,
  lon: number,
  accuracy: number | null,
  heading: number | null = null,
): Feature<Point> {
  return {
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties:
      heading === null ? { accuracy: accuracy ?? 0 } : { accuracy: accuracy ?? 0, heading },
  };
}

/**
 * MapLibre zoom-interpolated expression converting a fix's accuracy (metres,
 * read from the feature's `accuracy` property) into a screen-pixel circle
 * radius, clamped to [2, 200] px. With `circlePitchAlignment: 'map'` the circle
 * sits on the map plane; radius is still in pixels at the current zoom, so we
 * precompute pixels-per-metre at each discrete zoom.
 *
 * The scale comes from map-scale's `metresPerPoint`, the same maths the scale
 * bar uses: MapLibre Native lays its world out in 512-point tiles, so a
 * 256-pixel formula would draw a ±30 m fix as ±15 m — a puck claiming twice
 * the confidence the GPS actually has.
 */
export function accuracyCircleRadiusExpression(latDegrees: number): unknown[] {
  const stops: unknown[] = [];
  for (let z = 5; z <= 20; z++) {
    const ppm = 1 / metresPerPoint(z, latDegrees);
    stops.push(z, ['min', 200, ['max', 2, ['*', ['get', 'accuracy'], ppm]]]);
  }
  return ['interpolate', ['linear'], ['zoom'], ...stops];
}
