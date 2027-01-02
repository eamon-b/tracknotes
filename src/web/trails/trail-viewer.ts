// Trail viewer module - extracted from inline script to fix Vite HTML proxy issues
// This module handles map, elevation profile, waypoints table, and direction reversal

import type * as Leaflet from 'leaflet';
import { findNearestByDistance } from '@lib/track-geometry';
import { eleAxis, eleBounds } from '@lib/elevation-axis';
import { createReversedTrail } from '@lib/trail-reverse';
import { routeBreakCrossings, routeBreakStarts, splitAtRouteBreaks } from '@lib/route-breaks';
import { offTrackKindLabel, offTrackSectionPaths, readOffTrackSections, type OffTrackSection } from '@lib/off-track';
import { buildPointIndex, type PointIndex } from '@lib/point-index';
import type { RouteBreak } from '@lib/trail-types';
import { getDirectionLabel as directionLabelFor } from '@lib/plan-direction';
import { placeWalk } from '@lib/day-calculator';
import type { WaypointAccess } from '@lib/types';
import {
  isKnownWaypointType,
  isResupplyWaypoint,
  matchesWaypointFamily,
  baseWaypointType,
  isAccessWaypoint,
  waypointTypeLabel,
  WAYPOINT_TYPE_LABELS,
  WAYPOINT_TYPES,
  type WaypointFamily,
} from '@lib/waypoint-taxonomy';
// Shared with the upload/my-trail pages, and — unlike a `textContent` round
// trip through a detached div — it escapes quotes, so the same helper is safe
// in an attribute value as in a text node. That matters here: `linkifyText`
// puts a description's links inside `href="…"`, and imported GPX supplies
// every waypoint name, type and description on this page.
import { isWaterPlace, type RecordedWater, type WaterPlace } from '@lib/recorded-water';
import {
  computeWaterStretches,
  extractWaterSources,
  passesUnreliableWater,
  UNRELIABLE_BETWEEN,
} from '@lib/water-carry-calculator';
import { escapeHtml } from '../web-utils';
import { debounce, loadGeneratedTrail, niceAxisTicks } from './viewer-utils';
import { linkifyText } from '../linkify-text';
import { addBaseLayers, currentBasemapTheme } from './basemaps';
import { isNewZealandTrail } from '@lib/nz-topo50';
import { isAustralianTrail } from '@lib/vegetation-cover';
import { mainRouteColors } from './route-colors';
import { buildGpx, csvBlob, csvQuote } from './trail-export';
import { loadWatchPrefs, saveWatchPrefs } from './watch-export-prefs';
import { bundledTrailLink, initWatchExport } from './watch-export-ui';
import { waypointFamilyClass, waypointIcon } from './waypoint-icons';
import { accessPathLayer, hasAccessPath } from './access-path';
import { onThemeChange, themeColor } from '../theme';
import { trailHasElevation } from '@lib/elevation-backfill';
import { isOvernightWaypoint } from '@lib/plan-editor';
import {
  applyStoredView,
  initWaypointExplorer,
  legShapeSvg,
  scrollBehavior,
  waypointFactsHtml,
  type WaypointExplorer,
} from './waypoint-explorer';
// OpenStreetMap points of interest. The pure half — labels, tag summaries,
// popup/row markup, interleave ordering, filter state — lives next door so it
// can be unit-tested without a DOM or a map.
import type { TrailPOI } from '@lib/trail-types';
import {
  interleavePoisByDistance,
  isPoiCategory,
  loadPoiFilterState,
  mirrorPoiDistances,
  poiCategoryIcon,
  poiControlHtml,
  poiDisplayName,
  poiKey,
  poiPopupHtml,
  selfDuplicatesOf,
  poiRowHtml,
  savePoiFilterState,
  visiblePois,
  waypointOsmDetailsHtml,
  OSM_ATTRIBUTION,
  type PoiFilterState,
} from './trail-pois-ui';
declare const L: typeof Leaflet;

interface TrackPoint {
  lat: number;
  lon: number;
  ele: number;
  dist: number;
}

interface Waypoint extends WaypointAccess {
  /**
   * Stable waypoint id — from the committed registry for a bundled trail,
   * minted as `uw_…` by the importer. It is how the category editor addresses a
   * waypoint: the array index is a rendering detail that moves with the
   * direction toggle and the filter.
   */
  id?: string;
  name?: string;
  type?: string;
  lat: number;
  lon: number;
  elevation?: number;
  distance?: number;
  totalDistance?: number;
  ascent?: number;
  descent?: number;
  totalAscent?: number;
  totalDescent?: number;
  description?: string;
  recordedWater?: RecordedWater;
  trackIndex?: number;
}

interface VariantWaypoint {
  /** Stable id, shared with the same waypoint on the main route. */
  id?: string;
  name: string;
  type: string;
  lat: number;
  lon: number;
  elevation: number;
  /** Segment distance from previous variant waypoint (variant-relative) in km */
  distance: number;
  /** Absolute trail km: junction startDistance + distance walked along the variant */
  totalDistance: number;
  ascent: number;
  descent: number;
  totalAscent: number;
  totalDescent: number;
  variantTrackIndex: number;
  description?: string;
}

/**
 * A point on an alternate/side-trip polyline. Variant geometry is only ever
 * read for lat/lon here, and the shared `ProcessedTrail` type stores variant
 * points without a cumulative `dist`, so it stays optional — that is what makes
 * a `ProcessedTrail` (e.g. a runtime GPX import) assignable to `Trail`.
 */
interface VariantPoint {
  lat: number;
  lon: number;
  ele: number;
  dist?: number;
}

interface RouteVariant {
  name: string;
  /**
   * A `terminus` is an alternative start or finish: one junction on the main
   * line (`startDistance`, at `points[0]`) and a free end where an `endpoint`
   * waypoint sits. It travels in `sideTrips` alongside the ordinary spurs.
   */
  type: 'alternate' | 'side-trip' | 'terminus';
  distance?: number;
  startDistance?: number;
  endDistance?: number;
  /** How far each junction really sits from what it attached to, in metres. */
  startOffsetMeters?: number;
  endOffsetMeters?: number;
  /** The alternate this one branches off, when it never meets the main route. */
  parent?: { name: string; index: number };
  elevation?: { ascent?: number; descent?: number };
  points?: VariantPoint[];
  waypoints?: VariantWaypoint[];
}

interface DirectionConfig {
  default: string;
  reversed: string;
}

interface OffTrailWaypoint {
  /** Stable id — see {@link Waypoint.id}. */
  id?: string;
  name: string;
  lat: number;
  lon: number;
  type?: string;
  description?: string;
  recordedWater?: RecordedWater;
  distanceFromTrail: number; // meters
}

interface Trail {
  config: {
    id: string;
    name: string;
    region: string;
    /** ISO 3166-1 alpha-2; absent on an import. */
    country?: string;
    direction?: DirectionConfig;
  };
  track: {
    points: TrackPoint[];
    displayPoints?: TrackPoint[];
    totalDistance: number;
    totalAscent: number;
    totalDescent: number;
    breaks?: RouteBreak[];
  };
  waypoints?: Waypoint[];
  offTrailWaypoints?: OffTrailWaypoint[];
  alternates?: RouteVariant[];
  sideTrips?: RouteVariant[];
  /**
   * Uncurated OpenStreetMap points of interest near the corridor. Absent when
   * the trail was never enriched — which is not the same as "enriched and found
   * nothing", so an absent list hides the whole control rather than showing an
   * empty one.
   */
  pois?: TrailPOI[];
  /**
   * Stretches of the main route that are not a formed or marked track
   * (`@lib/off-track`), in this trail's km. Absent on most trails and on
   * imports; read through `readOffTrackSections`, never trusted raw.
   */
  offTrackSections?: OffTrackSection[];
}

/**
 * Optional capabilities the host page grants the viewer.
 *
 * The viewer is shared with the bundled trail pages, which are static build
 * output: their trail JSON is generated from committed data and nothing on the
 * page may edit it. So editing is opt-in — with no options passed the page
 * renders exactly as it always has.
 */
export interface TrailViewerOptions {
  /**
   * Persist a corrected waypoint category, addressed by waypoint id.
   *
   * Supplied by `my-trail.html` (an imported GPX, stored in this browser's
   * IndexedDB). Resolve once the change is durably stored — the viewer only
   * then updates its in-memory trail, the badge, the map marker and the filter.
   * Reject to have the `<select>` reverted and the reason shown inline.
   */
  onWaypointTypeChange?: (waypointId: string, nextType: string) => Promise<void> | void;
}

let viewerOptions: TrailViewerOptions = {};

/** Ties the table's rows to the map and the profile; null until the first render. */
let explorer: WaypointExplorer | null = null;

// Map state
let map: L.Map | null = null;
let hoverMarker: L.Marker | null = null;
let mainRoutePolyline: L.Polyline | null = null;
/** The casing drawn under the main route (white in light, a soft glow in dark). */
let mainRouteCasing: L.Polyline | null = null;
let routeBreakPolylines: L.Polyline[] = [];
let offTrackPolylines: L.Polyline[] = [];
let trackPoints: TrackPoint[] = [];
let displayPoints: TrackPoint[] = [];
// Nearest-point lookup over `displayPoints`, for the map's hover readout. A
// long trail's display copy is tens of thousands of points and mousemove fires
// on every pixel, so the scan this replaced was the one O(n) thing on the
// pointer's path. Rebuilt by `setDisplayPoints`, never assigned elsewhere.
let displayPointIndex: PointIndex<TrackPoint> = buildPointIndex([]);
/** `initTrailViewer` has run on this page — see the guard there. */
let trailViewerBooted = false;

/** Point the map line, and its hover index, at a trail's display copy. */
function setDisplayPoints(points: TrackPoint[]): void {
  displayPoints = points;
  // Ground distance, not raw degrees: on a trail far from the equator a raw
  // degree of longitude is much shorter than one of latitude, and the hover
  // would favour a parallel stretch to the north over the one under the cursor.
  displayPointIndex = buildPointIndex(displayPoints, { scaleLongitude: true });
}
/** The main route's line colour now; an off-route place's dotted walk in shares it. */
const mainRouteColor = (): string => mainRouteColors(currentBasemapTheme()).line;

let maxDistance = 0;
let waypointMarkers: Array<{ marker: L.Marker; waypoint: Waypoint; index: number }> = [];
let offTrailMarkers: L.Marker[] = [];
/** The open waypoint's walk in from the route, drawn while its popup is open. */
let accessPathLine: L.LayerGroup | null = null;
/** The path `accessPathLine` draws, so a theme change can redraw it in the new red. */
let accessPathShown: Array<[number, number]> | null = null;
let expandedWaypointIndex: number | null = null;
let expandedVariantKey: string | null = null;
let expandedVariantWaypointIndex: number | null = null;
/** Where along the trail the elevation profile's keyboard slider stands. */
let profileKm = 0;
/** Shrinks the full-window map back into the page; null until the map has its expand button. */
let collapseExpandedMap: (() => void) | null = null;
let chartPadding = { top: 20, right: 20, bottom: 30, left: 50 };

// Trail direction state management
const trailState = {
  isReversed: false,
  originalTrail: null as Trail | null,
  reversedTrail: null as Trail | null,
  get currentTrail(): Trail | null {
    return this.isReversed ? this.reversedTrail : this.originalTrail;
  },
};

// === OpenStreetMap points of interest ===
//
// A second, uncurated layer over the same trail: OSM taps, campsites, shops,
// bus stops and clinics found near the corridor. It is opt-out-able down to the
// category because the whole point is to *judge* the data — a walker who finds
// the water POIs useful and the transport ones noise can say so, and the choice
// survives a reload.
//
// Everything POI is deliberately additive: no leg, filter summary or CSV figure
// changes because POIs are on screen, and no POI row carries a hook the
// datasheet's delegated click handler matches on.

let poiFilter: PoiFilterState = loadPoiFilterState();
let poiLayer: L.LayerGroup | null = null;
let poiMarkers: Array<{ poi: TrailPOI; marker: L.Marker }> = [];
/** The control element, created lazily above the datasheet. */
let poiControl: HTMLElement | null = null;
/**
 * POIs handed to `setTrailPois` before the viewer had a trail — the imported
 * trail page enriches in the background and can finish either side of boot.
 */
let pendingPois: TrailPOI[] | null = null;

function currentPois(): TrailPOI[] {
  return trailState.currentTrail?.pois ?? [];
}

function createPoiIcon(category: string): L.DivIcon {
  return L.divIcon({
    className: `poi-marker poi-cat-${isPoiCategory(category) ? category : 'other'}`,
    html: poiCategoryIcon(category),
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    popupAnchor: [0, -9],
  });
}

/**
 * Rebuild the POI marker layer from the current filter.
 *
 * One `L.layerGroup` rather than loose markers so the whole layer can be
 * dropped in a single call, and `zIndexOffset` keeps every POI beneath the
 * waypoint markers — a curated waypoint must never end up hidden behind an OSM
 * node that happens to share its coordinates.
 */
function drawPoiMarkers(): void {
  if (poiLayer && map && map.hasLayer(poiLayer)) map.removeLayer(poiLayer);
  poiLayer = null;
  poiMarkers = [];
  if (!map) return;

  const all = currentPois();
  const pois = visiblePois(all, poiFilter);
  if (pois.length === 0) return;

  const layer = L.layerGroup();
  for (const poi of pois) {
    const marker = L.marker([poi.lat, poi.lon], {
      icon: createPoiIcon(poi.category),
      zIndexOffset: -1000,
      title: poiDisplayName(poi),
    }).bindPopup(poiPopupHtml(poi, selfDuplicatesOf(all, poi)));
    marker.addTo(layer);
    poiMarkers.push({ poi, marker });
  }
  layer.addTo(map);
  poiLayer = layer;
}

/** The POI row's "show on map": pan, open the popup, scroll the map into view. */
function showPoiOnMap(key: string): void {
  const found = poiMarkers.find(entry => poiKey(entry.poi) === key);
  if (!found || !map) return;
  map.setView([found.poi.lat, found.poi.lon], Math.max(map.getZoom(), 14));
  found.marker.openPopup();
  revealMap();
}

/**
 * The control's host element, created on first use.
 *
 * Built here rather than in page markup because the viewer serves three
 * different documents — the generated trail pages, `my-trail.html` and the
 * tests' fixtures — and only the first of those is regenerated by the build. A
 * JS-created host means POIs light up everywhere without a rebuild.
 *
 * The listener is bound once, to the host, because the control's innards are
 * replaced wholesale on every re-render (same reason the datasheet delegates
 * from `#waypoints-container`).
 */
function poiControlHost(): HTMLElement | null {
  if (poiControl?.isConnected) return poiControl;

  const container = document.getElementById('waypoints-container');
  if (!container?.parentNode) return null;

  const host = document.createElement('div');
  host.id = 'poi-control';
  host.className = 'poi-control';
  host.hidden = true;
  container.parentNode.insertBefore(host, container);

  host.addEventListener('change', e => {
    const input = e.target as HTMLInputElement;
    const category = input.dataset.poiCategory;
    if (input.id === 'poi-enabled') {
      poiFilter = { ...poiFilter, enabled: input.checked };
    } else if (category && isPoiCategory(category)) {
      poiFilter = {
        ...poiFilter,
        categories: { ...poiFilter.categories, [category]: input.checked },
      };
    } else {
      return;
    }
    savePoiFilterState(poiFilter);
    refreshPois();
    // The re-render replaced the checkbox just used: hand focus to its
    // successor, or a keyboard user is thrown back to the top of the page.
    const selector = category ? `[data-poi-category="${category}"]` : '#poi-enabled';
    host.querySelector<HTMLInputElement>(selector)?.focus();
  });

  poiControl = host;
  return host;
}

function renderPoiControl(): void {
  const host = poiControlHost();
  if (!host) return;

  const pois = currentPois();
  if (pois.length === 0) {
    host.hidden = true;
    host.innerHTML = '';
    return;
  }
  host.hidden = false;
  host.innerHTML = poiControlHtml(pois, poiFilter);
}

/** Re-render every POI surface: the control, the map layer and the datasheet. */
function refreshPois(): void {
  renderPoiControl();
  drawPoiMarkers();
  const trail = trailState.currentTrail;
  if (trail) {
    // As in setWaypointFilter: the re-render drops any open detail row, so the
    // "what is expanded" state goes with it (else the next click "collapses" it).
    expandedWaypointIndex = null;
    expandedVariantKey = null;
    expandedVariantWaypointIndex = null;
    expandedOffTrailIndex = null;
    renderWaypoints(trail.waypoints, trail.alternates, trail.sideTrips, trail.offTrailWaypoints);
  }
}

