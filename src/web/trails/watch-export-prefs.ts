/**
 * What the "For your watch" dialog remembers on this device: the watch brand
 * the hiker picked and every figure they left in its fields. One record for
 * the whole browser (`tracknotes:watch-export`), not one per trail: it
 * describes the hiker's watch, not a route, so the watch is picked once. It
 * never travels in the synced `PlanDocument`. The stretch being sent is not
 * kept at all; it is chosen each time the dialog opens.
 *
 * The brand's `WATCH_PRESETS` row is only where the budget fields start; what
 * is stored is the fields as the hiker left them.
 */

import { WATCH_BRANDS, isWatchBrandId, type WatchBrandId } from '@lib/watch-brands';
import type { WatchBudget, WatchFormat, WatchPace } from '@lib/watch-export';
import { DEFAULT_EXCLUDED_WAYPOINT_TYPES, WATCH_PRESETS } from '@lib/watch-route';

export interface WatchExportPrefs {
  brand: WatchBrandId;
  /** The four budget fields, as last left. */
  budget: WatchBudget;
  format: WatchFormat;
  /** Waypoint types unticked in the checklist, including ones the current range does not hold. */
  excludeTypes: string[];
  /** The "plain ASCII names" tick. Absent = not touched: the format's own initial value shows. */
  asciiNames?: boolean;
  /** The FIT pace, on a page with no pace input of its own (the trail page). */
  paceKmh?: number;
  /** How the FIT pace is applied. Absent = not touched. */
  paceModel?: WatchPace['model'];
}

/** A brand's starting figures, for the budget fields. */
export function presetBudget(brand: WatchBrandId): WatchBudget {
  const preset = WATCH_PRESETS[WATCH_BRANDS[brand].preset];
  return {
    maxTrackPoints: preset.maxTrackPoints,
    maxCoursePoints: preset.maxCoursePoints,
    courseNameChars: preset.courseNameChars,
    pointNameChars: preset.pointNameChars,
  };
}

/** The dialog's fields when a brand is first picked on this device. */
export function watchPrefsForBrand(brand: WatchBrandId, previous?: WatchExportPrefs): WatchExportPrefs {
  const formats = WATCH_BRANDS[brand].formats;
  return {
    ...previous,
    brand,
    budget: presetBudget(brand),
    format: previous && formats.includes(previous.format) ? previous.format : formats[0],
    excludeTypes: previous ? previous.excludeTypes : [...DEFAULT_EXCLUDED_WAYPOINT_TYPES],
  };
}

const BUDGET_KEYS = ['maxTrackPoints', 'maxCoursePoints', 'courseNameChars', 'pointNameChars'] as const;

/** Stored preferences the dialog could have written, or undefined (storage is untrusted). */
export function usableWatchPrefs(value: unknown): WatchExportPrefs | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const obj = value as Record<string, unknown>;
  if (!isWatchBrandId(obj.brand)) return undefined;
  const stored = (typeof obj.budget === 'object' && obj.budget !== null ? obj.budget : {}) as Record<string, unknown>;
  const budget = presetBudget(obj.brand);
  for (const key of BUDGET_KEYS) {
    const n = stored[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) budget[key] = Math.floor(n);
  }
  const formats = WATCH_BRANDS[obj.brand].formats;
  const prefs: WatchExportPrefs = {
    brand: obj.brand,
    budget,
    format: formats.includes(obj.format as WatchFormat) ? (obj.format as WatchFormat) : formats[0],
    excludeTypes: Array.isArray(obj.excludeTypes)
      ? obj.excludeTypes.filter((t): t is string => typeof t === 'string')
      : [...DEFAULT_EXCLUDED_WAYPOINT_TYPES],
  };
  if (typeof obj.asciiNames === 'boolean') prefs.asciiNames = obj.asciiNames;
  if (typeof obj.paceKmh === 'number' && Number.isFinite(obj.paceKmh) && obj.paceKmh > 0) prefs.paceKmh = obj.paceKmh;
  if (obj.paceModel === 'flat' || obj.paceModel === 'climb') prefs.paceModel = obj.paceModel;
  return prefs;
}

const WATCH_PREFS_KEY = 'tracknotes:watch-export';

/** This device's watch fields, or undefined when no brand has been picked here (or storage is unavailable). */
export function loadWatchPrefs(): WatchExportPrefs | undefined {
  try {
    const raw = localStorage.getItem(WATCH_PREFS_KEY);
    return raw ? usableWatchPrefs(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

/** Keep the watch fields for this device. A storage failure is swallowed: the dialog still works for the visit. */
export function saveWatchPrefs(prefs: WatchExportPrefs): void {
  try {
    localStorage.setItem(WATCH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}
