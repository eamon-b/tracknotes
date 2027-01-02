/**
 * Plan viewer — web trip planner for multi-day hiking.
 *
 * Three-panel layout: left (Days/Stops/Resupply tabs), center (map + elevation),
 * right (datasheet — the selected day, or the resupply plan while that tab is open).
 * Plans are persisted to localStorage.
 */

import type * as Leaflet from 'leaflet';
declare const L: typeof Leaflet;

import type { PlanTrackPoint, PlanWaypoint, ComputedDay, PlanDocument, PlanStop, Pace } from '@lib/plan-types';
import {
  PACE_KMH,
  PLAN_LIMITS,
  PLAN_THRESHOLD_BOUNDS,
  PLAN_THRESHOLD_STEPS,
  isPace,
  type PlanThresholds,
} from '@lib/plan-types';
import {
  assertPlanDocumentWithinLimits,
  computePlanDays,
  overnightCandidates,
  servicesAtStop,
  setDirection as editDirection,
  setNights as editNights,
  setPlanName as editPlanName,
  setResupplyStops as editResupplyStops,
  setStartDate as editStartDate,
  setStartZeroDays as editStartZeroDays,
  startZeroDaysOf,
  setStopBooked as editStopBooked,
  setStopNote as editStopNote,
  refreshStopKms,
  removeStoredStop,
  splitUnplannedTail,
  stampPlanData,
  toggleStop as editToggleStop,
  findStop,
  isStopSelected,
  type StopKey,
  type StopServices,
} from '@lib/plan-editor';
import { findNearestByDistance } from '@lib/track-geometry';
import {
  alternateMarkers,
  alternatesOverlap,
  everyRouteResupplyOptionIds,
  mainKmToRoute,
  plannableAlternates,
  plannedRouteFor,
  plannedRouteTrail,
  planFromRoute,
  planToRoute,
  setPlanAlternate,
  type AlternateMarker,
  type PlanAlternate,
  type PlannedRoute,
} from '@lib/plan-alternates';
import { routeBreakCrossings, routeBreakStarts, splitAtRouteBreaks } from '@lib/route-breaks';
import { rangeLines, routeRunsBetweenKm } from '@lib/route-ranges';
import type { RouteBreak, RouteVariant, TrailPOI } from '@lib/trail-types';
import { OSM_ATTRIBUTION } from '@lib/poi-display';
import {
  allResupplyOptionIds,
  computeResupplyLegs,
  listResupplyOptions,
  plannedResupplyIds,
  resolveResupplyStops,
  resupplyCandidates,
  summariseResupplyLegs,
  type ResupplyLeg,
  type ResupplyOption,
  type ResupplyOptionGroup,
} from '@lib/resupply-plan';
import {
  accessSummary,
  firstSentence,
  legDistanceText,
  legRidesText,
  resupplySummaryText,
} from '@lib/resupply-display';
import { DOUBT_LABEL, placeKindLabel, undrinkableNote, WATER_CARRY_CAVEAT } from '@lib/recorded-water';
import { analyzeWaterCarry } from '@lib/water-carry-calculator';
import {
  allDoubtfulText,
  doubtfulSourceText,
  undrinkableText,
  waterGapMark,
  waterHeadlines,
  waterSpanText,
} from '@lib/water-carry-text';
import { createReversedTrail } from '@lib/trail-reverse';
import { trailElevationIsUsable } from '@lib/elevation-backfill';
import {
  KM_EPSILON,
  getDirectionLabel,
  stopsToActive,
  toActiveKm,
  toNoboKm,
  type PlanDirection,
} from '@lib/plan-direction';
import {
  planStopIssues,
  STOP_ISSUES_HINT,
  stopIssueText,
  stopIssueWhere,
  stopIssuesNotice,
  type StopIssue,
} from '@lib/plan-stop-issues';
import { baseWaypointType, waypointTypeLabel } from '@lib/waypoint-taxonomy';
import { waypointFamilyClass, waypointIcon } from './waypoint-icons';
import { accessPathLayer, hasAccessPath } from './access-path';
import { addBaseLayers } from './basemaps';
import { isNewZealandTrail } from '@lib/nz-topo50';
import { isAustralianTrail } from '@lib/vegetation-cover';
import { servicesStripHtml } from './stop-services';
import { waypointOsmDetailsHtml } from './trail-pois-ui';
import { stopWalk } from '@lib/day-calculator';
import { dayDaylight } from '@lib/daylight';
import { offTrackBetween, offTrackSummaryText, readOffTrackSections, type OffTrackSection } from '@lib/off-track';
import { PlanEditQueue, type PlanEdit } from './plan-edit-queue';
import { initPlanExport, type PlanExportController } from './plan-export-ui';
import type { PlanExportInput } from '@lib/plan-export';
import { bundledTrailLink, initWatchExport, type WatchExportController } from './watch-export-ui';
import { loadWatchPrefs, saveWatchPrefs } from './watch-export-prefs';
import { planStopsForExport } from '@lib/watch-route';
import {
  DAILY_HOURS_RANGE,
  loadOrMigratePlan,
  loadPlanDocument,
  loadPlanUiPrefs,
  parseDailyHours,
  parseThreshold,
  prefDailyHours,
  prefPace,
  prefThreshold,
  planStorageKind,
  loadOtherPlans,
  removePlan,
  upsertOtherPlan,
  savePlanDocument,
  updatePlanUiPrefs,
  type PlanUiPrefs,
} from './plan-state';
import { initPlanSync, type PlanSyncController, type PlanSyncHost } from './plan-sync';
import { initPlanSwitcher, removePlanSwitcher, type PlanSwitcherController } from './plan-switcher';
import { planPage } from './plan-reload';
import { undoStopEdit, type StopUndo } from './plan-undo';
import { createRedrawGuard, keepFocus, type RedrawGuard } from './plan-redraw';
import { finalDayMaxHours } from '@lib/plan-suggest';
import { filterByName, filterGroupsByName, nameQuery } from '@lib/name-filter';
import { eleAxis, eleBounds } from '@lib/elevation-axis';
import {
  hereLabel,
  initNextDays,
  type NextDaysController,
  type NextDaysPlan,
  type NextDaysTrail,
} from './plan-next-days';
// Escapes quotes as well as angle brackets, unlike a `textContent` round trip
// through a detached div — this file interpolates waypoint names and types into
// `title="…"` and `class="…"`, and an imported GPX supplies both.
import { escapeHtml, getQueryParam } from '../web-utils';
import { debounce, loadGeneratedTrail, niceAxisTicks } from './viewer-utils';
import { onThemeChange, themeColor } from '../theme';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface Trail {
  config: {
    id: string;
    name: string;
    shortName?: string;
    region?: string;
    /** ISO 3166-1 alpha-2; absent on an import. */
    country?: string;
    /** Display labels for the two hiking directions (e.g. Westbound/Eastbound). */
    direction?: { default: string; reversed: string };
    /** Where the track's elevations came from; absent on trails built before imports. */
    elevationSource?: 'gpx' | 'backfilled' | 'none';
  };
  track: {
    points: PlanTrackPoint[];
    displayPoints?: PlanTrackPoint[];
    totalDistance: number;
    totalAscent: number;
    totalDescent: number;
    breaks?: RouteBreak[];
  };
  waypoints?: PlanWaypoint[];
  /** Other ways between two points of the route; a plan may take one (`@lib/plan-alternates`). */
  alternates?: RouteVariant[];
  sideTrips?: RouteVariant[];
  /**
   * OSM points of interest, on the same km scale as the waypoints. Absent when
   * the trail has never been fetched for them (CDT, Te Araroa) — which is not
   * the same as "nothing near this stop", and the Stops tab says so.
   */
  pois?: TrailPOI[];
  /**
   * When this trail's data was published (`ProcessedTrail.dataUpdatedAt`).
   * Stamped on every save, and checked before moving a stop (`refreshStopKms`).
   */
  dataUpdatedAt?: string;
  /** Stretches with no formed or marked track (`@lib/off-track`), in this trail's km. */
  offTrackSections?: OffTrackSection[];
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** The trail as built: the main route, alternates beside it. */
let trail: Trail;
/**
 * The route the plan walks — the main route with the plan's alternates spliced
 * in (`@lib/plan-alternates`), in route km. `trail` itself when it takes none.
 * Everything the page draws or computes reads this (through `activeTrail()`).
 */
let routeTrail: Trail;
let plannedRoute: PlannedRoute;
/** Lazily-built reversed copy of `routeTrail`; only computed when SOBO is first viewed. */
let reversedTrail: Trail | null = null;
/**
 * The plan as stored: main-route stops in main-route km, a stop on an
 * alternate on that alternate's own scale. What is saved and synced.
 */
let storedPlan: PlanDocument;
/**
 * The plan being edited, in route km (`planToRoute(storedPlan)`). Replaced
 * wholesale by every edit — `@lib/plan-editor` never mutates, so this binding
 * is the only thing that changes, and a render always reads one consistent
 * document. Edits made to it are converted back by `applyEdit`.
 */
let plan: PlanDocument;
let currentDays: ComputedDay[] = [];
/**
 * The stored stops the trail data no longer explains (`planStopIssues`):
 * listed above the days and the stops with a Remove button, and flagged on
 * the day card a placed one ends. Refreshed by every render.
 */
let stopIssues: StopIssue[] = [];
/**
 * The stretch after the last stop when it is too long to be a day — "not
 * planned yet" rather than one enormous final day (`splitUnplannedTail`).
 */
let unplannedDay: ComputedDay | null = null;
/** The "Plan the next few days" section; null on a read-only page. */
let nextDays: NextDaysController | null = null;
/** A suggested plan drawn on the map while the hiker compares options. */
let previewLayer: L.LayerGroup | null = null;
/** Scroll the Stops list to the "You are here" divider once per location. */
let scrollStopsToHere = false;
let selectedDayIndex: number | null = null;
type PlanTab = 'days' | 'stops' | 'resupply';
let activeTab: PlanTab = 'days';
let stopsFilter = '';
let resupplyFilter = '';
/**
 * This browser's view of the planner: the Stops tab's "show all" switch and the
 * hiker's pace and hours per day. Not part of the synced document — the phone
 * keeps its own copies of pace and hours in its inputs store, and a plan shared
 * with a friend should not carry how fast you walk.
 */
let uiPrefs: PlanUiPrefs = { showAllWaypoints: false };
let saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * This page's edits since the document was last in step with `localStorage`,
 * replayed on a newer stored copy when another tab saved one.
 */
let editQueue = new PlanEditQueue(null);
/**
 * Read-only mode: the shared-plan page, showing someone else's plan. Nothing
 * is written — not to `localStorage`, not to the server — and every control
 * that would edit the document is a piece of text instead.
 */
let readOnly = false;
/** The sync arm, when this page has one (never in read-only mode). */
let syncController: PlanSyncController | null = null;
/** The Plans menu (#400); null on a read-only page. */
let planSwitcher: PlanSwitcherController | null = null;
/**
 * The planner markup this viewer was booted into. Once it is gone (a test
 * that boots a fresh page into the same document), nothing this viewer still
 * has scheduled or listening may write: `localStorage` now belongs to the page
 * that replaced it, and writing into it would look like another tab's save.
 */
let bootShell: HTMLElement | null = null;

function pageIsLive(): boolean {
  return !leaving && (bootShell === null || bootShell.isConnected);
}

/**
 * The page is starting again on another plan (#400): a switch, a delete, or
 * another tab's. From here nothing is saved — not a late edit, not the
 * `pagehide` the reload fires — because the edit queue's base is the plan
 * that was active, and a save now would replay this page's edits onto the
 * plan that replaced it, or write back the plan just deleted.
 */
let leaving = false;

/** Stop saving and start the page again on the active plan. */
function leavePage(): void {
  cancelPendingSave();
  leaving = true;
  planPage.reload();
}

/** `initPlanViewer` has run on this page — see the guard there. */
let booted = false;

// Leaflet
let map: L.Map | null = null;
let basePolyline: L.Polyline | null = null;
/** The base line and its break crossings, replaced when the route changes. */
let routeLineLayer: L.LayerGroup | null = null;
let dayPolylines: L.Polyline[] = [];
/**
 * The Resupply tab's leg lines, by leg index — drawn in place of the day lines
 * while that tab is showing, each in its own colour.
 */
let legPolylines: L.Polyline[] = [];
/** The leg whose line and datasheet row are emphasised (hover on either), or null. */
let highlightedLeg: number | null = null;
/**
 * Each alternate's wide invisible click line, by name. A taken alternate's is
 * off the map: its day lines run along it and must keep their clicks.
 */
let alternateHitLines: Array<{ name: string; line: L.Polyline }> = [];
/** The popup an alternate's line opened, closed when the page re-renders. */
let alternatePopup: L.Popup | null = null;
let stopMarkers: L.LayerGroup | null = null;
/** The open popup's place's walk in from the route, drawn while the popup is open. */
let popupAccessPath: L.LayerGroup | null = null;
/**
 * An off-route place's dotted walk in: dark against the grey base line and the
 * day colours, because the walk is part of the day, not a day of its own.
 */
const ACCESS_PATH_COLOR = '#37474f';
/**
 * One waypoint marker and what it was last drawn as, so a render that changes
 * only the plan restyles it in place (`drawWaypointMarkers`).
 */
interface WaypointMarkerEntry {
  marker: L.Marker;
  waypoint: PlanWaypoint;
  /** The marker's class list as drawn. */
  className: string;
  /** Faded: a resupply option the plan does not take, on the Resupply tab. */
  faded: boolean;
  /** A resupply option on the Resupply tab, where a click ticks it. */
  isOption: boolean;
}
let waypointMarkers: WaypointMarkerEntry[] = [];
/** What the markers were built for: rebuilt when the route, direction or tab changes. */
let waypointMarkersBuiltFor: { trail: Trail; showingResupply: boolean } | null = null;

// Elevation
const PAD = { top: 20, right: 20, bottom: 28, left: 50 };
let elevMaxDist = 1;

// ---------------------------------------------------------------------------
// Services at a stop
// ---------------------------------------------------------------------------

/**
 * What is within a kilometre of this place, from the trail's OSM POIs.
 *
 * @param km active-direction km. `createReversedTrail` mirrors POI distances
 *   along with everything else, so the POIs of `activeTrail()` are already on
 *   the same scale as the waypoint km the rows show.
 */
function servicesAt(km: number): StopServices | undefined {
  return servicesAtStop({ km }, activeTrail().pois);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.toLocaleDateString('en-AU', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** The first line of a note — all a day card or a datasheet row has room for. */
function firstLine(text: string): string {
  return text.split('\n')[0].trim();
}

/**
 * The "Booked" badge and the note, shown wherever a stop is reported: the day
 * card that ends there and that stop's row in the datasheet.
 */
function stopFooterHtml(stop: PlanStop | undefined, issue?: StopIssue): string {
  if (!stop) return '';
  const note = firstLine(stop.note ?? '');
  if (!stop.booked && !note && !issue) return '';
  return `<div class="stop-footer">
      ${issue ? `<span class="stop-issue-badge">\u26A0 ${escapeHtml(stopIssueText(issue.reason))}</span>` : ''}
      ${stop.booked ? '<span class="booked-badge">Booked</span>' : ''}
      ${note ? `<span class="stop-note-text">${escapeHtml(note)}</span>` : ''}
    </div>`;
}

/** Day and month only — the resupply table has eight columns in a 220px panel. */
function formatShortDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

// ---------------------------------------------------------------------------
// Direction (km-space contract)
// ---------------------------------------------------------------------------
//
// plan.stops[].km is ALWAYS stored NOBO-absolute (the trail as built).
// Everything at runtime — renderers, computePlanDays, marker clicks — works in
// "active" km, i.e. the currently viewed direction. The only conversions are:
//   storage -> active: activeStops() (used by renderAll and the renderers)
//   active -> storage: stopKeyFor() / toNoboKm() in toggleStop()
// No renderer may branch on direction; they just read activeTrail()/activeStops().

function direction(): PlanDirection {
  return plan.direction;
}

/**
 * The hiker's pace and hours per day. Both are inputs in the header; these
 * defaults are only the initial value of the control, for a plan saved before
 * the inputs existed — nothing on this page decides how far a day is.
 */
function pace(): Pace {
  return prefPace(uiPrefs);
}

function baseKmh(): number {
  return PACE_KMH[pace()];
}

/**
 * Change one or more view preferences and write them for this browser.
 *
 * Not written in read-only mode: a reader may try another pace against a
 * shared plan (it is a way of reading it, like the direction toggle), but the
 * prefs slot is keyed by trail, so saving would overwrite the reader's own
 * pace and hours for their own plan of the same trail.
 */
function setUiPrefs(patch: Partial<PlanUiPrefs>): void {
  if (readOnly) {
    uiPrefs = { ...uiPrefs, ...patch };
    return;
  }
  // Onto what storage holds, so a resupply page open beside this one keeps
  // whatever it changed (`updatePlanUiPrefs`).
  uiPrefs = updatePlanUiPrefs(trail.config.id, patch);
}

function dailyHours(): number {
  return prefDailyHours(uiPrefs);
}

/**
 * One of the hiker's planning thresholds — the dry-stretch km beside the water
 * carries, the food per day and long-carry days in the Resupply tab. Inputs on
 * the same footing as pace and hours: per browser, with the shared initial
 * value until the hiker changes it.
 */
function threshold(key: keyof PlanThresholds): number {
  return prefThreshold(uiPrefs, key);
}

/** The planned route oriented in the active direction. */
function activeTrail(): Trail {
  return direction() === 'SOBO' ? (reversedTrail ??= createReversedTrail(routeTrail)) : routeTrail;
}

/**
 * Take a stored document as the page's plan: rebuild the planned route when its
 * alternates changed, and derive the route-km view the editors work on.
 */
function adoptStoredPlan(doc: PlanDocument): void {
  storedPlan = doc;
  const route = plannedRouteFor(trail, doc);
  if (route !== plannedRoute) {
    plannedRoute = route;
    routeTrail = plannedRouteTrail(trail, route);
    reversedTrail = null;
    resetResupplyCaches();
    redrawRouteLine();
  }
  plan = planToRoute(doc, route);
}

/**
 * Cached result of `stopsToActive` for the current render pass. All stop and
 * direction mutations funnel through renderAll(), which refreshes the cache
 * before anything reads it; the stop flags, the day cards and the elevation profile
 * then share one array instead of clone-and-sorting per waypoint.
 */
let cachedActiveStops: PlanStop[] = [];

function refreshActiveStops(): void {
  cachedActiveStops = stopsToActive(plan.stops, direction(), routeTrail.track.totalDistance);
}

/** Stored stops mapped into active-direction km, sorted ascending. */
function activeStops(): PlanStop[] {
  return cachedActiveStops;
}

/**
 * The stop key for a place the user pointed at in the active direction: the
 * waypoint's id when it has one, and always its km converted back to storage
 * space. Every editor call on this page goes through it, so no call site does
 * the NOBO conversion by hand.
 */
function stopKeyFor(waypoint: { id?: string; km: number }): StopKey {
  return {
    ...(waypoint.id ? { waypointId: waypoint.id } : {}),
    km: toNoboKm(waypoint.km, direction(), routeTrail.track.totalDistance),
  };
}

/**
 * The stored stop for an active-km position, or undefined.
 *
 * Only for a km that came *from* a stop — a day's `endKm` is its end stop's own
 * km, run through the same `stopsToActive` — so this is the stop matched to
 * itself. A waypoint's km is not: a rebuild can nudge it away from the km the
 * stop was saved at, so a waypoint is matched by `isStopSelected`/`findStop`,
 * id first, exactly as the Stops tab does.
 */
function stopAtActiveKm(km: number): PlanStop | undefined {
  return activeStops().find(stop => Math.abs(stop.km - km) < KM_EPSILON);
}

/** Display label for a direction, from trail config with NOBO/SOBO fallback. */
function directionLabel(dir: PlanDirection): string {
  return getDirectionLabel(trail.config.direction, dir, { default: 'NOBO', reversed: 'SOBO' });
}

function getDayColors(count: number): string[] {
  const palette = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899'];
  const colors: string[] = [];
  for (let i = 0; i < count; i++) colors.push(palette[i % palette.length]);
  return colors;
}

// ---------------------------------------------------------------------------
// Resupply selection
// ---------------------------------------------------------------------------

/** Options depend only on the trail, so they are rebuilt only on a direction flip. */
let cachedResupplyGroups: ResupplyOptionGroup[] = [];
let cachedResupplyGroupsKey: string | null = null;

/**
 * Legs are the expensive half: each one walks the full-resolution track for its
 * ascent, so they are recomputed only when the selection, the direction or the
 * day plan they report arrivals against actually changes — never once per
 * `renderAll()`.
 */
let cachedResupplyLegs: ResupplyLeg[] = [];
let cachedResupplyLegsKey: string | null = null;

function resetResupplyCaches(): void {
  cachedResupplyGroups = [];
  cachedResupplyGroupsKey = null;
  cachedResupplyLegs = [];
  cachedResupplyLegsKey = null;
  // Markers are drawn once by initMap() before the first renderAll(), so the
  // planned set has to start empty rather than whatever the module began with.
  cachedPlannedIds = null;
  cachedPlannedStops = [];
}

function resupplyGroups(): ResupplyOptionGroup[] {
  const key = direction();
  if (key !== cachedResupplyGroupsKey) {
    // Main-route places plus the towns a side trip leads to, offered at its junction.
    cachedResupplyGroups = listResupplyOptions(resupplyCandidates(activeTrail()));
    cachedResupplyGroupsKey = key;
  }
  return cachedResupplyGroups;
}

// The web pages are metric; the shared display helpers take the formatter so the
// phone can follow the hiker's unit setting with the same words.
const formatKm = (km: number): string => `${km.toFixed(1)} km`;
const formatFoodKg = (kg: number): string => `${kg.toFixed(1)} kg`;

/** The ticked ids. An absent `resupplyStops` means every option, as on a fresh plan. */
function selectedResupplyIds(): Set<string> {
  return new Set(plan.resupplyStops ?? allResupplyOptionIds(resupplyGroups()));
}

/**
 * The waypoints the hiker's selection marks as *planned* resupply stops.
 *
 * Same contract as the phone's `usePlannedResupplyIds`: `null` — nothing chosen
 * yet — highlights nothing. The every-option default feeds the legs, but
 * painting every town as planned before anyone planned anything would be noise.
 *
 * Refreshed once per `renderAll()` rather than read per row: the km list behind
 * it is a scan of the trail's waypoints, and the Days tab alone asks about every
 * one of them.
 */
let cachedPlannedIds: ReadonlySet<string> | null = null;
/**
 * The planned waypoints themselves, in active-direction km — a handful even on
 * the CDT, so the day cards and the profile ask this list rather than scanning
 * the trail's waypoints once per day.
 */
let cachedPlannedStops: Array<{ km: number; name: string }> = [];

function refreshPlannedResupply(): void {
  const selected = plan.resupplyStops ? new Set(plan.resupplyStops) : null;
  cachedPlannedIds = plannedResupplyIds(resupplyGroups(), selected);
  const planned = cachedPlannedIds;
  cachedPlannedStops = planned
    ? (activeTrail().waypoints ?? [])
        .filter(wp => wp.id !== undefined && planned.has(wp.id))
        .map(wp => ({ km: wp.totalDistance ?? 0, name: wp.name ?? 'Resupply' }))
    : [];
}

/**
 * True once the hiker has planned at least one stop. An explicit empty
 * selection is a real choice, but it badges nothing, so the surfaces that only
 * exist to explain the badge (the legend, the profile's ticks) stay away.
 */
function hasResupplyPlan(): boolean {
  return cachedPlannedStops.length > 0;
}

function isPlannedResupply(wp: { id?: string }): boolean {
  return cachedPlannedIds !== null && wp.id !== undefined && cachedPlannedIds.has(wp.id);
}

/**
 * The same question for a row named only by km — a day boundary in the
 * datasheet, whose start/end names come from the day plan, not a waypoint.
 */
function isPlannedResupplyKm(km: number): boolean {
  return cachedPlannedStops.some(stop => Math.abs(stop.km - km) < KM_EPSILON);
}

/** The planned stops inside a km range, named — the day card's tooltip. */
function plannedNamesBetween(startKm: number, endKm: number): string[] {
  return cachedPlannedStops
    .filter(stop => stop.km >= startKm - KM_EPSILON && stop.km <= endKm + KM_EPSILON)
    .map(stop => stop.name);
}

/**
 * The one marking of a planned stop, so every surface says the same thing.
 * `names` spells out which places it is, where the row is a day rather than a
 * waypoint; `title` is what makes the badge self-explanatory without a legend.
 */
function plannedBadge(names: readonly string[] = []): string {
  const title =
    names.length > 0 ? `Planned resupply: ${names.join(', ')}` : 'Planned resupply — ticked in the Resupply tab';
  return `<span class="planned-badge" title="${escapeHtml(title)}">Planned resupply</span>`;
}

/** The Export menu, bound once the page has booted. */
let exportController: PlanExportController | null = null;
/** The "For your watch" dialog, opened from the Export menu and from each day card. */
let watchExport: WatchExportController | null = null;

/**
 * What the Export menu writes: the plan as this page shows it — the route-km
 * document, the active trail (alternates spliced in, direction applied), the
 * day cards — and the resupply stops the hiker ticked. An absent selection
 * (every option, nothing chosen yet) is no resupply plan, as it badges nothing
 * on the page, so the files carry none. The legs here also take the hiker's
 * zero days, which only the export reads.
 */
function planExportInput(): PlanExportInput {
  const resupplyStops = plan.resupplyStops ? resolveResupplyStops(resupplyGroups(), plan.resupplyStops) : [];
  const resupplyLegs =
    resupplyStops.length === 0
      ? []
      : computeResupplyLegs(activeTrail(), resupplyStops, {
          dailyHours: dailyHours(),
          baseKmh: baseKmh(),
          longThresholdDays: threshold('longCarryDays'),
          gramsPerDay: threshold('foodGramsPerDay'),
          days: currentDays,
          zeroDays: plan.resupplyZeroDays,
        });
  return {
    plan,
    trail: activeTrail(),
    days: currentDays,
    unplanned: unplannedDay,
    resupplyStops,
    resupplyLegs,
  };
}

function resupplyLegs(): ResupplyLeg[] {
  // Arrival days move when a camp stop moves, not only when one is added, so the
  // day boundaries themselves are part of the key.
  const key = [
    direction(),
    JSON.stringify(plan.resupplyStops ?? null),
    plan.startDate ?? '',
    pace(),
    dailyHours(),
    threshold('longCarryDays'),
    threshold('foodGramsPerDay'),
    // A stop's extra nights move every later arrival (and its date) without
    // moving any day's end, so they are part of the key too.
    currentDays.map(day => `${day.endKm}:${day.restDays ?? 0}:${day.date ?? ''}`).join(','),
  ].join('|');

  if (key !== cachedResupplyLegsKey) {
    const stops = resolveResupplyStops(resupplyGroups(), plan.resupplyStops);
    cachedResupplyLegs = computeResupplyLegs(activeTrail(), stops, {
      dailyHours: dailyHours(),
      baseKmh: baseKmh(),
      longThresholdDays: threshold('longCarryDays'),
      gramsPerDay: threshold('foodGramsPerDay'),
      days: currentDays,
    });
    cachedResupplyLegsKey = key;
  }
  return cachedResupplyLegs;
}

// ---------------------------------------------------------------------------
// Map
// ---------------------------------------------------------------------------

function initMap(): void {
  if (typeof L === 'undefined') {
    const el = document.getElementById('plan-map');
    if (el) el.innerHTML = '<p style="padding:2rem;text-align:center;color:var(--text-secondary)">Map unavailable.</p>';
    return;
  }

  map = L.map('plan-map', { zoomControl: true, scrollWheelZoom: true });

  addBaseLayers(L, map, {
    newZealand: isNewZealandTrail(trail),
    australia: isAustralianTrail(trail),
    trailId: trail.config.id,
  });

  L.control.scale({ metric: true, imperial: false }).addTo(map);

  stopMarkers = L.layerGroup().addTo(map);
  previewLayer = L.layerGroup().addTo(map);

  // The alternates beside the route, dashed. Drawn once — they never change.
  // The main route a taken alternate bypasses is drawn by `redrawRouteLine`.
  // Clicking one opens its popup, with the take / stay choice the Stops tab's
  // branch card offers; a wide invisible line on top makes the 2 px dash easy
  // to hit. It is kept narrow (10 px) because an alternate often runs close
  // beside the main route, whose day lines must keep their clicks too.
  alternateHitLines = [];
  (trail.alternates ?? []).forEach((variant, index) => {
    if (!Array.isArray(variant.points) || variant.points.length < 2) return;
    const latLngs = variant.points.map(p => [p.lat, p.lon] as [number, number]);
    L.polyline(latLngs, { color: '#aaa', weight: 2, opacity: 0.6, dashArray: '4 6' })
      .addTo(map!)
      .bindTooltip(escapeHtml(variant.name));
    const line = L.polyline(latLngs, { color: '#000', weight: 10, opacity: 0 })
      .bindTooltip(escapeHtml(variant.name))
      .on('click', (event: L.LeafletMouseEvent) => {
        if (!map) return;
        alternatePopup = L.popup({ className: 'plan-wp-popup' })
          .setLatLng(event.latlng)
          .setContent(variantPopupContent(variant, index))
          .openOn(map);
      });
    alternateHitLines.push({ name: variant.name, line });
  });
  redrawRouteLine();

  // Fit map
  if (basePolyline && basePolyline.getLatLngs().length > 0) {
    map.fitBounds(basePolyline.getBounds(), { padding: [20, 20] });
  }

  // Waypoint markers (clickable to add/remove stop)
  drawWaypointMarkers({ rebuild: true });
}

/**
 * The planned route's muted base line (always visible). One line per walkable
 * stretch, so a route break is not drawn as trail; each crossing gets the trail
 * page's dashed grey line instead. The geometry is the same in both
 * directions, so this is redrawn only when the route itself changes — when the
 * plan takes or drops an alternate.
 */
function redrawRouteLine(): void {
  if (!map) return;
  routeLineLayer?.remove();
  routeLineLayer = L.layerGroup().addTo(map);
  // A plan that takes an alternate leaves part of the main route unwalked:
  // draw the main route dashed underneath, so the line "Stay on the main
  // route" would go back to is still on the map.
  if (plannedRoute.alternates.length > 0) {
    const main = trail.track;
    const mainPoints = main.displayPoints ?? main.points;
    const mainWhich = main.displayPoints ? 'displayPoints' : 'points';
    L.polyline(
      splitAtRouteBreaks(mainPoints, main.breaks, mainWhich).map(stretch =>
        stretch.map(p => [p.lat, p.lon] as [number, number])
      ),
      { color: '#aaa', weight: 2, opacity: 0.6, dashArray: '4 6' }
    )
      .addTo(routeLineLayer)
      .bringToBack();
  }
  const { track } = routeTrail;
  const displayPoints = track.displayPoints ?? track.points;
  const which = track.displayPoints ? 'displayPoints' : 'points';
  const latLngs = splitAtRouteBreaks(displayPoints, track.breaks, which).map(stretch =>
    stretch.map(p => [p.lat, p.lon] as [number, number])
  );
  basePolyline = L.polyline(latLngs, { color: '#aaa', weight: 3, opacity: 0.55 }).addTo(routeLineLayer);
  for (const crossing of routeBreakCrossings(displayPoints, track.breaks, which)) {
    L.polyline(
      [
        [crossing.from.lat, crossing.from.lon],
        [crossing.to.lat, crossing.to.lon],
      ],
      { color: '#9e9e9e', weight: 2, opacity: 0.9, dashArray: '6 6' }
    )
      .addTo(routeLineLayer)
      .bindPopup(
        `<strong>Trail break</strong><br>${crossing.straightLineKm.toFixed(1)} km, not walked ` +
          'and not counted in the trail distance.'
      );
  }
  basePolyline.bringToBack();
  // A taken alternate is walked, so its day lines are drawn along it; its
  // click line would swallow their clicks. Its take / stay choice is still in
  // the popups of the places on it and in the Stops tab.
  const taken = new Set(plannedRoute.alternates.map(a => a.name));
  for (const { name, line } of alternateHitLines) {
    if (taken.has(name)) line.remove();
    else if (!map.hasLayer(line)) line.addTo(map);
  }
}

/**
 * The waypoint markers. Built once per route, direction and tab — the set of
 * places and what a click on one does — and otherwise restyled in place on
 * each render (stop, planned-resupply and faded-option styling), rather than
 * every marker being removed and made again whenever the plan changes.
 *
 * @param rebuild make them anew whatever they were built for (a new map).
 */
function drawWaypointMarkers({ rebuild = false }: { rebuild?: boolean } = {}): void {
  if (!map) return;
  hidePopupAccessPath();

  // On the Resupply tab the map answers the question that tab asks: which of the
  // resupply options am I taking? Ticked ones borrow the camp-stop emphasis and
  // the rest fade back. Every other tab draws these markers plain.
  const showingResupply = activeTab === 'resupply';
  const optionIds = showingResupply ? new Set(allResupplyOptionIds(resupplyGroups())) : null;
  const pickedIds = showingResupply ? selectedResupplyIds() : null;
  const shown = activeTrail();

  const built = waypointMarkersBuiltFor;
  if (rebuild || !built || built.trail !== shown || built.showingResupply !== showingResupply) {
    waypointMarkers.forEach(({ marker }) => marker.remove());
    waypointMarkers = (shown.waypoints ?? []).map(wp => createWaypointMarker(wp));
    waypointMarkersBuiltFor = { trail: shown, showingResupply };
  }

  for (const entry of waypointMarkers) {
    const wp = entry.waypoint;
    const km = wp.totalDistance ?? 0; // active-direction km
    const type = wp.type ?? 'waypoint';
    // Id first, km only for a stop saved without one — the Stops tab's rule, so
    // the marker and the tab agree after a rebuild nudges the waypoint's km.
    const isSelected = isStopSelected(plan, stopKeyFor({ id: wp.id, km }));
    const isOption = optionIds !== null && wp.id !== undefined && optionIds.has(wp.id);
    const isPicked = isOption && pickedIds!.has(wp.id!);
    // A planned stop keeps its ring on every tab, and the ring wins over the
    // camp-stop border where a marker is both. The ring is the whole marking —
    // the title stays the plain name, which is what the map's tooltip is for.
    const isPlanned = isPlannedResupply(wp);
    const className =
      `waypoint-marker ${type} ${waypointFamilyClass(type)}` +
      `${isSelected || isPicked ? ' is-stop' : ''}` +
      `${isPlanned ? ' planned-resupply' : ''}`;
    // A render the plan changed under leaves no popup showing the plan as it
    // was (the rebuild this replaced closed them by removing the marker).
    if (entry.marker.isPopupOpen()) entry.marker.closePopup();
    if (className !== entry.className) {
      entry.marker.setIcon(waypointDivIcon(wp, className));
      entry.className = className;
    }
    const faded = isOption && !isPicked;
    if (faded !== entry.faded) {
      entry.marker.setOpacity(faded ? 0.4 : 1);
      entry.faded = faded;
    }
    entry.isOption = isOption;
  }
}

/** A waypoint marker's icon: its glyph in a ring carrying `className`. */
function waypointDivIcon(wp: PlanWaypoint, className: string): L.DivIcon {
  return L.divIcon({
    className: '',
    html: `<div class="${escapeHtml(className)}" title="${escapeHtml(wp.name)}">${waypointIcon(wp.type ?? 'waypoint')}</div>`,
    iconSize: [22, 22],
    iconAnchor: [11, 11],
  });
}

/** A waypoint's marker, plain; `drawWaypointMarkers` styles it. */
function createWaypointMarker(wp: PlanWaypoint): WaypointMarkerEntry {
  const km = wp.totalDistance ?? 0; // active-direction km
  const type = wp.type ?? 'waypoint';
  const className = `waypoint-marker ${type} ${waypointFamilyClass(type)}`;
  const marker = L.marker([wp.lat ?? 0, wp.lon ?? 0], { icon: waypointDivIcon(wp, className) });
  const entry: WaypointMarkerEntry = { marker, waypoint: wp, className, faded: false, isOption: false };
  // A click means what the tab means: on the Resupply tab the highlighted
  // markers are the ticked options, so clicking one ticks or unticks it — on
  // the hiker's own plan; a shared plan cannot be ticked, so there it opens
  // the popup like any other. Everywhere else it opens the waypoint's popup —
  // a stop is never toggled by the click itself, because a mis-aimed click on
  // a 22 px marker used to silently rewrite the day plan.
  marker.on('click', () => {
    if (entry.isOption && !readOnly) {
      toggleResupply(wp.id!);
      return;
    }
    marker.bindPopup(waypointPopupContent(wp, km), { className: 'plan-wp-popup' }).openPopup();
  });
  // The trail viewer's rule: the way walked in to an off-route place is
  // dotted while its popup is open.
  const path = wp.offTrailPath;
  if (hasAccessPath(path)) {
    marker.on('popupopen', () => showPopupAccessPath(path));
    marker.on('popupclose', hidePopupAccessPath);
  }
  marker.addTo(map!);
  return entry;
}

function showPopupAccessPath(path: Array<[number, number]>): void {
  hidePopupAccessPath();
  if (!map) return;
  popupAccessPath = accessPathLayer(path, ACCESS_PATH_COLOR).addTo(map);
}

function hidePopupAccessPath(): void {
  if (popupAccessPath && map) map.removeLayer(popupAccessPath);
  popupAccessPath = null;
}

/**
 * The popup a waypoint marker opens: what the place is, and one button that
 * makes it a stop or stops it being one.
 *
 * Built as a detached element rather than an HTML string so the button's
 * handler is wired here, where `wp` and `km` are in hand. Leaflet takes an
 * element as popup content, and the content is rebuilt on every click, so the
 * button always reads the plan as it is now.
 *
 * @param km active-direction km.
 */
function waypointPopupContent(wp: PlanWaypoint, km: number): HTMLElement {
  const selected = isStopSelected(plan, stopKeyFor({ id: wp.id, km }));
  const el = document.createElement('div');
  el.className = 'wp-popup';
  // A shared plan's popup says what the place is and whether it is a stop of
  // that plan; there is nothing here for a reader to press.
  const action = readOnly
    ? selected
      ? '<div class="wp-popup-flag">Stop on this plan</div>'
      : ''
    : `<button type="button" class="wp-popup-btn${selected ? ' is-stop' : ''}">
      ${selected ? 'Remove stop' : 'Stop here'}
    </button>`;
  el.innerHTML = `
    <div class="wp-popup-name">${escapeHtml(wp.name)}</div>
    <div class="wp-popup-sub">${escapeHtml(placeKindLabel(wp))} · ${km.toFixed(1)} km</div>
    ${servicesStripHtml(servicesAt(km))}
    ${waypointOsmDetailsHtml(activeTrail(), wp.id)}
    ${action}
    ${alternatesAt(km)
      .map(({ alternate, taken, role }) => alternateChoiceHtml(alternate, taken, role))
      .join('')}`;
  el.querySelector('.wp-popup-btn')?.addEventListener('click', () => {
    toggleStop(km, wp.name ?? 'Stop', wp.id);
    map?.closePopup();
  });
  bindAlternateChoiceButtons(el);
  return el;
}

/** How near a junction a place has to be to count as at it (the phone's `JUNCTION_KM`). */
const JUNCTION_KM = 0.25;

type AlternateRole = 'leaves' | 'rejoins' | 'on' | 'line';

/**
 * The alternates that bear on a place at active km `km`, for its popup — the
 * web half of the phone's waypoint-screen alternate cards: one that leaves or
 * rejoins the line walked here, or the taken one the place is on. Places on
 * main route a taken alternate bypasses are not on this page's map, so there
 * is no "bypassed" role here.
 */
function alternatesAt(km: number): Array<{ alternate: PlanAlternate; taken: boolean; role: AlternateRole }> {
  const dir = direction();
  const toActive = (routeKm: number) => toActiveKm(routeKm, dir, plannedRoute.totalDistance);
  const found: Array<{ alternate: PlanAlternate; taken: boolean; role: AlternateRole }> = [];
  for (const alternate of plannableAlternates(trail)) {
    const segment = plannedRoute.segments.find(s => s.kind === 'alternate' && s.alternate.name === alternate.name);
    const taken = segment !== undefined;
    const from = taken ? segment.routeFromKm : mainKmToRoute(plannedRoute, alternate.startKm);
    const to = taken ? segment.routeFromKm + alternate.distanceKm : mainKmToRoute(plannedRoute, alternate.endKm);
    // Not reachable on the route as planned: it starts inside another's bypass.
    if (from === null || to === null) continue;
    const a = toActive(from);
    const b = toActive(to);
    const leaves = Math.min(a, b);
    const rejoins = Math.max(a, b);
    if (Math.abs(km - leaves) <= JUNCTION_KM) found.push({ alternate, taken, role: 'leaves' });
    else if (Math.abs(km - rejoins) <= JUNCTION_KM) found.push({ alternate, taken, role: 'rejoins' });
    else if (taken && km > leaves && km < rejoins) found.push({ alternate, taken, role: 'on' });
  }
  return found;
}

/**
 * The popup an alternate's line opens: what it is against the main route,
 * whether the plan takes it, and the choice. An alternate a plan cannot take
 * (it hangs off another alternate) says so and offers nothing.
 */
function variantPopupContent(variant: RouteVariant, index: number): HTMLElement {
  const el = document.createElement('div');
  el.className = 'wp-popup';
  const option = plannableAlternates(trail).find(o => o.index === index);
  if (option) {
    const taken = plannedRoute.alternates.some(a => a.name === option.name);
    el.innerHTML = alternateChoiceHtml(option, taken, 'line');
    bindAlternateChoiceButtons(el);
    return el;
  }
  const distance = Number(variant.distance);
  el.innerHTML = `
    <div class="wp-popup-name">${escapeHtml(variant.name)}</div>
    ${Number.isFinite(distance) ? `<div class="wp-popup-sub">${distance.toFixed(1)} km</div>` : ''}
    <div class="wp-popup-alt-note">${escapeHtml(notPlannableReason(variant))}</div>`;
  return el;
}

/** Why a plan cannot take a line the map draws beside the route. */
function notPlannableReason(variant: RouteVariant): string {
  if (variant.type === 'side-trip') return 'A side trip off the main route. A plan only takes alternates.';
  if (variant.type === 'terminus') return 'A route to or from a trail end. A plan only takes alternates.';
  if (variant.parent) {
    return `It branches off another alternate: ${variant.parent.name}. A plan can only take alternates off the main route.`;
  }
  if (plannableAlternates(trail).some(o => o.name === variant.name)) {
    return 'Another alternate has the same name, and a plan can only take the first.';
  }
  return 'The trail data does not place both of its ends on the main route, so a plan cannot take it.';
}

/**
 * One alternate in a map popup, with the "Take this alternate" / "Stay on the
 * main route" button (none on a shared, read-only plan). Taking one that
 * covers the same main route as one already taken drops that one, and the
 * popup says so first, as the phone does.
 */
function alternateChoiceHtml(alternate: PlanAlternate, taken: boolean, role: AlternateRole): string {
  const name = escapeHtml(alternate.name);
  const title = {
    leaves: `\u2442 ${name} leaves the main route here`,
    rejoins: `\u21A9 ${name} rejoins the main route here`,
    on: `\u2442 On ${name}`,
    line: `\u2442 ${name}`,
  }[role];
  const status = taken ? 'Your plan takes this alternate.' : 'Your plan stays on the main route here.';
  const replaces = taken ? [] : plannedRoute.alternates.filter(a => alternatesOverlap(a, alternate)).map(a => a.name);
  const replacesNote =
    replaces.length === 0 || readOnly
      ? ''
      : `<div class="wp-popup-alt-note">Taking it drops ${escapeHtml(replaces.join(' and '))}, which covers the same main route.</div>`;
  const button = readOnly
    ? ''
    : `<button type="button" class="wp-popup-alt-btn${taken ? ' is-taken' : ''}" data-alt-take="${taken ? '0' : '1'}">
        ${taken ? 'Stay on the main route' : 'Take this alternate'}
      </button>`;
  return `<div class="wp-popup-alt${taken ? ' is-taken' : ''}" data-alternate="${name}">
    <div class="wp-popup-alt-title">${title}</div>
    <div class="wp-popup-sub">${escapeHtml(alternateStatsText(alternate))}</div>
    <div class="wp-popup-alt-note">${status}</div>
    ${replacesNote}
    ${button}
  </div>`;
}

function bindAlternateChoiceButtons(el: HTMLElement): void {
  el.querySelectorAll<HTMLButtonElement>('.wp-popup-alt-btn').forEach(button => {
    button.addEventListener('click', () => {
      const name = button.closest<HTMLElement>('.wp-popup-alt')?.dataset.alternate;
      map?.closePopup();
      if (name !== undefined) setAlternate(name, button.dataset.altTake === '1');
    });
  });
}

function redrawMapLayers(): void {
  if (!map || !stopMarkers) return;

  // Remove old day and leg polylines
  dayPolylines.forEach(p => p.remove());
  dayPolylines = [];
  legPolylines.forEach(p => p.remove());
  legPolylines = [];

  // The Resupply tab draws its legs instead: the carries are what it asks
  // about, and the day lines over the same route would hide them.
  if (activeTab === 'resupply') drawResupplyLegLines();

  const days = activeTab === 'resupply' ? [] : currentDays;
  const colors = getDayColors(days.length);

  const { points, breaks } = activeTrail().track;
  const breakStarts = routeBreakStarts(breaks, 'points');
  days.forEach((day, i) => {
    // A day that spans a route break (the Cook Strait ferry, say) is two lines.
    const latLngs = routeRunsBetweenKm(points, breakStarts, day.startKm, day.endKm).map(piece =>
      piece.map(p => [p.lat, p.lon] as [number, number])
    );
    const isSelected = selectedDayIndex === i;
    const polyline = L.polyline(latLngs, {
      color: isSelected ? '#3b82f6' : colors[i],
      weight: isSelected ? 5 : 3,
      opacity: isSelected ? 0.9 : 0.6,
    });
    polyline.on('click', () => selectDay(i));
    polyline.addTo(map!);
    dayPolylines.push(polyline);
  });

  // Bring base to back
  basePolyline?.bringToBack();

  // Stop markers
  stopMarkers.clearLayers();
  const waypoints = activeTrail().waypoints ?? [];
  activeStops().forEach(stop => {
    // The stop's own waypoint by id, as the Stops tab matches it; by km only
    // for a stop saved without an id. A km match alone loses the flag (or puts
    // it on a neighbour) once a rebuild has moved the waypoint by >10 m.
    const wp = stop.waypointId
      ? waypoints.find(w => w.id === stop.waypointId)
      : waypoints.find(w => Math.abs((w.totalDistance ?? 0) - stop.km) < KM_EPSILON);
    if (!wp) return;
    const divIcon = L.divIcon({
      className: '',
      html: `<div class="stop-flag-icon" title="${escapeHtml(stop.name)}">${waypointIcon('campsite')}</div>`,
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    });
    L.marker([wp.lat ?? 0, wp.lon ?? 0], { icon: divIcon }).addTo(stopMarkers!);
    // A stop off the route is walked to and from, and its days count that
    // walk, so the way is on the map as long as the stop is. The same test
    // `computePlanDays` makes: a walk only for a stop saved with its waypoint
    // id (one matched by km gets none), and only while it is at that km.
    const path = wp.offTrailPath;
    if (stop.waypointId && hasAccessPath(path) && stopWalk(wp, stop.km)) {
      accessPathLayer(path, ACCESS_PATH_COLOR).addTo(stopMarkers!);
    }
  });

  // Restyle the waypoint markers (is-stop, planned resupply, faded options)
  drawWaypointMarkers();
}

/** A resupply leg's line style: its own colour, emphasised while highlighted. */
function legLineStyle(index: number, colors: readonly string[]): L.PolylineOptions {
  const highlighted = highlightedLeg === index;
  return {
    color: colors[index],
    weight: highlighted ? 7 : 4,
    opacity: highlighted ? 0.95 : 0.75,
  };
}

/**
 * The Resupply tab's legs on the map, one line per carry in the day lines'
 * palette, so neighbouring legs are told apart. Measured on the route as the
 * plan walks it (alternates spliced in, direction applied — the trail
 * `computeResupplyLegs` was given), and cut at route breaks by `rangeLines`.
 * Hovering a line emphasises its datasheet row and the other way round; a click
 * scrolls the row into view.
 */
function drawResupplyLegLines(): void {
  if (!map) return;
  const legs = resupplyLegs();
  const colors = getDayColors(legs.length);
  if (highlightedLeg !== null && highlightedLeg >= legs.length) highlightedLeg = null;
  for (const leg of rangeLines(activeTrail().track, legs, 'points')) {
    const latLngs = leg.runs.map(run => run.map(p => [p.lat, p.lon] as [number, number]));
    const { fromName, toName } = legs[leg.index];
    const polyline = L.polyline(latLngs, legLineStyle(leg.index, colors))
      .bindTooltip(`Leg ${leg.index + 1}: ${escapeHtml(fromName)} \u2192 ${escapeHtml(toName)}`, { sticky: true })
      .on('mouseover', () => highlightLeg(leg.index))
      .on('mouseout', () => highlightLeg(null))
      .on('click', () => {
        highlightLeg(leg.index);
        legRow(leg.index)?.scrollIntoView({ block: 'nearest' });
      });
    polyline.addTo(map);
    legPolylines[leg.index] = polyline;
  }
  basePolyline?.bringToBack();
}

/** The datasheet row of a leg, while the Resupply tab's table is showing. */
function legRow(index: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#datasheet-body tr.resupply-leg[data-leg="${index}"]`);
}

/**
 * Emphasise one leg's line and row (null for none) without a re-render: hover
 * fires on every move, and a re-render would replace the row under the pointer.
 */
function highlightLeg(index: number | null): void {
  if (index === highlightedLeg) return;
  highlightedLeg = index;
  const colors = getDayColors(legPolylines.length);
  legPolylines.forEach((line, i) => line?.setStyle(legLineStyle(i, colors)));
  if (index !== null) legPolylines[index]?.bringToFront();
  document
    .querySelectorAll<HTMLElement>('#datasheet-body tr.resupply-leg')
    .forEach(row => row.classList.toggle('is-highlighted', row.dataset.leg === String(index)));
}

/**
 * The datasheet side of the leg highlight, bound once: the body's markup is
 * replaced on every render, so the listeners sit on the body itself. A click
 * on a row fits the map to its leg.
 */
function initLegRowHighlight(): void {
  const body = document.getElementById('datasheet-body');
  if (!body) return;
  const legOf = (event: Event): number | null => {
    const row = (event.target as Element | null)?.closest<HTMLElement>('tr.resupply-leg');
    return row?.dataset.leg !== undefined ? Number(row.dataset.leg) : null;
  };
  body.addEventListener('mouseover', event => highlightLeg(legOf(event)));
  body.addEventListener('mouseleave', () => highlightLeg(null));
  body.addEventListener('click', event => {
    const index = legOf(event);
    const line = index !== null ? legPolylines[index] : undefined;
    // A leg shorter than a track step has no runs, and Leaflet throws on the
    // empty bounds of a line with no points.
    const bounds = line?.getBounds();
    if (bounds?.isValid() && map) map.fitBounds(bounds, { padding: [30, 30] });
  });
}

// ---------------------------------------------------------------------------
// Elevation profile
// ---------------------------------------------------------------------------

function drawElevationProfile(): void {
  const canvas = document.getElementById('elevation-canvas') as HTMLCanvasElement;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;

  canvas.width = rect.width * window.devicePixelRatio;
  canvas.height = rect.height * window.devicePixelRatio;
  ctx.scale(window.devicePixelRatio, window.devicePixelRatio);

  const pts = activeTrail().track.points;
  if (pts.length === 0) return;

  const maxDist = activeTrail().track.totalDistance;

  // The phone's axis, as on the trail page: 0 m to the first line above the high point.
  const { minM: eleMin, maxM: eleMax, ticks: eleTicks } = eleAxis(eleBounds(pts), 4);
  const eleRange = eleMax - eleMin || 1;
  const distTicks = niceAxisTicks(0, maxDist, 5);

  ctx.font = '11px system-ui, sans-serif';
  let maxLabelWidth = 0;
  for (const tick of eleTicks) {
    const w = ctx.measureText(`${Math.round(tick)}m`).width;
    if (w > maxLabelWidth) maxLabelWidth = w;
  }
  PAD.left = maxLabelWidth + 12;

  const width = rect.width - PAD.left - PAD.right;
  const height = rect.height - PAD.top - PAD.bottom;

  // Cache max distance for hover calculation
  elevMaxDist = maxDist;

  const axisColor = themeColor('--chart-text', '#666');
  const gridColor = themeColor('--chart-grid', '#ddd');
  const gridSoftColor = themeColor('--chart-grid-soft', '#eee');
  const accentColor = themeColor('--chart-accent', '#3b82f6');

  // Elevation axis
  ctx.fillStyle = axisColor;
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (const tick of eleTicks) {
    const y = PAD.top + height - ((tick - eleMin) / eleRange) * height;
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD.left, y);
    ctx.lineTo(PAD.left + width, y);
    ctx.stroke();
    ctx.fillText(`${Math.round(tick)}m`, PAD.left - 4, y);
  }

  // Distance axis
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  ctx.fillStyle = axisColor;
  for (const tick of distTicks) {
    const x = PAD.left + (tick / maxDist) * width;
    ctx.strokeStyle = gridSoftColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, PAD.top);
    ctx.lineTo(x, PAD.top + height);
    ctx.stroke();
    ctx.fillText(`${Math.round(tick)} km`, x, PAD.top + height + 4);
  }

  // Full trail — muted against the theme background
  ctx.beginPath();
  ctx.strokeStyle = themeColor('--chart-muted-line', '#ccc');
  ctx.lineWidth = 2;
  pts.forEach((p, i) => {
    const x = PAD.left + (p.dist / maxDist) * width;
    const y = PAD.top + height - ((p.ele - eleMin) / eleRange) * height;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();

  // Selected day — blue overlay
  if (selectedDayIndex !== null) {
    const day = currentDays[selectedDayIndex];
    if (day) {
      const startIdx = findNearestByDistance(pts, day.startKm);
      const endIdx = findNearestByDistance(pts, day.endKm);
      const lo = Math.min(startIdx, endIdx);
      const hi = Math.max(startIdx, endIdx);
      const slice = pts.slice(lo, hi + 1);

      ctx.beginPath();
      ctx.strokeStyle = accentColor;
      ctx.lineWidth = 3;
      slice.forEach((p, i) => {
        const x = PAD.left + (p.dist / maxDist) * width;
        const y = PAD.top + height - ((p.ele - eleMin) / eleRange) * height;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
  }

  // Planned resupply stops — a short tick off the baseline, in the planned
  // colour, so the profile agrees with the lists about where the food runs out.
  if (hasResupplyPlan()) {
    const plannedColor = themeColor('--resupply-planned', '#c2410c');
    for (const stop of cachedPlannedStops) {
      const x = PAD.left + (stop.km / maxDist) * width;
      ctx.strokeStyle = plannedColor;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, PAD.top + height);
      ctx.lineTo(x, PAD.top + height - 10);
      ctx.stroke();
    }
  }

  // Stop markers on elevation
  activeStops().forEach(stop => {
    const x = PAD.left + (stop.km / maxDist) * width;
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, PAD.top);
    ctx.lineTo(x, PAD.top + height);
    ctx.stroke();
    ctx.setLineDash([]);
  });
}

function setupElevationHover(): void {
  const canvas = document.getElementById('elevation-canvas') as HTMLCanvasElement;
  const hoverLine = document.getElementById('elev-hover-line') as HTMLElement;
  const tooltip = document.getElementById('elev-hover-tooltip') as HTMLElement;
  if (!canvas || !hoverLine || !tooltip) return;

  canvas.addEventListener('mousemove', e => {
    const rect = canvas.getBoundingClientRect();
    const width = rect.width - PAD.left - PAD.right;
    const x = e.clientX - rect.left - PAD.left;
    if (x < 0 || x > width) {
      hoverLine.style.display = 'none';
      tooltip.style.display = 'none';
      return;
    }

    const fracDist = Math.max(0, Math.min(1, x / width));
    const km = fracDist * elevMaxDist;
    const points = activeTrail().track.points;
    const ptIdx = findNearestByDistance(points, km);
    const pt = points[ptIdx];
    if (!pt) return;

    const xPx = PAD.left + (pt.dist / elevMaxDist) * width;
    hoverLine.style.display = 'block';
    hoverLine.style.left = `${rect.left + xPx - canvas.getBoundingClientRect().left}px`;
    tooltip.style.display = 'block';
    tooltip.textContent = `${pt.dist.toFixed(1)} km · ${Math.round(pt.ele)} m`;
    const tipLeft = xPx + 8;
    tooltip.style.left = (tipLeft + tooltip.offsetWidth > rect.width ? xPx - tooltip.offsetWidth - 4 : tipLeft) + 'px';
  });

  canvas.addEventListener('mouseleave', () => {
    hoverLine.style.display = 'none';
    tooltip.style.display = 'none';
  });
}

// ---------------------------------------------------------------------------
// Left panel — Days tab
// ---------------------------------------------------------------------------

/** The placed issue whose stop ends a day at `activeKm`, if any. */
function issueEndingAt(activeKm: number): StopIssue | undefined {
  const total = routeTrail.track.totalDistance;
  return stopIssues.find(
    issue => issue.routeKm !== null && Math.abs(toActiveKm(issue.routeKm, direction(), total) - activeKm) < KM_EPSILON
  );
}

/**
 * The notice above the days and the stops: how many stops need checking, then
 * each with its reason — a placed one says which day it ends, an unplaced one
 * that its nights are not in the dates — and, when the page can edit, a Remove
 * button. Ticking a stop's own place in the Stops tab moves it there.
 */
function stopIssuesHtml(): string {
  const notice = stopIssuesNotice(stopIssues);
  if (notice === null) return '';
  const rows = stopIssues
    .map((issue, i) => {
      const activeKm =
        issue.routeKm === null ? null : toActiveKm(issue.routeKm, direction(), routeTrail.track.totalDistance);
      const day = activeKm === null ? undefined : currentDays.find(d => Math.abs(d.endKm - activeKm) < KM_EPSILON);
      const where = stopIssueWhere(issue, day ? day.dayNumber : null);
      const remove = readOnly
        ? ''
        : `<button type="button" class="stop-issue-remove" data-issue-index="${i}">Remove</button>`;
      return `<li class="stop-issue">
        <span class="stop-issue-name">${escapeHtml(issue.stop.name)}</span>
        <span class="stop-issue-reason">${escapeHtml(stopIssueText(issue.reason))} \u00B7 ${escapeHtml(where)}</span>
        ${remove}
      </li>`;
    })
    .join('');
  const hint = readOnly ? '' : `<p class="stop-issues-hint">${escapeHtml(STOP_ISSUES_HINT)}</p>`;
  return `<div class="stop-issues" role="status">
      <p class="stop-issues-notice">\u26A0 ${escapeHtml(notice)}</p>
      <ul class="stop-issues-list">${rows}</ul>
      ${hint}
    </div>`;
}

function bindStopIssueButtons(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>('.stop-issue-remove').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      const issue = stopIssues[Number(button.dataset.issueIndex)];
      if (issue) removeIssueStop(issue);
    });
  });
}