/**
 * Rename the trail the viewer holds, in both directions. The community route
 * page calls it after its owner edits the name, so the CSV and GPX exports
 * (which read `config.name` when clicked) carry the new one. A no-op before
 * `initTrailViewer`.
 */
export function setTrailName(name: string): void {
  for (const trail of [trailState.originalTrail, trailState.reversedTrail]) {
    if (!trail) continue;
    trail.config.name = name;
    const config = trail.config as { shortName?: string };
    if (config.shortName !== undefined) config.shortName = name;
  }
}

/**
 * Replace the trail's points of interest and re-render them.
 *
 * The hook for in-browser enrichment on the imported-trail page: run the
 * lookup, hand the results here, and the map layer, the control and the
 * datasheet rows all update in place. Safe to call before `initTrailViewer`
 * (the list is held and applied at boot) and safe to call repeatedly.
 */
export function setTrailPois(pois: TrailPOI[]): void {
  const sorted = [...pois].sort((a, b) => a.distanceAlongTrail - b.distanceAlongTrail);

  const original = trailState.originalTrail;
  if (!original) {
    pendingPois = sorted;
    return;
  }

  original.pois = sorted;
  // The reversed copy is memoised, so it has to be corrected rather than left
  // to be rebuilt — it may already be the trail on screen.
  if (trailState.reversedTrail) {
    trailState.reversedTrail.pois = mirrorPoiDistances(sorted, original.track.totalDistance, {
      alternates: original.alternates,
      sideTrips: original.sideTrips,
    });
  }
  refreshPois();
}

// === Waypoints-table filter ===
//
// The datasheet answers two questions the unfiltered table cannot: "where can I
// get water?" and "how long is each resupply leg?". `all` is the table as it has
// always been; the two families come from @lib/waypoint-taxonomy so the web,
// the build and mobile agree on what counts as water or food.
//
// State is module-level rather than per-render so it survives a re-render — the
// direction toggle rebuilds the whole table via refreshDisplay().
type PlaceFamily = WaypointFamily | 'sleep';
type WaypointFilter = 'all' | PlaceFamily;

/**
 * Whether a place belongs to a filter's family. "Camps & huts" is the planner's
 * overnight places without the towns, which are under food & resupply; water
 * takes in a hut or camp with water recorded at it, as the planner does.
 */
function matchesFilter(place: WaterPlace & { type?: string }, family: PlaceFamily): boolean {
  if (family === 'sleep') return isOvernightWaypoint(place.type, { includeTowns: false });
  return family === 'water' ? isWaterPlace(place) : matchesWaypointFamily(place.type, family);
}

let waypointFilter: WaypointFilter = 'all';

/** Human label for a filter, used in button labels and CSV headers. */
const FILTER_LABELS: Record<WaypointFilter, string> = {
  all: 'all waypoints',
  water: 'water',
  resupply: 'food & resupply',
  sleep: 'camps & huts',
};

/** Noun for the things a family filter shows, for the summary line. */
const FILTER_NOUNS: Record<PlaceFamily, { one: string; many: string }> = {
  water: { one: 'place with water recorded', many: 'places with water recorded' },
  resupply: { one: 'resupply point', many: 'resupply points' },
  sleep: { one: 'camp or hut', many: 'camps and huts' },
};

/**
 * CSS class that colours a type badge. Unknown types (an imported GPX can name
 * anything) deliberately get no class and fall back to the neutral chip.
 *
 * Module scope because the off-trail rows, the waypoint rows and the variant
 * sub-tables all need it.
 */
function getTypeClass(type?: string): string {
  const typeMap: Record<string, string> = {
    town: 'type-town',
    hut: 'type-hut',
    campsite: 'type-campsite',
    water: 'type-water',
    'water-tank': 'type-water-tank',
    mountain: 'type-mountain',
    'side-trip': 'type-side-trip',
    accommodation: 'type-accommodation',
    'caravan-park': 'type-caravan-park',
    teahouse: 'type-teahouse',
    trailhead: 'type-trailhead',
    food: 'type-food',
    'road-crossing': 'type-road-crossing',
    'inlet-crossing': 'type-inlet-crossing',
    gap: 'type-gap',
    beach: 'type-beach',
    poi: 'type-poi',
    resupply: 'type-resupply',
    endpoint: 'type-endpoint',
    terminus: 'type-terminus',
  };
  // A turn-off takes the colour of the place it serves, plus `type-access`,
  // which outlines the chip. So the colour says what kind of place and the
  // outline says you are not there yet — and a new `<x>-access` upstream needs
  // no entry here.
  const key = type || '';
  const base = typeMap[key] || typeMap[baseWaypointType(key)] || '';
  if (!base) return '';
  return isAccessWaypoint(key) ? `${base} type-access` : base;
}

/**
 * The type badge: a readable label, with the raw slug kept in `title` so the
 * underlying value stays discoverable (it is what the GPX/CSV carries).
 */
function renderTypeBadge(type?: string): string {
  const raw = type || 'waypoint';
  return `<td class="wp-kind"><span class="waypoint-type ${getTypeClass(type)}" title="${escapeHtml(raw)}">${escapeHtml(waypointTypeLabel(type))}</span></td>`;
}

/**
 * Row tint for a waypoint, driven by its type.
 *
 * Module scope because the category editor has to re-apply it after a change
 * without re-rendering the whole table.
 */
function getRowClass(wp: { type?: string }): string {
  if (wp.type === 'town') return 'highlight-town';
  if (isResupplyWaypoint(wp.type)) return 'highlight-resupply';
  return '';
}

const ROW_TYPE_CLASSES = ['highlight-town', 'highlight-resupply'] as const;

// === Editable waypoint category ===
//
// Automatic classification cannot win every time: an imported GPX may carry no
// `<type>` at all, or one from a vocabulary we do not know, so plenty of
// waypoints land as "Unclassified" or as something the plan calculators ignore.
// This control is the manual override, and it exists only where a correction can
// actually be saved (see TrailViewerOptions.onWaypointTypeChange).

/** True when this waypoint can be re-categorised on this page. */
function canEditType(wp: { id?: string }): boolean {
  return typeof viewerOptions.onWaypointTypeChange === 'function' && typeof wp.id === 'string' && wp.id !== '';
}

/**
 * The `<option>` list: the canonical vocabulary, preceded by the file's own type
 * when that is not one of ours.
 *
 * Keeping the foreign value is not politeness — dropping it would silently
 * rewrite data the user never touched. Someone opening the panel of a
 * `fire-trail` waypoint to read its coordinates must not lose that word.
 */
function typeOptionsHtml(current: string): string {
  const options: string[] = [];
  const currentIsCanonical = isKnownWaypointType(current);

  if (current && !currentIsCanonical) {
    options.push(
      `<option value="${escapeHtml(current)}" selected>${escapeHtml(waypointTypeLabel(current))} (from your file)</option>`
    );
  }

  for (const type of WAYPOINT_TYPES) {
    const selected = currentIsCanonical && type === current ? ' selected' : '';
    options.push(`<option value="${type}"${selected}>${escapeHtml(WAYPOINT_TYPE_LABELS[type])}</option>`);
  }

  return options.join('');
}

/**
 * The category editor for one detail panel, or '' when editing is not offered.
 *
 * `domKey` only has to be unique within the page — it is what ties the `<label>`
 * to its `<select>` and to the status region beside it.
 */
function renderTypeEditor(domKey: string, wp: { id?: string; type?: string }): string {
  if (!canEditType(wp)) return '';
  const current = wp.type || 'waypoint';
  const selectId = `waypoint-type-select-${domKey}`;
  return `
    <div class="waypoint-type-edit">
      <label class="waypoint-type-edit-label" for="${escapeHtml(selectId)}">Category</label>
      <select id="${escapeHtml(selectId)}" class="waypoint-type-select"
              data-waypoint-id="${escapeHtml(wp.id!)}"
              data-previous-type="${escapeHtml(current)}">
        ${typeOptionsHtml(current)}
      </select>
      <span class="waypoint-type-edit-status" role="status" aria-live="polite"></span>
      <a class="waypoint-type-help" href="./how-import-works.html#fixing-a-category"
         target="_blank" rel="noopener">Waypoint types</a>
    </div>
  `;
}

/**
 * A live region outside the table, for announcing a saved change when the table
 * was re-rendered and the row the user was editing is no longer on screen —
 * which is exactly what happens when they retype a water source to something
 * else while the Water filter is on.
 *
 * Created lazily and only on a page that can edit, so bundled trail pages keep
 * their markup untouched.
 */
function typeAnnounceRegion(): HTMLElement | null {
  const existing = document.getElementById('waypoint-type-announce');
  if (existing) return existing;

  const container = document.getElementById('waypoints-container');
  if (!container?.parentNode) return null;

  const region = document.createElement('p');
  region.id = 'waypoint-type-announce';
  region.className = 'waypoint-type-announce';
  region.setAttribute('role', 'status');
  region.setAttribute('aria-live', 'polite');
  region.hidden = true;
  container.parentNode.insertBefore(region, container);
  return region;
}

function announceTypeChange(message: string): void {
  const region = typeAnnounceRegion();
  if (!region) return;
  region.textContent = message;
  region.hidden = false;
}

function setSelectStatus(select: HTMLSelectElement, message: string, kind: 'pending' | 'ok' | 'error'): void {
  const status = select.parentElement?.querySelector<HTMLElement>('.waypoint-type-edit-status');
  if (!status) return;
  status.textContent = message;
  status.classList.toggle('is-error', kind === 'error');
  status.classList.toggle('is-ok', kind === 'ok');
  // An error is not a polite update — it is the answer to what the user just
  // did, and it must interrupt.
  status.setAttribute('role', kind === 'error' ? 'alert' : 'status');
}

/** Set `type` on every copy of this waypoint the viewer holds in memory. */
function applyWaypointTypeLocally(waypointId: string, nextType: string): void {
  // Both trails, because the reversed copy is built once and cached: leaving it
  // stale would resurrect the old category the next time the user reverses.
  for (const trail of [trailState.originalTrail, trailState.reversedTrail]) {
    if (!trail) continue;
    for (const wp of trail.waypoints ?? []) {
      if (wp.id === waypointId) wp.type = nextType;
    }
    for (const wp of trail.offTrailWaypoints ?? []) {
      if (wp.id === waypointId) wp.type = nextType;
    }
    for (const variant of [...(trail.alternates ?? []), ...(trail.sideTrips ?? [])]) {
      for (const wp of variant.waypoints ?? []) {
        if (wp.id === waypointId) wp.type = nextType;
      }
    }
  }
}

/** Repaint the badge and the row tint of one already-rendered row. */
function repaintRowType(row: HTMLElement, type: string, isMainWaypoint: boolean): void {
  const badge = row.querySelector<HTMLElement>('.waypoint-type');
  if (badge) {
    badge.className = `waypoint-type ${getTypeClass(type)}`.trim();
    badge.title = type;
    badge.textContent = waypointTypeLabel(type);
  }
  const icon = row.querySelector('.wp-icon');
  if (icon) icon.innerHTML = waypointIcon(type);
  if (isMainWaypoint) row.dataset.type = type;
  if (isMainWaypoint) {
    row.classList.remove(...ROW_TYPE_CLASSES);
    const rowClass = getRowClass({ type });
    if (rowClass) row.classList.add(rowClass);
  }
}

/** Push the new icon (and popup text) onto the map markers for this waypoint. */
function refreshMarkersForWaypoint(waypointId: string): void {
  if (!map) return;
  for (const { marker, waypoint } of waypointMarkers) {
    if (waypoint.id !== waypointId) continue;
    marker.setIcon(createWaypointIcon(waypoint.type));
    // The popup is bound as a function of `waypoint`, which the type change
    // edited in place: an open one only has to be redrawn.
    marker.getPopup()?.update();
  }
  const trail = trailState.currentTrail;
  const offTrail = trail?.offTrailWaypoints ?? [];
  // Off-trail markers are not indexed, and there are only a handful; redrawing
  // them is cheaper to get right than tracking them individually.
  if (offTrail.some(wp => wp.id === waypointId)) {
    drawOffTrailWaypointMarkers(offTrail);
  }
  // New icons come at full strength, whatever a search had faded.
  explorer?.markersChanged();
}

/** Find the (possibly re-rendered) select for a waypoint id. */
function findTypeSelect(waypointId: string): HTMLSelectElement | null {
  for (const select of document.querySelectorAll<HTMLSelectElement>('select.waypoint-type-select')) {
    if (select.dataset.waypointId === waypointId) return select;
  }
  return null;
}

/**
 * Save one category correction, then make the page tell the truth about it.
 *
 * Order matters: nothing on screen and nothing in memory changes until the
 * host's write has resolved, so a failed save can never leave the user looking
 * at a value that was not stored.
 */
async function handleWaypointTypeChange(select: HTMLSelectElement): Promise<void> {
  const handler = viewerOptions.onWaypointTypeChange;
  const waypointId = select.dataset.waypointId;
  const previous = select.dataset.previousType ?? '';
  const nextType = select.value;

  if (!handler || !waypointId || nextType === previous) return;

  select.disabled = true;
  setSelectStatus(select, 'Saving…', 'pending');

  try {
    await handler(waypointId, nextType);
  } catch (err) {
    select.value = previous;
    select.disabled = false;
    setSelectStatus(select, `Not saved: ${err instanceof Error ? err.message : String(err)}`, 'error');
    return;
  }

  select.disabled = false;
  select.dataset.previousType = nextType;
  applyWaypointTypeLocally(waypointId, nextType);
  refreshMarkersForWaypoint(waypointId);

  const label = waypointTypeLabel(nextType);
  const detailRow = select.closest('tr');
  const row = detailRow?.previousElementSibling as HTMLElement | null;
  const isMainWaypoint = row?.hasAttribute('data-waypoint-index') ?? false;
  if (row) repaintRowType(row, nextType, isMainWaypoint);
  // Its tick on the profile is in the old type's colour.
  explorer?.profileChanged();

  if (waypointFilter === 'all') {
    // Nothing about the visible set can have changed, so the panel stays open
    // and the user keeps their place — and their keyboard focus.
    setSelectStatus(select, `Saved as ${label}`, 'ok');
    return;
  }

  // Under a family filter the row may have just joined or left the table, and
  // every leg and the summary line are measured between visible rows — so the
  // table has to be rebuilt around the new type.
  const trail = trailState.currentTrail;
  if (!trail) return;
  renderWaypoints(trail.waypoints, trail.alternates, trail.sideTrips, trail.offTrailWaypoints);

  if (expandedWaypointIndex !== null) {
    const wp = trail.waypoints?.[expandedWaypointIndex];
    if (wp && document.getElementById(`waypoint-row-${expandedWaypointIndex}`)) {
      expandWaypointDetail(expandedWaypointIndex, wp);
    } else {
      expandedWaypointIndex = null;
    }
    explorer?.selectionChanged(expandedWaypointIndex);
  }

  // Off-trail rows stay visible under a filter (a water source 200 m off-trail
  // is exactly what the water filter is for), so an edited one is very often
  // still on screen — re-expand it too, or findTypeSelect below finds nothing
  // and we wrongly tell the user their waypoint left the view.
  if (expandedOffTrailIndex !== null) {
    const wp = trail.offTrailWaypoints?.[expandedOffTrailIndex];
    if (wp && document.getElementById(`off-trail-row-${expandedOffTrailIndex}`)) {
      expandOffTrailDetail(expandedOffTrailIndex, wp);
    } else {
      expandedOffTrailIndex = null;
    }
  }

  const reopened = findTypeSelect(waypointId);
  if (reopened) {
    setSelectStatus(reopened, `Saved as ${label}`, 'ok');
    reopened.focus();
  } else {
    // The row is filtered out now. Say so where a screen reader will hear it,
    // since the control the user was operating no longer exists.
    announceTypeChange(`Saved as ${label}. That waypoint is no longer in the ${FILTER_LABELS[waypointFilter]} view.`);
  }
}

/** One visible waypoint row, with the leg values the current filter implies. */
interface WaypointLeg {
  wp: Waypoint;
  /** Index into the *unfiltered* waypoints array — the id every handler uses. */
  waypointIndex: number;
  /** km from the previous visible waypoint (from the trail start for the first). */
  legKm: number | null;
  legAscent: number | null;
  legDescent: number | null;
}

/** Difference between two cumulative figures, or null if either is missing. */
function cumulativeDelta(to: number | undefined, from: number | undefined): number | null {
  if (to == null || from == null) return null;
  return to - from;
}

