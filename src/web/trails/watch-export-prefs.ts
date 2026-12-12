/**
 * What the "For your watch" dialog remembers on this device: the watch brand
 * the hiker picked and every figure they left in its fields. One record for
 * the whole browser (`tracknotes:watch-export`), not one per trail: it
 * describes the hiker's watch, not a route, so the watch is picked once. It
 * never travels in the synced `PlanDocument`. The stretch being sent is not
 * kept at all; it is chosen each time the dialog opens.
 *
 * The shape, the brand rule and the guard on stored values are the library's
 * (`@lib/watch-prefs`, shared with the phone). The web adds two fields of its
 * own dialog: the "plain letters" tick, and the FIT pace typed on a page that
 * has no pace input.
 */

import type { WatchBrandId } from '@lib/watch-brands';
import { sanitiseWatchExportPrefs, watchPrefsForBrand, type WatchExportPrefs } from '@lib/watch-prefs';

export interface WebWatchPrefs extends WatchExportPrefs {
  /** The "plain letters in names" tick. Absent = not touched: the format's own initial value shows. */
  asciiNames?: boolean;
  /** The FIT pace, on a page with no pace input of its own (the trail page). */
  paceKmh?: number;
}

/**
 * What the FIT pace field takes, km/h. The bounds of an input, like the
 * planner's hours a day: a figure outside them is refused where it is typed
 * and dropped where it was stored, never swapped for another.
 */
export const WATCH_PACE_KMH_RANGE = { min: 0.5, max: 15 } as const;

/** Whether `value` is a pace the field takes. */
export function usableWatchPace(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= WATCH_PACE_KMH_RANGE.min &&
    value <= WATCH_PACE_KMH_RANGE.max
  );
}

/** The dialog's fields after the hiker picks `brand` (`watchPrefsForBrand`), keeping the web's own two. */
export function webWatchPrefsForBrand(brand: WatchBrandId, current?: WebWatchPrefs): WebWatchPrefs {
  const { asciiNames, paceKmh } = current ?? {};
  return {
    ...watchPrefsForBrand(brand, current),
    ...(asciiNames !== undefined ? { asciiNames } : {}),
    ...(paceKmh !== undefined ? { paceKmh } : {}),
  };
}

/** Stored preferences made safe to use, or undefined without a known brand (storage is untrusted). */
export function usableWatchPrefs(value: unknown): WebWatchPrefs | undefined {
  const prefs: WebWatchPrefs | null = sanitiseWatchExportPrefs(value);
  if (!prefs) return undefined;
  const obj = value as Record<string, unknown>;
  if (typeof obj.asciiNames === 'boolean') prefs.asciiNames = obj.asciiNames;
  if (usableWatchPace(obj.paceKmh)) prefs.paceKmh = obj.paceKmh;
  return prefs;
}

const WATCH_PREFS_KEY = 'tracknotes:watch-export';

/** This device's watch fields, or undefined when no brand has been picked here (or storage is unavailable). */
export function loadWatchPrefs(): WebWatchPrefs | undefined {
  try {
    const raw = localStorage.getItem(WATCH_PREFS_KEY);
    return raw ? usableWatchPrefs(JSON.parse(raw)) : undefined;
  } catch {
    return undefined;
  }
}

/** Keep the watch fields for this device. A storage failure is swallowed: the dialog still works for the visit. */
export function saveWatchPrefs(prefs: WebWatchPrefs): void {
  try {
    localStorage.setItem(WATCH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}