/** Take a stop that needs checking out of the stored plan (it may not be in the route view). */
function removeIssueStop(issue: StopIssue): void {
  if (readOnly) return;
  if (!commitEdit(doc => removeStoredStop(doc, issue.stop), { render: false, offerUndo: true })) return;
  selectedDayIndex = null;
  renderAll();
}

function renderDayList(): void {
  const container = document.getElementById('days-list');
  if (!container) return;

  const days = currentDays;

  // Naismith needs ascent: with a flat profile the day times are distance-only
  // and read as optimistic, so say so wherever the estimates are shown.
  const elevationNote = trailElevationIsUsable(activeTrail())
    ? ''
    : `<p class="days-empty">Distance-only estimate — this trail has no elevation data, so climbing time isn't included.</p>`;

  const unplanned = unplannedDay
    ? `<div class="day-card is-unplanned">
        <div class="day-card-header"><span class="day-card-number">Not planned yet</span></div>
        <div class="day-card-route">${escapeHtml(unplannedDay.startName)} → ${escapeHtml(unplannedDay.endName)}</div>
        <div class="day-card-stats">
          <span>${unplannedDay.distanceKm.toFixed(1)} km</span>
          <span>+${unplannedDay.ascentM} m</span>
          <span>~${unplannedDay.estimatedHours}h of walking</span>
        </div>
      </div>`
    : '';

  // Off-track sections in the active direction's route km, the days' own scale.
  const offTrack = readOffTrackSections(activeTrail().offTrackSections);

  const issuesBlock = stopIssuesHtml();
  if (days.length === 0 || (days.length === 1 && plan.stops.length === 0)) {
    container.innerHTML = `${issuesBlock}${elevationNote}<p class="days-empty">Tick stops in the Stops tab, or suggest the next few days above.</p>${unplanned}`;
    bindStopIssueButtons(container);
    renderResupplySection();
    renderWaterCarrySection();
    return;
  }

  // Zero days before day 1 are not a card, as a stop's rest days are not:
  // they are why day 1's date is later than the start date.
  const startZero = startZeroDaysText();
  const startZeroLine = startZero ? `<div class="days-start-zero">${escapeHtml(startZero)}</div>` : '';

  container.innerHTML =
    issuesBlock +
    elevationNote +
    planSummaryHtml(days) +
    startZeroLine +
    days
      .map((day, i) => {
        const dateStr = day.date ? `<span class="day-card-date">${formatDate(day.date)}</span>` : '';
        const waterStr =
          day.waterSources > 0
            ? `<span class="water-info">${waypointIcon('water')} ${day.waterSources} water recorded</span>`
            : `<span>${waypointIcon('water')} 0 water recorded</span>`;
        const selected = selectedDayIndex === i ? ' selected' : '';
        // Hours of daylight on the day's date, where it is walked; said only
        // when the plan has a start date. The longer-than-daylight line states
        // the difference and leaves what to do about it to the hiker.
        const light = dayDaylight(day);
        const daylightStr = light
          ? `<span title="Sunrise to sunset on this date, at this day's latitude">${light.daylightHours.toFixed(1)}h daylight</span>`
          : '';
        const daylightLine =
          light && light.shortfallHours > 0
            ? `<div class="day-card-daylight">About ${light.shortfallHours.toFixed(1)}h more walking than daylight</div>`
            : '';
        // A day is "planned resupply" when one of the ticked stops falls inside it,
        // its own ends included: the day you walk into town is the day it matters.
        const plannedNames = plannedNamesBetween(day.startKm, day.endKm);
        const planned = plannedNames.length > 0;
        // A rest day is not a card of its own — it is nights at the stop this day
        // ends at, and the reason every later date has moved on.
        // Through `Number` for the same reason as the stepper above: the count
        // comes from a document that may have arrived over the network.
        const rest = Number(day.restDays ?? 0);
        const restLine =
          rest > 0
            ? `<div class="day-card-rest">+${rest} rest day${rest === 1 ? '' : 's'} at ${escapeHtml(day.endName)}</div>`
            : '';
        return `
      <div class="day-card${selected}${planned ? ' planned-resupply' : ''}" data-day-index="${i}">
        <div class="day-card-header">
          <button type="button" class="day-card-number" aria-pressed="${selectedDayIndex === i}">Day ${day.dayNumber}</button>
          ${dateStr}
        </div>
        <div class="day-card-route">${escapeHtml(day.startName)} → ${escapeHtml(day.endName)}</div>
        <div class="day-card-stats">
          <span>${day.distanceKm.toFixed(1)} km</span>
          <span>+${day.ascentM} m</span>
          <span>-${day.descentM} m</span>
          <span>~${day.estimatedHours}h</span>
          ${daylightStr}
          ${day.offTrailKm ? `<span title="Walking between the route and a stop off it">incl. ${day.offTrailKm.toFixed(1)} km off route</span>` : ''}
          ${waterStr}
          ${planned ? plannedBadge(plannedNames) : ''}
        </div>
        ${viaLine(day)}
        ${offTrackLine(offTrack, day)}
        ${daylightLine}
        ${restLine}
        ${stopFooterHtml(stopAtActiveKm(day.endKm), issueEndingAt(day.endKm))}
        <button type="button" class="day-card-watch" data-watch-day="${i}" aria-label="Day ${day.dayNumber} for your watch">For your watch</button>
      </div>`;
      })
      .join('') +
    unplanned;

  container.querySelectorAll<HTMLButtonElement>('[data-watch-day]').forEach(btn => {
    btn.addEventListener('click', event => {
      // Not a click on the card: the day's selection stays as it is.
      event.stopPropagation();
      watchExport?.open({ dayIndex: Number(btn.dataset.watchDay), returnFocus: btn });
    });
  });
  container.querySelectorAll('.day-card[data-day-index]').forEach(card => {
    card.addEventListener('click', () => {
      const idx = Number((card as HTMLElement).dataset.dayIndex);
      selectDay(selectedDayIndex === idx ? null : idx);
    });
  });
  bindStopIssueButtons(container);

  renderResupplySection();
  renderWaterCarrySection();
}