/**
 * The waypoints the filter shows, in trail order, each with its leg back to the
 * previous *visible* waypoint.
 *
 * Unfiltered, the leg values are the stored per-waypoint ones, so the table is
 * byte-identical to what it has always rendered. Filtered, they are recomputed
 * as differences of the cumulative figures — which is exact, not an estimate:
 * `totalDistance`/`totalAscent`/`totalDescent` are measured along the whole
 * track, so B − A is the real distance and elevation between A and B including
 * everything skipped in between. A missing cumulative figure yields null (the
 * caller renders an em dash) rather than a stale number.
 */
function computeWaypointLegs(waypoints: Waypoint[], filter: WaypointFilter): WaypointLeg[] {
  const visible = waypoints
    .map((wp, waypointIndex) => ({ wp, waypointIndex }))
    .filter(({ wp }) => filter === 'all' || matchesFilter(wp, filter));

  if (filter === 'all') {
    return visible.map(({ wp, waypointIndex }) => ({
      wp,
      waypointIndex,
      legKm: wp.distance ?? null,
      legAscent: wp.ascent ?? null,
      legDescent: wp.descent ?? null,
    }));
  }

  // Sort by trail position before differencing so a leg can never come out
  // negative even if the source array is not in distance order.
  visible.sort((a, b) => (a.wp.totalDistance ?? 0) - (b.wp.totalDistance ?? 0));

  let prev: Waypoint | null = null;
  return visible.map(({ wp, waypointIndex }) => {
    const leg: WaypointLeg = {
      wp,
      waypointIndex,
      // The first visible row's leg is measured from the trail start (km 0),
      // which matches what the unfiltered column shows for waypoint 0 and is a
      // genuine carry — start to first resupply is a leg you walk.
      legKm: cumulativeDelta(wp.totalDistance, prev ? prev.totalDistance : 0),
      legAscent: cumulativeDelta(wp.totalAscent, prev ? prev.totalAscent : 0),
      legDescent: cumulativeDelta(wp.totalDescent, prev ? prev.totalDescent : 0),
    };
    prev = wp;
    return leg;
  });
}

/** The first of the largest, or null with none. */
function longestOf<T>(items: readonly T[], km: (item: T) => number): T | null {
  return items.reduce<T | null>((best, item) => (best === null || km(item) > km(best) ? item : best), null);
}

/**
 * The longest stretch by the planner's own measure, which a source recorded as
 * seasonal or unreliable does not shorten; with the longest between any two
 * sources after it when that differs.
 */
function longestWaterStretches(legs: WaypointLeg[], trailLengthKm: number): string[] {
  const sources = extractWaterSources(legs.map(leg => leg.wp));
  const endKm = trailLengthKm > 0 ? trailLengthKm : (legs[legs.length - 1].wp.totalDistance ?? 0);
  // Only the distances are read, so any threshold will do.
  const stretches = computeWaterStretches(sources, 0, endKm, 0);
  const where = (s: { fromName: string; toName: string; distanceKm: number }) =>
    `${s.distanceKm.toFixed(1)} km (${s.fromName.replace(/^Trail Start$/, 'trail start')} → ${s.toName.replace(/^Trail End$/, 'trail end')})`;
  const longest = longestOf(stretches, s => s.distanceKm);
  const gap = longestOf(
    stretches.flatMap(s => s.gaps),
    g => g.distanceKm
  );
  if (!longest || !gap) return [];
  const plain = `longest stretch with no water recorded ${where(gap)}`;
  return passesUnreliableWater(longest) ? [`longest stretch ${where(longest)} ${UNRELIABLE_BETWEEN}`, plain] : [plain];
}

/**
 * One compact line describing the legs between the visible waypoints — for the
 * resupply filter this is the actual deliverable ("how far between resupplies").
 *
 * The point-to-point legs are the gaps *between* two visible waypoints, so n
 * visible waypoints give n−1 legs, and those are what the leg count and the
 * average describe. The **longest** figure is deliberately wider than that: for
 * water it also considers the walk from the start to the first source and from
 * the last source to the end of the trail, because those are carries you make
 * too — reporting the longest stretch while ignoring a 120 km tail after the
 * last tank would be actively misleading. `trailLengthKm` supplies the end
 * position; pass 0 or omit it when it is unknown and the bounding stretches are
 * simply left out.
 */
function summariseLegs(legs: WaypointLeg[], family: PlaceFamily, trailLengthKm = 0): string {
  const noun = FILTER_NOUNS[family];
  if (legs.length === 0) {
    return family === 'water' ? 'No water recorded on this trail.' : `No ${noun.many} on this trail.`;
  }
  // A single resupply point really has nothing to measure. A single water
  // source still does: the dry walk in to it and the dry walk out.
  if (legs.length === 1 && family !== 'water') {
    return `Only one ${noun.one} on this trail — no legs to measure.`;
  }

  const nameOf = (leg: WaypointLeg) => leg.wp.name || 'Unnamed';

  // legs[i] carries the gap from legs[i - 1], so the gaps are indices 1..n-1.
  const gaps: Array<{ km: number; from: string; to: string }> = [];
  for (let i = 1; i < legs.length; i++) {
    const km = legs[i].legKm;
    if (km != null) gaps.push({ km, from: nameOf(legs[i - 1]), to: nameOf(legs[i]) });
  }
  const total = gaps.reduce((sum, gap) => sum + gap.km, 0);
  const measured = gaps.length;

  const gapCount = legs.length - 1;
  const parts = [`${legs.length} ${legs.length === 1 ? noun.one : noun.many}`];
  if (gapCount > 0) {
    parts.push(`${gapCount} ${gapCount === 1 ? 'leg' : 'legs'}`);
  }

  if (family === 'water') {
    parts.push(...longestWaterStretches(legs, trailLengthKm));
  } else {
    const longest = longestOf(gaps, gap => gap.km);
    if (longest) parts.push(`longest leg ${longest.km.toFixed(1)} km (${longest.from} → ${longest.to})`);
  }
  if (measured > 0) {
    parts.push(`average ${(total / measured).toFixed(1)} km`);
  }

  return parts.join(' · ');
}

// Safe min/max for large arrays (avoids stack overflow with spread operator)
function getMinMax(arr: number[]): { min: number; max: number } {
  if (arr.length === 0) return { min: 0, max: 0 };
  let min = arr[0],
    max = arr[0];
  for (let i = 1; i < arr.length; i++) {
    if (arr[i] < min) min = arr[i];
    if (arr[i] > max) max = arr[i];
  }
  return { min, max };
}

function initMap(trail: Trail): void {
  if (typeof L === 'undefined') {
    const mapContainer = document.getElementById('trail-map');
    if (mapContainer) {
      mapContainer.innerHTML =
        '<p style="padding: 2rem; text-align: center; color: var(--text-secondary);">Map unavailable. Please check your internet connection or try disabling ad blockers.</p>';
    }
    console.error('Leaflet library failed to load');
    return;
  }

  try {
    map = L.map('trail-map', {
      zoomControl: true,
      scrollWheelZoom: true,
    });

    addBaseLayers(L, map, {
      newZealand: isNewZealandTrail(trail),
      australia: isAustralianTrail(trail),
      trailId: trail.config.id,
    });

    L.control.scale({ metric: true, imperial: false }).addTo(map);
    addExpandControl(map);
    addMapSkipLink(map);

    maxDistance = trail.track.totalDistance;

    drawMainRoute(trail);
    drawAlternates(trail.alternates || []);
    drawSideTrips((trail.sideTrips || []).filter(t => t.type !== 'terminus'));
    drawTermini((trail.sideTrips || []).filter(t => t.type === 'terminus'));
    drawWaypointMarkers(trail.waypoints || []);
    drawOffTrailWaypointMarkers(trail.offTrailWaypoints || []);
    drawPoiMarkers();

    hoverMarker = L.marker([0, 0], {
      keyboard: false, // a readout, not something to tab to
      icon: L.divIcon({
        className: 'elevation-hover-marker',
        iconSize: [12, 12],
        iconAnchor: [6, 6],
      }),
    });

    fitMapToBounds(trail);
  } catch (error) {
    console.error('Failed to initialize map:', error);
    const mapContainer = document.getElementById('trail-map');
    if (mapContainer) {
      mapContainer.innerHTML =
        '<p style="padding: 2rem; text-align: center; color: var(--text-secondary);">Failed to load map. Please try refreshing the page.</p>';
    }
  }
}

/**
 * "Skip the map", shown when a keyboard reaches it: every marker is a tab stop,
 * and a long trail has hundreds of them between here and the rest of the page.
 */
function addMapSkipLink(leafletMap: L.Map): void {
  const link = document.createElement('a');
  link.href = '#elevation-canvas';
  link.className = 'map-skip-link';
  link.textContent = 'Skip the map';
  leafletMap.getContainer().insertAdjacentElement('beforebegin', link);
}

const EXPAND_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>';
const COLLAPSE_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg>';

/**
 * A button under the zoom control that blows the map up to fill the window,
 * for a closer look at the topo detail, and shrinks it back (button or Esc).
 * A CSS overlay rather than the Fullscreen API, which iOS Safari only grants
 * to video.
 */
function addExpandControl(leafletMap: L.Map): void {
  const container = leafletMap.getContainer();
  let button: HTMLButtonElement | null = null;

  const renderButton = (expanded: boolean): void => {
    if (!button) return;
    button.innerHTML = expanded ? COLLAPSE_ICON : EXPAND_ICON;
    const label = expanded ? 'Exit full-window map' : 'Expand map to full window';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(expanded));
  };

  // Keeps the same spot in the middle of the map as it grows or shrinks.
  const setExpanded = (expanded: boolean): void => {
    const center = leafletMap.getCenter();
    container.classList.toggle('is-expanded', expanded);
    document.body.classList.toggle('map-expanded', expanded);
    renderButton(expanded);
    leafletMap.invalidateSize({ pan: false });
    leafletMap.panTo(center, { animate: false });
  };

  const ExpandControl = L.Control.extend({
    onAdd(): HTMLElement {
      const bar = L.DomUtil.create('div', 'leaflet-bar map-expand-control');
      button = L.DomUtil.create('button', 'map-expand-btn', bar) as HTMLButtonElement;
      button.type = 'button';
      L.DomEvent.disableClickPropagation(bar);
      button.addEventListener('click', () => {
        setExpanded(!container.classList.contains('is-expanded'));
      });
      return bar;
    },
  });
  new ExpandControl({ position: 'topleft' }).addTo(leafletMap);
  renderButton(false);

  collapseExpandedMap = () => {
    if (container.classList.contains('is-expanded')) setExpanded(false);
  };

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') collapseExpandedMap?.();
  });
}

function drawMainRoute(trail: Trail): void {
  setDisplayPoints(trail.track.displayPoints || trail.track.points);
  if (!displayPoints || displayPoints.length === 0) return;

  // A trail with route breaks is several lines, not one. Leaflet joins a flat
  // coordinate list up, so handing it one would draw Cook Strait as trail —
  // which is exactly what the single polyline here used to do.
  //
  // Left on the default SVG renderer on purpose, even though a long trail now
  // hands this 20,000+ points: Polyline's default `smoothFactor` of 1 runs
  // Douglas-Peucker in *screen pixels* on every reprojection, so the path the
  // browser actually gets never has more vertices than the zoom can resolve.
  // Canvas would trade that for redrawing the whole line per frame while
  // panning, and take the route-break dashes and the hover/click handlers into
  // less well-trodden code for no measured gain.
  const colors = mainRouteColors(currentBasemapTheme());
  const latLngs = mainRouteLatLngs(trail);
  mainRouteCasing = L.polyline(latLngs, {
    color: colors.casing,
    weight: 6,
    opacity: 1,
    interactive: false,
  }).addTo(map!);
  mainRoutePolyline = L.polyline(latLngs, {
    color: colors.line,
    weight: 3,
    opacity: 1,
  }).addTo(map!);

  drawRouteBreaks(trail);
  drawOffTrackSections(trail);

  trackPoints = trail.track.points;

  mainRoutePolyline.on('mousemove', handleMapHover);
  mainRoutePolyline.on('mouseout', clearProfileReading);
}

/** The main route as one coordinate list per walkable stretch. */
function mainRouteLatLngs(trail: Trail): [number, number][][] {
  const which = trail.track.displayPoints ? 'displayPoints' : 'points';
  return splitAtRouteBreaks(displayPoints, trail.track.breaks, which).map(stretch =>
    stretch.map(p => [p.lat, p.lon] as [number, number])
  );
}

/**
 * Draw each break as the straight line it is: dashed and grey, so it reads as
 * a link rather than as trail. The trail data puts a named "Trail ends" /
 * "Trail resumes" waypoint at either end, so the line only reports its width.
 */
function drawRouteBreaks(trail: Trail): void {
  routeBreakPolylines.forEach(line => {
    if (map && map.hasLayer(line)) map.removeLayer(line);
  });
  routeBreakPolylines = [];

  if (!map) return;
  const which = trail.track.displayPoints ? 'displayPoints' : 'points';
  for (const crossing of routeBreakCrossings(displayPoints, trail.track.breaks, which)) {
    const line = L.polyline(
      [
        [crossing.from.lat, crossing.from.lon],
        [crossing.to.lat, crossing.to.lon],
      ],
      { color: '#9e9e9e', weight: 2, opacity: 0.9, dashArray: '6 6' }
    )
      .addTo(map)
      .bindPopup(
        `<strong>Trail break</strong><br>${crossing.straightLineKm.toFixed(1)} km, not walked ` +
          'and not counted in the trail distance.'
      );
    routeBreakPolylines.push(line);
  }
}

/**
 * Off-track sections over the main route: white dashes inside the route's own
 * line, so the route reads as the same route but broken where there is no
 * formed track, and every overlay hue stays free. A click names the ground.
 * Cut at route breaks like the route itself, and redrawn on a direction flip.
 */
function drawOffTrackSections(trail: Trail): void {
  offTrackPolylines.forEach(line => {
    if (map && map.hasLayer(line)) map.removeLayer(line);
  });
  offTrackPolylines = [];

  if (!map) return;
  const which = trail.track.displayPoints ? 'displayPoints' : 'points';
  const breakStarts = routeBreakStarts(trail.track.breaks, which);
  for (const section of readOffTrackSections(trail.offTrackSections)) {
    const popup = offTrackPopupHtml(section);
    for (const run of offTrackSectionPaths(displayPoints, section, breakStarts)) {
      const line = L.polyline(
        run.map(p => [p.lat, p.lon] as [number, number]),
        { color: '#ffffff', weight: 3, opacity: 0.95, dashArray: '3 6', lineCap: 'butt' }
      )
        .addTo(map)
        .bindPopup(popup);
      // The dashes sit on the route line, so they carry its hover readout too.
      line.on('mousemove', handleMapHover);
      line.on('mouseout', clearProfileReading);
      offTrackPolylines.push(line);
    }
  }
}

/** A section's popup: what kind of ground, where, and the data's own note. */
function offTrackPopupHtml(section: OffTrackSection): string {
  const lengthKm = section.endKm - section.startKm;
  return (
    `<strong>Off-track: ${escapeHtml(offTrackKindLabel(section.kind))}</strong><br>` +
    `km ${section.startKm.toFixed(1)}–${section.endKm.toFixed(1)} (${lengthKm.toFixed(1)} km)` +
    (section.note ? `<br>${escapeHtml(section.note)}` : '') +
    (section.source ? `<br><small>Source: ${escapeHtml(section.source)}</small>` : '')
  );
}

/**
 * The list under the elevation profile: one row per section, in the direction
 * shown, so the shaded bands have words. Hidden when the trail has none.
 */
function renderOffTrackList(trail: Trail): void {
  const profile = document.querySelector('.elevation-profile');
  if (!profile) return;
  let host = document.getElementById('off-track-sections');
  const sections = readOffTrackSections(trail.offTrackSections);
  if (sections.length === 0) {
    host?.remove();
    return;
  }
  if (!host) {
    host = document.createElement('div');
    host.id = 'off-track-sections';
    host.className = 'off-track-sections';
    profile.insertAdjacentElement('afterend', host);
  }
  const rows = sections
    .map(
      s =>
        `<li><span class="off-track-km">km ${s.startKm.toFixed(1)}–${s.endKm.toFixed(1)}</span> ` +
        `<strong>${escapeHtml(offTrackKindLabel(s.kind))}</strong> (${(s.endKm - s.startKm).toFixed(1)} km)` +
        (s.note ? ` — ${escapeHtml(s.note)}` : '') +
        '</li>'
    )
    .join('');
  host.innerHTML =
    '<p class="off-track-caption">Shaded on the profile and dashed on the map: stretches with no formed or marked track.</p>' +
    `<ul>${rows}</ul>`;
}

