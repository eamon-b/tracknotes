/**
 * The "For your watch" screen's decisions, without React: which ranges it can
 * offer, what a choice means in km, and the input it hands to
 * `@lib/watch-export` `exportForWatch`.
 *
 * Nothing about a route is worked out here. Slicing, budgets, course points,
 * names and both file formats are the shared library's; this turns what is on
 * the screen (a day of the plan, two waypoints, the figures in the fields)
 * into that library's parameters, and its results into lines of text.
 */

import { formatDistance, formatElevation } from '@lib/format-distance';
import { KM_EPSILON } from '@lib/plan-direction';
import type { ComputedDay, PlanDocument, ResupplyGap, SectionConfig } from '@lib/plan-types';
import type { ResupplyStop } from '@lib/resupply-plan';
import {
  usableWatchBudget,
  usableWatchPace,
  watchPaceModelFor,
  watchStatsText,
  type WatchBudget,
  type WatchExportFile,
  type WatchExportInput,
  type WatchExportRange,
  type WatchExportTrail,
} from '@lib/watch-export';
import type { WatchExportPrefs } from '@lib/watch-prefs';
import {
  planStopsForExport,
  rangeBetweenWaypoints,
  rangeOfDays,
  rangeOfResupplyLegs,
  waypointTypesInRange,
  type PlanStopInput,
  type WaypointTypeCount,
} from '@lib/watch-route';
import type { TrailJson } from '../../services/trail-assets';
import type { Units } from '../../state/settings-store';
import type { WaypointOption } from '../plan/plan-adapters';
import { formatHours } from '../plan/plan-format';
import { sectionRouteParams } from '../plan/today-plan';

/** The trail in the shape the watch library reads (structurally the same object). */
export function watchTrailOf(trail: TrailJson): WatchExportTrail {
  return trail as unknown as WatchExportTrail;
}

// ---------------------------------------------------------------------------
// Opening the screen
// ---------------------------------------------------------------------------

/**
 * The params the "For your watch" screen opens with: the section the days were
 * computed over (the Plan screen's, absent for the whole route), and the day
 * it was opened from, named by where it starts.
 */
export function watchExportRouteParams(
  section?: SectionConfig,
  day?: Pick<ComputedDay, 'startKm'>,
): Record<string, string> {
  return {
    ...sectionRouteParams(section),
    ...(day ? { dayStartKm: String(day.startKm) } : {}),
  };
}

/** The opened day's start km out of the params; undefined when absent or not a number. */
export function dayStartKmFromParams(
  params: Partial<Record<string, string | string[]>>,
): number | undefined {
  const raw = params.dayStartKm;
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const km = Number(raw);
  return Number.isFinite(km) ? km : undefined;
}

// ---------------------------------------------------------------------------
// Range
// ---------------------------------------------------------------------------

export type WatchRangeMode = 'day' | 'days' | 'leg' | 'between' | 'whole';

export const WATCH_RANGE_LABELS: Record<WatchRangeMode, string> = {
  day: 'Day',
  days: 'Days',
  leg: 'Leg',
  between: 'Between',
  whole: 'Trail',
};

/** What the range controls hold. Every field is kept, so switching mode and back loses nothing. */
export interface WatchRangeChoice {
  mode: WatchRangeMode;
  /** `day` and `days`: index into the plan's days of the (first) day. */
  dayIndex: number;
  /** `days`: how many days, from `dayIndex` on. */
  dayCount: number;
  /** `leg`: index into the resupply legs. */
  legIndex: number;
  /** `between`: indices into the waypoint options (`sectionOptions`), in walking order. */
  fromIdx: number;
  toIdx: number;
}

/** One carry between resupply stops (`@lib/resupply-plan` `ResupplyLeg`), as far as a range needs it. */
export type WatchLeg = Pick<ResupplyGap, 'fromKm' | 'toKm' | 'fromName' | 'toName'>;

/**
 * The ranges on offer. A day or a resupply leg exists only in the hiker's own
 * plan: with no planned day and no chosen resupply stop the choices are two
 * waypoints or the whole trail, and the app never invents either.
 */
export function watchRangeModes(dayCount: number, legCount = 0): WatchRangeMode[] {
  return [
    ...(dayCount > 0 ? (['day'] as const) : []),
    ...(dayCount > 1 ? (['days'] as const) : []),
    ...(legCount > 0 ? (['leg'] as const) : []),
    'between',
    'whole',
  ];
}

/**
 * The choice a screen opens with: the day it was opened from (found by where
 * it starts, which survives the edits that renumber days), else the plan's
 * first day, else the whole trail.
 */