/**
 * The plan in one line above its days: how many, how far, the rest days, and
 * where and when it ends — what leave and a ride home are booked against. Ends
 * at the last stop while the trail after it is not planned yet.
 */
function planSummaryHtml(days: readonly ComputedDay[]): string {
  const last = days[days.length - 1];
  if (!last) return '';
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const rest = days.reduce((sum, day) => sum + Number(day.restDays ?? 0), 0);
  const km = days.reduce((sum, day) => sum + day.distanceKm, 0);
  const figures = [count(days.length, 'walking day'), ...(rest > 0 ? [count(rest, 'rest day')] : []), formatKm(km)];
  const reaches = `${unplannedDay ? 'Planned as far as' : 'Reaches'} ${last.endName}`;
  return `<div class="days-summary">
      <strong>${figures.join(' \u00B7 ')}</strong>
      <div>${escapeHtml(last.date ? `${reaches} on ${formatDate(last.date)}` : reaches)}</div>
    </div>`;
}

/**
 * "3.2 km off-track: glacier", for a day whose stretch crosses ground with no
 * formed or marked track. Says what is there; what to make of it is the
 * hiker's call.
 */
function offTrackLine(sections: readonly OffTrackSection[], day: ComputedDay): string {
  const text = offTrackSummaryText(offTrackBetween(sections, day.startKm, day.endKm), km => `${km.toFixed(1)} km`);
  return text ? `<div class="day-card-offtrack">${escapeHtml(text)}</div>` : '';
}