function drawAlternates(alternates: RouteVariant[]): void {
  alternates.forEach(alt => {
    if (!alt.points || alt.points.length === 0) return;

    const latLngs = alt.points.map(p => [p.lat, p.lon] as [number, number]);
    L.polyline(latLngs, {
      color: '#ff9800',
      weight: 3,
      opacity: 0.8,
    })
      .addTo(map!)
      .bindPopup(`<strong>${escapeHtml(alt.name)}</strong><br>${escapeHtml(alt.distance)} km`);
  });
}

function drawSideTrips(sideTrips: RouteVariant[]): void {
  sideTrips.forEach(trip => {
    if (!trip.points || trip.points.length === 0) return;

    const latLngs = trip.points.map(p => [p.lat, p.lon] as [number, number]);
    L.polyline(latLngs, {
      color: '#9c27b0',
      weight: 3,
      opacity: 0.8,
    })
      .addTo(map!)
      .bindPopup(`<strong>${escapeHtml(trip.name)}</strong><br>${escapeHtml(trip.distance)} km`);
  });
}

/**
 * The free end of a terminus: the `endpoint` waypoint the generator puts there,
 * or failing that the last waypoint on the line.
 */
function terminusEndWaypoint(terminus: RouteVariant): VariantWaypoint | undefined {
  const wps = terminus.waypoints ?? [];
  return wps.find(wp => wp.type === 'endpoint') ?? wps[wps.length - 1];
}

/**
 * Alternative trail ends. Drawn in the alternate's orange — they are a way of
 * walking the trail, not a detour off it — but dashed and finished with a
 * marker at the free end, because the one thing that has to read off the map is
 * that this line stops somewhere rather than coming back.
 */
function drawTermini(termini: RouteVariant[]): void {
  termini.forEach(terminus => {
    if (!terminus.points || terminus.points.length === 0) return;

    const latLngs = terminus.points.map(p => [p.lat, p.lon] as [number, number]);
    const endWaypoint = terminusEndWaypoint(terminus);
    const endName = endWaypoint?.name ?? terminus.name;
    L.polyline(latLngs, {
      color: '#ff9800',
      weight: 3,
      opacity: 0.9,
      dashArray: '10 6',
    })
      .addTo(map!)
      .bindPopup(
        `<strong>${escapeHtml(terminus.name)}</strong><br>Alternative trail end` +
          `<br>${escapeHtml(terminus.distance)} km to ${escapeHtml(endName)}`
      );

    const end = terminus.points[terminus.points.length - 1];
    L.marker([end.lat, end.lon], {
      icon: createWaypointIcon(endWaypoint?.type ?? 'endpoint'),
      title: endName,
    })
      .addTo(map!)
      .bindPopup(
        () =>
          `<strong>${escapeHtml(endName)}</strong><br>End of ${escapeHtml(terminus.name)}` +
          `<br>${escapeHtml(terminus.distance)} km from the junction` +
          waypointOsmDetailsHtml(trailState.currentTrail, endWaypoint?.id)
      );
  });
}

function createWaypointIcon(type?: string): L.DivIcon {
  return L.divIcon({
    className: `waypoint-marker ${type || 'waypoint'} ${waypointFamilyClass(type)}`,
    // A turn-off shows its served type's icon: `hut-access` is the hut glyph.
    html: waypointIcon(type),
    iconSize: [24, 24],
    iconAnchor: [12, 12],
    popupAnchor: [0, -12],
  });
}

/**
 * Marker popup body. Extracted so a category change can rewrite it in place
 * rather than by rebuilding every marker on the map. Markers bind it as a
 * function, so it is built when the popup opens: the imported-trail page's POIs
 * (and so the "From OpenStreetMap" section) can arrive after the markers.
 */
function waypointPopupHtml(wp: Waypoint, index: number): string {
  return `
      <strong>${escapeHtml(wp.name || 'Waypoint')}</strong><br>
      ${escapeHtml(waypointTypeLabel(wp.type))}<br>
      ${(wp.totalDistance || 0).toFixed(1)} km along trail
      ${wp.elevation ? `<br>${Math.round(wp.elevation)}m elevation` : ''}
      ${walkInLine(wp)}
      <br><a href="#" class="popup-show-in-table" data-waypoint-index="${index}">Show in table</a>
      ${waypointOsmDetailsHtml(trailState.currentTrail, wp.id)}
    `;
}

/**
 * The popup's "km walk from the trail" line — only for a place that is walked
 * to (`placeWalk`): a turn-off's distance, or one ridden, is not a walk.
 */
function walkInLine(wp: Waypoint): string {
  const walk = placeWalk(wp);
  if (!walk) return '';
  return `<br>${walk.km.toFixed(1)} km walk from the trail${wp.offTrailPath ? ' (dotted)' : ''}`;
}

/**
 * Draw an off-route place's walk in from the route — the way `fetch-access`
 * found over OSM — as a dotted line in the route's colour. Only one is shown
 * at a time: it belongs to the open popup.
 */
function showAccessPath(path: Array<[number, number]>): void {
  hideAccessPath();
  if (!map) return;
  accessPathLine = accessPathLayer(path, mainRouteColor()).addTo(map);
  accessPathShown = path;
}

function hideAccessPath(): void {
  if (accessPathLine && map) map.removeLayer(accessPathLine);
  accessPathLine = null;
  accessPathShown = null;
}

/** Point at a marker and its row lights up; click it and, beside the map, the list goes there. */
function linkMarker(marker: L.Marker, rowId: string): void {
  const row = () => document.getElementById(rowId);
  marker.on('mouseover', () => explorer?.linkRow(row()));
  marker.on('mouseout', () => explorer?.linkRow(null));
  marker.on('click', () => explorer?.linkRow(row(), explorer.sideBySide()));
}

function drawWaypointMarkers(waypoints: Waypoint[]): void {
  waypointMarkers = [];
  hideAccessPath();
  // Leaflet is a CDN script, and `initMap` already degrades to a "map
  // unavailable" panel when it doesn't arrive. Every other map mutation in
  // `refreshDisplay` is guarded on `map`; these two were not, so reversing
  // direction on a page whose Leaflet was blocked threw instead of just
  // updating the table and the profile.
  if (!map) return;
  if (!waypoints || waypoints.length === 0) return;

  waypoints.forEach((wp, index) => {
    // The title is the marker's hover text and its only name to a screen reader.
    const marker = L.marker([wp.lat, wp.lon], {
      icon: createWaypointIcon(wp.type),
      title: wp.name || 'Waypoint',
    })
      .addTo(map!)
      .bindPopup(() => waypointPopupHtml(wp, index));

    const path = wp.offTrailPath;
    if (hasAccessPath(path)) {
      marker.on('popupopen', () => showAccessPath(path));
      marker.on('popupclose', hideAccessPath);
    }

    linkMarker(marker, `waypoint-row-${index}`);
    waypointMarkers.push({ marker, waypoint: wp, index });
  });
}

function drawOffTrailWaypointMarkers(waypoints: OffTrailWaypoint[]): void {
  offTrailMarkers.forEach(m => {
    if (map && map.hasLayer(m)) map.removeLayer(m);
  });
  offTrailMarkers = [];
  if (!map) return;
  if (!waypoints || waypoints.length === 0) return;

  waypoints.forEach((wp, index) => {
    const marker = L.marker([wp.lat, wp.lon], {
      icon: createWaypointIcon(wp.type),
      opacity: 1,
      title: wp.name || 'Waypoint',
    })
      .addTo(map!)
      .bindPopup(
        () => `
      <strong>${escapeHtml(wp.name || 'Waypoint')}</strong><br>
      ${escapeHtml(waypointTypeLabel(wp.type))}<br>
      ${(wp.distanceFromTrail / 1000).toFixed(1)} km from trail
      ${waypointOsmDetailsHtml(trailState.currentTrail, wp.id)}
    `
      );

    linkMarker(marker, `off-trail-row-${index}`);
    offTrailMarkers.push(marker);
  });
}

function fitMapToBounds(trail: Trail): void {
  const bounds = L.latLngBounds([]);

  const pts = trail.track.displayPoints || trail.track.points;
  pts.forEach(p => bounds.extend([p.lat, p.lon]));

  (trail.alternates || []).forEach(alt => {
    (alt.points || []).forEach(p => bounds.extend([p.lat, p.lon]));
  });

  (trail.sideTrips || []).forEach(trip => {
    (trip.points || []).forEach(p => bounds.extend([p.lat, p.lon]));
  });

  (trail.offTrailWaypoints || []).forEach(wp => bounds.extend([wp.lat, wp.lon]));

  map!.fitBounds(bounds, { padding: [20, 20] });
}

function handleMapHover(e: L.LeafletMouseEvent): void {
  if (!displayPoints.length) return;

  const latlng = e.latlng;
  // The nearest display point (degree-space distance, earliest point on a
  // tie), found through the grid index rather than a scan of every point.
  const nearestPoint = displayPointIndex.nearest(latlng.lat, latlng.lng);

  if (nearestPoint) {
    showElevationHover(nearestPoint.dist, nearestPoint.ele);
    explorer?.linkKm(nearestPoint.dist);
  }
}

function showElevationHover(distance: number, elevation: number, name?: string): void {
  const canvas = document.getElementById('elevation-canvas') as HTMLCanvasElement;
  const rect = canvas.getBoundingClientRect();
  const padding = chartPadding;
  const width = rect.width - padding.left - padding.right;

  const xPos = padding.left + (distance / maxDistance) * width;

  const hoverLine = document.querySelector('.elevation-profile .hover-line') as HTMLElement;
  const tooltip = document.querySelector('.elevation-profile .hover-tooltip') as HTMLElement;

  if (hoverLine) {
    hoverLine.style.left = `${xPos}px`;
    hoverLine.style.display = 'block';
  }

  if (tooltip) {
    tooltip.textContent = `${name ? `${name} · ` : ''}${distance.toFixed(1)} km, ${Math.round(elevation)}m`;
    tooltip.style.display = 'block';
    // To the left of the line where the right-hand side would run off the page.
    const fitsRight = xPos + 10 + tooltip.offsetWidth <= rect.width;
    // A long name on a phone may fit neither side: then it stays on the page, over the line.
    tooltip.style.left = `${fitsRight ? xPos + 10 : Math.max(0, xPos - 10 - tooltip.offsetWidth)}px`;
  }
}

function hideElevationHover(): void {
  const hoverLine = document.querySelector('.elevation-profile .hover-line') as HTMLElement;
  const tooltip = document.querySelector('.elevation-profile .hover-tooltip') as HTMLElement;
  if (hoverLine) hoverLine.style.display = 'none';
  if (tooltip) tooltip.style.display = 'none';
}

/** Take the reading off the profile, and its marker off the map. */
function clearProfileReading(): void {
  if (map && hoverMarker && map.hasLayer(hoverMarker)) map.removeLayer(hoverMarker);
  hideElevationHover();
  explorer?.linkKm(null);
}

/** Keep the profile's slider value on the point being read. */
function setProfileSlider(point: TrackPoint): void {
  profileKm = point.dist;
  const canvas = document.getElementById('elevation-canvas');
  canvas?.setAttribute('aria-valuenow', point.dist.toFixed(3));
  canvas?.setAttribute('aria-valuetext', `${point.dist.toFixed(1)} km, ${Math.round(point.ele)} m elevation`);
}

/** Put the slider back at the start of the trail, in the direction shown. */
function resetProfileSlider(): void {
  const canvas = document.getElementById('elevation-canvas');
  canvas?.setAttribute('aria-valuemin', '0');
  canvas?.setAttribute('aria-valuemax', maxDistance.toFixed(3));
  if (trackPoints.length > 0) setProfileSlider(trackPoints[0]);
}

/** Bring the map into view. Beside the list it already is, and the page must not jump. */
function revealMap(): void {
  if (explorer?.sideBySide()) return;
  document.getElementById('trail-map')?.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
}

function handleTableRowClick(waypointIndex: number): void {
  const markerInfo = waypointMarkers[waypointIndex];
  if (!markerInfo) return;

  revealMap();

  // A list that shows only what is on the map would change under the click if
  // the map moved; every place in it is on the map already. And while measuring
  // to this place, the whole stretch is what to show.
  if (!explorer?.followsMap() && !explorer?.fitMeasured(waypointIndex)) {
    const targetZoom = Math.max(map!.getZoom(), 13);
    map!.setView([markerInfo.waypoint.lat, markerInfo.waypoint.lon], targetZoom);
  }

  // Leaflet nudges the map to fit a popup, which would do the same.
  const popup = markerInfo.marker.getPopup();
  if (popup) popup.options.autoPan = !explorer?.followsMap();
  markerInfo.marker.openPopup();

  const row = document.getElementById(`waypoint-row-${waypointIndex}`);
  if (row) {
    row.classList.add('highlight-selected');
    setTimeout(() => row.classList.remove('highlight-selected'), 2000);
  }
}

/** A marker popup's "Show in table": bring the waypoint's row into view and open it. */
function scrollToTableRow(waypointIndex: number): void {
  // The full-window map covers the table, so it has to give way first.
  collapseExpandedMap?.();

  // Every marker stays on the map under a filter, so the row asked for may be
  // one the filter hides. Asking for it wins over the filter.
  if (!document.getElementById(`waypoint-row-${waypointIndex}`)) setWaypointFilter('all');
  const row = document.getElementById(`waypoint-row-${waypointIndex}`);
  if (!row) return;
  explorer?.reveal(row);

  // Opens the row and closes whichever other one was open: before the scroll,
  // since closing one above moves this row.
  if (expandedWaypointIndex !== waypointIndex) toggleWaypointExpansion(waypointIndex);
  row.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });

  row.classList.add('highlight-selected');
  setTimeout(() => row.classList.remove('highlight-selected'), 2000);

  // Keyboard focus follows, so the next Tab carries on from the row.
  row.focus({ preventScroll: true });
}

function toggleWaypointExpansion(waypointIndex: number): void {
  if (expandedWaypointIndex === waypointIndex) {
    collapseWaypointDetail(waypointIndex);
    expandedWaypointIndex = null;
  } else {
    // Collapse any expanded variant
    if (expandedVariantKey !== null) {
      collapseVariantDetail(expandedVariantKey);
      expandedVariantKey = null;
      expandedVariantWaypointIndex = null;
    }
    if (expandedWaypointIndex !== null) {
      collapseWaypointDetail(expandedWaypointIndex);
    }
    const trail = trailState.currentTrail;
    const wp = trail?.waypoints?.[waypointIndex];
    if (wp) {
      expandWaypointDetail(waypointIndex, wp);
      expandedWaypointIndex = waypointIndex;
    }
  }
  explorer?.selectionChanged(expandedWaypointIndex);
}

/** A row used by click or key: open or close it, and beside a map show the place there too. */
function activateWaypointRow(waypointIndex: number): void {
  toggleWaypointExpansion(waypointIndex);
  if (expandedWaypointIndex === waypointIndex && explorer?.sideBySide()) handleTableRowClick(waypointIndex);
}

function expandWaypointDetail(waypointIndex: number, wp: Waypoint): void {
  const row = document.getElementById(`waypoint-row-${waypointIndex}`);
  if (!row) return;

  // Add expanded styling to the row
  row.classList.add('waypoint-expanded');
  row.setAttribute('aria-expanded', 'true');
  const chevron = row.querySelector('.expand-chevron');
  if (chevron) chevron.classList.add('expanded');

  // Determine colspan dynamically
  const headerCells = document.querySelectorAll('.waypoints-table thead th');
  const colspan = headerCells.length || 9;

  // Build detail panel HTML
  const hasDesc = !!wp.description;
  const descHtml = hasDesc ? `<div class="waypoint-detail-description">${linkifyText(wp.description!)}</div>` : '';
  const coordsHtml = `<span class="waypoint-detail-coords">${wp.lat.toFixed(5)}, ${wp.lon.toFixed(5)} · <a href="https://www.google.com/maps?q=${wp.lat},${wp.lon}" target="_blank" rel="noopener noreferrer">Google Maps</a></span>`;

  const detailHtml = `
    <tr class="waypoint-detail-row" id="waypoint-detail-${waypointIndex}">
      <td colspan="${colspan}">
        <div class="waypoint-detail-panel${hasDesc ? '' : ' no-description'}">
          ${descHtml}
          ${waypointFactsHtml(trailState.currentTrail?.waypoints ?? [], waypointIndex, trailState.currentTrail?.track.totalDistance ?? 0, hasHeights())}
          <div class="waypoint-detail-actions">
            <a href="#" class="waypoint-show-on-map" data-waypoint-index="${waypointIndex}">Show on map</a>
            <button type="button" class="wp-measure" data-measure-index="${waypointIndex}" aria-pressed="false">Measure from here</button>
            ${coordsHtml}
          </div>
          ${renderTypeEditor(`wp-${waypointIndex}`, wp)}
        </div>
      </td>
    </tr>
  `;

  row.insertAdjacentHTML('afterend', detailHtml);
}

