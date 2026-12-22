/**
 * The guide's MapLibre map pane (view-only core).
 *
 * Renders one trail as three visually distinct track classes — solid red main
 * track (over a white casing), long-dashed violet alternates, finely dotted teal
 * side trips — plus clustered, data-driven waypoint markers with labels at
 * hiking zooms. Track paint lives in map-style's trackColors/TRACK_DASH.
 *
 * The whole map — base style, tracks, markers and labels — follows the app
 * theme through `mapTheme`: a dark app gets a dark basemap with the overlay
 * palette tuned for it (issue #33). Because light and dark are two different
 * style documents, the theme is part of the remount key; see below.
 * The map draws; it decides nothing. What the hiker can do on it — draw a
 * route (`builderMode`, `routeOverlay`, `onMapPress`), long-press a place,
 * tap a marker, POI or alternate — comes in as props and goes back out through
 * callbacks, which the map pane (`MapPane`) turns into edits.
 *
 * Markers are badges: a white disc ringed in the waypoint's
 * category colour with a per-type ink glyph on top (see waypoint-icons). The
 * glyphs are bundled PNGs registered through <Images>, because the map has to
 * work offline and the bundled glyph pbfs carry no pictographs.
 *
 * OpenStreetMap points of interest ride on their own source above the tracks:
 * the same glyphs on a smaller, thinner-ringed badge, so a lead reads as a lead
 * and never as a curated waypoint. They are unclustered and only draw from
 * POI_MIN_ZOOM (a 459-POI trail is noise at overview zooms), with labels from
 * POI_LABEL_MIN_ZOOM.
 *
 * Three overlays are tappable, and which one wins is decided natively by style
 * order (the native map picks the touched source whose layers sit highest): the
 * waypoint source is declared last — after the POIs, which are after the
 * variant lines — so a marker tap always beats a POI a few metres away, and
 * both beat the line underneath. That only holds while style order IS
 * declaration order, and MapLibre appends a layer added after the map is up
 * to the top of the stack — so a POI source switched off and on again would
 * come back above the waypoints (and the GPS puck) and steal their taps. Every
 * overlay source is therefore mounted for the life of the map, fed an empty
 * collection when it has nothing to draw, and the one layer that does come and
 * go (the plan rings) is pinned under the waypoint badges by `beforeId`. A tap
 * that hits none of them reaches <Map onPress>, which is what dismisses the variant selection — and because
 * MapLibre RN 11 bubbles a source press up to the map, the source handlers stop
 * propagation so a marker tap does not also count as a background tap.
 *
 * Style resolution follows the old app's "resolve before mount" rule: the
 * concrete style *object* is fetched in JS and only then handed to a freshly
 * keyed <Map>. Swapping a live map's style object mid-flight can crash the
 * native renderer, so the map is remounted (via `mapRemountKey`) whenever the
 * source flips between online and offline, the theme between light and dark, or
 * the background map between OpenFreeMap and NZ Topo50.
 *
 * The GPS puck (an arrow pointing the way the phone faces, or a dot when the
 * compass has no heading; with an accuracy circle when the fix is uncertain)
 * draws from `currentPosition`, `accuracy` and `heading`, which the map pane
 * reads from the guide's position context (`GuidePositionContext`) and the
 * compass (`useDeviceHeading`). A fix the hiker's limits call old or vague
 * (`puckStale`) dims the puck, so a glance does not read it as live.
 *
 * The navigation tools draw into one more source, `guide-nav` (`navOverlay`,
 * built by `features/navigation/nav-overlay`), under the puck. The map follows
 * the fix only when `followMode` says so, turning to the compass heading in
 * 'heading-up'; a pan, pinch or rotate by the hiker reports `onUserPan` and the
 * pane drops follow, so the camera never fights a finger.
 */

import React, {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ActivityIndicator, StyleSheet, Text, View, type NativeSyntheticEvent } from 'react-native';
import {
  Camera,
  GeoJSONSource,
  Images,
  Layer,
  LogManager,
  Map as MapLibreMap,
  type CameraRef,
  type FilterSpecification,
  type InitialViewState,
  type PressEvent,
  type PressEventWithFeatures,
  type StyleSpecification,
  type ViewStateChangeEvent,
} from '@maplibre/maplibre-react-native';
import { useTheme } from '../../theme';
import { spacing, typography } from '../../tokens';
import { tileManager } from '../../services/tile-manager';
import { getOnlineMapStyle } from '../../services/online-style-service';
import { poiColor, waypointColor } from '../elevation/waypoint-category';
import {
  accuracyCircleRadiusExpression,
  buildAccessPathCollection,
  buildOffTrackCollection,
  buildBreadcrumbCollection,
  buildPoiCollection,
  buildRouteBreakCollection,
  buildPlannedTrailLines,
  buildResupplyLegCollection,
  buildTrailLine,
  buildUserLocationGeoJSON,
  buildTerminusEndCollection,
  buildVariantCollection,
  buildWaypointCollection,
  trailCameraBounds,
  type KmLatLon,
  type LatLon,
  type LegLineInput,
  type MapPoi,
  type MapVariant,
  type MapWaypoint,
  type WaterStatusLookup,
} from './map-geojson';
import type { NzTopo50SectionPack } from '@lib/nz-topo50';
import type { RouteBreak } from '@lib/trail-types';
import { USER_ARROW_IMAGES, WAYPOINT_ICON_IMAGES } from './waypoint-icon-images';
import {
  fallbackMapStyle,
  isBasemapGeometryNoise,
  isOptionalTileLoadFailure,
  isTopo50TileLoadFailure,
  labelFontForSource,
  mapInk,
  planStopRing,
  mapRemountKey,
  resupplyLegColors,
  TRACK_DASH,
  TRACK_WIDTHS,
  trackColors,
  trackWidthExpression,
  type MapBasemap,
  type MapStyleResolution,
  type MapStyleSource,
  type MapTheme,
} from './map-style';

// (MapLibre RN 11 dropped setAccessToken/getAccessToken with no replacement —
// MapLibre never wanted a Mapbox token, so nothing takes its place here.)

// Silence the expected "missing tile" native logs of the optional overlays
// (contours, canopy, relief) so their absence never becomes a red-box error.
// Registered once at module load, mirroring the old app.
let hasWarnedAboutOverlayTiles = false;
LogManager.onLog((log: { level: string; message: string; tag?: string }) => {
  if (isBasemapGeometryNoise(log)) return true;
  // NZ Topo50 is drawn over a base map that carries on without it.
  if (isTopo50TileLoadFailure(log)) return true;
  if (!isOptionalTileLoadFailure(log)) return false;
  if (!hasWarnedAboutOverlayTiles) {
    console.warn('A map overlay is temporarily unavailable; the trail map remains usable.');
    hasWarnedAboutOverlayTiles = true;
  }
  return true;
});

/**
 * Cartographic paint values for the marker/label overlays come from
 * `mapInk(mapTheme)` in map-style: MapLibre paint properties (not RN styles,
 * which is why the design-token lint does not reach them), tuned against the
 * basemap rather than against the app's surfaces. The badge disc and the marker
 * /puck strokes stay white in both themes; only the label ink inverts.
 */
/** Zoom below which the accuracy circle is hidden (unreadable at overview). */
const ACCURACY_CIRCLE_MIN_ZOOM = 8;
/** Only draw the accuracy circle when the fix is this uncertain (metres). */
const ACCURACY_CIRCLE_MIN_METERS = 20;
/**
 * The accuracy threshold as a filter on the puck feature's `accuracy` property,
 * rather than a `{accuracy > 20 && <Layer/>}` child. GeoJSONSource drops falsy
 * children and re-keys the rest by position, so a layer that comes and goes
 * hands its sibling's slot — and its `id` — to the next layer, and MapLibre RN
 * throws "`id` cannot be changed". The fix's accuracy wanders across 20 m on
 * every GPS update, so the conditional version took the whole map down to the
 * error boundary a few minutes into tracking.
 */
const ACCURACY_CIRCLE_FILTER = [
  '>',
  ['get', 'accuracy'],
  ACCURACY_CIRCLE_MIN_METERS,
] as FilterSpecification;

/**
 * The puck is an arrow while the compass has a heading and a dot otherwise,
 * switched by filters on the feature's `heading` property for the same reason
 * as ACCURACY_CIRCLE_FILTER: the compass drops in and out (calibration, a
 * magnet nearby), and a layer that comes and goes as a child re-keys its
 * siblings.
 */
const USER_ARROW_FILTER = ['has', 'heading'] as FilterSpecification;
const USER_DOT_FILTER = ['!', ['has', 'heading']] as FilterSpecification;
/**
 * The arrow PNG is 96 px with the arrow ~76 px tall (outline included), so this
 * draws it ~23 pt long: a little larger than the 16 pt dot, so its point reads.
 */
const USER_ARROW_ICON_SIZE = 0.3;
/** How faint the puck draws while its fix is stale or vague. */
const PUCK_STALE_OPACITY = 0.45;

/** The navigation overlay's lines and points, by geometry. */
const NAV_LINE_FILTER = ['==', ['geometry-type'], 'LineString'] as FilterSpecification;
const NAV_POINT_FILTER = ['==', ['geometry-type'], 'Point'] as FilterSpecification;

/** Waypoints cluster only at/below this zoom (unreadable overview levels). */
const WAYPOINT_CLUSTER_MAX_ZOOM = 10;
/** Individual waypoint labels appear at/above this zoom (above the cluster ceiling). */
const WAYPOINT_LABEL_MIN_ZOOM = 11;