export function initialWatchRange(
  days: readonly ComputedDay[],
  optionCount: number,
  openedDayStartKm?: number,
): WatchRangeChoice {
  const opened =
    openedDayStartKm === undefined
      ? -1
      : days.findIndex((day) => Math.abs(day.startKm - openedDayStartKm) < KM_EPSILON);
  return {
    mode: days.length === 0 ? 'whole' : 'day',
    dayIndex: Math.max(0, opened),
    dayCount: Math.min(2, Math.max(1, days.length - Math.max(0, opened))),
    legIndex: 0,
    fromIdx: 0,
    toIdx: Math.max(0, optionCount - 1),
  };
}

/** `choice` held to what the plan and the trail offer now (the plan can change under an open screen). */
export function clampWatchRange(
  choice: WatchRangeChoice,
  dayCount: number,
  optionCount: number,
  legCount = 0,
): WatchRangeChoice {
  const modes = watchRangeModes(dayCount, legCount);
  const dayIndex = Math.min(Math.max(0, choice.dayIndex), Math.max(0, dayCount - 1));
  const lastOption = Math.max(0, optionCount - 1);
  const fromIdx = Math.min(Math.max(0, choice.fromIdx), Math.max(0, lastOption - 1));
  return {
    mode: modes.includes(choice.mode) ? choice.mode : modes[modes.length - 1],
    dayIndex,
    dayCount: Math.min(Math.max(2, choice.dayCount), Math.max(1, dayCount - dayIndex)),
    legIndex: Math.min(Math.max(0, choice.legIndex), Math.max(0, legCount - 1)),
    fromIdx,
    toIdx: Math.min(Math.max(fromIdx + 1, choice.toIdx), lastOption),
  };
}

export interface ResolvedWatchRange {
  /** The km range and its names, as `exportForWatch` takes them. */
  range: WatchExportRange;
  /** The plan's days the range is made of; empty for a leg, two waypoints or the whole trail. */
  days: ComputedDay[];
  /** The range in words, for the screen. */
  label: string;
}

/**
 * What a choice means on `trail`, the route as planned with direction applied.
 * Null when it names nothing (no such day, fewer than two waypoints).
 *
 * Two waypoints are placed by the shared `rangeBetweenWaypoints`; a trail end
 * that is no waypoint (`sectionOptions`' synthetic ends) keeps its own km. A
 * resupply leg runs turn-off to turn-off (`rangeOfResupplyLegs`).
 */
export function resolveWatchRange(
  choice: WatchRangeChoice,
  trail: TrailJson,
  days: readonly ComputedDay[],
  options: readonly WaypointOption[],
  legs: readonly WatchLeg[] = [],
): ResolvedWatchRange | null {
  if (choice.mode === 'leg') {
    const leg = legs[choice.legIndex];
    const span = leg ? rangeOfResupplyLegs([leg]) : null;
    if (!leg || !span || !(span.toKm > span.fromKm)) return null;
    return {
      range: span,
      days: [],
      label: `Leg ${choice.legIndex + 1}: ${leg.fromName} → ${leg.toName}`,
    };
  }
  if (choice.mode === 'whole') {
    const total = trail.track.totalDistance;
    if (!(total > 0)) return null;
    // No end names: the library names one file by the trail, and the parts
    // of a route with breaks by their landings.
    return {
      range: { fromKm: 0, toKm: total },
      days: [],
      label: 'Whole trail',
    };
  }
  if (choice.mode === 'between') {
    const from = options[choice.fromIdx];
    const to = options[choice.toIdx];
    if (!from || !to || choice.toIdx <= choice.fromIdx) return null;
    const placed = rangeBetweenWaypoints(watchTrailOf(trail), from.id, to.id) ?? {
      fromKm: from.km,
      toKm: to.km,
    };
    if (!(placed.toKm > placed.fromKm)) return null;
    return {
      range: { ...placed, fromName: from.name, toName: to.name },
      days: [],
      label: `${from.name} → ${to.name}`,
    };
  }
  const count = choice.mode === 'days' ? choice.dayCount : 1;
  const chosen = days.slice(choice.dayIndex, choice.dayIndex + count);
  const span = rangeOfDays(chosen);
  if (!span || !(span.toKm > span.fromKm)) return null;
  const first = chosen[0];
  const last = chosen[chosen.length - 1];
  return {
    range: {
      ...span,
      day: {
        number: first.dayNumber,
        ...(chosen.length > 1 ? { through: last.dayNumber } : {}),
        of: days.length,
      },
      fromName: first.startName,
      toName: last.endName,
    },
    days: chosen,
    label:
      chosen.length > 1
        ? `Days ${first.dayNumber} to ${last.dayNumber}: ${first.startName} → ${last.endName}`
        : `Day ${first.dayNumber}: ${first.startName} → ${last.endName}`,
  };
}