function collapseWaypointDetail(waypointIndex: number): void {
  const row = document.getElementById(`waypoint-row-${waypointIndex}`);
  if (row) {
    row.classList.remove('waypoint-expanded');
    row.setAttribute('aria-expanded', 'false');
    const chevron = row.querySelector('.expand-chevron');
    if (chevron) chevron.classList.remove('expanded');
  }
  const detailRow = document.getElementById(`waypoint-detail-${waypointIndex}`);
  if (detailRow) {
    detailRow.remove();
  }
}

// === Variant Expansion Functions ===

/**
 * Under 100 m a junction reads as "here". Past that the variant's end does not
 * actually touch what it attached to, and the junction km is a nearest-point
 * reading rather than a place you can walk off the trail, so it is said out
 * loud: " (≈1.2 km from the trail)".
 */
const JUNCTION_OFFSET_NOTE_THRESHOLD_METERS = 100;

function junctionOffsetNote(offsetMeters: number | undefined): string {
  if (offsetMeters == null || offsetMeters <= JUNCTION_OFFSET_NOTE_THRESHOLD_METERS) return '';
  return ` (\u2248${(offsetMeters / 1000).toFixed(1)} km from the trail)`;
}

/** CSS class that colours a variant's rows and detail panel. */
function variantTypeClass(type: RouteVariant['type']): string {
  if (type === 'side-trip') return 'type-side-trip';
  if (type === 'terminus') return 'type-terminus';
  return 'type-alternate';
}

/** Short label for a variant's class, as shown on its table row badge. */
function variantTypeLabel(type: RouteVariant['type']): string {
  if (type === 'side-trip') return 'Side Trip';
  if (type === 'terminus') return 'Terminus';
  return 'Alternate';
}

/**
 * "Ends at Chief Mountain, 10.4 km from the junction" — the sentence that
 * replaces an alternate's "Rejoins at" for a route whose far end is the point
 * of it. Falls back to the variant's own name when no endpoint waypoint came
 * with the track.
 */
function terminusEndsLine(terminus: RouteVariant): string {
  const endName = terminusEndWaypoint(terminus)?.name ?? terminus.name;
  const km = terminus.distance;
  const distancePart = typeof km === 'number' ? `, ${km.toFixed(1)} km from the junction` : '';
  return `Ends at ${endName}${distancePart}`;
}

/**
 * Row identity for a variant. The position carries the identity and the name is
 * only there to keep the key readable: alternates are routinely unnamed or
 * share a name with a neighbour ("Alternate", "Alt"), and a name-only key made
 * every one of those expand the first row's detail.
 *
 * The index is into `[...alternates, ...sideTrips]`, which is the order the
 * table is built from — see `allVariants` in renderWaypointsTable.
 */
function makeVariantKey(variant: RouteVariant, index: number): string {
  const slug = variant.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return `${variant.type}-${index}-${slug}`;
}

function findVariantByKey(key: string, trail: Trail): RouteVariant | null {
  const all = [...(trail.alternates || []), ...(trail.sideTrips || [])];
  for (let i = 0; i < all.length; i++) {
    if (makeVariantKey(all[i], i) === key) return all[i];
  }
  return null;
}

function toggleVariantExpansion(variantKey: string): void {
  if (expandedVariantKey === variantKey) {
    collapseVariantDetail(variantKey);
    expandedVariantKey = null;
    expandedVariantWaypointIndex = null;
  } else {
    // Collapse any expanded waypoint
    if (expandedWaypointIndex !== null) {
      collapseWaypointDetail(expandedWaypointIndex);
      expandedWaypointIndex = null;
      explorer?.selectionChanged(null);
    }
    // Collapse any previously expanded variant
    if (expandedVariantKey !== null) {
      collapseVariantDetail(expandedVariantKey);
    }
    const trail = trailState.currentTrail;
    if (!trail) return;
    const variant = findVariantByKey(variantKey, trail);
    if (variant) {
      expandVariantDetail(variantKey, variant);
      expandedVariantKey = variantKey;
      expandedVariantWaypointIndex = null;
    }
  }
}

function expandVariantDetail(variantKey: string, variant: RouteVariant): void {
  const row = document.querySelector(`tr[data-variant-key="${variantKey}"]`) as HTMLElement;
  if (!row) return;

  row.classList.add('variant-expanded');
  row.setAttribute('aria-expanded', 'true');
  const chevron = row.querySelector('.expand-chevron');
  if (chevron) chevron.classList.add('expanded');

  const headerCells = document.querySelectorAll('.waypoints-table thead th');
  const colspan = headerCells.length || 9;

  const typeClass = variantTypeClass(variant.type);
  const wps = variant.waypoints || [];

  // Stats line. A variant that hangs off another alternate says so: its km are
  // ordinary trail km, but "branches at 1247 km" alone would send a reader
  // looking for a junction on the main route that is not there.
  const branchLabel = variant.parent
    ? `Branches off ${escapeHtml(variant.parent.name)} at:`
    : `${variant.type === 'side-trip' ? 'Starts' : 'Branches'} at:`;
  let statsHtml = `<span class="variant-stat"><strong>Distance:</strong> ${variant.distance} km</span>`;
  statsHtml += `<span class="variant-stat"><strong>Elevation:</strong> +${variant.elevation?.ascent || 0}m / -${variant.elevation?.descent || 0}m</span>`;
  if (variant.startDistance != null) {
    statsHtml += `<span class="variant-stat"><strong>${branchLabel}</strong> ${variant.startDistance.toFixed(1)} km${junctionOffsetNote(variant.startOffsetMeters)}</span>`;
  }
  if (variant.type === 'alternate' && variant.endDistance != null) {
    statsHtml += `<span class="variant-stat"><strong>Rejoins:</strong> ${variant.endDistance.toFixed(1)} km${junctionOffsetNote(variant.endOffsetMeters)}</span>`;
  }
  // A terminus has no rejoin to quote; what a reader needs instead is where the
  // line actually stops and how far away that is.
  if (variant.type === 'terminus') {
    statsHtml += `<span class="variant-stat">${escapeHtml(terminusEndsLine(variant))}</span>`;
  }

  // Waypoints table
  let waypointsHtml: string;
  if (wps.length > 0) {
    const wpRows = wps
      .map((wp, i) => {
        const descIndicator = wp.description
          ? ' <span class="has-description-indicator" title="Has additional info"></span>'
          : '';
        return `
        <tr class="variant-waypoint-row" data-variant-key="${escapeHtml(variantKey)}" data-variant-wp-index="${i}"
            tabindex="0" role="button" aria-expanded="false">
          <td><span class="expand-chevron">&#9654;</span> ${escapeHtml(wp.name)}${descIndicator}</td>
          ${renderTypeBadge(wp.type)}
          <td class="numeric">${wp.elevation}</td>
          <td class="numeric">${wp.distance.toFixed(1)}</td>
          <td class="numeric">${wp.totalDistance.toFixed(1)}</td>
          <td class="numeric">+${wp.ascent}</td>
          <td class="numeric">-${wp.descent}</td>
        </tr>
      `;
      })
      .join('');

    waypointsHtml = `
      <div class="variant-waypoints">
        <h4>Waypoints on this route (${wps.length})</h4>
        <table class="variant-waypoints-table">
          <thead>
            <tr>
              <th>Location</th>
              <th>Type</th>
              <th class="numeric">Elev (m)</th>
              <th class="numeric">Dist (km)</th>
              <th class="numeric">Total (km)</th>
              <th class="numeric">Gain</th>
              <th class="numeric">Loss</th>
            </tr>
          </thead>
          <tbody>${wpRows}</tbody>
        </table>
      </div>
    `;
  } else {
    waypointsHtml = '<p class="variant-no-waypoints">No waypoints on this route</p>';
  }

  // Show on map button
  const showOnMapHtml = `<a href="#" class="variant-show-on-map" data-variant-key="${escapeHtml(variantKey)}">Show on map</a>`;

  const detailHtml = `
    <tr class="variant-detail-row" id="variant-detail-${escapeHtml(variantKey)}">
      <td colspan="${colspan}">
        <div class="variant-detail-panel ${typeClass}">
          <div class="variant-header">
            <div class="variant-headline-stats">${statsHtml}</div>
            ${showOnMapHtml}
          </div>
          ${waypointsHtml}
        </div>
      </td>
    </tr>
  `;

  row.insertAdjacentHTML('afterend', detailHtml);
}

function collapseVariantDetail(variantKey: string): void {
  const row = document.querySelector(`tr[data-variant-key="${variantKey}"].variant-expandable`) as HTMLElement;
  if (row) {
    row.classList.remove('variant-expanded');
    row.setAttribute('aria-expanded', 'false');
    const chevron = row.querySelector('.expand-chevron');
    if (chevron) chevron.classList.remove('expanded');
  }
  const detailRow = document.getElementById(`variant-detail-${variantKey}`);
  if (detailRow) detailRow.remove();
}

function toggleVariantWaypointExpansion(variantKey: string, wpIndex: number): void {
  if (expandedVariantWaypointIndex === wpIndex) {
    collapseVariantWaypointDetail(variantKey, wpIndex);
    expandedVariantWaypointIndex = null;
  } else {
    if (expandedVariantWaypointIndex !== null) {
      collapseVariantWaypointDetail(variantKey, expandedVariantWaypointIndex);
    }
    const trail = trailState.currentTrail;
    if (!trail) return;
    const variant = findVariantByKey(variantKey, trail);
    const wp = variant?.waypoints?.[wpIndex];
    if (wp) {
      expandVariantWaypointDetail(variantKey, wpIndex, wp);
      expandedVariantWaypointIndex = wpIndex;
    }
  }
}

function expandVariantWaypointDetail(variantKey: string, wpIndex: number, wp: VariantWaypoint): void {
  const row = document.querySelector(
    `tr.variant-waypoint-row[data-variant-key="${variantKey}"][data-variant-wp-index="${wpIndex}"]`
  ) as HTMLElement;
  if (!row) return;

  row.classList.add('waypoint-expanded');
  row.setAttribute('aria-expanded', 'true');
  const chevron = row.querySelector('.expand-chevron');
  if (chevron) chevron.classList.add('expanded');

  const colspan = 7; // variant waypoints table has 7 columns
  const hasDesc = !!wp.description;
  const descHtml = hasDesc ? `<div class="waypoint-detail-description">${linkifyText(wp.description!)}</div>` : '';
  const coordsHtml = `<span class="waypoint-detail-coords">${wp.lat.toFixed(5)}, ${wp.lon.toFixed(5)} · <a href="https://www.google.com/maps?q=${wp.lat},${wp.lon}" target="_blank" rel="noopener noreferrer">Google Maps</a></span>`;

  const detailHtml = `
    <tr class="variant-wp-detail-row" id="variant-wp-detail-${escapeHtml(variantKey)}-${wpIndex}">
      <td colspan="${colspan}">
        <div class="waypoint-detail-panel${hasDesc ? '' : ' no-description'}">
          ${descHtml}
          <div class="waypoint-detail-actions">
            <a href="#" class="variant-wp-show-on-map" data-variant-key="${escapeHtml(variantKey)}" data-variant-wp-index="${wpIndex}">Show on map</a>
            ${coordsHtml}
          </div>
        </div>
      </td>
    </tr>
  `;

  row.insertAdjacentHTML('afterend', detailHtml);
}

function collapseVariantWaypointDetail(variantKey: string, wpIndex: number): void {
  const row = document.querySelector(
    `tr.variant-waypoint-row[data-variant-key="${variantKey}"][data-variant-wp-index="${wpIndex}"]`
  ) as HTMLElement;
  if (row) {
    row.classList.remove('waypoint-expanded');
    row.setAttribute('aria-expanded', 'false');
    const chevron = row.querySelector('.expand-chevron');
    if (chevron) chevron.classList.remove('expanded');
  }
  const detailRow = document.getElementById(`variant-wp-detail-${variantKey}-${wpIndex}`);
  if (detailRow) detailRow.remove();
}

// === Off-Trail Waypoint Expansion Functions ===

let expandedOffTrailIndex: number | null = null;

function toggleOffTrailExpansion(index: number): void {
  if (expandedOffTrailIndex === index) {
    collapseOffTrailDetail(index);
    expandedOffTrailIndex = null;
  } else {
    // Collapse any expanded main waypoint or variant
    if (expandedWaypointIndex !== null) {
      collapseWaypointDetail(expandedWaypointIndex);
      expandedWaypointIndex = null;
      explorer?.selectionChanged(null);
    }
    if (expandedVariantKey !== null) {
      collapseVariantDetail(expandedVariantKey);
      expandedVariantKey = null;
      expandedVariantWaypointIndex = null;
    }
    if (expandedOffTrailIndex !== null) {
      collapseOffTrailDetail(expandedOffTrailIndex);
    }
    const trail = trailState.currentTrail;
    const wp = trail?.offTrailWaypoints?.[index];
    if (wp) {
      expandOffTrailDetail(index, wp);
      expandedOffTrailIndex = index;
    }
  }
}

function expandOffTrailDetail(index: number, wp: OffTrailWaypoint): void {
  const row = document.getElementById(`off-trail-row-${index}`);
  if (!row) return;

  row.classList.add('waypoint-expanded');
  row.setAttribute('aria-expanded', 'true');
  const chevron = row.querySelector('.expand-chevron');
  if (chevron) chevron.classList.add('expanded');

  const headerCells = document.querySelectorAll('.waypoints-table thead th');
  const colspan = headerCells.length || 9;

  const hasDesc = !!wp.description;
  const descHtml = hasDesc ? `<div class="waypoint-detail-description">${linkifyText(wp.description!)}</div>` : '';
  const coordsHtml = `<span class="waypoint-detail-coords">${wp.lat.toFixed(5)}, ${wp.lon.toFixed(5)} · <a href="https://www.google.com/maps?q=${wp.lat},${wp.lon}" target="_blank" rel="noopener noreferrer">Google Maps</a></span>`;

  const detailHtml = `
    <tr class="waypoint-detail-row" id="off-trail-detail-${index}">
      <td colspan="${colspan}">
        <div class="waypoint-detail-panel${hasDesc ? '' : ' no-description'}">
          ${descHtml}
          <div class="waypoint-detail-actions">
            <a href="#" class="off-trail-show-on-map" data-off-trail-index="${index}">Show on map</a>
            ${coordsHtml}
          </div>
          ${renderTypeEditor(`off-${index}`, wp)}
        </div>
      </td>
    </tr>
  `;

  row.insertAdjacentHTML('afterend', detailHtml);
}

function collapseOffTrailDetail(index: number): void {
  const row = document.getElementById(`off-trail-row-${index}`);
  if (row) {
    row.classList.remove('waypoint-expanded');
    row.setAttribute('aria-expanded', 'false');
    const chevron = row.querySelector('.expand-chevron');
    if (chevron) chevron.classList.remove('expanded');
  }
  const detailRow = document.getElementById(`off-trail-detail-${index}`);
  if (detailRow) detailRow.remove();
}

function handleOffTrailShowOnMap(index: number): void {
  if (!map) return;
  const trail = trailState.currentTrail;
  const wp = trail?.offTrailWaypoints?.[index];
  if (!wp) return;

  revealMap();
  const targetZoom = Math.max(map.getZoom(), 14);
  map.setView([wp.lat, wp.lon], targetZoom);
  // Says which of the markers now in view it is, as a main waypoint's does.
  offTrailMarkers[index]?.openPopup();
}

function handleVariantShowOnMap(variantKey: string): void {
  if (!map) return;
  const trail = trailState.currentTrail;
  if (!trail) return;
  const variant = findVariantByKey(variantKey, trail);
  if (!variant?.points || variant.points.length === 0) return;

  revealMap();
  const bounds = L.latLngBounds(variant.points.map(p => [p.lat, p.lon] as [number, number]));
  map.fitBounds(bounds, { padding: [40, 40] });
}