/**
 * POIs draw only at/above this zoom. They are unclustered — a cluster bubble
 * would compete with the waypoint clusters at exactly the zooms where the two
 * are hardest to tell apart — so "not drawn" is the whole overview strategy for
 * the 459 POIs a trail like Heysen carries.
 */
const POI_MIN_ZOOM = 11;
/** POI labels appear two zooms later than the markers, once there is room. */
const POI_LABEL_MIN_ZOOM = 13;

/**
 * Marker badge geometry, in screen px. The badge grew from the old Ø13 dot to
 * Ø23 (radius + ring) so a glyph fits inside it and still reads at arm's length
 * in sunlight; the tap target is the source hitbox below, not this.
 */
const MARKER_RADIUS = 9;
const MARKER_RING_WIDTH = 2.5;
/** Favorites keep their pink ring, one size up so a star stands out. */
const FAVORITE_MARKER_RADIUS = 11;
const FAVORITE_MARKER_RING_WIDTH = 3.5;
/**
 * The plan-stop ring sits OUTSIDE the badge: a hollow circle a few pixels wider
 * than the marker it belongs to, drawn under it so the badge and its glyph stay
 * exactly as they are. A ring rather than a colour swap because a stop is a
 * statement about a place, not a different kind of place — the hut is still a
 * hut when you decide to sleep there.
 */
const PLAN_STOP_RING_RADIUS = 13;
const PLAN_STOP_FAVORITE_RING_RADIUS = 15;
const PLAN_STOP_RING_WIDTH = 2.5;
/**
 * Icon scale for the 96 px glyph PNGs. 0.165 lands the glyph's ~76 px content
 * box at ~12.5 px on screen, whose diagonal just fits inside the Ø18 white
 * badge — bigger and the corners of the wider glyphs spill over the ring.
 */
const MARKER_ICON_SIZE = 0.165;

/**
 * POI badge geometry. Smaller disc, thinner ring and a slightly smaller glyph
 * than a curated waypoint's: on a screen holding both, the difference in weight
 * is what says "this one is an uncurated lead". Kept above ~Ø14 so the glyph
 * inside is still identifiable at arm's length.
 */
const POI_MARKER_RADIUS = 7;
const POI_MARKER_RING_WIDTH = 1.5;
const POI_MARKER_OPACITY = 0.9;
const POI_ICON_SIZE = 0.13;
/**
 * Placement priority for the POI labels. MapLibre places lower sort keys first,
 * and a symbol that is placed keeps its spot, so a positive key puts POI labels
 * behind everything drawn at the default 0 — and `textOptional` then lets a POI
 * keep its glyph while dropping the label that could not fit.
 */
const POI_LABEL_SORT_KEY = 10;

const CLUSTER_FILTER = ['has', 'point_count'] as FilterSpecification;
const INDIVIDUAL_FILTER = ['!', ['has', 'point_count']] as FilterSpecification;
/** An unclustered marker that is a stop of the plan (see `plannedStopIds`). */
const PLANNED_STOP_FILTER = [
  'all',
  ['!', ['has', 'point_count']],
  ['==', ['get', 'plannedStop'], true],
] as FilterSpecification;

/**
 * What an overlay source is fed when it has nothing to draw. Sources are never
 * unmounted for being empty: a source mounted later lands on top of the style,
 * whatever its place in the JSX (see the header).
 */
const EMPTY_COLLECTION: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

const CAMERA_PADDING = { top: 48, right: 32, bottom: 48, left: 32 };

/** Plain viewport corners handed across the pane boundary — panes and
 * guide-focus never see MapLibre's [west, south, east, north] tuples. */
export type ViewportBounds = { ne: [number, number]; sw: [number, number] };

export interface GuideMapHandle {
  /** Re-fit the camera to the full trail bounds. */
  recenter: () => void;
  /**
   * Centre on the current GPS position, zoomed in to at least
   * `CENTER_ON_ME_ZOOM` (no-op without one). One-shot: the follow mode is the
   * pane's and is left alone.
   */
  centerOnMe: () => void;
  /** Fit the camera to an arbitrary box — how a focus window reaches the map. */
  fitBounds: (bounds: ViewportBounds) => void;
  /** Centre on a place, zooming in to at least street level (never out). */
  showPoint: (lat: number, lon: number) => void;
  /** Turn the map back to north up, where it is. */
  northUp: () => void;
}

/**
 * The least zoom "Centre on my location" lands at: about 2.4 m a point at
 * mid-latitudes, close enough to see the path and the ground around the arrow.
 */
export const CENTER_ON_ME_ZOOM = 16;

/** The least zoom "Show on map" lands at — the web viewer's figure. */
const SHOW_POINT_MIN_ZOOM = 14;

export interface GuideMapProps {
  trailId: string;
  /**
   * Tile-pack directory to read offline tiles from. Equal to `trailId` for a
   * bundled guide and for an import's own corridor pack; an import inside a
   * bundled trail's coverage borrows that trail's pack, so the two differ there
   * (see `services/offline-pack-resolver`). Defaults to `trailId`.
   */
  tilePackId?: string;
  /** Which base map to render; also the map's remount key. */
  styleSource: MapStyleSource;
  /**
   * The background map the hiker picked: `'nz-topo50'` draws NZ Topo50 over
   * the base map (online in place of it). Only a New Zealand guide passes it;
   * part of the remount key. Default `'default'`.
   */
  basemap?: MapBasemap;
  /**
   * Whether the trail's vector pack is to be mounted. Default: when
   * `styleSource` is `'offline'`. False when the map is offline only for
   * downloaded NZ Topo50 section packs (`map-style` `planBaseMap`).
   */
  vectorPack?: boolean;
  /**
   * The trail's NZ Topo50 section packs, and which of them to draw (complete,
   * not being rewritten). Only with `basemap` `'nz-topo50'`.
   */
  topo50?: { sections: readonly NzTopo50SectionPack[]; packIds: readonly string[] };
  /**
   * Whether the phone has a connection: the online NZ Topo50 layer is only
   * drawn then. Default true.
   */
  online?: boolean;
  /** Main-track display points for the trail polyline. */
  displayPoints: LatLon[];
  /**
   * Places the route stops and resumes somewhere else (a ferry, an unbridged
   * river). Absent for every trail whose route is continuous. Indexed against
   * `displayPoints`.
   */
  breaks?: RouteBreak[];
  /**
   * The trail's off-track sections (`TrailJson.offTrackSections`), in the km of
   * `displayPoints`: drawn as dashes inside the main track. Read loosely; absent
   * or empty draws none, with the source still mounted.
   */
  offTrackSections?: unknown;
  /** Alternate routes (dashed overlay). */
  alternates?: MapVariant[];
  /**
   * Feature ids (`variantFeatureId`) of the alternates the hiker's plan takes:
   * drawn solid as the trail rather than dashed. Absent when it takes none.
   */
  takenAlternateIds?: ReadonlySet<string>;
  /**
   * The main route those alternates bypass, as km ranges along
   * `displayPoints`: drawn dashed rather than as the trail.
   */
  bypassedKm?: readonly (readonly [number, number])[];
  /**
   * The resupply legs (`@lib/route-ranges` `rangeLines` over the route as the
   * plan walks it), drawn as coloured bands under the track, numbered as the
   * resupply screen numbers them. Absent or null draws none: the layers
   * sheet's "Resupply legs" switch is off, or there is nothing to plan.
   */
  resupplyLegs?: readonly LegLineInput[] | null;
  /** Side trips (dashed overlay). */
  sideTrips?: MapVariant[];
  /**
   * Alternative trail ends: one junction on the main line, and a free end where
   * a marker is drawn. Dash-dot in the alternate's violet.
   */
  termini?: MapVariant[];
  /** Waypoint markers. */
  waypoints?: MapWaypoint[];
  /**
   * OpenStreetMap points of interest to draw, already filtered (duplicates of
   * curated waypoints and switched-off categories are gone by here — see the
   * guide's `useVisiblePois`). Absent or empty draws none: the source stays
   * mounted with an empty collection, as every overlay source does (see the
   * module header).
   */
  pois?: MapPoi[];
  /** Current GPS position — draws the user-location puck when present. */
  currentPosition?: { lat: number; lon: number } | null;
  /** GPS accuracy in metres — sizes the puck's accuracy circle. */
  accuracy?: number | null;
  /**
   * Direction the phone is facing, degrees clockwise from north. Present, the
   * puck is an arrow pointing that way; null or absent, a dot.
   */
  heading?: number | null;
  /** The fix is older or vaguer than the hiker's limits: the puck is dimmed. */
  puckStale?: boolean;
  /**
   * Keep the camera on the fix ('follow'), turned so the heading is up
   * ('heading-up'); null or absent leaves the camera to the hiker.
   */
  followMode?: 'follow' | 'heading-up' | null;
  /** The hiker moved the camera by hand (pan, pinch, rotate). */
  onUserPan?: () => void;
  /**
   * The navigation tools' lines and points (`nav-overlay`), each feature with
   * a `kind`. Absent draws none; the source stays mounted either way.
   */
  navOverlay?: GeoJSON.FeatureCollection | null;
  /** Starred waypoint ids — enlarged and ringed in the favorite color. */
  favoriteIds?: ReadonlySet<string>;
  /**
   * Waypoint ids the hiker has planned as resupply stops (see the guide's
   * `usePlannedResupplyIds`). Ringed like a favourite but in the planned
   * colour, and they win where a waypoint is both. Absent until a plan exists,
   * which is deliberately different from an empty set.
   */
  plannedResupplyIds?: ReadonlySet<string>;
  /**
   * Waypoint ids that are stops of the hiker's plan — ringed so the nights they
   * have chosen are visible on the map they are walking. Absent or empty draws
   * no ring layer at all, which is the case for every guide with no plan.
   */
  plannedStopIds?: ReadonlySet<string>;
  /**
   * Aggregated water status per bundled waypoint id (see the guide's
   * `useWaterStatus`). Tints a water source's marker ring by its status; markers
   * without an entry keep their category ring.
   */
  waterStatusById?: WaterStatusLookup;
  /** Tapped waypoint's stable id. */
  onWaypointTap?: (id: string) => void;
  /**
   * Tapped POI's route key (`"node-123"`, see `poiRouteKey`) — the form the POI
   * detail route takes as a param. Omit to leave the POI markers inert.
   */
  onPoiTap?: (routeKey: string) => void;
  /**
   * Tapped variant's feature id ("alternate-2" / "side-trip-0", see
   * variantFeatureId). Omit to leave the variant lines inert.
   */
  onVariantTap?: (id: string) => void;
  /** Variant feature id to highlight (the one whose info card is open). */
  selectedVariantId?: string | null;
  /**
   * A tap that hit no overlay. Only fires outside builder mode (where every tap
   * is a route point instead) — used to dismiss the variant selection.
   */
  onBackgroundPress?: () => void;
  /**
   * The way walked in to the off-route place the map was last asked to show
   * (`[lat, lon]`, junction → place), drawn dotted. Null or omitted draws none.
   */
  accessPath?: readonly (readonly [number, number])[] | null;
  /**
   * The breadcrumb being recorded (`[lat, lon]`, oldest first), drawn dotted
   * in the GPS blue. Null or omitted draws none; the source stays mounted.
   */
  breadcrumb?: readonly (readonly [number, number])[] | null;
  /**
   * Custom-route overlay (the active saved route, or the in-progress builder
   * route). Mixed geometry: LineString features (`straight` property → dashed)
   * for legs, plus optional Point features (route vertices) for the builder.
   */
  routeOverlay?: GeoJSON.FeatureCollection;
  /** In builder mode, map taps report a coordinate via `onMapPress`. */
  builderMode?: boolean;
  /** A raw map tap (lat/lon) while in builder mode. */
  onMapPress?: (lat: number, lon: number) => void;
  /** A long-press anywhere on the map (lat/lon) — adds a hiker waypoint there. */
  onMapLongPress?: (lat: number, lon: number) => void;
  /**
   * Reports what actually mounted each time the style is resolved, so the pane
   * can surface a degraded basemap to the user. Fired on every resolution,
   * including the healthy one (so a fixed map clears any banner).
   */
  onStyleResolved?: (resolution: MapStyleResolution) => void;
  /**
   * The viewport, reported once the camera settles (MapLibre's
   * `onRegionDidChange` — the idle event, not the per-frame one). This is what
   * lets the pane translate "where the user was looking" into a km range when
   * they switch panes; nothing here re-renders on it.
   */
  onVisibleBoundsChange?: (bounds: ViewportBounds) => void;
  /**
   * The camera's zoom and centre latitude, on every frame it moves and again
   * when it settles — what the scale bar is drawn from. Held in a ref like
   * `onVisibleBoundsChange`, so a fresh closure never re-renders the map.
   */
  onCameraChange?: (zoom: number, latitude: number) => void;
}