/** Whether any of the days walks off the route to or from a stop (the course does not). */
export function leavesRoute(days: readonly ComputedDay[]): boolean {
  return days.some((day) => (day.offTrailKm ?? 0) > 0);
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

/** A budget field's text as the figure the field can hold (`usableWatchBudget`), or null while it is not one. */
export function parseBudgetFigure(key: keyof WatchBudget, text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return usableWatchBudget(key, value) ? value : null;
}

/** A pace in km/h out of a field, or null while it is not one a FIT can be timed at (`usableWatchPace`). */
export function parsePaceKmh(text: string): number | null {
  const trimmed = text.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return usableWatchPace(value) ? value : null;
}

const two = (n: number): string => String(n).padStart(2, '0');

/** A local date and time as the start field shows it: `2026-12-14 07:30`. */
export function formatLocalDateTime(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** The start field as Unix seconds (local time), or null while it is not a real date and time. */
export function parseLocalDateTime(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day, hour, minute);
  // A date that does not exist (02-31, 25:00) rolls over; refuse it.
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  )
    return null;
  return Math.floor(date.getTime() / 1000);
}

// ---------------------------------------------------------------------------
// The export
// ---------------------------------------------------------------------------

export interface WatchExportRequest {
  /** The route as planned, direction applied: the full-resolution one when the phone has it. */
  trail: TrailJson;
  /** The plan in route km, its direction the guide's (`usePlanBasis().plan`). */
  plan: PlanDocument;
  /** Every planned day: the library keeps the night stops that lie inside the range. */
  planDays: readonly ComputedDay[];
  resolved: ResolvedWatchRange;
  /** The screen's stored settings: budget fields, checklist, format. */
  prefs: Pick<WatchExportPrefs, 'budget' | 'excludeTypes' | 'format'>;
  asciiNames: boolean;
  /** The planned resupply stops in the trail's km; null when the hiker has planned none. */
  resupplyStops: readonly ResupplyStop[] | null;
  /** FIT only: the pace in the screen's field, and the start in its field (Unix seconds). */
  paceKmh?: number;
  startTime?: number;
  units: Units;
}

/** The plan's places for the request: night stops and planned resupply stops (`planStopsForExport`). */
export function watchPlanStops(
  request: Pick<WatchExportRequest, 'trail' | 'plan' | 'planDays' | 'resupplyStops'>,
): PlanStopInput[] {
  return planStopsForExport({
    plan: request.plan,
    trail: watchTrailOf(request.trail),
    days: request.planDays,
    resupplyStops: request.resupplyStops ?? [],
  });
}

/**
 * The rows of the type checklist: the library's own count of what the route
 * passes in the range, so they add up to the files' figures.
 */
export function watchTypeRows(
  request: Pick<WatchExportRequest, 'trail' | 'plan' | 'planDays' | 'resupplyStops' | 'resolved'>,
): WaypointTypeCount[] {
  return waypointTypesInRange(
    watchTrailOf(request.trail),
    request.resolved.range,
    watchPlanStops(request),
  );
}

/**
 * The library's input for what the screen shows. A FIT is timed by the shared
 * rule (`watchPaceModelFor`): plan days over the climb, any other range flat.
 */
export function watchExportInput(request: WatchExportRequest): WatchExportInput {
  const { resolved, prefs } = request;
  return {
    trail: watchTrailOf(request.trail),
    range: resolved.range,
    budget: prefs.budget,
    format: prefs.format,
    excludeTypes: prefs.excludeTypes,
    asciiNames: request.asciiNames,
    planStops: watchPlanStops(request),
    ...(request.paceKmh !== undefined
      ? { pace: { baseKmh: request.paceKmh, model: watchPaceModelFor(resolved.range) } }
      : {}),
    ...(request.startTime !== undefined ? { startTime: request.startTime } : {}),
    formatDistance: (km) => formatDistance(km, request.units),
  };
}

/** The lines the screen shows about one file: its size on the ground, then the library's facts. */
export function watchFileLines(file: WatchExportFile, units: Units): string[] {
  const { stats } = file;
  const text = watchStatsText(stats, (m) => formatElevation(m, units));
  const size = [formatDistance(stats.distanceKm, units)];
  if (stats.ascentM !== null) size.push(`↑ ${formatElevation(stats.ascentM, units)}`);
  if (stats.descentM !== null) size.push(`↓ ${formatElevation(stats.descentM, units)}`);
  if (stats.estimatedHours !== undefined) {
    size.push(`${formatHours(stats.estimatedHours)} at your pace`);
  }
  return [
    size.join(' · '),
    text.accuracy,
    text.longestGap,
    text.waypoints,
    ...(text.moved ? [text.moved] : []),
    ...(text.atStart ? [text.atStart] : []),
    ...(text.shared ? [text.shared] : []),
  ];
}