function handleVariantWaypointShowOnMap(variantKey: string, wpIndex: number): void {
  if (!map) return;
  const trail = trailState.currentTrail;
  if (!trail) return;
  const variant = findVariantByKey(variantKey, trail);
  const wp = variant?.waypoints?.[wpIndex];
  if (!wp) return;

  revealMap();
  const targetZoom = Math.max(map.getZoom(), 14);
  map.setView([wp.lat, wp.lon], targetZoom);
  // Most of these have no marker of their own, so the popup is what shows
  // where the place is.
  L.popup()
    .setLatLng([wp.lat, wp.lon])
    .setContent(
      `<strong>${escapeHtml(wp.name || 'Waypoint')}</strong><br>${escapeHtml(waypointTypeLabel(wp.type))}` +
        `<br>On ${escapeHtml(variant.name || 'an unnamed route')}` +
        waypointOsmDetailsHtml(trail, wp.id)
    )
    .openOn(map);
}

function setupElevationHover(): void {
  const canvas = document.getElementById('elevation-canvas') as HTMLCanvasElement;
  const profileDiv = document.querySelector('.elevation-profile') as HTMLElement;

  // The map sets these too, but the profile has to read without one (Leaflet
  // comes from a CDN, and the page stands without it).
  const shown = trailState.currentTrail;
  if (shown) {
    trackPoints = shown.track.points;
    maxDistance = shown.track.totalDistance;
  }

  const hoverLine = document.createElement('div');
  hoverLine.className = 'hover-line';
  profileDiv.appendChild(hoverLine);

  const tooltip = document.createElement('div');
  tooltip.className = 'hover-tooltip';
  profileDiv.appendChild(tooltip);

  /** The track point under a pointer, or null in the margins around the plot. */
  const pointAt = (clientX: number): TrackPoint | null => {
    const rect = canvas.getBoundingClientRect();
    const width = rect.width - chartPadding.left - chartPadding.right;
    const x = clientX - rect.left - chartPadding.left;
    if (x < 0 || x > width) return null;
    return pointAtKm((x / width) * maxDistance);
  };
  const pointAtKm = (km: number): TrackPoint | null => trackPoints[findNearestByDistance(trackPoints, km)] ?? null;

  /** Read one point out on the profile, and mark it on the map when there is one. */
  const showPoint = (point: TrackPoint): void => {
    if (map && hoverMarker) {
      hoverMarker.setLatLng([point.lat, point.lon]);
      if (!map.hasLayer(hoverMarker)) hoverMarker.addTo(map);
    }
    showElevationHover(point.dist, point.ele);
    setProfileSlider(point);
    explorer?.linkKm(point.dist);
  };

  const goToPoint = (point: TrackPoint): void => {
    // On a phone the profile rides along over the list, with the map scrolled
    // away: there it moves the list, not the reader.
    if (explorer?.profilePinned()) {
      showPoint(point);
      explorer.scrollToKm(point.dist);
      return;
    }
    if (explorer?.sideBySide()) explorer.scrollToKm(point.dist);
    if (!map) return;
    showPoint(point);
    // Moving the map would change a list that shows only what is on it.
    if (explorer?.followsMap()) return;
    revealMap();
    map.setView([point.lat, point.lon], Math.max(map.getZoom(), 14));
  };

  // Pointer events, so a finger dragged along the profile reads it as a mouse
  // does (`touch-action: pan-y` leaves only vertical drags to the page). A
  // finger covers what it points at, so its reading stays after it lifts.
  const readPointer = (e: PointerEvent): void => {
    const point = pointAt(e.clientX);
    if (point) showPoint(point);
    else clearProfileReading();
  };
  let touchStartX: number | null = null;
  canvas.addEventListener('pointerdown', e => {
    touchStartX = e.pointerType === 'touch' ? e.clientX : null;
    readPointer(e);
  });
  canvas.addEventListener('pointermove', e => {
    readPointer(e);
    // A finger drawn along the pinned profile takes the list with it. Only once
    // it has clearly moved sideways: a touch may be the start of a page scroll.
    if (
      e.pointerType !== 'touch' ||
      touchStartX == null ||
      Math.abs(e.clientX - touchStartX) < 8 ||
      !explorer?.profilePinned()
    )
      return;
    const point = pointAt(e.clientX);
    if (point) explorer.scrollToKm(point.dist, 'auto');
  });
  canvas.addEventListener('pointerup', () => (touchStartX = null));
  // The browser took the touch over to scroll the page.
  canvas.addEventListener('pointercancel', () => {
    touchStartX = null;
    clearProfileReading();
  });
  canvas.addEventListener('pointerleave', e => {
    if (e.pointerType !== 'touch') clearProfileReading();
  });
  document.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' && e.target !== canvas) clearProfileReading();
  });

  canvas.addEventListener('click', e => {
    const point = pointAt(e.clientX);
    if (point) goToPoint(point);
  });

  // The canvas is one picture to a screen reader and a dead spot to a keyboard,
  // so it is offered as a slider along the trail: each step reads out the km
  // and the height there.
  canvas.tabIndex = 0;
  canvas.setAttribute('role', 'slider');
  canvas.setAttribute(
    'aria-label',
    'Elevation profile. Arrow keys move along the trail, Enter goes to the point on the map or in the list'
  );
  resetProfileSlider();
  canvas.addEventListener('keydown', e => {
    // Alt+Left and friends belong to the browser.
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const km = profileKm;
    const targets: Partial<Record<string, number>> = {
      ArrowRight: km + maxDistance / 100,
      ArrowUp: km + maxDistance / 100,
      ArrowLeft: km - maxDistance / 100,
      ArrowDown: km - maxDistance / 100,
      PageUp: km + maxDistance / 10,
      PageDown: km - maxDistance / 10,
      Home: 0,
      End: maxDistance,
      Enter: km,
    };
    const target = targets[e.key];
    if (target === undefined) return;
    const nextKm = Math.min(maxDistance, Math.max(0, target));
    const point = pointAtKm(nextKm);
    if (!point) return;
    e.preventDefault();
    if (e.key === 'Enter') goToPoint(point);
    else showPoint(point);
    // Not the point's own km: on a sparse track the nearest point can be the
    // one just left, and the next key press must still make headway.
    profileKm = nextKm;
  });
  canvas.addEventListener('blur', clearProfileReading);

  canvas.style.cursor = 'pointer';
}

function updateStats(trail: Trail): void {
  document.getElementById('distance')!.textContent = trail.track.totalDistance.toFixed(1);
  document.getElementById('ascent')!.textContent = Math.round(trail.track.totalAscent).toString();
  document.getElementById('descent')!.textContent = Math.round(trail.track.totalDescent).toString();
  document.getElementById('points')!.textContent = trail.track.points.length.toLocaleString();
}

function drawElevationProfile(points: TrackPoint[], offTrack: readonly OffTrackSection[] = []): void {
  const canvas = document.getElementById('elevation-canvas') as HTMLCanvasElement;
  const ctx = canvas.getContext('2d')!;
  const rect = canvas.getBoundingClientRect();

  canvas.width = rect.width * window.devicePixelRatio;
  canvas.height = rect.height * window.devicePixelRatio;
  ctx.scale(window.devicePixelRatio, window.devicePixelRatio);

  if (points.length === 0) return;

  const distances = points.map(p => p.dist);
  const { max: maxDist } = getMinMax(distances);

  // The phone's axis: from 0 m to the first labelled line above the trail's
  // high point, not fitted to its low and high points, so a climb looks the
  // same on both.
  const { minM: eleMin, maxM: eleMax, ticks: eleTicks } = eleAxis(eleBounds(points), 4);
  const eleRange = eleMax - eleMin || 1;
  const distTicks = niceAxisTicks(0, maxDist, 5);

  // Measure the widest elevation label to size left padding
  ctx.font = '12px system-ui, sans-serif';
  let maxLabelWidth = 0;
  for (const tick of eleTicks) {
    const w = ctx.measureText(`${Math.round(tick)}m`).width;
    if (w > maxLabelWidth) maxLabelWidth = w;
  }

  chartPadding = { top: 20, right: 20, bottom: 30, left: maxLabelWidth + 15 };
  const padding = chartPadding;
  const width = rect.width - padding.left - padding.right;
  const height = rect.height - padding.top - padding.bottom;

  const axisColor = themeColor('--chart-text', '#666');
  const gridColor = themeColor('--chart-grid', '#ddd');
  const gridSoftColor = themeColor('--chart-grid-soft', '#eee');

  // Draw elevation (Y) axis grid lines and labels
  ctx.fillStyle = axisColor;
  ctx.font = '12px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const tick of eleTicks) {
    const y = padding.top + height - ((tick - eleMin) / eleRange) * height;
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padding.left, y);
    ctx.lineTo(padding.left + width, y);
    ctx.stroke();
    ctx.fillText(`${Math.round(tick)}m`, padding.left - 5, y);
  }

  // Draw distance (X) axis grid lines and labels
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const tick of distTicks) {
    const x = padding.left + (tick / maxDist) * width;
    ctx.strokeStyle = gridSoftColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, padding.top);
    ctx.lineTo(x, padding.top + height);
    ctx.stroke();
    ctx.fillText(`${Math.round(tick)} km`, x, padding.top + height + 5);
  }

  // Off-track sections as shaded bands behind the line, from the axis up.
  if (offTrack.length > 0) {
    ctx.fillStyle = themeColor('--chart-off-track', 'rgba(217, 119, 6, 0.16)');
    for (const section of offTrack) {
      const x1 = padding.left + (Math.max(0, section.startKm) / maxDist) * width;
      const x2 = padding.left + (Math.min(maxDist, section.endKm) / maxDist) * width;
      if (x2 > x1) ctx.fillRect(x1, padding.top, Math.max(1, x2 - x1), height);
    }
  }

  // Draw elevation profile line
  ctx.beginPath();
  ctx.strokeStyle = themeColor('--chart-line', '#2D6A4F');
  ctx.lineWidth = 2;

  points.forEach((point, i) => {
    const x = padding.left + (point.dist / maxDist) * width;
    const y = padding.top + height - ((point.ele - eleMin) / eleRange) * height;

    if (i === 0) {
      ctx.moveTo(x, y);
    } else {
      ctx.lineTo(x, y);
    }
  });
  ctx.stroke();

  // Fill area under the curve
  ctx.lineTo(padding.left + width, padding.top + height);
  ctx.lineTo(padding.left, padding.top + height);
  ctx.closePath();
  ctx.fillStyle = themeColor('--chart-fill', 'rgba(33, 150, 243, 0.1)');
  ctx.fill();
}