// Route-overlay layer filters: split the single mixed GeoJSONSource into
// on-trail spans (solid), straight/off-trail legs (dashed), and builder
// vertices (dots) by geometry type + the `straight` property.
const ROUTE_SPAN_FILTER = [
  'all',
  ['==', ['geometry-type'], 'LineString'],
  ['!=', ['get', 'straight'], true],
] as FilterSpecification;
const ROUTE_STRAIGHT_FILTER = [
  'all',
  ['==', ['geometry-type'], 'LineString'],
  ['==', ['get', 'straight'], true],
] as FilterSpecification;
const ROUTE_VERTEX_FILTER = ['==', ['geometry-type'], 'Point'] as FilterSpecification;
/** Alternates the plan does not take (`buildVariantCollection`'s `taken`). */
const UNTAKEN_FILTER = ['!=', ['get', 'taken'], true] as FilterSpecification;

// --- Track paint --------------------------------------------------------------
// The three track classes: main = solid red over a casing, alternates =
// long-dashed violet, side trips = finely dotted teal (see trackColors in
// map-style for the palette and the hue budget). Built once per theme at module
// level rather than per render — nothing here depends on props, and a stable
// object identity per theme keeps MapLibre from re-painting the layers.

/**
 * Hit slop around the touch point for the variant sources (±22 px). MapLibre RN
 * 11 takes the hitbox as edge insets rather than v10's {width, height} box, so
 * these are the half-extents of the same 44 x 44 target.
 */
const VARIANT_HITBOX = { top: 22, right: 22, bottom: 22, left: 22 };
/** Waypoint markers are bigger now, so their hitbox grew with them. */
const WAYPOINT_HITBOX = { top: 22, right: 22, bottom: 22, left: 22 };
/** POI badges are smaller than waypoints, but a thumb is not — same target. */
const POI_HITBOX = { top: 22, right: 22, bottom: 22, left: 22 };

/**
 * Invisible fat line over each variant, purely as a tap target: a 3 px dotted
 * spur is impossible to hit precisely with a thumb. The source's hitbox already
 * adds slop around the touch point, and this widens the *line* the query tests
 * against — MapLibre buffers a line's query geometry by its rendered width, and
 * `line-opacity: 0` suppresses drawing without removing the feature from the
 * index the tap query walks.
 */
const VARIANT_HIT_WIDTH = 20;

/**
 * Halo drawn under the selected variant's dashes while its info card is open —
 * wide, solid, and semi-transparent, so the dash pattern still reads on top and
 * the highlight cannot be mistaken for a different track class.
 */
function variantHighlightStyle(color: string, baseWidth: number) {
  return {
    lineColor: color,
    lineWidth: trackWidthExpression(baseWidth * 3) as unknown as number,
    lineOpacity: 0.4,
    lineCap: 'round' as const,
    lineJoin: 'round' as const,
  };
}

function buildTrackStyles(theme: MapTheme) {
  const track = trackColors(theme);
  return {
    /** Outline (light) or soft glow (dark) under the main track. */
    mainCasing: {
      lineColor: track.mainCasing,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.mainCasing) as unknown as number,
      lineOpacity: 0.8,
      lineCap: 'round' as const,
      lineJoin: 'round' as const,
    },
    main: {
      lineColor: track.main,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.main) as unknown as number,
      lineOpacity: 1,
      lineCap: 'round' as const,
      lineJoin: 'round' as const,
    },
    alternate: {
      lineColor: track.alternate,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.alternate) as unknown as number,
      lineOpacity: 1,
      lineCap: 'butt' as const,
      lineJoin: 'round' as const,
      lineDasharray: TRACK_DASH.alternate as unknown as number[],
    },
    sideTrip: {
      lineColor: track.sideTrip,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.sideTrip) as unknown as number,
      lineOpacity: 1,
      lineCap: 'round' as const,
      lineJoin: 'round' as const,
      lineDasharray: TRACK_DASH.sideTrip as unknown as number[],
    },
    variantHit: {
      lineColor: track.alternate,
      lineWidth: VARIANT_HIT_WIDTH,
      lineOpacity: 0,
      lineCap: 'round' as const,
      lineJoin: 'round' as const,
    },
    terminus: {
      lineColor: track.alternate,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.terminus) as unknown as number,
      lineOpacity: 1,
      lineCap: 'butt' as const,
      lineJoin: 'round' as const,
      lineDasharray: TRACK_DASH.terminus as unknown as number[],
    },
    /** A resupply leg's band: coloured per feature (`buildResupplyLegCollection`). */
    resupplyLeg: {
      lineColor: ['get', 'color'] as unknown as string,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.resupplyLeg) as unknown as number,
      lineOpacity: 0.6,
      lineCap: 'butt' as const,
      lineJoin: 'round' as const,
    },
    /** Main route bypassed by an alternate the plan takes. */
    bypassed: {
      lineColor: track.main,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.alternate) as unknown as number,
      lineOpacity: 0.6,
      lineCap: 'butt' as const,
      lineJoin: 'round' as const,
      lineDasharray: TRACK_DASH.alternate as unknown as number[],
    },
    alternateHighlight: variantHighlightStyle(track.alternate, TRACK_WIDTHS.alternate),
    sideTripHighlight: variantHighlightStyle(track.sideTrip, TRACK_WIDTHS.sideTrip),
    terminusHighlight: variantHighlightStyle(track.alternate, TRACK_WIDTHS.terminus),
    accessCasing: {
      lineColor: track.mainCasing,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.accessCasing) as unknown as number,
      lineOpacity: 0.7,
      lineCap: 'round' as const,
      lineJoin: 'round' as const,
    },
    access: {
      lineColor: track.main,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.access) as unknown as number,
      lineOpacity: 1,
      lineCap: 'round' as const,
      lineJoin: 'round' as const,
      lineDasharray: TRACK_DASH.access as unknown as number[],
    },
    /** Off-track sections (`@lib/off-track`): dashes inside the main track. */
    offTrack: {
      lineColor: track.offTrack,
      lineWidth: trackWidthExpression(TRACK_WIDTHS.offTrack) as unknown as number,
      lineOpacity: 1,
      lineCap: 'butt' as const,
      lineJoin: 'round' as const,
      lineDasharray: TRACK_DASH.offTrack as unknown as number[],
    },
  };
}