/** "via Mt Bogong", for a day that walks some of an alternate the plan takes. */
function viaLine(day: ComputedDay): string {
  const names = alternatesWalkedBetween(day.startKm, day.endKm);
  return names.length === 0 ? '' : `<div class="day-card-via">via ${names.map(escapeHtml).join(', ')}</div>`;
}

/**
 * The Days-tab summary of the resupply plan.
 *
 * Deliberately only a summary: the legs themselves live in the Resupply tab's
 * datasheet, and both read the same cached legs so the two can never disagree.
 */
function renderResupplySection(): void {
  const section = document.getElementById('resupply-section');
  const body = document.getElementById('resupply-body');
  if (!section || !body) return;

  if (resupplyGroups().length === 0) {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  const summary = summariseResupplyLegs(resupplyLegs());
  // No ticked stop is still a carry — one start-to-end leg — and the summary
  // text says so; only an empty range has nothing to summarise.
  const line = summary.hasData ? resupplySummaryText(summary, formatKm, formatFoodKg) : 'Nothing in this range.';
  // Says what the badge on a day card, a stops row or a map marker means. Only
  // shown once there is a plan, because until then nothing is badged.
  const legend = hasResupplyPlan()
    ? `<div class="planned-legend">${plannedBadge()} marks a stop you ticked, wherever it appears.</div>`
    : '';
  body.innerHTML = `<div class="gap-item">
      <span class="gap-ok">🍎</span>
      <span>${escapeHtml(line)}</span>
    </div>
    ${legend}
    <button type="button" class="resupply-edit" id="resupply-edit-link">Edit in the Resupply tab</button>`;

  document.getElementById('resupply-edit-link')?.addEventListener('click', () => switchTab('resupply'));
}

function renderWaterCarrySection(): void {
  const section = document.getElementById('water-section');
  const body = document.getElementById('water-gaps');
  if (!section || !body) return;

  const waypoints = activeTrail().waypoints ?? [];
  const analysis = analyzeWaterCarry(waypoints, activeTrail().track.totalDistance, threshold('dryStretchKm'));

  if (!analysis.hasWaterData) {
    section.hidden = true;
    return;
  }
  section.hidden = false;

  const headlines = waterHeadlines(analysis, 'km')
    .map(
      h =>
        `<p class="water-headline">${escapeHtml(h.label)}: <strong>${escapeHtml(h.distance)}</strong> (${escapeHtml(h.where)})</p>`
    )
    .join('');
  const gapRows = analysis.gaps
    .map(g => {
      const mark = waterGapMark(g, `${threshold('dryStretchKm')} km`);
      const flagged = mark?.kind === 'recorded';
      const badge = mark
        ? `<strong class="water-mark-${mark.kind}">${flagged ? '🔴' : '🔶'} ${escapeHtml(mark.text)}</strong><br>`
        : '';
      const offRoute = (g.fromOffTrailKm ?? 0) + (g.toOffTrailKm ?? 0);
      const offRouteText = offRoute > 0 ? ` (incl. ${offRoute.toFixed(1)} km off route to water)` : '';
      const note = g.toNote ? `<div class="gap-recorded">${escapeHtml(`${g.toName}: ${g.toNote}`)}</div>` : '';
      return `<div class="gap-item">
      <span class="${flagged ? 'gap-warn' : 'gap-ok'}">${waypointIcon('water')}</span>
      <span>${badge}${escapeHtml(waterSpanText(g, 'km'))}: ${formatKm(g.distanceKm)}${offRouteText}${note}</span>
    </div>`;
    })
    .join('');
  const { doubtful, undrinkable } = analysis;
  const doubtfulList =
    doubtful.length > 0
      ? `<details class="water-doubtful" open><summary>${doubtful.length} ${doubtful.length === 1 ? 'place' : 'places'} recorded as ${DOUBT_LABEL}</summary>
      <ul>${doubtful.map(s => `<li>${escapeHtml(doubtfulSourceText(s, 'km'))}</li>`).join('')}</ul></details>`
      : '';
  const undrinkableList = undrinkable
    .map(point => `<p class="water-caveat">${escapeHtml(undrinkableText(point, 'km'))}</p>`)
    .join('');
  const allDoubtful = allDoubtfulText(analysis);
  const note = allDoubtful ? `<p class="water-caveat">${escapeHtml(allDoubtful)}</p>` : '';
  body.innerHTML = `${headlines}${note}<p class="water-caveat">${WATER_CARRY_CAVEAT}</p>${gapRows}${doubtfulList}${undrinkableList}`;
}

// ---------------------------------------------------------------------------
// Left panel — Stops tab
// ---------------------------------------------------------------------------

/**
 * The places the Stops tab offers.
 *
 * `overnightCandidates` by default — camps, huts, shelters and towns, the
 * places you can actually sleep — because a list of every road crossing and
 * creek on a 3,000 km trail is not a list you pick a night's stop from. The
 * "Show all waypoints" switch restores the old behaviour for the hiker who
 * wants to camp at a river junction.
 */
function stopCandidates(): PlanWaypoint[] {
  const waypoints = activeTrail().waypoints ?? [];
  return uiPrefs.showAllWaypoints ? waypoints.slice() : overnightCandidates(waypoints);
}

/** A waypoint's name in a list that shows its type only as a glyph. */
function placeNameHtml(wp: PlanWaypoint): string {
  const warning = undrinkableNote(wp) === null ? '' : ' <small>(recorded as not drinkable)</small>';
  return escapeHtml(wp.name) + warning;
}

/** What a screen reader calls a stop row, whose own text runs into its glyphs and gaps. */
function stopRowLabel(wp: PlanWaypoint, km: number, planned: boolean): string {
  const parts = [wp.name ?? 'Stop', placeKindLabel(wp), `${km.toFixed(1)} km`];
  if (planned) parts.push('planned resupply');
  return parts.join(', ');
}

/** The nights / note / booked controls that open under a ticked row, each named for its stop. */
function stopEditorHtml(stop: PlanStop, name: string): string {
  const at = escapeHtml(name);
  const note = stop.note ?? '';
  // `nights` is a number in any document that passed `isPlanDocument`, but
  // this is HTML and the document may have come off the wire: coerce rather
  // than trust, so nothing but a number can reach the markup.
  const nights = Number(stop.nights);
  const nightsText = escapeHtml(String(Number.isFinite(nights) ? nights : 1));
  // Read-only: the Stops tab is hidden on a shared plan, but a row that does
  // get rendered shows the stop's nights and note as text, never as fields.
  if (readOnly) {
    return `<div class="stop-editor is-static">
      <span class="stop-editor-label">${nightsText} night${nights === 1 ? '' : 's'}</span>
      ${note ? `<span class="stop-note-text">${escapeHtml(note)}</span>` : ''}
      ${stop.booked ? '<span class="booked-badge">Booked</span>' : ''}
    </div>`;
  }
  return `<div class="stop-editor">
      <div class="stop-editor-line">
        <span class="stop-editor-label">Nights</span>
        <button type="button" class="nights-btn" data-nights-delta="-1"
          aria-label="One night fewer at ${at}"${nights <= 1 ? ' disabled' : ''}>\u2212</button>
        <span class="nights-value">${nightsText}</span>
        <button type="button" class="nights-btn" data-nights-delta="1"
          aria-label="One night more at ${at}"${nights >= PLAN_LIMITS.nightsMax ? ' disabled' : ''}>+</button>
        <span class="nights-hint">2 nights = 1 rest day</span>
      </div>
      <input type="text" class="stop-note" placeholder="Note\u2026" aria-label="Note for ${at}"
        maxlength="${PLAN_LIMITS.noteMax}" value="${escapeHtml(note)}" />
      <label class="stop-booked">
        <input type="checkbox" class="stop-booked-check" aria-label="Booked at ${at}"${stop.booked ? ' checked' : ''} />
        Booked
      </label>
    </div>`;
}

function renderStopList(): void {
  const container = document.getElementById('stops-list');
  if (!container) return;

  renderStopsFooter();

  const candidates = stopCandidates();
  const waypoints = filterByName(candidates, stopsFilter, wp => wp.name);

  if (waypoints.length === 0) {
    container.innerHTML =
      stopIssuesHtml() +
      (candidates.length === 0
        ? '<p class="days-empty">This trail names nowhere to spend a night. Tick \u201CShow all waypoints\u201D to pick from every point on the route.</p>'
        : '<p class="days-empty">No waypoints match.</p>');
    bindStopIssueButtons(container);
    return;
  }

  // "You are here", once the Next days section has located the hiker: before
  // the first row at or past them, or after the last.
  // Off the trail, the divider marks the km the hiker is level with and says
  // so, rather than "You are here" between two places they are nowhere near.
  const here = nextDays?.here() ?? null;
  const hereIndex =
    here === null
      ? -1
      : (() => {
          const idx = waypoints.findIndex(wp => (wp.totalDistance ?? 0) >= here.km);
          return idx === -1 ? waypoints.length : idx;
        })();
  const hereDivider =
    here === null ? '' : `<div class="stops-here" id="stops-here">${escapeHtml(hereLabel(here))}</div>`;

  // Where an alternate branches off and rejoins, between the places either
  // side of it: a branch after the places at its km, a rejoin before them.
  const cards = new Map<number, string[]>();
  for (const marker of currentAlternateMarkers()) {
    const index =
      marker.kind === 'branch'
        ? waypoints.findIndex(wp => (wp.totalDistance ?? 0) > marker.activeKm + KM_EPSILON / 2)
        : waypoints.findIndex(wp => (wp.totalDistance ?? 0) >= marker.activeKm - KM_EPSILON / 2);
    const at = index === -1 ? waypoints.length : index;
    cards.set(at, [...(cards.get(at) ?? []), alternateCardHtml(marker)]);
  }
  const cardsAt = (i: number) => (cards.get(i) ?? []).join('');

  container.innerHTML =
    waypoints
      .map((wp, i) => {
        const km = wp.totalDistance ?? 0;
        const stop = findStop(plan, stopKeyFor({ id: wp.id, km }));
        const selected = stop !== undefined;
        const checkmark = selected ? '\u2713' : '\u00A0';
        const icon = waypointIcon(wp.type ?? 'waypoint');
        // Gap from the previous row on screen, so a filtered or candidates-only
        // list reads as the distances you would actually walk between them.
        const prevKm = i > 0 ? (waypoints[i - 1].totalDistance ?? 0) : 0;
        const gap = i > 0 ? `+${(km - prevKm).toFixed(1)}` : '';
        const planned = isPlannedResupply(wp);
        const idAttr = wp.id ? ` data-id="${escapeHtml(wp.id)}"` : '';
        const rowClass = `stop-row${selected ? ' is-stop' : ''}${planned ? ' planned-resupply' : ''}`;
        return `${cardsAt(i)}${i === hereIndex ? hereDivider : ''}<div class="stop-item${selected ? ' is-stop' : ''}" data-km="${km}"${idAttr}>
      <div class="${rowClass}" data-km="${km}"${idAttr} role="checkbox" tabindex="0" aria-checked="${selected}"
        aria-label="${escapeHtml(stopRowLabel(wp, km, planned))}">
        <div class="stop-line">
          <span class="stop-check">${checkmark}</span>
          <span class="stop-type-icon" title="${escapeHtml(placeKindLabel(wp))}">${icon}</span>
          <span class="stop-name">${placeNameHtml(wp)}</span>
          ${planned ? plannedBadge() : ''}
          <span class="stop-km">${km.toFixed(1)} km</span>
          ${gap ? `<span class="stop-gap">(${gap})</span>` : ''}
        </div>
        ${servicesStripHtml(servicesAt(km))}
      </div>
      ${stop ? stopEditorHtml(stop, wp.name ?? stop.name) : ''}
    </div>`;
      })
      .join('') +
    cardsAt(waypoints.length) +
    (hereIndex === waypoints.length ? hereDivider : '');
  container.insertAdjacentHTML('afterbegin', stopIssuesHtml());
  bindStopIssueButtons(container);

  if (scrollStopsToHere) {
    const divider = document.getElementById('stops-here');
    if (divider) {
      scrollStopsToHere = false;
      divider.scrollIntoView?.({ block: 'center' });
    }
  }
}

let markerCache: { route: PlannedRoute; direction: string; markers: AlternateMarker[] } | null = null;

/**
 * The branch and rejoin cards of the planned route, in active km. Cached per
 * route and direction: every day card asks, and neither changes between them.
 */
function currentAlternateMarkers(): AlternateMarker[] {
  const dir = direction();
  if (markerCache?.route !== plannedRoute || markerCache.direction !== dir) {
    markerCache = { route: plannedRoute, direction: dir, markers: alternateMarkers(trail, plannedRoute, dir) };
  }
  return markerCache.markers;
}

/**
 * A card in the Stops list where an alternate leaves the line walked, or
 * comes back to it.
 *
 * The branch card says what the alternate is against the main route it
 * replaces, and carries the one control: take it, or go back to the main route.
 * Taking it lists the alternate's own places after the card, with the
 * distances along it, and adds the rejoin card where it comes back.
 */
function alternateCardHtml(marker: AlternateMarker): string {
  const { alternate, taken, kind } = marker;
  const name = escapeHtml(alternate.name);
  const data = `data-alternate="${name}"`;
  if (kind === 'rejoin') {
    return `<div class="alt-card is-rejoin" ${data}>
      <div class="alt-card-title"><span class="alt-card-glyph" aria-hidden="true">↩</span>${name} rejoins the main route</div>
    </div>`;
  }
  const stats = alternateStatsText(alternate);
  const button = readOnly
    ? ''
    : `<button type="button" class="alt-card-btn${taken ? ' is-taken' : ''}" data-alt-take="${taken ? '0' : '1'}">
        ${taken ? 'Stay on the main route' : 'Take this alternate'}
      </button>`;
  return `<div class="alt-card is-branch${taken ? ' is-taken' : ''}" ${data}>
    <div class="alt-card-title"><span class="alt-card-glyph" aria-hidden="true">⑂</span>${taken ? `Taking ${name}` : `${name} branches off here`}</div>
    <div class="alt-card-stats">${escapeHtml(stats)}</div>
    ${button}
  </div>`;
}

/** "30.0 km · +300 m / −300 m · 10.0 km longer than the main route" */
function alternateStatsText(alternate: PlanAlternate): string {
  const delta = alternate.distanceKm - alternate.mainDistanceKm;
  const deltaText =
    Math.abs(delta) < 0.05
      ? 'the same distance as the main route'
      : `${Math.abs(delta).toFixed(1)} km ${delta > 0 ? 'longer' : 'shorter'} than the main route`;
  return `${alternate.distanceKm.toFixed(1)} km · +${alternate.ascentM} m / −${alternate.descentM} m · ${deltaText}`;
}

/** Names of the alternates a day walks some of, for its card. */
function alternatesWalkedBetween(startKm: number, endKm: number): string[] {
  const markers = currentAlternateMarkers().filter(m => m.taken);
  const rejoins = new Map(markers.filter(m => m.kind === 'rejoin').map(m => [m.alternate.name, m]));
  const names: string[] = [];
  for (const branch of markers) {
    if (branch.kind !== 'branch') continue;
    const rejoin = rejoins.get(branch.alternate.name);
    if (!rejoin) continue;
    if (startKm < rejoin.activeKm - KM_EPSILON && endKm > branch.activeKm + KM_EPSILON) {
      names.push(branch.alternate.name);
    }
  }
  return names;
}

/**
 * The one line under the stop list: where the service glyphs come from, or
 * that this trail has no OSM data at all. Never "no services" — see
 * `servicesStripHtml`.
 */
function renderStopsFooter(): void {
  const footer = document.getElementById('stops-footer');
  if (!footer) return;
  const hasPois = activeTrail().pois !== undefined;
  footer.className = `stops-footer${hasPois ? '' : ' is-missing'}`;
  // textContent: both strings are ours, and this keeps the attribution
  // literally what `@lib/poi-display` says it is.
  footer.textContent = hasPois ? OSM_ATTRIBUTION : 'No OpenStreetMap data for this trail yet';
}

/**
 * The stop a row (or a control inside its editor) is about.
 *
 * Read off the `.stop-item` wrapper rather than passed in a closure: every
 * render replaces the rows, and the handlers are delegated from `#stops-list`,
 * which does not.
 */
function stopKeyFromRow(el: HTMLElement): { key: StopKey; km: number; name: string } | null {
  const item = el.closest<HTMLElement>('.stop-item');
  if (!item) return null;
  const km = parseFloat(item.dataset.km ?? '');
  if (!Number.isFinite(km)) return null;
  const id = item.dataset.id;
  const waypoint = (activeTrail().waypoints ?? []).find(wp =>
    id !== undefined ? wp.id === id : Math.abs((wp.totalDistance ?? 0) - km) < KM_EPSILON
  );
  return {
    key: stopKeyFor({ id, km }),
    km,
    name: waypoint?.name ?? 'Stop',
  };
}

// ---------------------------------------------------------------------------
// Left panel — Resupply tab
// ---------------------------------------------------------------------------

/**
 * The groups the filter box leaves on screen (`@lib/name-filter`: case- and
 * accent-insensitive; a matching turn-off keeps everything reachable from it).
 * Filtering never changes a tick.
 */
function filteredResupplyGroups(): ResupplyOptionGroup[] {
  return filterGroupsByName(resupplyGroups(), resupplyFilter);
}

function renderResupplyList(): void {
  const container = document.getElementById('resupply-list');
  const count = document.getElementById('resupply-count');
  if (!container) return;

  const groups = resupplyGroups();
  const picked = selectedResupplyIds();
  const total = groups.reduce((n, group) => n + group.options.length, 0);
  // Counted over the options the trail actually has, so ids left over from an
  // older build of it are never reported as ticked.
  const tickedCount = groups.reduce((n, group) => n + group.options.filter(option => picked.has(option.id)).length, 0);
  if (count) count.textContent = `${tickedCount} of ${total} selected`;
  // While the filter narrows the list, All and None act on the rows it shows.
  const filtering = nameQuery(resupplyFilter) !== '';
  const allBtn = document.getElementById('resupply-all');
  const noneBtn = document.getElementById('resupply-none');
  if (allBtn) allBtn.textContent = filtering ? 'All shown' : 'All';
  if (noneBtn) noneBtn.textContent = filtering ? 'None shown' : 'None';

  if (total === 0) {
    container.innerHTML = '<p class="days-empty">This trail has no resupply points.</p>';
    return;
  }

  const visible = filteredResupplyGroups();
  if (visible.length === 0) {
    container.innerHTML = '<p class="days-empty">No resupply points match.</p>';
    return;
  }

  container.innerHTML = visible
    .map(group => {
      const header = group.label
        ? `<div class="resupply-group-header">⤴ ${escapeHtml(group.label)} · km ${group.km.toFixed(1)}</div>`
        : '';
      const rows = group.options.map(option => renderResupplyRow(option, picked)).join('');
      return `<div class="resupply-group">${header}${rows}</div>`;
    })
    .join('');
}

/**
 * A leg's distance: the trail km, the off-trail walk beside it, and any ride the
 * days and food leave out on a line of its own — trail and off-trail kept apart.
 */
function resupplyDistanceCell(leg: ResupplyLeg): string {
  const rides = legRidesText(leg, formatKm);
  return escapeHtml(legDistanceText(leg, formatKm)) + (rides ? `<div class="rs-rides">${escapeHtml(rides)}</div>` : '');
}

function renderResupplyRow(option: ResupplyOption, picked: ReadonlySet<string>): string {
  const checked = picked.has(option.id);
  const inputId = `resupply-opt-${option.id}`;
  const parts = [accessSummary(option, formatKm)];
  if (option.description) parts.push(firstSentence(option.description));
  if (option.acceptsBoxes) parts.push('accepts boxes');
  const sub = parts.filter(part => part !== '').join(' · ');

  return `<div class="resupply-row${checked ? ' is-picked' : ''}" data-id="${escapeHtml(option.id)}">
    <div class="resupply-line">
      <input type="checkbox" class="resupply-check" id="${escapeHtml(inputId)}"
        data-option-id="${escapeHtml(option.id)}"${checked ? ' checked' : ''}${readOnly ? ' disabled' : ''} />
      <label class="resupply-label" for="${escapeHtml(inputId)}">
        <span class="resupply-icon" title="${escapeHtml(waypointTypeLabel(option.type))}">${waypointIcon(baseWaypointType(option.type))}</span>
        <span class="resupply-name">${escapeHtml(option.name)}</span>
        <span class="resupply-km">${option.km.toFixed(1)} km</span>
      </label>
    </div>
    ${sub ? `<div class="resupply-sub">${escapeHtml(sub)}</div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------------------
// Right panel — Datasheet
// ---------------------------------------------------------------------------

function renderDayDatasheet(day: ComputedDay | null): void {
  const title = document.getElementById('datasheet-title');
  const subtitle = document.getElementById('datasheet-subtitle');
  const body = document.getElementById('datasheet-body');
  if (!title || !subtitle || !body) return;

  const waypoints = activeTrail().waypoints ?? [];

  if (!day) {
    title.textContent = 'All waypoints';
    subtitle.textContent = '';
    body.innerHTML = waypoints
      .map((wp, i) => {
        const km = wp.totalDistance ?? 0;
        const prevKm = i > 0 ? (waypoints[i - 1].totalDistance ?? 0) : null;
        const deltaStr = prevKm !== null ? `+${(km - prevKm).toFixed(1)} km` : 'start';
        const planned = isPlannedResupply(wp);
        return `<div class="ds-row${planned ? ' planned-resupply' : ''}">
        <span class="ds-type-icon" title="${escapeHtml(placeKindLabel(wp))}">${waypointIcon(wp.type)}</span>
        <span class="ds-name" title="${escapeHtml(wp.name)}">${placeNameHtml(wp)}${planned ? plannedBadge() : ''}</span>
        <span class="ds-km">${km.toFixed(1)}<br><small style="color:var(--text-secondary)">${deltaStr}</small></span>
      </div>`;
      })
      .join('');
    return;
  }

  title.textContent = `Day ${day.dayNumber}`;
  const dayLight = dayDaylight(day);
  subtitle.textContent =
    `${day.distanceKm.toFixed(1)} km · +${day.ascentM} m · ~${day.estimatedHours}h` +
    (dayLight ? ` · ${dayLight.daylightHours.toFixed(1)}h daylight` : '');

  const inDay = waypoints.filter(wp => {
    const km = wp.totalDistance ?? 0;
    return km >= day.startKm && km <= day.endKm;
  });

  const rows: string[] = [];

  // Start and end rows are named by the day plan, not by a waypoint record, so
  // they are matched on km — a day that begins or ends in a planned town is
  // badged like any other row.
  const startPlanned = isPlannedResupplyKm(day.startKm);
  rows.push(`<div class="ds-row ds-start${startPlanned ? ' planned-resupply' : ''}">
    <span class="ds-type-icon">${waypointIcon('endpoint')}</span>
    <span class="ds-name">${escapeHtml(day.startName)}${startPlanned ? plannedBadge() : ''}</span>
    <span class="ds-km">${day.startKm.toFixed(1)} km</span>
  </div>`);

  // Intermediate waypoints
  let prevKm = day.startKm;
  inDay.forEach(wp => {
    const km = wp.totalDistance ?? 0;
    if (Math.abs(km - day.startKm) < 0.01 || Math.abs(km - day.endKm) < 0.01) return;
    const delta = (km - prevKm).toFixed(1);
    const planned = isPlannedResupply(wp);
    rows.push(`<div class="ds-row${planned ? ' planned-resupply' : ''}">
      <span class="ds-type-icon" title="${escapeHtml(placeKindLabel(wp))}">${waypointIcon(wp.type)}</span>
      <span class="ds-name" title="${escapeHtml(wp.name)}">${placeNameHtml(wp)}${planned ? plannedBadge() : ''}</span>
      <span class="ds-km">${km.toFixed(1)}<br><small style="color:var(--text-secondary)">+${delta}</small></span>
    </div>`);
    prevKm = km;
  });

  // End row — the day's stop, so it carries that stop's note and booked tick.
  const endStop = stopAtActiveKm(day.endKm);
  const endPlanned = isPlannedResupplyKm(day.endKm);
  rows.push(`<div class="ds-row ds-end${endPlanned ? ' planned-resupply' : ''}">
    <span class="ds-type-icon">${waypointIcon('campsite')}</span>
    <span class="ds-name">${escapeHtml(day.endName)}${endPlanned ? plannedBadge() : ''}</span>
    <span class="ds-km">${day.endKm.toFixed(1)} km</span>
  </div>`);
  const endFooter = stopFooterHtml(endStop);
  if (endFooter) rows.push(`<div class="ds-stop-meta">${endFooter}</div>`);
  const endRest = day.restDays ?? 0;
  if (endRest > 0) {
    rows.push(
      `<div class="ds-stop-meta"><span class="ds-rest">+${endRest} rest day${endRest === 1 ? '' : 's'} here</span></div>`
    );
  }

  body.innerHTML = rows.join('');
}

/**
 * The resupply plan as a table of carries: one row per leg, trail start to first
 * stop, stop to stop, last stop to trail end.
 */
function renderResupplyDatasheet(): void {
  const title = document.getElementById('datasheet-title');
  const subtitle = document.getElementById('datasheet-subtitle');
  const body = document.getElementById('datasheet-body');
  if (!title || !subtitle || !body) return;

  title.textContent = 'Resupply plan';

  const legs = resupplyLegs();
  const summary = summariseResupplyLegs(legs);

  if (!summary.hasData) {
    subtitle.textContent = '';
    body.innerHTML = '<p class="days-empty">Nothing in this range.</p>';
    return;
  }

  subtitle.textContent = resupplySummaryText(summary, formatKm, formatFoodKg);

  // No ticked stop in range is still a carry: the calculator reports the whole
  // range as one leg, so the hiker who carries everything gets a food figure.
  // The note says which of the three reasons put them there.
  const fullCarryNote =
    summary.stops === 0
      ? resupplyGroups().length === 0
        ? '<p class="days-empty">This trail has no resupply points — this is the full carry.</p>'
        : '<p class="days-empty">No resupply stops ticked — this is the full carry. Tick the ones you plan to use.</p>'
      : '';

  // The arrival day only means anything once the camp plan has stops and a date
  // to count them from; without both the column would be a row of dashes.
  const showArrive = activeStops().length > 0 && plan.startDate !== null;

  const header = ['#', 'From → To', 'Distance', 'Ascent', 'Descent', 'Est. days', 'Food']
    .concat(showArrive ? ['Arrive'] : [])
    .map(label => `<th>${escapeHtml(label)}</th>`)
    .join('');

  const legColors = getDayColors(legs.length);
  const rows = legs
    .map((leg, i) => {
      const arrive = leg.arrival
        ? `Day ${leg.arrival.day}${leg.arrival.date ? ` (${formatShortDate(leg.arrival.date)})` : ''}`
        : '—';
      // The swatch is the colour of the leg's line on the map.
      return `<tr class="resupply-leg${leg.isLong ? ' is-long' : ''}${highlightedLeg === i ? ' is-highlighted' : ''}" data-leg="${i}">
      <td><span class="leg-swatch" style="background:${legColors[i]}" aria-hidden="true"></span>${i + 1}</td>
      <td class="rs-route">${escapeHtml(leg.fromName)} → ${escapeHtml(leg.toName)}</td>
      <td class="rs-distance">${resupplyDistanceCell(leg)}</td>
      <td>+${leg.ascentM} m</td>
      <td>-${leg.descentM} m</td>
      <td class="${leg.isLong ? 'gap-warn' : ''}">${leg.estimatedDays}${leg.isLong ? ' ⚠️' : ''}</td>
      <td>${leg.food.weightKg.toFixed(1)} kg</td>
      ${showArrive ? `<td>${escapeHtml(arrive)}</td>` : ''}
    </tr>`;
    })
    .join('');

  body.innerHTML = `${fullCarryNote}<div class="ds-table-wrap">
    <table class="resupply-table">
      <thead><tr>${header}</tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------

function selectDay(index: number | null): void {
  selectedDayIndex = index;
  renderAll();

  if (index !== null && map) {
    const day = currentDays[index];
    if (day) {
      const points = activeTrail().track.points;
      const startIdx = findNearestByDistance(points, day.startKm);
      const endIdx = findNearestByDistance(points, day.endKm);
      const lo = Math.min(startIdx, endIdx);
      const hi = Math.max(startIdx, endIdx);
      const slice = points.slice(lo, hi + 1);
      if (slice.length > 0) {
        const latLngs = slice.map(p => [p.lat, p.lon] as [number, number]);
        map.fitBounds(L.polyline(latLngs).getBounds(), { padding: [30, 30] });
      }
    }
  }
}

/**
 * Add or remove a stop.
 *
 * @param km active-direction km (as shown in the UI); stored NOBO-absolute
 * @param id the waypoint's registry id, when it has one — the editor keys a
 *   stop by it, so a stop survives a rebuild that nudges the waypoint's km.
 *
 * The edit records whether the click added or removed the stop, not "toggle
 * it": it may be replayed on a copy another tab saved (`plan-edit-queue.ts`),
 * and a toggle replayed on a copy that already holds the same stop would take
 * it out again.
 */
function toggleStop(km: number, name: string, id?: string): void {
  if (readOnly) return;
  const noboKm = toNoboKm(km, direction(), routeTrail.track.totalDistance);
  const totalKm = routeTrail.track.totalDistance;
  const key: StopKey = { waypointId: id, km: noboKm };
  const add = !isStopSelected(plan, key);
  tryEdit(
    doc => {
      if (isStopSelected(doc, key) === add) return doc;
      return editToggleStop(doc, { ...(id ? { id } : {}), km: noboKm, name }, { totalKm });
    },
    // Adding one is undone by the same click; removing one loses its note, nights and tick.
    { offerUndo: !add }
  );
}

interface EditOptions {
  /** False when the caller redraws, or nothing on the page shows the change. */
  render?: boolean;
  /** Offer to put back the stops this edit takes out (`plan-undo.ts`). */
  offerUndo?: boolean;
}

/**
 * Run an editor that is allowed to refuse, and say so where the save status
 * goes.
 *
 * `@lib/plan-editor` throws for the few edits that would build a document the
 * limits — and the server — would reject: the 500-stop ceiling, a km that is
 * not a number, a start date that is not a date. Every message it throws
 * starts with `plan-editor:` and is written to be shown as it stands, so the
 * prefix comes off and the rest goes on screen. The document is left exactly
 * as it was, which is the point: the refusal is not a half-applied edit.
 */
function tryEdit(edit: (plan: PlanDocument) => PlanDocument, options: EditOptions = {}): void {
  try {
    commitEdit(routeEdit(edit), options);
  } catch (err) {
    setEditError(err);
  }
}

/**
 * Take an edit, unless the editor returned the same document.
 *
 * `@lib/plan-editor` returns the input document unchanged for a no-op — a
 * second waypoint at an occupied km, a note that did not change — and that is
 * exactly the signal not to mark the plan unsaved or repaint the page.
 *
 * `edit` runs on the route view (`plan`); it is kept as a function rather than
 * its result so it can be replayed on a newer copy another tab saved
 * (`plan-edit-queue.ts`).
 */
function applyEdit(edit: (plan: PlanDocument) => PlanDocument, options: EditOptions = {}): void {
  commitEdit(routeEdit(edit), options);
}

/** A route-view edit as an edit of the stored document, for whichever stored copy it meets. */
function routeEdit(edit: (plan: PlanDocument) => PlanDocument): PlanEdit {
  return doc => {
    const route = plannedRouteFor(trail, doc);
    const view = planToRoute(doc, route);
    const next = edit(view);
    return next === view ? doc : planFromRoute(next, route, doc);
  };
}

/**
 * Apply an edit of the stored document: show it, remember it for the save,
 * and schedule that. Returns false for a no-op; throws what the editor throws.
 */
function commitEdit(edit: PlanEdit, options: EditOptions = {}): boolean {
  const next = edit(storedPlan);
  if (next === storedPlan) return false;
  setUndo(options.offerUndo ? undoStopEdit(storedPlan, next) : null);
  editQueue.record(edit);
  adoptStoredPlan(next);
  scheduleSave();
  if (options.render !== false) renderAll();
  return true;
}

/**
 * The line at the foot of the left panel that offers to undo the last edit, when it
 * took stops out (null clears it). It stays until the next edit rather than on
 * a timer: noticing that a booking reference has gone can take a while.
 */
function setUndo(offer: StopUndo | null): void {
  const bar = document.getElementById('undo-bar');
  if (!bar) return;
  if (!offer) {
    bar.replaceChildren();
    return;
  }
  const text = document.createElement('span');
  text.textContent = offer.text;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Undo';
  button.addEventListener('click', () => {
    // Clears the bar, this button with it.
    if (!commitEdit(offer.undo)) setUndo(null);
    document.querySelector<HTMLElement>('.tab-btn.active')?.focus();
  });
  bar.replaceChildren(text, button);
}

/**
 * Take an alternate, or go back to the main route. An edit to the stored
 * document (the route itself changes), so it does not go through `applyEdit`.
 */
function setAlternate(name: string, take: boolean): void {
  if (readOnly) return;
  let changed: boolean;
  try {
    changed = commitEdit(doc => setPlanAlternate(doc, trail, name, take), { render: false, offerUndo: true });
  } catch (err) {
    setEditError(err);
    return;
  }
  if (!changed) return;
  selectedDayIndex = null;
  renderAll();
}

/**
 * Nights at a stop, by the row's − / + buttons. Clamped by the editor.
 *
 * The edit records the number the click asked for, not "one more": it may be
 * replayed on a copy another tab saved (`plan-edit-queue.ts`), and a step
 * replayed on a copy that already took the same step would take it twice.
 */
function changeNights(key: StopKey, delta: number): void {
  const stop = findStop(plan, key);
  if (!stop) return;
  const nights = stop.nights + delta;
  applyEdit(doc => editNights(doc, key, nights));
}

/**
 * Tick or untick one resupply option.
 *
 * The stored value is always an explicit list, so the first tick of a fresh
 * plan starts from "everything", on every route, rather than from nothing. Ids
 * this route does not offer are kept, as `chooseResupplyOption` keeps them:
 * they may be towns on an alternate, with zero days of their own, and a tick
 * here says nothing about those.
 *
 * The edit records which way the box went, not "flip it": it may be replayed
 * on a copy another tab saved (`plan-edit-queue.ts`), and a flip replayed on a
 * copy where the resupply page already said No to the same town would tick it
 * again.
 */
function toggleResupply(id: string): void {
  if (readOnly) return;
  const every = everyRouteResupplyOptionIds(trail);
  const tick = !(storedPlan.resupplyStops ?? every).includes(id);
  applyEdit(doc => {
    const current = doc.resupplyStops ?? every;
    if (current.includes(id) === tick) return doc;
    return editResupplyStops(doc, tick ? [...current, id] : current.filter(other => other !== id));
  });
}

/**
 * All or None, for the options on the route as shown — and, while the filter
 * box narrows the list, only for the rows it leaves (the buttons then read
 * "All shown" / "None shown"); every other tick stays as it is.
 *
 * Through the shared editor, like every other edit: a selection that did not
 * change comes back as the same document and `applyEdit` drops it, so pressing
 * All on an already-full list is not a save — and not a `PUT`.
 */
function setAllResupply(all: boolean): void {
  if (readOnly) return;
  const shown = allResupplyOptionIds(filteredResupplyGroups());
  const every = everyRouteResupplyOptionIds(trail);
  applyEdit(doc => {
    const others = (doc.resupplyStops ?? every).filter(id => !shown.includes(id));
    return editResupplyStops(doc, all ? [...shown, ...others] : others);
  });
}

/**
 * Open the planner on one resupply option — the resupply page's "show on map"
 * link (`plan.html?focus=<optionId>`): the Resupply tab, the map centred on the
 * place with a popup naming it, and its row scrolled into view. A side-trip town
 * the map has no marker for is shown at its turn-off on the route.
 */
function focusResupplyOption(id: string): void {
  const option = resupplyGroups()
    .flatMap(group => group.options)
    .find(candidate => candidate.id === id);
  if (!option) return;
  switchTab('resupply');

  const wp = (activeTrail().waypoints ?? []).find(w => w.id === id);
  let latLng: [number, number] | null = null;
  if (wp && wp.lat !== undefined && wp.lon !== undefined) {
    latLng = [wp.lat, wp.lon];
  } else {
    const points = activeTrail().track.points;
    if (points.length > 0) {
      const point = points[findNearestByDistance(points, option.km)];
      latLng = [point.lat, point.lon];
    }
  }
  if (map && latLng) {
    map.setView(latLng, 13);
    const content = document.createElement('div');
    content.className = 'wp-popup';
    const access = accessSummary(option, formatKm);
    content.innerHTML = `<div class="wp-popup-name">${escapeHtml(option.name)}</div>
      <div class="wp-popup-sub">${escapeHtml(waypointTypeLabel(option.type))} · ${option.km.toFixed(1)} km${
        access ? ` · ${escapeHtml(access)}` : ''
      }</div>`;
    L.popup({ className: 'plan-wp-popup' }).setLatLng(latLng).setContent(content).openOn(map);
  }

  const row = [...document.querySelectorAll<HTMLElement>('#resupply-list .resupply-row')].find(
    el => el.dataset.id === id
  );
  if (row) {
    row.classList.add('is-focused');
    row.scrollIntoView?.({ block: 'center' });
  }
}

/** Centre the map on a resupply option, so the list and the map stay in step. */
function panToResupply(id: string): void {
  if (!map) return;
  const wp = (activeTrail().waypoints ?? []).find(w => w.id === id);
  if (!wp) return;
  map.panTo([wp.lat ?? 0, wp.lon ?? 0]);
}

function setDirection(dir: PlanDirection): void {
  if (direction() === dir) return;
  selectedDayIndex = null;
  // renderAll() recomputes days from the reoriented trail and rebuilds day
  // polylines, stop markers, waypoint markers, and the elevation profile.
  applyEdit(doc => editDirection(doc, dir));
  // After the edit: the button's label is read back out of the document.
  updateDirectionButton();
}

function setStartDate(date: string): void {
  // The editor throws on anything that is not a real calendar day; an empty
  // input (the date field cleared) is a null start date, not a bad one.
  tryEdit(doc => editStartDate(doc, date || null));
}

/**
 * The zero-days-before-day-1 box's change: whole or half days, blank is none.
 * An entry the box cannot read keeps the stored figure; the rest is rounded to
 * the half day and held inside the document's range, and the box then shows
 * what is in force.
 */
function setStartZeroDays(input: HTMLInputElement): void {
  const raw = input.value.trim();
  const parsed = raw === '' ? 0 : Number(raw);
  if (!input.validity?.badInput && Number.isFinite(parsed)) {
    const days = Math.min(PLAN_LIMITS.zeroDaysMax, Math.max(0, Math.round(parsed * 2) / 2));
    tryEdit(doc => editStartZeroDays(doc, days));
  }
  input.value = startZeroDaysInputValue();
}

/** The zero days before day 1 as the header box shows them: blank for none. */
function startZeroDaysInputValue(): string {
  const days = startZeroDaysOf(plan);
  return days > 0 ? String(days) : '';
}

/** "1.5 zero days before day 1", or '' when the plan has none. */
function startZeroDaysText(): string {
  const days = startZeroDaysOf(plan);
  return days > 0 ? `${days} zero day${days === 1 ? '' : 's'} before day 1` : '';
}

function setPlanName(name: string): void {
  // No re-render: the name appears nowhere but the input the user is typing in.
  applyEdit(doc => editPlanName(doc, name), { render: false });
}

/** Pace feeds both the day plan's hours and every resupply leg's days. */
function setPace(value: Pace): void {
  if (pace() === value) return;
  setUiPrefs({ pace: value });
  renderAll();
}

/** Ignores a blank or non-numeric entry and clamps the rest to the input's range. */
function setDailyHours(raw: string): void {
  const clamped = parseDailyHours(raw);
  if (clamped === null || dailyHours() === clamped) return;
  setUiPrefs({ dailyHours: clamped });
  renderAll();
}

/**
 * A threshold input's change. Ignores a blank or non-numeric entry, clamps the
 * rest into the shared range; rounding is to the input's own step.
 */
function setThreshold(key: keyof PlanThresholds, raw: string): void {
  const value = parseThreshold(key, raw);
  if (value === null || threshold(key) === value) return;
  setUiPrefs({ [key]: value });
  renderAll();
}

/** Wire one threshold input to its pref; a rejected entry shows what is in force. */
function initThresholdInput(id: string, key: keyof PlanThresholds): void {
  const input = document.getElementById(id) as HTMLInputElement | null;
  if (!input) return;
  input.min = String(PLAN_THRESHOLD_BOUNDS[key].min);
  input.max = String(PLAN_THRESHOLD_BOUNDS[key].max);
  input.step = String(PLAN_THRESHOLD_STEPS[key]);
  input.value = String(threshold(key));
  input.addEventListener('change', () => {
    setThreshold(key, input.value);
    input.value = String(threshold(key));
  });
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

/**
 * Mark the plan dirty and write it 800 ms after the last edit.
 *
 * Every edit funnels through here, so this is the one place a later sync arm
 * has to reach: `commitSave` is where the document is known-good and settled.
 */
function scheduleSave(): void {
  // A shared plan is someone else's: a direction flip or a resupply tick is a
  // way of reading it, and neither is written anywhere.
  if (readOnly) return;
  setSaveStatus('unsaved');
  cancelPendingSave();
  saveDebounceTimer = setTimeout(commitSave, 800);
}

function cancelPendingSave(): void {
  if (saveDebounceTimer === null) return;
  clearTimeout(saveDebounceTimer);
  saveDebounceTimer = null;
}

/**
 * Write the document to `localStorage`, then hand it to the sync arm.
 *
 * Local first, always: a linked browser PUTs the document from here, after the
 * local write has succeeded, so a plan is never lost to a flaky network. The
 * sync arm decides for itself whether there is anything to send.
 */
function commitSave(): void {
  if (!pageIsLive()) return;
  // The timer has fired (or been flushed): nothing is pending any more, which
  // is what `flushPendingSave` reads.
  saveDebounceTimer = null;
  if (readOnly) return;
  const ok = writeLocal();
  // The active plan changed under the page before the save could land: the
  // page is leaving, and nothing goes to the server from it.
  if (!pageIsLive()) return;
  setSaveStatus(ok ? 'saved' : 'error');
  syncController?.onLocalSave();
}

/**
 * The page is going (a link, Back, the tab closing): an edit still inside the
 * debounce is saved now, or it is lost with the timer. The write is synchronous
 * and `commitSave`'s own, so the edit queue sees one ordinary save and the
 * timer cannot save it again. The sync arm is told too: its request may not
 * outlive the page, but the next boot read pushes this copy, which is newer,
 * and a page restored from the back/forward cache still knows it is unsynced.
 */
function onPageHide(): void {
  if (saveDebounceTimer === null) return;
  cancelPendingSave();
  commitSave();
}

/**
 * Write this page's edits to `localStorage` — on top of the stored copy, when
 * another tab (the resupply page) saved since they were made, so its changes
 * are kept (`plan-edit-queue.ts`).
 */
function writeLocal({ stamp = true }: { stamp?: boolean } = {}): boolean {
  const id = trail.config.id;
  const stored = loadPlanDocument(id);
  if (!isOwnStoredPlan(stored)) {
    // Another tab switched plans or deleted this one, and its `storage` event
    // has not reached the page yet (a save from the debounce or `pagehide`,
    // or a page restored from the back/forward cache). The edits are never
    // replayed onto the plan now active, nor write back a deleted one.
    keepEditsWithOwnPlan();
    leavePage();
    return false;
  }
  const next = editQueue.resolveForSave(storedPlan, stored);
  const moved = next !== storedPlan;
  // Saved against this page's data: a device on older data then leaves the
  // stops where this data has the places (`refreshStopKms`). Not on the sync
  // arm's flush, which has always written the document exactly as edited.
  const stamped = stamp ? stampPlanData(next, trail.dataUpdatedAt) : next;
  if (stamped !== storedPlan) adoptStoredPlan(stamped);
  // Another tab's changes came in with the replay: draw them.
  if (moved) refreshAfterOutsideChange();
  const ok = savePlanDocument(id, storedPlan);
  if (ok) editQueue.saved(storedPlan);
  return ok;
}

/**
 * Follow a save another tab made (the resupply page, or this planner in a
 * second tab): take the stored document with this page's unsaved edits
 * replayed on it, and the preferences as stored.
 */
function onStorage(event: StorageEvent): void {
  if (readOnly || !pageIsLive()) return;
  const kind = planStorageKind(event.key, trail.config.id);
  if (kind === 'document') {
    const doc = loadPlanDocument(trail.config.id);
    if (doc === null || doc.id !== storedPlan.id) {
      // Another tab switched to another of the trail's plans, or deleted this
      // one (the trail's last plan leaves no document at all): this page's
      // unsaved edits belong to the plan it was on, so they are saved where
      // they belong, never written back as the active plan, and the page
      // starts again on whatever is active now.
      onActivePlanChangedElsewhere();
      return;
    }
    if (editQueue.isBase(doc)) return;
    adoptStoredPlan(editQueue.rebase(doc));
    refreshAfterOutsideChange();
  } else if (kind === 'others') {
    planSwitcher?.refresh();
  } else if (kind === 'prefs') {
    uiPrefs = loadPlanUiPrefs(trail.config.id);
    refreshHeaderInputs();
    refreshPrefInputs();
    renderAll();
  }
}

/**
 * The active plan in storage is no longer this page's: another tab switched
 * plans or deleted this one. An edit still in the debounce is written into the
 * plan it was made on (among the others now, unless it was deleted), and the
 * page starts again on the active plan.
 */
function onActivePlanChangedElsewhere(): void {
  if (saveDebounceTimer !== null) keepEditsWithOwnPlan();
  leavePage();
}

/**
 * Whether a save may land on the active plan in storage. A page that never
 * stored its plan (a fresh one, on a trail this browser never planned) may
 * replay its edits on whatever another tab stored first, as before #400.
 * Otherwise the stored plan must be this page's: another id means another tab
 * switched plans, and no document at all means it deleted this one.
 */
function isOwnStoredPlan(stored: PlanDocument | null): boolean {
  if (editQueue.isBase(null)) return true;
  return stored !== null && stored.id === storedPlan.id;
}

/** Store the page's edits into the plan they were made on, if it is still among the trail's others. */
function keepEditsWithOwnPlan(): void {
  const others = loadOtherPlans(trail.config.id);
  if (others.some(other => other.id === storedPlan.id)) {
    upsertOtherPlan(trail.config.id, stampPlanData(storedPlan, trail.dataUpdatedAt));
  }
}

/** Redraw after the document changed under the page, not through one of its controls. */
function refreshAfterOutsideChange(): void {
  refreshHeaderInputs();
  renderAll();
}

/**
 * Show why an edit was refused, on the line the save status uses. Warn-coloured
 * like an unsaved plan, because that is what it is: the change never happened.
 */
function setEditError(err: unknown): void {
  const el = document.getElementById('save-status');
  if (!el) return;
  const message = err instanceof Error ? err.message : String(err);
  // The editor's messages are written to be shown; only the module prefix is
  // ours rather than the reader's.
  el.textContent = message.replace(/^plan-editor:\s*/, '') || 'That change was refused';
  el.className = 'unsaved';
  el.setAttribute('role', 'alert');
}

/** The last save was refused, so the plan on the page is the only copy of its edits. */
let saveFailed = false;

/** Why `savePlanDocument` refused the plan, and what the hiker can do about it. */
function saveFailureText(): string {
  try {
    assertPlanDocumentWithinLimits(storedPlan);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return `Not saved: ${message.replace(/^plan-editor:\s*/, '')}`;
  }
  return 'Not saved: this browser\u2019s storage is full or blocked. Export or print the plan before you leave.';
}

/** Ask before the page goes with edits storage would not take. */
function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (saveFailed && pageIsLive()) event.preventDefault();
}

function setSaveStatus(status: 'saved' | 'unsaved' | 'error'): void {
  // An edit waiting on its save leaves the last answer standing: it is still true.
  if (status !== 'unsaved') saveFailed = status === 'error';
  const el = document.getElementById('save-status');
  if (!el) return;
  if (status === 'error') {
    el.textContent = saveFailureText();
    el.className = 'unsaved';
    el.setAttribute('role', 'alert');
  } else {
    // Announced only when something went wrong: every edit passes through here.
    el.removeAttribute('role');
    el.textContent = status === 'saved' ? 'Saved' : 'Unsaved…';
    el.className = status === 'saved' ? '' : 'unsaved';
  }
}

// ---------------------------------------------------------------------------
// Collapsible sections
// ---------------------------------------------------------------------------

function initCollapsibles(): void {
  document.querySelectorAll('[data-collapse]').forEach(header => {
    header.addEventListener('click', () => {
      const key = (header as HTMLElement).dataset.collapse!;
      const body = document.getElementById(`${key}-body`);
      const chevron = header.querySelector('.collapse-chevron');
      if (!body) return;
      const open = body.classList.toggle('open');
      if (chevron) chevron.classList.toggle('open', open);
      header.setAttribute('aria-expanded', String(open));
    });
  });
}

// ---------------------------------------------------------------------------
// Tab switching
// ---------------------------------------------------------------------------

/**
 * Switch the left panel, and re-render everything.
 *
 * `renderAll()` rather than just the new tab's list: the right-hand datasheet
 * and the map markers both depend on which tab is showing, so a partial render
 * would leave the resupply table and the day table disagreeing about what is on
 * screen. `selectedDayIndex` is untouched, so Days comes back as it was left.
 */
function switchTab(tab: PlanTab): void {
  activeTab = tab;
  document.querySelectorAll<HTMLElement>('.tab-btn').forEach(b => {
    const on = b.dataset.tab === tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    // One tab stop for the three; the arrow keys move between them (`initTabs`).
    b.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById(`tab-${tab}`)?.classList.add('active');
  renderAll();
}

function initTabs(): void {
  document.getElementById('left-tabs')?.addEventListener('keydown', event => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0) return;
    // A shared plan hides the Stops tab.
    const tabs = [...document.querySelectorAll<HTMLElement>('.tab-btn')].filter(btn => !btn.hidden);
    const next = tabs[(tabs.indexOf(event.target as HTMLElement) + step + tabs.length) % tabs.length];
    if (!next) return;
    event.preventDefault();
    switchTab(next.dataset.tab as PlanTab);
    next.focus();
  });
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab((btn as HTMLElement).dataset.tab as PlanTab));
  });
}

// ---------------------------------------------------------------------------
// Render all
// ---------------------------------------------------------------------------

function renderAll(): void {
  if (redrawGuard) redrawGuard.run(drawAll);
  else drawAll();
}

/** Holds a redraw back while a click or a focus move is under way (`plan-redraw.ts`). */
let redrawGuard: RedrawGuard | null = null;

function drawAll(): void {
  keepFocus(document.getElementById('left-panel'), drawEverything);
}

function drawEverything(): void {
  // An open alternate popup shows the plan as it was: whether it takes the
  // alternate, and what its button would do.
  if (alternatePopup) {
    map?.closePopup(alternatePopup);
    alternatePopup = null;
  }
  refreshActiveStops();
  // Judged against the data the same way `refreshStopKms` moved the stops
  // (a read-only page refreshes without the guard): a plan saved against data
  // this page cannot date is not moved, so its stops read as unchecked rather
  // than as moved places another stop holds.
  stopIssues = planStopIssues(storedPlan, trail, {
    route: plannedRoute,
    ...(readOnly ? {} : { dataUpdatedAt: trail.dataUpdatedAt ?? null }),
  });
  // Before any renderer asks: every tab, the datasheet, the markers and the
  // profile read the same set, so ticking a stop in the Resupply tab shows up
  // everywhere on the next render rather than on the next tab switch.
  refreshPlannedResupply();
  // computePlanDays, not computeDays: it converts the document's NOBO stops
  // into the active km of the trail it is handed and pushes each day's date
  // along by the rest days taken before it.
  // The stretch after the last stop is a day only once it fits in one at the
  // hiker's own hours; until then it is the part of the trail not planned yet.
  const split = splitUnplannedTail(
    computePlanDays(activeTrail(), plan, { baseKmh: baseKmh() }),
    finalDayMaxHours(dailyHours())
  );
  currentDays = split.days;
  unplannedDay = split.unplanned;
  // Clamp selectedDayIndex in case stops were removed
  if (selectedDayIndex !== null && selectedDayIndex >= currentDays.length) {
    selectedDayIndex = null;
  }
  renderDayList();
  nextDays?.render();
  if (activeTab === 'stops') renderStopList();
  if (activeTab === 'resupply') renderResupplyList();

  if (activeTab === 'resupply') {
    renderResupplyDatasheet();
  } else {
    const selectedDay = selectedDayIndex !== null ? (currentDays[selectedDayIndex] ?? null) : null;
    renderDayDatasheet(selectedDay);
  }

  redrawMapLayers();
  drawElevationProfile();
  exportController?.refresh({ plan, days: currentDays });
}

// ---------------------------------------------------------------------------
// Header bindings
// ---------------------------------------------------------------------------

function updateDirectionButton(): void {
  const label = document.getElementById('direction-label');
  const btn = document.getElementById('direction-toggle') as HTMLButtonElement | null;
  if (label) label.textContent = directionLabel(direction());
  if (btn) btn.title = `Switch to ${directionLabel(direction() === 'NOBO' ? 'SOBO' : 'NOBO')}`;
}

function initHeader(): void {
  const nameInput = document.getElementById('plan-name-input') as HTMLInputElement;
  const dateInput = document.getElementById('plan-start-date') as HTMLInputElement;
  const directionBtn = document.getElementById('direction-toggle') as HTMLButtonElement;
  const paceSelect = document.getElementById('plan-pace') as HTMLSelectElement | null;
  const hoursInput = document.getElementById('plan-daily-hours') as HTMLInputElement | null;

  if (readOnly) {
    // Someone else's plan: the name and the start date are what it says, not
    // fields. The direction toggle stays — turning a route round is a way of
    // reading it, and nothing it changes is written anywhere.
    replaceWithStatic(nameInput, plan.name, 'plan-name-static');
    const dateGroup = document.getElementById('plan-date-group');
    if (dateGroup) {
      const start = plan.startDate ? `Start: ${formatDate(plan.startDate)}` : 'No start date';
      const zero = startZeroDaysText();
      dateGroup.textContent = zero ? `${start} · ${zero}` : start;
      dateGroup.classList.add('is-static');
    }
    const saveStatus = document.getElementById('save-status');
    if (saveStatus) saveStatus.hidden = true;
  } else {
    if (nameInput) {
      nameInput.value = plan.name;
      nameInput.addEventListener('input', () => setPlanName(nameInput.value));
    }

    if (dateInput) {
      dateInput.value = plan.startDate ?? '';
      dateInput.addEventListener('change', () => setStartDate(dateInput.value));
    }

    const zeroInput = document.getElementById('plan-start-zero-days') as HTMLInputElement | null;
    if (zeroInput) {
      zeroInput.max = String(PLAN_LIMITS.zeroDaysMax);
      zeroInput.value = startZeroDaysInputValue();
      zeroInput.addEventListener('change', () => setStartZeroDays(zeroInput));
    }
  }

  if (paceSelect) {
    // Built from PACE_KMH rather than the markup, so the label and the speed the
    // calculators walk at cannot drift apart.
    paceSelect.innerHTML = '';
    for (const [value, kmh] of Object.entries(PACE_KMH)) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = `${value[0].toUpperCase()}${value.slice(1)} (${kmh} km/h)`;
      paceSelect.appendChild(option);
    }
    paceSelect.value = pace();
    paceSelect.addEventListener('change', () => {
      if (isPace(paceSelect.value)) setPace(paceSelect.value);
    });
  }

  if (hoursInput) {
    hoursInput.min = String(DAILY_HOURS_RANGE.min);
    hoursInput.max = String(DAILY_HOURS_RANGE.max);
    hoursInput.value = String(dailyHours());
    hoursInput.addEventListener('change', () => {
      setDailyHours(hoursInput.value);
      // A blank or out-of-range entry is rejected, so the box shows what is in force.
      hoursInput.value = String(dailyHours());
    });
  }

  initThresholdInput('plan-dry-stretch', 'dryStretchKm');
  initThresholdInput('plan-food-grams', 'foodGramsPerDay');
  initThresholdInput('plan-long-carry', 'longCarryDays');

  if (directionBtn) {
    updateDirectionButton();
    directionBtn.addEventListener('click', () => {
      setDirection(direction() === 'NOBO' ? 'SOBO' : 'NOBO');
    });
  }
}

/** Swap an input for the text it would have held. `textContent`, never HTML. */
function replaceWithStatic(input: HTMLElement | null, text: string, className: string): void {
  if (!input) return;
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  input.replaceWith(span);
}

/**
 * Put the header back in step with the document.
 *
 * Only the sync arm needs this: every other edit starts at one of these
 * controls, so the control already agrees with the plan. A document adopted
 * from the server does not — it may carry a different name, start date and
 * direction than the one the fields are showing.
 */
function refreshHeaderInputs(): void {
  const nameInput = document.getElementById('plan-name-input') as HTMLInputElement | null;
  if (nameInput) nameInput.value = plan.name;
  const dateInput = document.getElementById('plan-start-date') as HTMLInputElement | null;
  if (dateInput) dateInput.value = plan.startDate ?? '';
  const zeroInput = document.getElementById('plan-start-zero-days') as HTMLInputElement | null;
  if (zeroInput) zeroInput.value = startZeroDaysInputValue();
  updateDirectionButton();
}

/**
 * Put the preference inputs — pace, hours/day, the three thresholds and the
 * Stops tab's "show all" switch — back in step with `uiPrefs`, after another
 * tab (the resupply page) changed them. As the resupply page's `fillInputs`.
 */
function refreshPrefInputs(): void {
  const paceSelect = document.getElementById('plan-pace') as HTMLSelectElement | null;
  if (paceSelect) paceSelect.value = pace();
  const hoursInput = document.getElementById('plan-daily-hours') as HTMLInputElement | null;
  if (hoursInput) hoursInput.value = String(dailyHours());
  const thresholdInputs: Array<[string, keyof PlanThresholds]> = [
    ['plan-dry-stretch', 'dryStretchKm'],
    ['plan-food-grams', 'foodGramsPerDay'],
    ['plan-long-carry', 'longCarryDays'],
  ];
  for (const [id, key] of thresholdInputs) {
    const input = document.getElementById(id) as HTMLInputElement | null;
    if (input) input.value = String(threshold(key));
  }
  const showAll = document.getElementById('stops-show-all') as HTMLInputElement | null;
  if (showAll) showAll.checked = uiPrefs.showAllWaypoints;
}

/**
 * Hide what a reader of someone else's plan cannot use: the Stops tab is the
 * editor, so it goes entirely rather than sitting there inert.
 */
function applyReadOnlyChrome(): void {
  // Suggesting days is editing; a shared plan is read-only.
  document.getElementById('next-days-section')?.remove();
  document.querySelector('.tab-btn[data-tab="stops"]')?.setAttribute('hidden', '');
  document.getElementById('tab-stops')?.setAttribute('hidden', '');
  document.getElementById('plan-shell')?.classList.add('is-readonly');
}

// ---------------------------------------------------------------------------
// Stops tab controls
// ---------------------------------------------------------------------------

/**
 * The filter box, the "Show all waypoints" switch, and the row and per-stop
 * controls.
 *
 * All of the row handlers are delegated from `#stops-list`, which survives
 * every re-render — the rows and the open editor inside it do not.
 */
function initStopsControls(): void {
  const input = document.getElementById('stops-filter') as HTMLInputElement | null;
  input?.addEventListener('input', () => {
    stopsFilter = input.value;
    renderStopList();
  });

  const showAll = document.getElementById('stops-show-all') as HTMLInputElement | null;
  if (showAll) {
    showAll.checked = uiPrefs.showAllWaypoints;
    showAll.addEventListener('change', () => {
      setUiPrefs({ showAllWaypoints: showAll.checked });
      renderStopList();
    });
  }

  const list = document.getElementById('stops-list');
  if (!list) return;

  list.addEventListener('click', event => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const altButton = target.closest<HTMLElement>('.alt-card-btn');
    if (altButton) {
      const name = altButton.closest<HTMLElement>('.alt-card')?.dataset.alternate;
      if (name !== undefined) setAlternate(name, altButton.dataset.altTake === '1');
      return;
    }

    const nights = target.closest<HTMLElement>('.nights-btn');
    if (nights) {
      const found = stopKeyFromRow(nights);
      if (found) changeNights(found.key, Number(nights.dataset.nightsDelta ?? '0'));
      return;
    }

    // Inside the open editor, a click belongs to the control it landed on —
    // the note field and the Booked tick must not toggle the stop off.
    if (target.closest('.stop-editor')) return;

    const row = target.closest<HTMLElement>('.stop-row');
    if (!row) return;
    const found = stopKeyFromRow(row);
    if (found) toggleStop(found.km, found.name, row.dataset.id);
  });

  // A row is a checkbox to a keyboard, so Space (and Enter) ticks it.
  list.addEventListener('keydown', event => {
    if (event.key !== ' ' && event.key !== 'Enter') return;
    const row = event.target as HTMLElement | null;
    if (!row?.classList.contains('stop-row')) return;
    event.preventDefault();
    if (!event.repeat) row.click();
  });

  // Typing does not re-render: the list would be rebuilt under the cursor and
  // take the focus with it. The edit is saved on every keystroke (debounced)
  // and the day cards catch up when the field is left.
  list.addEventListener('input', event => {
    const note = (event.target as HTMLElement | null)?.closest<HTMLInputElement>('.stop-note');
    if (!note) return;
    const found = stopKeyFromRow(note);
    if (!found) return;
    const value = note.value;
    applyEdit(doc => editStopNote(doc, found.key, value), { render: false });
  });

  list.addEventListener('change', event => {
    const target = event.target as HTMLElement | null;
    const booked = target?.closest<HTMLInputElement>('.stop-booked-check');
    if (booked) {
      const found = stopKeyFromRow(booked);
      if (found) {
        const checked = booked.checked;
        applyEdit(doc => editStopBooked(doc, found.key, checked));
      }
      return;
    }
    // The note's own `change` fires when the field is left; nothing has to be
    // stored again, the day cards and the datasheet just need the new text.
    if (target?.closest('.stop-note')) renderAll();
  });
}

// ---------------------------------------------------------------------------
// Resupply tab controls
// ---------------------------------------------------------------------------

/**
 * Delegated from `#resupply-list`, which survives every re-render — the rows
 * inside it do not.
 */
function initResupplyControls(): void {
  const list = document.getElementById('resupply-list');
  if (list) {
    list.addEventListener('change', event => {
      const input = (event.target as HTMLElement | null)?.closest?.('input.resupply-check');
      const id = (input as HTMLInputElement | null)?.dataset.optionId;
      if (id) toggleResupply(id);
    });
    // A click anywhere on the row brings the place onto the map, so ticking an
    // option also shows you where it is.
    list.addEventListener('click', event => {
      const row = (event.target as HTMLElement | null)?.closest?.('.resupply-row');
      const id = (row as HTMLElement | null)?.dataset.id;
      if (id) panToResupply(id);
    });
  }

  document.getElementById('resupply-all')?.addEventListener('click', () => setAllResupply(true));
  document.getElementById('resupply-none')?.addEventListener('click', () => setAllResupply(false));

  const filter = document.getElementById('resupply-filter') as HTMLInputElement | null;
  filter?.addEventListener('input', () => {
    resupplyFilter = filter.value;
    renderResupplyList();
  });
}

// ---------------------------------------------------------------------------
// Init
// ---------------------------------------------------------------------------

/**
 * What `plan-sync.ts` is given: the document, and the two ways it may write
 * one back. Nothing else of the viewer is exposed to it.
 */
function planSyncHost(trailId: string): PlanSyncHost {
  return {
    trailId,
    getPlan: () => storedPlan,
    adoptServerPlan(next: PlanDocument): void {
      if (!pageIsLive()) return;
      // The server's copy wins outright (last writer wins, as for comments),
      // so it is stored and drawn exactly as it arrived — no `scheduleSave`,
      // which would stamp our clock on it and send it straight back. A save
      // still pending would do the same, so it is dropped (the sync arm has
      // already flushed and weighed it before deciding to adopt).
      cancelPendingSave();
      // Unless it was saved before a data update moved one of its places: the
      // corrected copy is ours to save and send back — but only when this
      // page's data is at least as new as the data the copy was saved against.
      setUndo(null);
      const refreshed = refreshStopKms(next, trail, { dataUpdatedAt: trail.dataUpdatedAt ?? null });
      adoptStoredPlan(refreshed);
      if (savePlanDocument(trail.config.id, storedPlan)) editQueue.saved(storedPlan);
      setSaveStatus('saved');
      if (refreshed !== next) scheduleSave();
      refreshHeaderInputs();
      renderAll();
    },
    stampPlan(patch: Partial<PlanDocument>): void {
      if (!pageIsLive()) return;
      adoptStoredPlan({ ...storedPlan, ...patch });
      if (savePlanDocument(trail.config.id, storedPlan)) editQueue.stored(storedPlan);
    },
    flushPendingSave(): boolean {
      if (!pageIsLive()) return false;
      if (saveDebounceTimer === null) return false;
      cancelPendingSave();
      // The local write `commitSave` would have made, minus its `onLocalSave`:
      // the sync arm is asking because it is about to reconcile this edit.
      const ok = writeLocal({ stamp: false });
      // Refused because the plan changed under the page: nothing to reconcile.
      if (!pageIsLive()) return false;
      setSaveStatus(ok ? 'saved' : 'error');
      return true;
    },
    isStored(): boolean {
      return loadPlanDocument(trail.config.id)?.id === storedPlan.id;
    },
    onActivePlanDeleted(): void {
      if (!pageIsLive()) return;
      cancelPendingSave();
      // The server already has the delete: nothing is owed it.
      removePlan(trail.config.id, storedPlan.id, false);
      leavePage();
    },
    isLive: pageIsLive,
    onPlanListChanged(): void {
      if (!pageIsLive()) return;
      planSwitcher?.refresh();
    },
  };
}

/** What the Plans menu is given: the document, and a way to store it first. */
function planSwitcherHost(trailId: string): Parameters<typeof initPlanSwitcher>[0] {
  const trailName = trail.config.shortName ?? trail.config.name;
  return {
    trailId,
    fallbackName: trail.config.name,
    newPlanBase: `My ${trailName} plan`,
    current: () => storedPlan,
    async persist(): Promise<void> {
      if (!pageIsLive()) return;
      if (saveDebounceTimer !== null) {
        cancelPendingSave();
        commitSave();
      } else if (loadPlanDocument(trailId)?.id !== storedPlan.id) {
        // A fresh plan nobody has edited: stored, so the list keeps what it showed.
        savePlanDocument(trailId, storedPlan);
        editQueue.saved(storedPlan);
      }
      await syncController?.settle();
    },
    leave(): void {
      // An edit made while `persist` waited on the network is still the plan
      // on the page's: stored into it now, before the change moves the
      // active key. Then nothing more is saved until the reload.
      if (saveDebounceTimer !== null) {
        cancelPendingSave();
        commitSave();
      }
      leaving = true;
    },
    resume(): void {
      leaving = false;
    },
    confirm: message => window.confirm(message),
  };
}

// ---------------------------------------------------------------------------
// Plan the next few days
// ---------------------------------------------------------------------------

/** What `plan-next-days.ts` reads and does through the viewer. */
function nextDaysHost() {
  return {
    trail: () => activeTrail() as unknown as NextDaysTrail,
    plan: () => plan,
    baseKmh,
    dailyHours,
    prefs: () => uiPrefs.suggest,
    savePrefs: (suggest: NonNullable<PlanUiPrefs['suggest']>) => setUiPrefs({ suggest }),
    edit: (edit: (plan: PlanDocument) => PlanDocument) => tryEdit(edit, { offerUndo: true }),
    preview: drawSuggestionPreview,
    redraw: (draw: () => void) => (redrawGuard ? redrawGuard.run(draw) : draw()),
    onHere: (km: number | null) => {
      if (km === null) return;
      // Show where that is among the places to stop, on the Stops tab.
      scrollStopsToHere = true;
      if (activeTab === 'stops') renderStopList();
    },
  };
}

/**
 * Draw one suggested plan over the route: each day a dashed line in the day
 * colours, each night a numbered flag, and the map fitted to it. Cleared on
 * apply, on a new search, and whenever the inputs make the result stale.
 */
function drawSuggestionPreview(suggested: NextDaysPlan | null): void {
  if (!map || !previewLayer) return;
  previewLayer.clearLayers();
  if (!suggested) return;
  const { points, breaks } = activeTrail().track;
  const breakStarts = routeBreakStarts(breaks, 'points');
  const colors = getDayColors(suggested.days.length);
  const bounds: Array<[number, number]> = [];
  suggested.days.forEach((day, i) => {
    const latLngs = routeRunsBetweenKm(points, breakStarts, day.startKm, day.endKm).map(piece =>
      piece.map(p => [p.lat, p.lon] as [number, number])
    );
    latLngs.forEach(piece => bounds.push(...piece));
    L.polyline(latLngs, { color: colors[i], weight: 5, opacity: 0.9, dashArray: '8 6' }).addTo(previewLayer!);
    const end = day.end?.waypoint;
    if (end && end.lat !== undefined && end.lon !== undefined) {
      L.marker([end.lat, end.lon], {
        icon: L.divIcon({
          className: '',
          html: `<div class="suggest-flag-icon" title="${escapeHtml(end.name ?? '')}">${i + 1}</div>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        }),
      }).addTo(previewLayer!);
    }
  });
  if (bounds.length > 1) map.fitBounds(L.latLngBounds(bounds), { padding: [30, 30] });
}

/** How this boot of the planner differs from the ordinary editable one. */
export interface PlanViewerOptions {
  /**
   * Show the plan, never edit it: the Stops tab goes, the header inputs become
   * text, the marker popup loses its button, and nothing is written to
   * `localStorage` or to the server. The shared-plan page's mode.
   */
  readOnly?: boolean;
  /**
   * The document to show, instead of the one this browser has stored. Used by
   * the shared-plan page, which is handed a plan by `GET /v1/shared/plans/:id`
   * and must not read or write this browser's own plan for that trail.
   */
  preloadedPlan?: PlanDocument;
  /**
   * Where this trail's resupply page is (`resupply.html`, or
   * `my-resupply.html?id=…` for an imported trail): shown as a link in the
   * Resupply tab. Absent on a page with none (a shared plan).
   */
  resupplyPageHref?: string;
}

/**
 * Boot the plan page.
 *
 * @param trailId  The key plan state is persisted under.
 * @param preloadedTrail  An already-loaded trail — passed by the imported-trail
 *   plan page (`my-plan.html`), which reads from IndexedDB instead of
 *   `/data/generated/{id}.json`, and by the shared-plan page, which fetches it
 *   itself so it can say which trail is missing. When omitted the trail is
 *   fetched as before.
 * @param options  Read-only mode and/or a plan to show (see `PlanViewerOptions`).
 */
export async function initPlanViewer(
  trailId: string,
  preloadedTrail?: Trail,
  options: PlanViewerOptions = {}
): Promise<void> {
  // One boot per page load. Every page that hosts the planner (a trail's
  // plan.html, my-plan.html, shared-plan.html) calls this exactly once; a second
  // call would bind every header, tab and list listener twice and `L.map` would
  // throw on the already-initialised container. Say so rather than half-boot.
  if (booted) throw new Error('initPlanViewer: the planner is already booted on this page');
  booted = true;
  bootShell = document.getElementById('plan-shell');
  const data = preloadedTrail ?? (await loadGeneratedTrail<Trail>(trailId));
  if (!data) {
    // Every bundled plan page has its trail's data, so a miss is nearly always
    // the connection — and a hiker who sees no plan needs telling it is not lost.
    document.body.innerHTML = `<div class="plan-load-failed" role="alert">
      <h2>Could not load this trail</h2>
      <p>Check your connection and try again. Plans saved in this browser are still here.</p>
      <p><button type="button" id="plan-retry" class="plan-header-btn is-primary">Try again</button></p>
      <p><a href="index.html">← Back to trail</a></p>
    </div>`;
    document.getElementById('plan-retry')?.addEventListener('click', () => planPage.reload());
    return;
  }

  // `scheduleSave` writes plan state under `trail.config.id` while it is read
  // below under `trailId`. Normalise so a preloaded trail whose stored config
  // drifted from its record key can never save to a different slot than it
  // loads from.
  if (data.config.id !== trailId) {
    data.config.id = trailId;
  }

  trail = data;
  routeTrail = data;
  readOnly = options.readOnly === true;

  // The document handed in (a shared plan), else the stored one, a one-off
  // migration of the pre-day-planner `trail-plan-<id>` save, or a fresh empty
  // plan. A newer server copy replaces it a moment after the first render —
  // see `plan-sync.ts`; the page is drawn first and never waits on the network.
  const loaded = options.preloadedPlan ?? loadOrMigratePlan(trailId, trail).plan;
  editQueue = new PlanEditQueue(readOnly ? null : loadPlanDocument(trailId));
  // A stop saved before a data update moved its place is moved with it — and
  // saved, unless the plan was saved against newer data than this page has. A
  // shared plan is only read, so it is corrected for reading whatever it says.
  const stored = refreshStopKms(loaded, trail, readOnly ? undefined : { dataUpdatedAt: trail.dataUpdatedAt ?? null });
  // Read in read-only mode too, so a shared plan's days are timed at the
  // reader's own pace and hours; `setUiPrefs` never writes them back there.
  uiPrefs = loadPlanUiPrefs(trailId);

  // Start from a clean slate rather than trusting the module's initial values.
  reversedTrail = null;
  resetResupplyCaches();
  plannedRoute = plannedRouteFor(trail, undefined);
  adoptStoredPlan(stored);
  activeTab = 'days';
  resupplyFilter = '';
  stopsFilter = '';
  selectedDayIndex = null;
  highlightedLeg = null;
  legPolylines = [];

  refreshActiveStops();
  redrawGuard = createRedrawGuard(document);
  if (readOnly) applyReadOnlyChrome();
  initMap();
  initHeader();
  initTabs();
  initStopsControls();
  initResupplyControls();
  initLegRowHighlight();
  initCollapsibles();
  setupElevationHover();
  const nextDaysBody = document.getElementById('next-days-body');
  nextDays = readOnly || !nextDaysBody ? null : initNextDays(nextDaysBody, nextDaysHost());

  const resupplyPageLink = document.getElementById('resupply-page-link') as HTMLAnchorElement | null;
  if (resupplyPageLink && options.resupplyPageHref) {
    resupplyPageLink.href = options.resupplyPageHref;
    resupplyPageLink.hidden = false;
  }

  // The route and the days exactly as the page shows them. The watch fields
  // are the device's own, not the trail's, so a shared plan's reader keeps
  // theirs too.
  watchExport = initWatchExport({
    trail: activeTrail,
    plan: () => {
      if (plan.stops.length === 0 || currentDays.length === 0) return null;
      const input = planExportInput();
      return {
        days: currentDays,
        planStops: days =>
          planStopsForExport({
            plan: input.plan,
            trail: input.trail,
            days,
            resupplyStops: input.resupplyStops,
          }),
        resupplyLegs: input.resupplyLegs,
      };
    },
    paceKmh: baseKmh,
    link: () => bundledTrailLink(window.location),
    prefs: loadWatchPrefs,
    savePrefs: saveWatchPrefs,
  });

  exportController = initPlanExport({
    input: planExportInput,
    openWatchExport: returnFocus => watchExport?.open({ returnFocus }),
    printContext: () => ({
      trailName: trail.config.name,
      directionLabel: directionLabel(direction()),
      paceLabel: `${pace()} pace (${baseKmh()} km/h)`,
      dailyHours: dailyHours(),
    }),
  });

  renderAll();

  // Opened from the resupply page's "show on map" link.
  const focusId = getQueryParam(window.location.search, 'focus');
  if (focusId) {
    focusResupplyOption(focusId);
    // Once: a reload, or Back to this page, keeps whatever tab the hiker moved to.
    const url = new URL(window.location.href);
    url.searchParams.delete('focus');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  }

  // The sync arm, last: it draws its own header controls and then talks to the
  // network, so the planner is on screen and usable before any of that starts.
  // A shared plan is nobody's to sync, so it never gets one.
  syncController = readOnly ? null : initPlanSync(planSyncHost(trailId));
  // A shared plan is someone else's: there is no list of the reader's own to show.
  if (readOnly) removePlanSwitcher();
  else planSwitcher = initPlanSwitcher(planSwitcherHost(trailId));
  if (!readOnly && stored !== loaded) scheduleSave();
  // Another tab — the resupply page, most often — saving this plan.
  if (!readOnly) window.addEventListener('storage', onStorage);
  if (!readOnly) window.addEventListener('pagehide', onPageHide);
  if (!readOnly) window.addEventListener('beforeunload', onBeforeUnload);

  // Redraw elevation on resize
  window.addEventListener(
    'resize',
    debounce(() => {
      drawElevationProfile();
      map?.invalidateSize();
    }, 150)
  );

  // The elevation profile is canvas-drawn, so it has to be repainted by hand
  // when the theme changes.
  onThemeChange(() => drawElevationProfile());
}