function renderWaypoints(
  waypoints: Waypoint[] | undefined,
  alternates: RouteVariant[] | undefined,
  sideTrips: RouteVariant[] | undefined,
  offTrailWaypoints?: OffTrailWaypoint[]
): void {
  const container = document.getElementById('waypoints-container')!;

  if ((!waypoints || waypoints.length === 0) && (!offTrailWaypoints || offTrailWaypoints.length === 0)) {
    container.innerHTML = '<p>No waypoints defined</p>';
    updateFilterChrome(0, 0, null);
    return;
  }

  const filter = waypointFilter;
  const isFiltered = filter !== 'all';

  // Row highlighting is type-driven, like the filter (see `getRowClass` at
  // module scope). It used to be a keyword scan of the name and description
  // ('grocer', 'iga', 'coles', …), which meant three different notions of
  // "resupply" in one file; the shared taxonomy is the single one.

  interface TableRow {
    rowType: 'waypoint' | 'variant-start' | 'variant-end';
    distance: number;
    data: Waypoint | RouteVariant;
    waypointIndex?: number;
    /** Index into `allVariants` — the variant's row identity. */
    variantIndex?: number;
    leg?: WaypointLeg;
  }

  const allVariants = [...(alternates || []), ...(sideTrips || [])];
  const tableRows: TableRow[] = [];

  // The legs are computed over the filtered set, so a filtered "Leg (km)" is the
  // gap from the previous *visible* row rather than from the previous waypoint
  // in the unfiltered list.
  const legs = computeWaypointLegs(waypoints || [], filter);
  for (const leg of legs) {
    tableRows.push({
      rowType: 'waypoint',
      distance: leg.wp.totalDistance ?? 0,
      data: leg.wp,
      waypointIndex: leg.waypointIndex,
      leg,
    });
  }

  // Route-variant markers are navigational furniture — "this alternate branches
  // here" — not places you can get water or food, so a family filter drops them
  // rather than leaving rows in the table that answer neither question and break
  // up the leg reading.
  if (!isFiltered) {
    allVariants.forEach((variant, variantIndex) => {
      if (variant.startDistance != null) {
        tableRows.push({
          rowType: 'variant-start',
          distance: variant.startDistance,
          data: variant,
          variantIndex,
        });
      }
      if (variant.type === 'alternate' && variant.endDistance != null) {
        tableRows.push({
          rowType: 'variant-end',
          distance: variant.endDistance,
          data: variant,
          variantIndex,
        });
      }
    });
  }

  tableRows.sort((a, b) => a.distance - b.distance);

  // OSM points of interest, interleaved by trail km but structurally inert:
  // they are not in `computeWaypointLegs`, so no leg, no summary line and no
  // CSV figure moves because a POI is on screen, and their rows carry none of
  // the hooks the delegated click handler matches on.
  //
  // Under a family filter only the matching POI family stays, for the same
  // reason the waypoint rows are filtered — a "where is water?" reading should
  // not be broken up by bus stops.
  const poiRows = visiblePois(trailState.currentTrail?.pois, poiFilter).filter(
    poi => !isFiltered || poi.category === (filter === 'sleep' ? 'camping' : filter)
  );
  const interleaved = interleavePoisByDistance(tableRows, poiRows, row => row.distance);

  const numeric = (value: number | null | undefined, digits = 0): string =>
    value == null ? '—' : value.toFixed(digits);

  const track = trailState.currentTrail?.track;
  const breakStarts = routeBreakStarts(track?.breaks, 'points');
  const withHeights = hasHeights();
  const heights = getMinMax((track?.points ?? []).map(p => p.ele));

  /** What the explorer reads off a row: its name, and where it is. */
  const placeAttrs = (name: string, at: { lat: number; lon: number }, km?: number): string =>
    `data-name="${escapeHtml(name)}" data-lat="${at.lat}" data-lon="${at.lon}"${km == null ? '' : ` data-km="${km}"`}`;

  const placeCell = (name: string | undefined, type: string | undefined, after: string): string =>
    `<td class="wp-place"><span class="expand-chevron">&#9654;</span> <span class="wp-icon">${waypointIcon(type)}</span><span class="wp-name">${escapeHtml(name || 'Unnamed')}</span>${after}</td>`;

  const legShape = (wp: Waypoint, leg: WaypointLeg): string =>
    track && withHeights && leg.legKm != null && wp.totalDistance != null
      ? legShapeSvg(track.points, wp.totalDistance - leg.legKm, wp.totalDistance, heights, breakStarts)
      : '';

  function renderWaypointRow(wp: Waypoint, waypointIndex: number, leg: WaypointLeg): string {
    const descIndicator = wp.description
      ? ' <span class="has-description-indicator" title="Has additional info"></span>'
      : '';
    return `
      <tr class="wp-row ${getRowClass(wp)}"
          id="waypoint-row-${waypointIndex}"
          ${placeAttrs(wp.name || 'Unnamed', wp, wp.totalDistance)}
          data-type="${escapeHtml(wp.type || '')}"
          ${leg.legKm != null && leg.legKm >= 0.05 && wp.totalDistance != null ? `data-leg-start="${wp.totalDistance - leg.legKm}"` : ''}
          data-waypoint-index="${waypointIndex}"
          tabindex="0"
          role="button"
          aria-expanded="false"
          aria-controls="waypoint-detail-${waypointIndex}">
        ${placeCell(wp.name, wp.type, descIndicator)}
        ${renderTypeBadge(wp.type)}
        <td class="numeric wp-elev">${wp.elevation ?? '-'}</td>
        <td class="numeric wp-leg">${isFiltered ? numeric(leg.legKm, 1) : (wp.distance?.toFixed(1) ?? '-')}${legShape(wp, leg)}</td>
        <td class="numeric wp-total"><span class="wp-km">${wp.totalDistance?.toFixed(1) ?? '-'}</span></td>
        <td class="numeric wp-gain">${isFiltered ? numeric(leg.legAscent) : (wp.ascent ?? '-')}</td>
        <td class="numeric wp-loss">${isFiltered ? numeric(leg.legDescent) : (wp.descent ?? '-')}</td>
        <td class="numeric wp-extra">${wp.totalAscent ?? '-'}</td>
        <td class="numeric wp-extra">${wp.totalDescent ?? '-'}</td>
      </tr>
    `;
  }

  function renderVariantRow(variant: RouteVariant, variantIndex: number, isStart: boolean): string {
    const typeClass = variantTypeClass(variant.type);
    const typeLabel = variantTypeLabel(variant.type);
    const actionLabel = isStart ? (variant.type === 'side-trip' ? 'starts' : 'branches') : 'rejoins';
    const distance = isStart ? variant.startDistance : variant.endDistance;

    const junction = isStart ? variant.points?.[0] : variant.points?.[variant.points.length - 1];

    const variantKey = makeVariantKey(variant, variantIndex);
    const hasWaypoints = (variant.waypoints?.length ?? 0) > 0;
    const isExpandable = isStart;
    const expandableAttrs = isExpandable
      ? `data-variant-key="${escapeHtml(variantKey)}" tabindex="0" role="button" aria-expanded="false"`
      : '';
    const expandableClass = isExpandable ? ' variant-expandable' : '';
    const chevronHtml = isExpandable ? '<span class="expand-chevron">&#9654;</span> ' : '';
    const waypointDot =
      isExpandable && hasWaypoints ? ` <span class="has-waypoints-indicator" title="Has waypoints"></span>` : '';

    return `
      <tr class="variant-row ${typeClass}${expandableClass}" ${expandableAttrs}
          ${junction ? placeAttrs(variant.name, junction, distance) : ''}>
        <td colspan="2">
          <span class="variant-marker ${typeClass}">
            ${chevronHtml}<span class="variant-icon">${isStart ? '\u2197' : '\u2198'}</span>
            <strong>${escapeHtml(variant.name)}</strong>${waypointDot}
            <span class="variant-action">${actionLabel} here</span>
          </span>
        </td>
        <td colspan="2" class="variant-stats-cell">
          <span class="variant-inline-stats">
            ${variant.distance} km \u00B7 +${variant.elevation?.ascent || 0}m / -${variant.elevation?.descent || 0}m
          </span>
        </td>
        <td class="numeric wp-total">${distance?.toFixed(1) ?? '-'}</td>
        <td colspan="4" class="variant-kind-cell">
          <span class="variant-type-badge ${typeClass}">${typeLabel}</span>
        </td>
      </tr>
    `;
  }

  // Off-trail waypoints, unlike variant markers, are real places: a water source
  // 200 m off the trail is exactly what the water filter is for. So they stay,
  // filtered to the family. Their leg cells are already em dashes — an off-trail
  // point has no position along the track, so no honest leg can be derived.
  const allOffTrail = offTrailWaypoints || [];
  const offTrail = isFiltered
    ? allOffTrail.map((wp, index) => ({ wp, index })).filter(({ wp }) => matchesFilter(wp, filter))
    : allOffTrail.map((wp, index) => ({ wp, index }));

  function renderOffTrailRow(wp: OffTrailWaypoint, index: number): string {
    const descIndicator = wp.description
      ? ' <span class="has-description-indicator" title="Has additional info"></span>'
      : '';
    const distLabel =
      wp.distanceFromTrail >= 1000 ? `${(wp.distanceFromTrail / 1000).toFixed(1)} km` : `${wp.distanceFromTrail}m`;
    return `
      <tr class="off-trail-row"
          id="off-trail-row-${index}"
          data-off-trail-index="${index}"
          ${placeAttrs(wp.name || 'Unnamed', wp)}
          tabindex="0"
          role="button"
          aria-expanded="false">
        ${placeCell(wp.name, wp.type, descIndicator)}
        ${renderTypeBadge(wp.type)}
        <td class="numeric wp-extra">-</td>
        <td class="numeric off-trail-distance">${distLabel} off-trail</td>
        <td class="numeric wp-extra">-</td>
        <td class="numeric wp-extra">-</td>
        <td class="numeric wp-extra">-</td>
        <td class="numeric wp-extra">-</td>
        <td class="numeric wp-extra">-</td>
      </tr>
    `;
  }

  const offTrailSection =
    offTrail.length > 0
      ? `
    <tr class="off-trail-header-row">
      <td colspan="9"><strong>Off-trail waypoints</strong> <span class="off-trail-count">(${offTrail.length})</span></td>
    </tr>
    ${offTrail.map(({ wp, index }) => renderOffTrailRow(wp, index)).join('')}
  `
      : '';

  // Retitled under a filter so nobody reads a between-visible-rows gap as the
  // per-waypoint leg it is not.
  const legHeader = isFiltered ? 'Leg (km)' : 'Dist (km)';
  const gainHeader = isFiltered ? 'Leg Gain (m)' : 'Gain (m)';
  const lossHeader = isFiltered ? 'Leg Loss (m)' : 'Loss (m)';

  const emptyRow =
    tableRows.length === 0 && offTrail.length === 0
      ? `<tr class="waypoints-empty-row"><td colspan="9">No ${escapeHtml(FILTER_LABELS[filter])} waypoints on this trail.</td></tr>`
      : '';

  const tableHtml = `
    <table class="waypoints-table">
      <thead>
        <tr>
          <th>Location</th>
          <th>Type</th>
          <th>Elev (m)</th>
          <th>${legHeader}</th>
          <th>Total (km)</th>
          <th>${gainHeader}</th>
          <th>${lossHeader}</th>
          <th>Total Gain</th>
          <th>Total Loss</th>
        </tr>
      </thead>
      <tbody>
        ${interleaved
          .map(entry => {
            if (entry.kind === 'poi') return poiRowHtml(entry.poi);
            const row = entry.item;
            if (row.rowType === 'waypoint') {
              return renderWaypointRow(row.data as Waypoint, row.waypointIndex!, row.leg!);
            } else if (row.rowType === 'variant-start') {
              return renderVariantRow(row.data as RouteVariant, row.variantIndex!, true);
            } else {
              return renderVariantRow(row.data as RouteVariant, row.variantIndex!, false);
            }
          })
          .join('')}
        ${offTrailSection}
        ${emptyRow}
      </tbody>
    </table>
    ${
      poiRows.length > 0
        ? `
      <p class="poi-table-attribution">
        Rows badged <span class="poi-source-badge">OSM</span> are uncurated points of interest.
        ${escapeHtml(OSM_ATTRIBUTION)}.
      </p>
    `
        : ''
    }
  `;

  container.innerHTML = tableHtml;
  container.classList.toggle('no-heights', !withHeights);

  updateFilterChrome(
    legs.length,
    (waypoints || []).length,
    // Read the length off the trail rather than the module's `maxDistance`,
    // which the chart sets later in the boot sequence and is still 0 on the
    // first render.
    isFiltered ? summariseLegs(legs, filter, trailState.currentTrail?.track.totalDistance ?? 0) : null
  );
  explorer?.rowsChanged();
}

/** Lend the explorer the page. Called once, after the first render. */
function startExplorer(): void {
  explorer = initWaypointExplorer({
    map: () => map,
    waypoints: () => trailState.currentTrail?.waypoints ?? [],
    points: () => trailState.currentTrail?.track.points ?? [],
    line: () => {
      const track = trailState.currentTrail?.track;
      const which = track?.displayPoints ? 'displayPoints' : 'points';
      return { points: track?.[which] ?? [], breakStarts: routeBreakStarts(track?.breaks, which) };
    },
    totalKm: () => trailState.currentTrail?.track.totalDistance ?? 0,
    hasElevation: hasHeights,
    plot: () => {
      const rect = document.getElementById('elevation-canvas')!.getBoundingClientRect();
      return {
        left: chartPadding.left,
        width: rect.width - chartPadding.left - chartPadding.right,
        top: chartPadding.top,
        height: rect.height - chartPadding.top - chartPadding.bottom,
      };
    },
    marker: row => {
      if (row.dataset.waypointIndex) return waypointMarkers[Number(row.dataset.waypointIndex)]?.marker;
      if (row.dataset.offTrailIndex) return offTrailMarkers[Number(row.dataset.offTrailIndex)];
      return poiMarkers.find(entry => poiKey(entry.poi) === row.dataset.poiKey)?.marker;
    },
    *markers() {
      for (const { marker, index } of waypointMarkers) yield { marker, row: `waypoint-row-${index}` };
      for (const [index, marker] of offTrailMarkers.entries()) yield { marker, row: `off-trail-row-${index}` };
      for (const { marker, poi } of poiMarkers) yield { marker, row: poiKey(poi) };
    },
    showProfileReading: showElevationHover,
    clearProfileReading: hideElevationHover,
    relayout: redrawForSize,
  });
  explorer.rowsChanged();
}

/** The page changed size or layout: the canvas is drawn in pixels, and Leaflet has to be told. */
function redrawForSize(): void {
  const trail = trailState.currentTrail;
  if (trail) drawElevationProfile(trail.track.points, readOffTrackSections(trail.offTrackSections));
  if (map) map.invalidateSize();
  explorer?.profileChanged();
}

/** Whether the route was recorded with heights; without them every one is stored as 0. */
function hasHeights(): boolean {
  return trailHasElevation(trailState.currentTrail?.track.points ?? []);
}

/**
 * Keep the filter bar's own chrome in step with the rendered table: pressed
 * state, the "23 of 187 waypoints" count, the leg summary and the CSV button
 * label. Called from `renderWaypoints` so the direction toggle refreshes it too.
 */
function updateFilterChrome(visible: number, total: number, summary: string | null): void {
  for (const btn of document.querySelectorAll<HTMLButtonElement>('#waypoint-filter [data-filter]')) {
    btn.setAttribute('aria-pressed', btn.dataset.filter === waypointFilter ? 'true' : 'false');
  }

  const count = document.getElementById('waypoint-filter-count');
  if (count) {
    count.textContent =
      waypointFilter === 'all' ? `${total} waypoint${total === 1 ? '' : 's'}` : `${visible} of ${total} waypoints`;
    // The explorer writes over it while a search is on, and puts it back after.
    count.dataset.label = count.textContent;
  }

  const summaryEl = document.getElementById('waypoint-filter-summary');
  if (summaryEl) {
    summaryEl.textContent = summary ?? '';
    summaryEl.hidden = summary == null;
  }

  const csvBtn = document.getElementById('export-csv-btn');
  if (csvBtn) {
    csvBtn.textContent = waypointFilter === 'all' ? 'Download CSV' : `Download CSV (${FILTER_LABELS[waypointFilter]})`;
  }
}

/** Switch the datasheet filter and re-render the table around it. */
function setWaypointFilter(next: WaypointFilter): void {
  if (next === waypointFilter) return;
  waypointFilter = next;

  // Any open detail row belongs to the old table; the re-render drops the
  // markup, so the "what is expanded" state has to be dropped with it.
  expandedWaypointIndex = null;
  expandedVariantKey = null;
  expandedVariantWaypointIndex = null;
  expandedOffTrailIndex = null;

  const trail = trailState.currentTrail;
  if (!trail) return;
  renderWaypoints(trail.waypoints, trail.alternates, trail.sideTrips, trail.offTrailWaypoints);
}