const TRACK_STYLES: Record<MapTheme, ReturnType<typeof buildTrackStyles>> = {
  light: buildTrackStyles('light'),
  dark: buildTrackStyles('dark'),
};

/** Matches only the selected variant; matches nothing when none is selected. */
function selectedVariantFilter(selectedVariantId: string | null | undefined): FilterSpecification {
  return ['==', ['get', 'id'], selectedVariantId ?? ''] as FilterSpecification;
}

export const GuideMap = memo(
  forwardRef<GuideMapHandle, GuideMapProps>(function GuideMap(
    {
      trailId,
      tilePackId,
      styleSource,
      basemap = 'default',
      vectorPack,
      topo50,
      online = true,
      displayPoints,
      breaks,
      offTrackSections,
      alternates,
      takenAlternateIds,
      bypassedKm,
      resupplyLegs,
      sideTrips,
      termini,
      waypoints,
      plannedStopIds,
      pois,
      currentPosition,
      accuracy,
      heading,
      puckStale,
      followMode,
      onUserPan,
      navOverlay,
      favoriteIds,
      plannedResupplyIds,
      waterStatusById,
      onWaypointTap,
      onPoiTap,
      onVariantTap,
      selectedVariantId,
      onBackgroundPress,
      accessPath,
      breadcrumb,
      routeOverlay,
      builderMode,
      onMapPress,
      onMapLongPress,
      onStyleResolved,
      onVisibleBoundsChange,
      onCameraChange,
    },
    ref,
  ) {
    const { colors, isDark } = useTheme();
    // The map's own palette: which base style is fetched, which ink the tracks,
    // markers and labels are drawn in, and (with the source) the remount key.
    const mapTheme: MapTheme = isDark ? 'dark' : 'light';
    const trackStyles = TRACK_STYLES[mapTheme];
    const ink = mapInk(mapTheme);
    const cameraRef = useRef<CameraRef>(null);

    // Held in a ref so a parent re-rendering with a new callback identity does
    // not re-run style resolution (which would remount the native map).
    const onStyleResolvedRef = useRef(onStyleResolved);
    onStyleResolvedRef.current = onStyleResolved;

    // Resolve the concrete style object before mounting the map, and remember
    // which source it actually came from. `styleSource` is only the *request*:
    // an offline request whose pack is damaged resolves online, and everything
    // downstream (label font, remount key) must follow what mounted, not what
    // was asked for — otherwise we hand the online Noto Sans glyph server a
    // request for Open Sans and every label renders as an empty box.
    // `theme` records which palette the style was built for. The theme is
    // read during render but resolution runs in an effect, so on a flip there
    // is one render where `mapTheme` is already new while `resolved` still
    // holds the old theme's style — mounting that under the new remount key
    // would flash the old basemap (and cost an extra native map init) before
    // the re-resolved style arrives. That render shows the spinner instead.
    // `view` is where the new map mounts: the last settled camera, so a remount
    // keeps the hiker's place (see `lastViewRef` below).
    const [resolved, setResolved] = useState<{
      style: object;
      source: MapStyleSource;
      theme: MapTheme;
      basemap: MapBasemap;
      view: InitialViewState | null;
      /** The Topo50 layers in the style (`OfflineStyleResult.topo50Key`). */
      topo50Key: string;
      /** The request this style answers (`requestKey` below). */
      requestKey: string;
    } | null>(null);
    // The offline tiles may belong to a *different* trail than this guide (an
    // import borrowing a bundled pack), so style resolution keys on the pack,
    // never on the route's trailId.
    const packId = tilePackId ?? trailId;

    // The last settled camera and the route it was over. Every switch of style
    // (theme, background map, pack, or the network coming and going under
    // NZ Topo50) remounts the native map, and a remount at the route's bounds
    // would throw away where the hiker had zoomed to: the new map mounts here
    // instead. A view over another route (the guide changed) is not reused.
    const lastViewRef = useRef<{ points: unknown; view: InitialViewState } | null>(null);
    const pointsRef = useRef<unknown>(displayPoints);
    pointsRef.current = displayPoints;
    const settledView = (): InitialViewState | null => {
      const last = lastViewRef.current;
      return last && last.points === pointsRef.current ? last.view : null;
    };

    const useVectorPack = vectorPack ?? styleSource === 'offline';
    // Strings, so the effect below re-runs on what the arrays say rather than
    // on their identity.
    const topo50Sections = topo50?.sections;
    const topo50SectionsKey = (topo50Sections ?? []).map((s) => s.packId).join(',');
    const topo50PackIdsKey = (topo50?.packIds ?? []).join(',');
    // Everything the style depends on beyond theme and basemap: a render whose
    // request moved on shows the spinner rather than the last request's style.
    const requestKey = [
      packId,
      styleSource,
      useVectorPack,
      topo50SectionsKey,
      topo50PackIdsKey,
      // Connectivity only changes the style when Topo50 is picked; any other
      // map must not remount each time the signal comes and goes.
      basemap === 'nz-topo50' && online,
    ].join('|');
    useEffect(() => {
      let cancelled = false;
      setResolved(null);
      const topo50PackIds = topo50PackIdsKey ? topo50PackIdsKey.split(',') : [];

      const resolve = async (): Promise<{
        style: object;
        resolution: MapStyleResolution;
        topo50Key: string;
      }> => {
        if (styleSource === 'offline') {
          const offline = await tileManager.getOfflineStyle(
            useVectorPack ? packId : null,
            mapTheme,
            { basemap, online, topo50Sections, topo50PackIds },
          );
          if (offline) {
            return {
              style: offline.style,
              topo50Key: offline.topo50Key,
              resolution: {
                requested: 'offline',
                resolved: 'offline',
                contoursDropped: offline.contoursDropped,
                fallback: false,
                reason: offline.reason,
                basemap,
                topo50: offline.topo50,
              },
            };
          }
          // Pack missing or damaged between the store read and here — the map
          // goes online, and says so.
          return {
            style: await getOnlineMapStyle(mapTheme, basemap, trailId),
            topo50Key: '',
            resolution: {
              requested: 'offline',
              resolved: 'online',
              contoursDropped: false,
              fallback: false,
              basemap,
              topo50: basemap === 'nz-topo50' ? 'online' : null,
            },
          };
        }
        return {
          style: await getOnlineMapStyle(mapTheme, basemap, trailId),
          topo50Key: '',
          resolution: {
            requested: 'online',
            resolved: 'online',
            contoursDropped: false,
            fallback: false,
            basemap,
            topo50: basemap === 'nz-topo50' ? 'online' : null,
          },
        };
      };

      resolve()
        .then(({ style, resolution, topo50Key }) => {
          if (cancelled) return;
          setResolved({
            style,
            source: resolution.resolved,
            theme: mapTheme,
            basemap,
            view: settledView(),
            topo50Key,
            requestKey,
          });
          onStyleResolvedRef.current?.(resolution);
        })
        .catch((error) => {
          console.warn('Failed to resolve map style; using fallback:', error);
          if (cancelled) return;
          // The bare fallback style ships no glyphs at all, so 'online' here is
          // only about keeping the label stack on a defined value.
          setResolved({
            style: fallbackMapStyle(mapTheme),
            source: 'online',
            theme: mapTheme,
            basemap,
            view: settledView(),
            topo50Key: '',
            requestKey,
          });
          onStyleResolvedRef.current?.({
            requested: styleSource,
            resolved: 'online',
            contoursDropped: false,
            fallback: true,
            reason: error instanceof Error ? error.message : String(error),
            basemap,
            topo50: null,
          });
        });

      return () => {
        cancelled = true;
      };
      // The keys stand for `topo50` and the pack ids (see above).
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [requestKey, mapTheme, basemap]);

    const resolvedSource = resolved?.source ?? styleSource;
    const labelFont = useMemo(() => labelFontForSource(resolvedSource), [resolvedSource]);

    // --- GeoJSON sources ---------------------------------------------------
    // A plan that takes an alternate walks only part of the main line: the
    // rest is drawn dashed, as the web plan page does.
    const plannedLines = useMemo(
      () =>
        bypassedKm && bypassedKm.length > 0
          ? buildPlannedTrailLines(displayPoints as KmLatLon[], breaks, bypassedKm)
          : null,
      [displayPoints, breaks, bypassedKm],
    );
    const trailLine = useMemo(
      () => (plannedLines ? plannedLines.walked : buildTrailLine(displayPoints, breaks)),
      [plannedLines, displayPoints, breaks],
    );
    const routeBreakCollection = useMemo(
      () => buildRouteBreakCollection(displayPoints, breaks),
      [displayPoints, breaks],
    );
    const offTrackCollection = useMemo(
      () => buildOffTrackCollection(displayPoints as KmLatLon[], breaks, offTrackSections),
      [displayPoints, breaks, offTrackSections],
    );
    const resupplyLegCollection = useMemo(
      () =>
        resupplyLegs && resupplyLegs.length > 0
          ? buildResupplyLegCollection(resupplyLegs, resupplyLegColors(mapTheme))
          : null,
      [resupplyLegs, mapTheme],
    );
    const accessCollection = useMemo(() => buildAccessPathCollection(accessPath), [accessPath]);
    const breadcrumbCollection = useMemo(() => buildBreadcrumbCollection(breadcrumb), [breadcrumb]);
    const alternatesCollection = useMemo(
      () => buildVariantCollection(alternates ?? [], 'alternate', takenAlternateIds),
      [alternates, takenAlternateIds],
    );
    const sideTripsCollection = useMemo(
      () => buildVariantCollection(sideTrips ?? [], 'side-trip'),
      [sideTrips],
    );
    const terminiCollection = useMemo(
      () => buildVariantCollection(termini ?? [], 'terminus'),
      [termini],
    );
    const terminusEndCollection = useMemo(
      () => buildTerminusEndCollection(termini ?? []),
      [termini],
    );
    const takenAlternatesCollection = useMemo(
      () => ({
        ...alternatesCollection,
        features: alternatesCollection.features.filter((f) => f.properties?.taken === true),
      }),
      [alternatesCollection],
    );
    const highlightFilter = useMemo(
      () => selectedVariantFilter(selectedVariantId),
      [selectedVariantId],
    );
    const untakenHighlightFilter = useMemo(
      () => ['all', highlightFilter, UNTAKEN_FILTER] as FilterSpecification,
      [highlightFilter],
    );
    const waypointCollection = useMemo(
      () =>
        buildWaypointCollection(
          waypoints ?? [],
          (type) => waypointColor(type, colors),
          favoriteIds,
          waterStatusById,
          plannedResupplyIds,
          plannedStopIds,
        ),
      [waypoints, colors, favoriteIds, waterStatusById, plannedResupplyIds, plannedStopIds],
    );

    // No plan, no layer: the common case is a guide nobody has planned, and an
    // empty filter layer is still a layer MapLibre walks on every frame.
    const hasPlannedStops = (plannedStopIds?.size ?? 0) > 0;

    const poiCollection = useMemo(
      () => buildPoiCollection(pois ?? [], (category) => poiColor(category, colors)),
      [pois, colors],
    );

    // --- User-location puck ------------------------------------------------
    const userLocationFeature = useMemo(
      () =>
        currentPosition
          ? buildUserLocationGeoJSON(
              currentPosition.lat,
              currentPosition.lon,
              accuracy ?? null,
              heading ?? null,
            )
          : null,
      [currentPosition, accuracy, heading],
    );
    // Metres-per-pixel varies with cos(latitude), which moves well under 1 %
    // across a tenth of a degree: rounded, so a walking fix does not rebuild the
    // circle's style (and restyle the layer) on every update.
    const accuracyLat = Math.round((currentPosition?.lat ?? -33) * 10) / 10;
    const accuracyRadius = useMemo(
      () => accuracyCircleRadiusExpression(accuracyLat),
      [accuracyLat],
    );

    // --- Camera ------------------------------------------------------------
    const bounds = useMemo(() => trailCameraBounds(displayPoints), [displayPoints]);

    const cameraInitialViewState = useMemo<InitialViewState>(() => {
      if (bounds) return { bounds, padding: CAMERA_PADDING };
      return { center: [135, -28], zoom: 4 };
    }, [bounds]);

    useImperativeHandle(
      ref,
      () => ({
        recenter: () => {
          if (!bounds) return;
          cameraRef.current?.fitBounds(bounds, { padding: CAMERA_PADDING, duration: 500 });
        },
        centerOnMe: () => {
          if (!currentPosition) return;
          cameraRef.current?.easeTo({
            center: [currentPosition.lon, currentPosition.lat],
            // In, never out: a hiker already closer than this stays there.
            zoom: Math.max(zoomRef.current ?? 0, CENTER_ON_ME_ZOOM),
            duration: 500,
          });
        },
        showPoint: (lat: number, lon: number) => {
          cameraRef.current?.easeTo({
            center: [lon, lat],
            zoom: Math.max(zoomRef.current ?? 0, SHOW_POINT_MIN_ZOOM),
            duration: 500,
          });
        },
        northUp: () => {
          // easeTo needs a centre: the camera's last reported one, else the fix.
          const center =
            centerRef.current ??
            (currentPosition
              ? ([currentPosition.lon, currentPosition.lat] as [number, number])
              : null);
          if (center) cameraRef.current?.easeTo({ center, bearing: 0, duration: 300 });
        },
        fitBounds: (box: ViewportBounds) => {
          cameraRef.current?.fitBounds([box.sw[0], box.sw[1], box.ne[0], box.ne[1]], {
            padding: CAMERA_PADDING,
            duration: 400,
          });
        },
      }),
      [bounds, currentPosition],
    );

    // --- Follow / heading-up ------------------------------------------------
    // The camera eases to each new fix (and, heading-up, each new heading) —
    // the heading already moves only in HEADING_STEP_DEG steps, so this is a
    // few eases a second at most while turning. Entering follow zooms in to
    // walking scale; after that the hiker's own zoom is kept.
    const followLat = currentPosition?.lat;
    const followLon = currentPosition?.lon;
    const followBearing = followMode === 'heading-up' ? (heading ?? null) : null;
    const wasFollowingRef = useRef(false);
    useEffect(() => {
      if (!followMode || followLat == null || followLon == null) {
        wasFollowingRef.current = false;
        return;
      }
      const entering = !wasFollowingRef.current;
      wasFollowingRef.current = true;
      cameraRef.current?.easeTo({
        center: [followLon, followLat],
        ...(entering ? { zoom: Math.max(zoomRef.current ?? 0, 15) } : {}),
        ...(followMode === 'heading-up'
          ? followBearing != null
            ? { bearing: followBearing }
            : {}
          : { bearing: 0 }),
        duration: entering ? 500 : 300,
      });
    }, [followMode, followLat, followLon, followBearing]);

    const onUserPanRef = useRef(onUserPan);
    onUserPanRef.current = onUserPan;
    const handleRegionWillChange = useCallback(
      (event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
        if (event?.nativeEvent?.userInteraction) onUserPanRef.current?.();
      },
      [],
    );

    // Viewport reporting. The callback is held in a ref so a parent that hands
    // us a fresh closure never re-renders the native map, and the payload is
    // reduced to plain corners so nothing downstream knows about MapLibre.
    const onVisibleBoundsChangeRef = useRef(onVisibleBoundsChange);
    onVisibleBoundsChangeRef.current = onVisibleBoundsChange;
    const onCameraChangeRef = useRef(onCameraChange);
    onCameraChangeRef.current = onCameraChange;
    // The last zoom the camera reported, so "Show on map" never zooms out.
    const zoomRef = useRef<number | null>(null);
    /** The camera's last reported centre ([lon, lat]), for `northUp`. */
    const centerRef = useRef<[number, number] | null>(null);
    const reportCamera = useCallback((event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
      const zoom = event?.nativeEvent?.zoom;
      const latitude = event?.nativeEvent?.center?.[1];
      if (typeof zoom === 'number') zoomRef.current = zoom;
      const center = event?.nativeEvent?.center;
      if (center && typeof center[0] === 'number' && typeof center[1] === 'number') {
        centerRef.current = [center[0], center[1]];
      }
      if (typeof zoom !== 'number' || typeof latitude !== 'number') return;
      onCameraChangeRef.current?.(zoom, latitude);
    }, []);
    const handleRegionDidChange = useCallback(
      (event: NativeSyntheticEvent<ViewStateChangeEvent>) => {
        reportCamera(event);
        const v = event?.nativeEvent;
        if (v && Array.isArray(v.center) && typeof v.zoom === 'number') {
          lastViewRef.current = {
            points: pointsRef.current,
            view: {
              center: v.center,
              zoom: v.zoom,
              bearing: typeof v.bearing === 'number' ? v.bearing : 0,
              pitch: typeof v.pitch === 'number' ? v.pitch : 0,
            },
          };
        }
        // v11: the idle event carries the viewport directly as
        // bounds = [west, south, east, north] (was a GeoJSON feature in v10).
        const b = event?.nativeEvent?.bounds;
        if (!b || b.length < 4) return;
        const [west, south, east, north] = b;
        onVisibleBoundsChangeRef.current?.({ ne: [east, north], sw: [west, south] });
      },
      [reportCamera],
    );

    // --- Layer paint (data-driven marker colors; track paint is module-level) --
    // Custom route overlay — a distinct warning/amber hue that reads clearly
    // above the red trail line, violet alternates, and teal side trips. On-trail
    // spans are solid and heavier than the trail; off-trail legs are dashed so
    // they are never read as trail-accurate; builder vertices are amber dots.
    const routeSpanStyle = useMemo(
      () => ({
        lineColor: colors.warning,
        lineWidth: 4,
        lineOpacity: 0.95,
        lineCap: 'round' as const,
        lineJoin: 'round' as const,
      }),
      [colors.warning],
    );

    const routeStraightStyle = useMemo(
      () => ({
        lineColor: colors.warning,
        lineWidth: 3,
        lineOpacity: 0.9,
        lineCap: 'round' as const,
        lineJoin: 'round' as const,
        lineDasharray: [1.5, 1.5],
      }),
      [colors.warning],
    );

    const routeBreakStyle = useMemo(
      () => ({
        lineColor: colors.textSecondary,
        lineWidth: 2,
        lineOpacity: 0.9,
        lineCap: 'round' as const,
        lineJoin: 'round' as const,
        lineDasharray: [2, 2],
      }),
      [colors.textSecondary],
    );

    // The distance to each point of the route being drawn.
    const routeVertexLabelStyle = useMemo(
      () => ({
        textField: ['get', 'label'] as unknown as string,
        textFont: labelFont,
        textSize: 13,
        textColor: ink.labelText,
        textHaloColor: ink.labelHalo,
        textHaloWidth: 2.5,
        textOffset: [0, -0.9] as [number, number],
        textAnchor: 'bottom' as const,
        textAllowOverlap: false,
        // Later points first, so where they crowd the newest figure shows.
        symbolSortKey: ['-', 0, ['get', 'order']] as unknown as number,
      }),
      [labelFont, ink.labelText, ink.labelHalo],
    );

    const routeVertexStyle = useMemo(
      () => ({
        circleRadius: 5,
        circleColor: colors.warning,
        circleStrokeColor: ink.stroke,
        circleStrokeWidth: 2,
      }),
      [colors.warning, ink.stroke],
    );

    // The badge: a white disc ringed in the waypoint's category color, with the
    // per-type glyph drawn over it by the icon layer below. Favorites read as a
    // data-driven `case` on the feature's `favorite` flag — one size up and
    // ringed in the theme favorite color — so a single circle layer paints both
    // states and clustering is untouched.
    //
    // Water sources with an aggregated status swap that category ring for the
    // status colour (flowing/low/dry), so a glance at the map shows which
    // sources were last reported dry. Deliberately ring-only: no extra layer, no
    // new glyph, and a starred waypoint still wins (the favorite ring is what the
    // hiker asked to see).
    //
    // A planned resupply stop outranks both: the plan is the rarer, more
    // deliberate signal, and it borrows the favourite's radius and ring width so
    // the only difference between the two is the colour.
    const waypointCircleStyle = useMemo(
      () => ({
        circleRadius: [
          'case',
          ['any', ['get', 'plannedResupply'], ['get', 'favorite']],
          FAVORITE_MARKER_RADIUS,
          MARKER_RADIUS,
        ] as unknown as number,
        circleColor: ink.badge,
        circleStrokeColor: [
          'case',
          ['get', 'plannedResupply'],
          colors.resupplyPlanned,
          ['get', 'favorite'],
          colors.waypointFavorite,
          [
            'match',
            ['get', 'waterStatus'],
            'flowing',
            colors.waterFlowing,
            'low',
            colors.waterLow,
            'dry',
            colors.waterDry,
            ['get', 'color'],
          ],
        ] as unknown as string,
        circleStrokeWidth: [
          'case',
          ['any', ['get', 'plannedResupply'], ['get', 'favorite']],
          FAVORITE_MARKER_RING_WIDTH,
          MARKER_RING_WIDTH,
        ] as unknown as number,
      }),
      [
        ink.badge,
        colors.resupplyPlanned,
        colors.waypointFavorite,
        colors.waterFlowing,
        colors.waterLow,
        colors.waterDry,
      ],
    );

    // The plan ring: hollow, one width for a plain marker and one for the
    // larger favorite badge, so it clears whichever it is drawn around.
    // `circleOpacity: 0` leaves only the stroke — a fill would hide the badge
    // this layer is drawn beneath.
    const plannedStopRingStyle = useMemo(
      () => ({
        circleRadius: [
          'case',
          ['get', 'favorite'],
          PLAN_STOP_FAVORITE_RING_RADIUS,
          PLAN_STOP_RING_RADIUS,
        ] as unknown as number,
        circleOpacity: 0,
        circleStrokeColor: planStopRing(mapTheme),
        circleStrokeWidth: PLAN_STOP_RING_WIDTH,
      }),
      [mapTheme],
    );

    // Per-type glyph over the badge. `iconAllowOverlap` + `iconIgnorePlacement`
    // keep every marker's glyph drawn (and keep symbol collision from hiding a
    // glyph while its circle stays visible); labels still collide normally.
    const waypointIconStyle = useMemo(
      () => ({
        iconImage: ['get', 'icon'] as unknown as string,
        iconSize: MARKER_ICON_SIZE,
        iconAllowOverlap: true,
        iconIgnorePlacement: true,
      }),
      [],
    );

    // The badge at a terminus's free end. A plain white disc ringed in the
    // alternate violet: same shape as a waypoint marker (this *is* a place), same
    // hue as the line it finishes, and no favorite/water branches, because it is
    // drawn from the variant rather than from the waypoint list.
    const terminusEndCircleStyle = useMemo(
      () => ({
        circleRadius: MARKER_RADIUS,
        circleColor: ink.badge,
        circleStrokeColor: trackColors(mapTheme).alternate,
        circleStrokeWidth: MARKER_RING_WIDTH,
      }),
      [ink.badge, mapTheme],
    );

    // The POI badge: the same white disc, drawn smaller and ringed thinner in
    // the category colour, and slightly translucent. Three signals at once that
    // this is an uncurated OSM lead rather than a checked waypoint — and no
    // favorite/water-status branches, because a POI can be neither.
    const poiCircleStyle = useMemo(
      () => ({
        circleRadius: POI_MARKER_RADIUS,
        circleColor: ink.badge,
        circleStrokeColor: ['get', 'color'] as unknown as string,
        circleStrokeWidth: POI_MARKER_RING_WIDTH,
        circleOpacity: POI_MARKER_OPACITY,
      }),
      [ink.badge],
    );

    const poiIconStyle = useMemo(
      () => ({
        iconImage: ['get', 'icon'] as unknown as string,
        iconSize: POI_ICON_SIZE,
        iconAllowOverlap: true,
        iconIgnorePlacement: true,
      }),
      [],
    );

    // POI labels give way to waypoint labels (sort key) and to each other
    // (`textOptional` drops the text, not the glyph, when it cannot be placed),
    // so a dense town never turns into a wall of OSM names.
    const poiLabelStyle = useMemo(
      () => ({
        textField: ['get', 'name'] as unknown as string,
        textFont: labelFont,
        textSize: 11,
        textColor: ink.labelText,
        textHaloColor: ink.labelHalo,
        textHaloWidth: 2.5,
        // In ems against the 11 px text; clears the smaller POI badge.
        textOffset: [0, 1.4] as [number, number],
        textAnchor: 'top' as const,
        textMaxWidth: 13,
        textOptional: true,
        textAllowOverlap: false,
        symbolSortKey: POI_LABEL_SORT_KEY,
      }),
      [labelFont, ink.labelText, ink.labelHalo],
    );

    const clusterCircleStyle = useMemo(
      () => ({
        circleColor: colors.accent,
        circleOpacity: 0.85,
        circleRadius: ['step', ['get', 'point_count'], 14, 10, 18, 25, 22] as unknown as number,
        circleStrokeColor: ink.stroke,
        circleStrokeWidth: 2,
      }),
      [colors.accent, ink.stroke],
    );

    const clusterCountStyle = useMemo(
      () => ({
        textField: ['get', 'point_count_abbreviated'] as unknown as string,
        textFont: labelFont,
        textSize: 12,
        textColor: colors.accentText,
        textAllowOverlap: true,
      }),
      [labelFont, colors.accentText],
    );

    const labelStyle = useMemo(
      () => ({
        textField: ['get', 'name'] as unknown as string,
        textFont: labelFont,
        textSize: 13,
        textColor: ink.labelText,
        textHaloColor: ink.labelHalo,
        textHaloWidth: 2.5,
        // In ems; clears the taller badge (favorites reach 14.5 px from center).
        textOffset: [0, 1.5] as [number, number],
        textAnchor: 'top' as const,
        textMaxWidth: 15,
        textAllowOverlap: false,
      }),
      [labelFont, ink.labelText, ink.labelHalo],
    );

    // Each leg's number along its band, as the resupply screen counts them.
    const resupplyLegLabelStyle = useMemo(
      () => ({
        symbolPlacement: 'line-center' as const,
        textField: ['concat', 'Leg ', ['to-string', ['get', 'leg']]] as unknown as string,
        textFont: labelFont,
        textSize: 12,
        textColor: ink.labelText,
        textHaloColor: ink.labelHalo,
        textHaloWidth: 2.5,
        textAllowOverlap: false,
        textOptional: true,
      }),
      [labelFont, ink.labelText, ink.labelHalo],
    );

    // The breadcrumb: GPS-blue dots over a casing, both always mounted (an
    // empty collection draws nothing; see ACCURACY_CIRCLE_FILTER for why a
    // layer must not come and go as a child).
    const breadcrumbCasingStyle = useMemo(
      () => ({
        lineColor: ink.stroke,
        lineWidth: trackWidthExpression(TRACK_WIDTHS.breadcrumbCasing) as unknown as number,
        lineOpacity: 0.8,
        lineCap: 'round' as const,
        lineJoin: 'round' as const,
        lineDasharray: TRACK_DASH.breadcrumb as unknown as number[],
      }),
      [ink.stroke],
    );
    const breadcrumbStyle = useMemo(
      () => ({
        lineColor: colors.gps,
        lineWidth: trackWidthExpression(TRACK_WIDTHS.breadcrumb) as unknown as number,
        lineOpacity: 1,
        lineCap: 'round' as const,
        lineJoin: 'round' as const,
        lineDasharray: TRACK_DASH.breadcrumb as unknown as number[],
      }),
      [colors.gps],
    );

    // A stale or vague fix greys and fades the puck.
    const puckColor = puckStale ? colors.textSecondary : colors.gps;
    const puckOpacity = puckStale ? PUCK_STALE_OPACITY : 1;
    const userDotStyle = useMemo(
      () => ({
        circleRadius: 6,
        circleColor: puckColor,
        circleOpacity: puckOpacity,
        circleStrokeColor: ink.stroke,
        circleStrokeWidth: 2,
        circleStrokeOpacity: puckOpacity,
      }),
      [puckColor, puckOpacity, ink.stroke],
    );

    // The facing arrow. Rotated against the map (not the screen), so it keeps
    // pointing the way the hiker faces however the map is turned; always drawn,
    // like the dot, whatever else is on the map underneath.
    const userArrowStyle = useMemo(
      () => ({
        iconImage: `user-arrow-${mapTheme}`,
        iconSize: USER_ARROW_ICON_SIZE,
        iconRotate: ['get', 'heading'] as unknown as number,
        iconRotationAlignment: 'map' as const,
        iconPitchAlignment: 'map' as const,
        iconAllowOverlap: true,
        iconIgnorePlacement: true,
        iconOpacity: puckOpacity,
      }),
      [mapTheme, puckOpacity],
    );

    // --- Navigation tools' overlay --------------------------------------------
    // One colour per tool, so two lines at once (to the trail, and to where the
    // hiker left it) read apart; all dashed, because none is a path on the ground.
    const navLineStyle = useMemo(
      () => ({
        lineColor: [
          'match',
          ['get', 'kind'],
          'to-trail',
          colors.gps,
          'to-left',
          colors.offTrail,
          'goto',
          colors.accent,
          'measure',
          colors.warning,
          colors.info,
        ] as unknown as string,
        lineWidth: 3,
        lineOpacity: 0.9,
        lineCap: 'round' as const,
        lineDasharray: [2, 1.5],
      }),
      [colors.gps, colors.offTrail, colors.accent, colors.warning, colors.info],
    );
    const navPointStyle = useMemo(
      () => ({
        circleRadius: 5,
        circleColor: [
          'match',
          ['get', 'kind'],
          'to-trail',
          colors.gps,
          'to-left',
          colors.offTrail,
          'goto',
          colors.accent,
          'measure',
          colors.warning,
          colors.info,
        ] as unknown as string,
        circleStrokeColor: ink.stroke,
        circleStrokeWidth: 2,
      }),
      [colors.gps, colors.offTrail, colors.accent, colors.warning, colors.info, ink.stroke],
    );

    const userAccuracyStyle = useMemo(
      () => ({
        circleRadius: accuracyRadius as unknown as number,
        circleColor: colors.gps,
        circleOpacity: 0.12,
        circleStrokeColor: colors.gps,
        circleStrokeOpacity: 0.35,
        circleStrokeWidth: 1,
        circlePitchAlignment: 'map' as const,
      }),
      [accuracyRadius, colors.gps],
    );

    // --- Interaction -------------------------------------------------------
    // MapLibre RN 11 bubbles a source press up to <Map onPress> unless the
    // source handler stops it. Every handler below therefore calls
    // stopPropagation() first: without it a marker or variant tap would *also*
    // run handleMapPress, which clears the variant selection the tap just made
    // (and, in builder mode, would drop a route point under the marker).
    const handleWaypointPress = useCallback(
      (event: NativeSyntheticEvent<PressEventWithFeatures>) => {
        event.stopPropagation();
        const feature = event.nativeEvent.features?.[0];
        // A cluster bubble zooms in to expand instead of selecting.
        if (feature?.properties?.point_count != null) {
          const coords =
            feature.geometry?.type === 'Point'
              ? (feature.geometry as GeoJSON.Point).coordinates
              : null;
          if (coords && coords.length >= 2 && cameraRef.current) {
            cameraRef.current.easeTo({
              center: [coords[0], coords[1]],
              zoom: WAYPOINT_CLUSTER_MAX_ZOOM + 2,
              duration: 400,
            });
          }
          return;
        }
        const id = feature?.properties?.id as string | undefined;
        if (id != null) onWaypointTap?.(id);
      },
      [onWaypointTap],
    );

    // A tapped POI. Reports the route key the feature carries, which is exactly
    // what the detail route takes as a param.
    const handlePoiPress = useCallback(
      (event: NativeSyntheticEvent<PressEventWithFeatures>) => {
        event.stopPropagation();
        const id = event.nativeEvent.features?.[0]?.properties?.id as string | undefined;
        if (id != null) onPoiTap?.(id);
      },
      [onPoiTap],
    );

    // A tapped variant line. The hit layer and the visible dashes both belong to
    // the source, so a tap can return either; both carry the same feature `id`.
    const handleVariantPress = useCallback(
      (event: NativeSyntheticEvent<PressEventWithFeatures>) => {
        event.stopPropagation();
        const id = event.nativeEvent.features?.[0]?.properties?.id as string | undefined;
        if (id != null) onVariantTap?.(id);
      },
      [onVariantTap],
    );

    // In builder mode, every map tap adds a route point (overlay selection is
    // suppressed below so taps flow through to the raw coordinate). Outside it,
    // a tap that hit no overlay is a request to clear the current selection.
    const handleMapPress = useCallback(
      (event: NativeSyntheticEvent<PressEvent> | NativeSyntheticEvent<PressEventWithFeatures>) => {
        if (!builderMode) {
          onBackgroundPress?.();
          return;
        }
        if (!onMapPress) return;
        const lngLat = event.nativeEvent.lngLat;
        if (!lngLat) return;
        const [lon, lat] = lngLat;
        onMapPress(lat, lon);
      },
      [builderMode, onMapPress, onBackgroundPress],
    );

    const handleMapLongPress = useCallback(
      (event: NativeSyntheticEvent<PressEvent>) => {
        const lngLat = event.nativeEvent.lngLat;
        if (!lngLat || !onMapLongPress) return;
        onMapLongPress(lngLat[1], lngLat[0]);
      },
      [onMapLongPress],
    );

    if (
      !resolved ||
      resolved.theme !== mapTheme ||
      resolved.basemap !== basemap ||
      resolved.requestKey !== requestKey
    ) {
      return (
        <View style={[styles.loading, { backgroundColor: colors.background }]}>
          <ActivityIndicator size="small" color={colors.accent} />
          <Text style={[styles.loadingText, { color: colors.textSecondary }]}>Loading map…</Text>
        </View>
      );
    }

    return (
      <MapLibreMap
        key={mapRemountKey(resolved.source, resolved.theme, resolved.basemap, resolved.topo50Key)}
        style={styles.map}
        mapStyle={resolved.style as StyleSpecification}
        logo={false}
        attribution={false}
        compass
        onPress={builderMode || onBackgroundPress ? handleMapPress : undefined}
        onLongPress={onMapLongPress ? handleMapLongPress : undefined}
        onRegionWillChange={onUserPan ? handleRegionWillChange : undefined}
        onRegionIsChanging={onCameraChange ? reportCamera : undefined}
        onRegionDidChange={handleRegionDidChange}
      >
        <Camera ref={cameraRef} initialViewState={resolved.view ?? cameraInitialViewState} />

        {/* Marker glyphs. Registered inside the map, so a style flip (which
            remounts the map) re-registers them with the new style. */}
        <Images images={WAYPOINT_ICON_IMAGES} />
        <Images images={USER_ARROW_IMAGES} />

        {/* Alternate routes: long-dashed violet, under the main track */}
        <GeoJSONSource
          id="guide-alternates"
          data={alternatesCollection}
          onPress={builderMode ? undefined : handleVariantPress}
          hitbox={VARIANT_HITBOX}
        >
          <Layer type="line" id="guide-alternates-hit" style={trackStyles.variantHit} />
          <Layer
            type="line"
            id="guide-alternates-highlight"
            filter={untakenHighlightFilter}
            style={trackStyles.alternateHighlight}
          />
          {/* A taken alternate stays in this source, so its hit line still
              opens its card, but is drawn with the main track below. */}
          <Layer
            type="line"
            id="guide-alternates-layer"
            filter={UNTAKEN_FILTER}
            style={trackStyles.alternate}
          />
        </GeoJSONSource>

        {/* Side trips: finely dotted teal, under the main track */}
        <GeoJSONSource
          id="guide-side-trips"
          data={sideTripsCollection}
          onPress={builderMode ? undefined : handleVariantPress}
          hitbox={VARIANT_HITBOX}
        >
          <Layer type="line" id="guide-side-trips-hit" style={trackStyles.variantHit} />
          <Layer
            type="line"
            id="guide-side-trips-highlight"
            filter={highlightFilter}
            style={trackStyles.sideTripHighlight}
          />
          <Layer type="line" id="guide-side-trips-layer" style={trackStyles.sideTrip} />
        </GeoJSONSource>

        {/* Alternative trail ends: dash-dot violet, and a badge at the free end
            so the line visibly stops somewhere rather than running out */}
        <GeoJSONSource
          id="guide-termini"
          data={terminiCollection}
          onPress={builderMode ? undefined : handleVariantPress}
          hitbox={VARIANT_HITBOX}
        >
          <Layer type="line" id="guide-termini-hit" style={trackStyles.variantHit} />
          <Layer
            type="line"
            id="guide-termini-highlight"
            filter={highlightFilter}
            style={trackStyles.terminusHighlight}
          />
          <Layer type="line" id="guide-termini-layer" style={trackStyles.terminus} />
        </GeoJSONSource>

        <GeoJSONSource
          id="guide-terminus-ends"
          data={terminusEndCollection}
          onPress={builderMode ? undefined : handleVariantPress}
          hitbox={WAYPOINT_HITBOX}
        >
          <Layer type="circle" id="guide-terminus-ends-circles" style={terminusEndCircleStyle} />
          <Layer type="symbol" id="guide-terminus-ends-icons" style={waypointIconStyle} />
          <Layer
            type="symbol"
            id="guide-terminus-ends-labels"
            minzoom={WAYPOINT_LABEL_MIN_ZOOM}
            style={labelStyle}
          />
        </GeoJSONSource>

        {/* Resupply legs, when switched on: a wide band per leg in turn-taking
            colours, under the taken alternates and the main track so the
            trail stays on top and each leg shows either side of it. */}
        {/* Always mounted (empty when off), as the bypassed line is: a source
            that comes and goes shifts its siblings' slots. */}
        <GeoJSONSource id="guide-resupply-legs" data={resupplyLegCollection ?? EMPTY_COLLECTION}>
          <Layer type="line" id="guide-resupply-legs-layer" style={trackStyles.resupplyLeg} />
          <Layer type="symbol" id="guide-resupply-legs-labels" style={resupplyLegLabelStyle} />
        </GeoJSONSource>

        {/* The main route a taken alternate bypasses: dashed in the trail's
            red, so the way "Stay on the main route" goes back to stays on the
            map without reading as the route walked. */}
        <GeoJSONSource id="guide-trail-bypassed" data={plannedLines?.bypassed ?? EMPTY_COLLECTION}>
          <Layer type="line" id="guide-trail-bypassed-layer" style={trackStyles.bypassed} />
        </GeoJSONSource>

        {/* An alternate the plan takes is the route: drawn as the trail, over
            the bypassed line, side trips and termini as the main track is.
            Its tap highlight sits between the casing and the core, where it
            shows as a halo. */}
        <GeoJSONSource id="guide-alternates-taken" data={takenAlternatesCollection}>
          <Layer type="line" id="guide-alternates-taken-casing" style={trackStyles.mainCasing} />
          <Layer
            type="line"
            id="guide-alternates-taken-highlight"
            filter={highlightFilter}
            style={trackStyles.alternateHighlight}
          />
          <Layer type="line" id="guide-alternates-taken-layer" style={trackStyles.main} />
        </GeoJSONSource>

        {/* Main trail line: white casing + solid red core, drawn last so the
            trail itself always wins where the three classes overlap */}
        <GeoJSONSource id="guide-trail-line" data={trailLine ?? EMPTY_COLLECTION}>
          <Layer type="line" id="guide-trail-line-casing" style={trackStyles.mainCasing} />
          <Layer type="line" id="guide-trail-line-layer" style={trackStyles.main} />
        </GeoJSONSource>

        {/* Off-track sections: dashes inside the main track where there is no
            formed or marked track. Always mounted (empty for most trails), as
            every overlay source is. */}
        <GeoJSONSource id="guide-off-track" data={offTrackCollection}>
          <Layer type="line" id="guide-off-track-layer" style={trackStyles.offTrack} />
        </GeoJSONSource>

        {/* Ferries, river crossings and lake links between stretches. Dashed
            and unlabelled: the trail's own "Trail ends"/"Trail resumes"
            waypoints sit at either end and carry the names. */}
        <GeoJSONSource id="guide-trail-breaks" data={routeBreakCollection}>
          <Layer type="line" id="guide-trail-breaks-layer" style={routeBreakStyle} />
        </GeoJSONSource>

        {/* The walk in to the place "Show on map" brought us to: red dots from
            the junction, above the trail line so they visibly leave it, and
            under the markers so the place's badge sits on the end. */}
        <GeoJSONSource id="guide-access-path" data={accessCollection}>
          <Layer type="line" id="guide-access-path-casing" style={trackStyles.accessCasing} />
          <Layer type="line" id="guide-access-path-layer" style={trackStyles.access} />
        </GeoJSONSource>

        {/* The breadcrumb being recorded: blue dots, above the trail and the
            walk-in path so the way back reads over both. */}
        <GeoJSONSource id="guide-breadcrumb" data={breadcrumbCollection}>
          <Layer type="line" id="guide-breadcrumb-casing" style={breadcrumbCasingStyle} />
          <Layer type="line" id="guide-breadcrumb-dots" style={breadcrumbStyle} />
        </GeoJSONSource>

        {/* Custom route overlay (active route or in-progress builder), above
            the trail line: solid on-trail spans, dashed off-trail legs, dots
            for builder vertices. */}
        <GeoJSONSource id="guide-route" data={routeOverlay ?? EMPTY_COLLECTION}>
          <Layer
            type="line"
            id="guide-route-spans"
            filter={ROUTE_SPAN_FILTER}
            style={routeSpanStyle}
          />
          <Layer
            type="line"
            id="guide-route-straight"
            filter={ROUTE_STRAIGHT_FILTER}
            style={routeStraightStyle}
          />
          <Layer
            type="circle"
            id="guide-route-vertices"
            filter={ROUTE_VERTEX_FILTER}
            style={routeVertexStyle}
          />
          <Layer
            type="symbol"
            id="guide-route-vertex-labels"
            filter={ROUTE_VERTEX_FILTER}
            style={routeVertexLabelStyle}
          />
        </GeoJSONSource>

        {/* OpenStreetMap POIs — unclustered, from POI_MIN_ZOOM only, and
            declared immediately *before* the waypoints so a curated marker on
            top of a POI still wins the tap. */}
        <GeoJSONSource
          id="guide-pois"
          data={poiCollection}
          onPress={builderMode ? undefined : handlePoiPress}
          hitbox={POI_HITBOX}
        >
          <Layer
            type="circle"
            id="guide-pois-circles"
            minzoom={POI_MIN_ZOOM}
            style={poiCircleStyle}
          />
          <Layer type="symbol" id="guide-pois-icons" minzoom={POI_MIN_ZOOM} style={poiIconStyle} />
          <Layer
            type="symbol"
            id="guide-pois-labels"
            minzoom={POI_LABEL_MIN_ZOOM}
            style={poiLabelStyle}
          />
        </GeoJSONSource>

        {/* Waypoint markers — clustered at overview zooms, labelled at hiking zooms */}
        <GeoJSONSource
          id="guide-waypoints"
          data={waypointCollection}
          onPress={builderMode ? undefined : handleWaypointPress}
          hitbox={WAYPOINT_HITBOX}
          cluster
          clusterRadius={40}
          clusterMaxZoom={WAYPOINT_CLUSTER_MAX_ZOOM}
        >
          {/* Every layer here carries a `key`: the plan-ring layer comes and
              goes with the plan, and GeoJSONSource re-keys unkeyed children
              by position after dropping the falsy ones, so without keys the
              layers after it would swap ids and MapLibre RN would throw
              "`id` cannot be changed" (see ACCURACY_CIRCLE_FILTER). */}
          <Layer
            key="guide-waypoints-clusters"
            type="circle"
            id="guide-waypoints-clusters"
            filter={CLUSTER_FILTER}
            style={clusterCircleStyle}
          />
          <Layer
            key="guide-waypoints-cluster-counts"
            type="symbol"
            id="guide-waypoints-cluster-counts"
            filter={CLUSTER_FILTER}
            style={clusterCountStyle}
          />
          {hasPlannedStops && (
            <Layer
              key="guide-waypoints-plan-rings"
              type="circle"
              id="guide-waypoints-plan-rings"
              // Mounted after the map is up whenever a plan arrives, so
              // without an anchor it would be appended above the badges it
              // is meant to sit under.
              beforeId="guide-waypoints-circles"
              filter={PLANNED_STOP_FILTER}
              style={plannedStopRingStyle}
            />
          )}
          <Layer
            key="guide-waypoints-circles"
            type="circle"
            id="guide-waypoints-circles"
            filter={INDIVIDUAL_FILTER}
            style={waypointCircleStyle}
          />
          <Layer
            key="guide-waypoints-icons"
            type="symbol"
            id="guide-waypoints-icons"
            filter={INDIVIDUAL_FILTER}
            style={waypointIconStyle}
          />
          <Layer
            key="guide-waypoints-labels"
            type="symbol"
            id="guide-waypoints-labels"
            minzoom={WAYPOINT_LABEL_MIN_ZOOM}
            filter={INDIVIDUAL_FILTER}
            style={labelStyle}
          />
        </GeoJSONSource>

        {/* Navigation tools: straight lines to the trail, a place, a bearing,
            and a measurement's two points. Always mounted, under the puck. */}
        <GeoJSONSource id="guide-nav" data={navOverlay ?? EMPTY_COLLECTION}>
          <Layer type="line" id="guide-nav-lines" filter={NAV_LINE_FILTER} style={navLineStyle} />
          <Layer
            type="circle"
            id="guide-nav-points"
            filter={NAV_POINT_FILTER}
            style={navPointStyle}
          />
        </GeoJSONSource>

        {/* User-location puck: accuracy circle (when uncertain) + an arrow
            showing which way the hiker faces, or a dot while the compass has
            no heading. Every layer is always mounted and switched by its filter
            — see ACCURACY_CIRCLE_FILTER for why none may come and go as a
            React child. */}
        <GeoJSONSource id="guide-user-location" data={userLocationFeature ?? EMPTY_COLLECTION}>
          <Layer
            type="circle"
            id="guide-user-accuracy"
            minzoom={ACCURACY_CIRCLE_MIN_ZOOM}
            filter={ACCURACY_CIRCLE_FILTER}
            style={userAccuracyStyle}
          />
          <Layer type="circle" id="guide-user-dot" filter={USER_DOT_FILTER} style={userDotStyle} />
          <Layer
            type="symbol"
            id="guide-user-arrow"
            filter={USER_ARROW_FILTER}
            style={userArrowStyle}
          />
        </GeoJSONSource>
      </MapLibreMap>
    );
  }),
);

const styles = StyleSheet.create({
  map: {
    flex: 1,
  },
  loading: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  loadingText: {
    ...typography.bodySmall,
  },
});