function exportDatasheet(trail: Trail): void {
  const { config, track, waypoints, alternates, sideTrips } = trail;

  // The CSV is what is on screen: same filter, same recomputed leg column.
  const filter = waypointFilter;
  const isFiltered = filter !== 'all';
  const legs = computeWaypointLegs(waypoints || [], filter);

  const lines: string[] = [];

  lines.push(`# ${config.name} - Trail Datasheet`);
  lines.push(`# Region: ${config.region}`);
  // Every km below is counted this way, so the file has to say which way it is.
  lines.push(`# Direction: ${getDirectionLabel(trailState.isReversed)}`);
  lines.push(`# Total Distance: ${track.totalDistance.toFixed(1)} km`);
  lines.push(`# Total Ascent: ${Math.round(track.totalAscent)} m`);
  lines.push(`# Total Descent: ${Math.round(track.totalDescent)} m`);
  lines.push(`# Generated: ${new Date().toISOString().split('T')[0]}`);
  if (isFiltered) {
    lines.push(`# View: ${FILTER_LABELS[filter]} only (${legs.length} of ${(waypoints || []).length} waypoints)`);
    lines.push(`# ${summariseLegs(legs, filter, track.totalDistance)}`);
    lines.push(
      '# Leg columns are measured from the previous row in this file, not from the previous waypoint on the trail.'
    );
  }
  lines.push('');

  lines.push(
    isFiltered
      ? 'Location,Type,Elevation (m),Leg (km),Total (km),Leg Gain (m),Leg Loss (m),Total Gain (m),Total Loss (m),Notes'
      : 'Location,Type,Elevation (m),Distance (km),Total (km),Gain (m),Loss (m),Total Gain (m),Total Loss (m),Notes'
  );

  for (const leg of legs) {
    const wp = leg.wp;
    const row = [
      csvQuote(wp.name || 'Unnamed'),
      csvQuote(wp.type || 'waypoint'),
      wp.elevation ?? '',
      leg.legKm?.toFixed(1) ?? '',
      wp.totalDistance?.toFixed(1) ?? '',
      isFiltered ? (leg.legAscent?.toFixed(0) ?? '') : (wp.ascent ?? ''),
      isFiltered ? (leg.legDescent?.toFixed(0) ?? '') : (wp.descent ?? ''),
      wp.totalAscent ?? '',
      wp.totalDescent ?? '',
      csvQuote(wp.description || ''),
    ];
    lines.push(row.join(','));
  }

  // Alternates and side trips are hidden from the table under a filter, so the
  // export leaves them out too — it exports the view, not the trail.
  if (!isFiltered && alternates && alternates.length > 0) {
    lines.push('');
    lines.push('# Alternate Routes');
    lines.push('Name,Type,Distance (km),Ascent (m),Descent (m),Start Distance (km),End Distance (km)');
    for (const alt of alternates) {
      const row = [
        csvQuote(alt.name || 'Unnamed'),
        csvQuote(alt.type || 'alternate'),
        alt.distance ?? '',
        alt.elevation?.ascent ?? '',
        alt.elevation?.descent ?? '',
        alt.startDistance?.toFixed(1) ?? '',
        alt.endDistance?.toFixed(1) ?? '',
      ];
      lines.push(row.join(','));
    }
  }

  if (!isFiltered && sideTrips && sideTrips.length > 0) {
    lines.push('');
    lines.push('# Side Trips');
    lines.push('Name,Type,Distance (km),Ascent (m),Descent (m),Start Distance (km)');
    for (const trip of sideTrips) {
      const row = [
        csvQuote(trip.name || 'Unnamed'),
        csvQuote(trip.type || 'side-trip'),
        trip.distance ?? '',
        trip.elevation?.ascent ?? '',
        trip.elevation?.descent ?? '',
        trip.startDistance?.toFixed(1) ?? '',
      ];
      lines.push(row.join(','));
    }
  }

  // The places on those routes, as each route's own table lists them. Total is
  // trail km: the junction's, plus the walk along the route. A route with no
  // junction on the trail (Te Araroa's Rangitata bypass) counts its km from its
  // own start, so it has no Total to give.
  const variantStops = isFiltered
    ? []
    : [...(alternates || []), ...(sideTrips || [])].flatMap(route =>
        (route.waypoints || []).map(wp => ({
          route: route.name || 'Unnamed',
          totalKm: route.startDistance == null ? undefined : wp.totalDistance,
          wp,
        }))
      );
  if (variantStops.length > 0) {
    lines.push('');
    lines.push('# Waypoints on Alternates and Side Trips');
    lines.push('Route,Location,Type,Elevation (m),Distance (km),Total (km),Gain (m),Loss (m),Notes');
    for (const { route, totalKm, wp } of variantStops) {
      const row = [
        csvQuote(route),
        csvQuote(wp.name || 'Unnamed'),
        csvQuote(wp.type || 'waypoint'),
        wp.elevation ?? '',
        wp.distance?.toFixed(1) ?? '',
        totalKm?.toFixed(1) ?? '',
        wp.ascent ?? '',
        wp.descent ?? '',
        csvQuote(wp.description || ''),
      ];
      lines.push(row.join(','));
    }
  }

  // Off-trail waypoints stay visible under a filter (a spring 200 m off-trail is
  // a real water source), so they stay in the export — filtered to the family.
  const offTrail = (trail.offTrailWaypoints || []).filter(wp => !isFiltered || matchesFilter(wp, filter));
  if (offTrail.length > 0) {
    lines.push('');
    lines.push('# Off-Trail Waypoints');
    lines.push('Name,Type,Distance From Trail (m),Notes');
    for (const wp of offTrail) {
      const row = [
        csvQuote(wp.name || 'Unnamed'),
        csvQuote(wp.type || 'waypoint'),
        wp.distanceFromTrail,
        csvQuote(wp.description || ''),
      ];
      lines.push(row.join(','));
    }
  }

  const csvContent = lines.join('\n');
  const url = URL.createObjectURL(csvBlob(csvContent));

  const link = document.createElement('a');
  link.href = url;
  link.download = isFiltered
    ? `${exportBaseName(config)}-datasheet-${filter}.csv`
    : `${exportBaseName(config)}-datasheet.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Filename stem for the CSV/GPX exports.
 *
 * Bundled trails keep their stable trail id (`heysen-datasheet.csv`). An
 * imported trail's id is an opaque content hash (`u_1a2b3c…`), which makes a
 * useless filename, so its user-visible name is slugified instead.
 */
function exportBaseName(config: { id: string; name?: string }): string {
  if (config.id && !config.id.startsWith('u_')) return config.id;
  const slug = String(config.name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || config.id || 'trail';
}

function exportGpx(trail: Trail): void {
  const { config } = trail;
  const gpxContent = buildGpx(trail);
  const blob = new Blob([gpxContent], { type: 'application/gpx+xml;charset=utf-8;' });
  const url = URL.createObjectURL(blob);

  const link = document.createElement('a');
  link.href = url;
  link.download = `${exportBaseName(config)}.gpx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

// === Direction Reversal ===
//
// Track/waypoint/variant reversal is shared with the plan viewer and the
// mobile app via @lib/trail-reverse (which reuses @lib/variant-reverse for
// the variant math). Unlike the old inline copy, the lib leaves
// displayPoints undefined when the source track has none; every consumer
// reads `displayPoints || points`, so the behaviour is identical.

function getReversedTrail(): Trail {
  if (!trailState.reversedTrail) {
    // POI km are mirrored inside `createReversedTrail`, alongside the track,
    // waypoint and variant math.
    trailState.reversedTrail = createReversedTrail(trailState.originalTrail!);
  }
  return trailState.reversedTrail;
}

function refreshDisplay(trail: Trail): void {
  expandedWaypointIndex = null;
  expandedVariantKey = null;
  expandedVariantWaypointIndex = null;
  expandedOffTrailIndex = null;
  trackPoints = trail.track.points;
  setDisplayPoints(trail.track.displayPoints || trail.track.points);
  maxDistance = trail.track.totalDistance;

  updateStats(trail);
  // A reading left on the profile was measured in the other direction.
  clearProfileReading();
  resetProfileSlider();
  drawElevationProfile(trail.track.points, readOffTrackSections(trail.offTrackSections));
  renderOffTrackList(trail);
  explorer?.trailChanged();
  renderWaypoints(trail.waypoints, trail.alternates, trail.sideTrips, trail.offTrailWaypoints);

  // Update waypoint markers
  waypointMarkers.forEach(({ marker }) => {
    if (map && map.hasLayer(marker)) {
      map.removeLayer(marker);
    }
  });
  drawWaypointMarkers(trail.waypoints || []);
  drawOffTrailWaypointMarkers(trail.offTrailWaypoints || []);
  renderPoiControl();
  drawPoiMarkers();

  // Update main route polyline
  if (map && mainRoutePolyline) {
    const latLngs = mainRouteLatLngs(trail);
    mainRoutePolyline.setLatLngs(latLngs);
    mainRouteCasing?.setLatLngs(latLngs);
    drawRouteBreaks(trail);
    drawOffTrackSections(trail);
  }
  // The markers are new ones, and the profile's plot may have moved with its labels.
  explorer?.rowsChanged();
}

function getDirectionLabel(isReversed: boolean): string {
  return directionLabelFor(trailState.originalTrail?.config.direction, isReversed ? 'SOBO' : 'NOBO', {
    default: 'Start → End',
    reversed: 'End → Start',
  });
}

function saveDirectionPreference(trailId: string, isReversed: boolean): void {
  try {
    const prefs = JSON.parse(localStorage.getItem('trailDirectionPrefs') || '{}');
    prefs[trailId] = isReversed;
    localStorage.setItem('trailDirectionPrefs', JSON.stringify(prefs));
  } catch {
    // localStorage may be unavailable
  }
}

/**
 * Forget one trail's direction preference.
 *
 * Needed only for imported trails, and needed *because* their ids are a content
 * hash of the source file: delete a trail and re-import the same GPX and you
 * land on the same id, so a preference left behind here would silently come
 * back attached to what the user thinks is a fresh trail. Bundled trails keep
 * theirs forever, which is the intended behaviour for them.
 */
export function clearDirectionPreference(trailId: string): void {
  try {
    const prefs = JSON.parse(localStorage.getItem('trailDirectionPrefs') || '{}');
    delete prefs[trailId];
    localStorage.setItem('trailDirectionPrefs', JSON.stringify(prefs));
  } catch {
    // localStorage may be unavailable
  }
}

function loadDirectionPreference(trailId: string): boolean {
  try {
    const prefs = JSON.parse(localStorage.getItem('trailDirectionPrefs') || '{}');
    return prefs[trailId] === true;
  } catch {
    return false;
  }
}

function updateDirectionUI(isReversed: boolean): void {
  const btn = document.getElementById('reverse-direction-btn');
  const label = document.getElementById('direction-label');

  if (btn) btn.setAttribute('aria-pressed', isReversed ? 'true' : 'false');
  if (label) label.textContent = getDirectionLabel(isReversed);
}

function toggleDirection(): void {
  const loading = document.getElementById('direction-loading');
  const originalTrail = trailState.originalTrail;
  if (!originalTrail) return;

  // Show loading indicator if we need to compute reversed trail
  if (!trailState.reversedTrail && !trailState.isReversed && loading) {
    loading.hidden = false;
  }

  // Use requestAnimationFrame to ensure loading indicator renders before heavy computation
  requestAnimationFrame(() => {
    trailState.isReversed = !trailState.isReversed;

    const trail = trailState.isReversed ? getReversedTrail() : originalTrail;

    refreshDisplay(trail);
    updateDirectionUI(trailState.isReversed);
    saveDirectionPreference(originalTrail.config.id, trailState.isReversed);

    if (loading) loading.hidden = true;
  });
}

/**
 * Boot the trail page.
 *
 * @param trailId  The id everything persisted per-trail is keyed by (direction
 *   preference, plan state on the plan page).
 * @param preloadedTrail  An already-loaded trail — passed by the imported-trail
 *   page (`my-trail.html`), which reads from IndexedDB instead of
 *   `/data/generated/{id}.json`. When omitted the trail is fetched as before.
 * @param options  Opt-in capabilities. Omitted by every bundled trail page, so
 *   those pages render exactly as they always have.
 */
export async function initTrailViewer(
  trailId: string,
  preloadedTrail?: Trail,
  options?: TrailViewerOptions
): Promise<void> {
  // One boot per page load, as every host page does: a second call would bind
  // the table, filter, export and document listeners twice and `L.map` would
  // throw on the already-initialised container. Say so rather than half-boot.
  if (trailViewerBooted) throw new Error('initTrailViewer: the trail viewer is already booted on this page');
  trailViewerBooted = true;
  viewerOptions = options ?? {};
  const trail = preloadedTrail ?? (await loadGeneratedTrail<Trail>(trailId));
  if (!trail) {
    const panel = document.querySelector('.panel');
    if (panel) panel.innerHTML = '<p>Failed to load trail data.</p>';
    return;
  }

  // The direction preference is written under `config.id` but read under
  // `trailId`; normalise so the two can never diverge for a preloaded trail.
  if (trail.config.id !== trailId) {
    trail.config.id = trailId;
  }

  trailState.originalTrail = trail;

  // Enrichment that finished before boot did.
  if (pendingPois) {
    trail.pois = pendingPois;
    pendingPois = null;
  }

  // Before the map and the profile are drawn, which size themselves to the page.
  applyStoredView();

  // Load saved direction preference
  const savedReversed = loadDirectionPreference(trailId);
  if (savedReversed) {
    trailState.isReversed = true;
    const reversedTrail = getReversedTrail();
    updateStats(reversedTrail);
    initMap(reversedTrail);
    drawElevationProfile(reversedTrail.track.points, readOffTrackSections(reversedTrail.offTrackSections));
    renderOffTrackList(reversedTrail);
    setupElevationHover();
    renderWaypoints(
      reversedTrail.waypoints,
      reversedTrail.alternates,
      reversedTrail.sideTrips,
      reversedTrail.offTrailWaypoints
    );
  } else {
    updateStats(trail);
    initMap(trail);
    drawElevationProfile(trail.track.points, readOffTrackSections(trail.offTrackSections));
    renderOffTrackList(trail);
    setupElevationHover();
    renderWaypoints(trail.waypoints, trail.alternates, trail.sideTrips, trail.offTrailWaypoints);
  }

  startExplorer();

  // The map layer is already up (initMap); this adds the control above the
  // datasheet, or leaves it absent when the trail carries no POIs.
  renderPoiControl();

  // Set initial direction label from config
  updateDirectionUI(trailState.isReversed);

  // Delegate from the container, not the tbody.
  //
  // The table is re-rendered wholesale (`container.innerHTML = …`) by the
  // direction toggle and now by the filter, so a listener bound to the tbody is
  // thrown away with the first re-render and every row silently stops
  // expanding. `#waypoints-container` is in the page markup and outlives them.
  const waypointsContainer = document.getElementById('waypoints-container');

  waypointsContainer?.addEventListener('click', e => {
    const target = e.target as HTMLElement;

    // POI rows are not expandable — their only interaction is this link.
    // Checked first so it can never fall through to the row matching below.
    if (target.classList.contains('poi-show-on-map')) {
      e.preventDefault();
      showPoiOnMap(target.dataset.poiKey ?? '');
      return;
    }

    // "Next water: Tank Hill" in an opened row goes to that place's row.
    const goto = target.closest<HTMLElement>('[data-goto-index]');
    if (goto) {
      const index = parseInt(goto.dataset.gotoIndex!, 10);
      scrollToTableRow(index);
      if (explorer?.sideBySide()) handleTableRowClick(index);
      return;
    }

    // Handle "Show on map" link clicks in waypoint detail panels
    if (target.classList.contains('waypoint-show-on-map')) {
      e.preventDefault();
      handleTableRowClick(parseInt(target.dataset.waypointIndex!, 10));
      return;
    }

    // Handle off-trail waypoint "Show on map" link clicks
    if (target.classList.contains('off-trail-show-on-map')) {
      e.preventDefault();
      handleOffTrailShowOnMap(parseInt(target.dataset.offTrailIndex!, 10));
      return;
    }

    // Handle variant "Show on map" link clicks
    if (target.classList.contains('variant-show-on-map')) {
      e.preventDefault();
      handleVariantShowOnMap(target.dataset.variantKey!);
      return;
    }

    // Handle variant waypoint "Show on map" link clicks
    if (target.classList.contains('variant-wp-show-on-map')) {
      e.preventDefault();
      handleVariantWaypointShowOnMap(target.dataset.variantKey!, parseInt(target.dataset.variantWpIndex!, 10));
      return;
    }

    // Handle variant waypoint row clicks (nested inside variant detail)
    const variantWpRow = target.closest('tr.variant-waypoint-row') as HTMLElement;
    if (variantWpRow) {
      toggleVariantWaypointExpansion(
        variantWpRow.dataset.variantKey!,
        parseInt(variantWpRow.dataset.variantWpIndex!, 10)
      );
      return;
    }

    // Handle variant row clicks for expand/collapse
    const variantRow = target.closest('tr.variant-expandable') as HTMLElement;
    if (variantRow) {
      toggleVariantExpansion(variantRow.dataset.variantKey!);
      return;
    }

    // Handle off-trail waypoint row clicks for expand/collapse
    const offTrailRow = target.closest('tr[data-off-trail-index]') as HTMLElement;
    if (offTrailRow) {
      toggleOffTrailExpansion(parseInt(offTrailRow.dataset.offTrailIndex!, 10));
      return;
    }

    // Handle waypoint row clicks for expand/collapse
    const row = target.closest('tr[data-waypoint-index]');
    if (row) {
      activateWaypointRow(parseInt((row as HTMLElement).dataset.waypointIndex!, 10));
    }
  });

  // The category editor. Delegated like everything else in this table, because
  // the detail panel carrying the <select> is created and destroyed on every
  // expand/collapse and on every re-render.
  waypointsContainer?.addEventListener('change', e => {
    const select = (e.target as HTMLElement).closest<HTMLSelectElement>('select.waypoint-type-select');
    if (select) void handleWaypointTypeChange(select);
  });

  // Keyboard accessibility for waypoint and variant rows
  waypointsContainer?.addEventListener('keydown', (e: Event) => {
    const keyEvent = e as KeyboardEvent;
    if (keyEvent.key === 'Enter' || keyEvent.key === ' ') {
      const target = e.target as HTMLElement;

      // Variant waypoint rows
      const variantWpRow = target.closest('tr.variant-waypoint-row') as HTMLElement;
      if (variantWpRow) {
        e.preventDefault();
        toggleVariantWaypointExpansion(
          variantWpRow.dataset.variantKey!,
          parseInt(variantWpRow.dataset.variantWpIndex!, 10)
        );
        return;
      }

      // Variant expandable rows
      const variantRow = target.closest('tr.variant-expandable') as HTMLElement;
      if (variantRow) {
        e.preventDefault();
        toggleVariantExpansion(variantRow.dataset.variantKey!);
        return;
      }

      // Off-trail waypoint rows
      const offTrailRow = target.closest('tr[data-off-trail-index]') as HTMLElement;
      if (offTrailRow) {
        e.preventDefault();
        toggleOffTrailExpansion(parseInt(offTrailRow.dataset.offTrailIndex!, 10));
        return;
      }

      // Main waypoint rows
      const row = target.closest('tr[data-waypoint-index]');
      if (row) {
        e.preventDefault();
        activateWaypointRow(parseInt((row as HTMLElement).dataset.waypointIndex!, 10));
      }
    }
  });

  document.addEventListener('click', e => {
    const target = e.target as HTMLElement;
    if (target.classList.contains('popup-show-in-table')) {
      e.preventDefault();
      scrollToTableRow(parseInt(target.dataset.waypointIndex!, 10));
    }
  });

  document.getElementById('reverse-direction-btn')?.addEventListener('click', toggleDirection);

  // Datasheet filter. Delegated from the group so the three buttons need no
  // individual wiring, and keyboard use comes free — they are real <button>s.
  document.getElementById('waypoint-filter')?.addEventListener('click', e => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-filter]');
    const next = btn?.dataset.filter;
    if (next === 'all' || next === 'water' || next === 'resupply' || next === 'sleep') {
      setWaypointFilter(next);
    }
  });

  const exportCsvBtn = document.getElementById('export-csv-btn') as HTMLButtonElement;
  const exportGpxBtn = document.getElementById('export-gpx-btn') as HTMLButtonElement;
  if (exportCsvBtn) {
    exportCsvBtn.disabled = false;
    exportCsvBtn.addEventListener('click', () => {
      if (trailState.currentTrail) exportDatasheet(trailState.currentTrail);
    });
  }
  if (exportGpxBtn) {
    exportGpxBtn.disabled = false;
    exportGpxBtn.addEventListener('click', () => {
      if (trailState.currentTrail) exportGpx(trailState.currentTrail);
    });
  }

  // "For your watch": the route in the direction the page shows, with no plan
  // (so no per-day range), and the main route only: this page lists
  // alternates beside the route and does not splice them in.
  const exportWatchBtn = document.getElementById('export-watch-btn') as HTMLButtonElement | null;
  if (exportWatchBtn) {
    const watchExport = initWatchExport({
      trail: () => trailState.currentTrail ?? trail,
      link: () => bundledTrailLink(window.location),
      prefs: loadWatchPrefs,
      savePrefs: saveWatchPrefs,
    });
    exportWatchBtn.disabled = false;
    exportWatchBtn.addEventListener('click', () => watchExport.open({ returnFocus: exportWatchBtn }));
  }

  window.addEventListener('resize', debounce(redrawForSize, 150));

  // The elevation profile is canvas-drawn, so it has to be repainted by hand
  // when the theme changes.
  onThemeChange(() => {
    if (trailState.currentTrail) {
      const current = trailState.currentTrail;
      drawElevationProfile(current.track.points, readOffTrackSections(current.offTrackSections));
    }
    // The route follows the theme with the basemap under it.
    const colors = mainRouteColors(currentBasemapTheme());
    mainRouteCasing?.setStyle({ color: colors.casing });
    mainRoutePolyline?.setStyle({ color: colors.line });
    if (accessPathShown) showAccessPath(accessPathShown);
  });
}
