/**
 * The "For your watch" screen's settings, as both platforms keep them: the
 * watch brand, the figures in the budget fields, the type checklist and the
 * format. They describe the hiker's watch, not a trail and not the plan, so
 * each platform stores one set per device and never in the synced
 * `PlanDocument`: the web under its own `tracknotes:watch-export` storage key,
 * the phone in `plan-inputs-store` outside `byTrail`.
 *
 * Nothing here is a default the hiker cannot see: a brand's preset is only the
 * initial value of fields the screen shows and lets them change, and there are
 * no settings at all until a brand is picked (the brand is never guessed).
 */

import { WATCH_BRANDS, isWatchBrandId, type WatchBrandId } from './watch-brands';
import { WATCH_BUDGET_KEYS, usableWatchBudget, type WatchBudget, type WatchFormat } from './watch-export';
import { DEFAULT_EXCLUDED_WAYPOINT_TYPES, WATCH_PRESETS } from './watch-route';

export interface WatchExportPrefs {
  brand: WatchBrandId;
  /** The figures in the budget fields: the brand's preset when it is picked, then whatever the hiker typed. */
  budget: WatchBudget;
  /** Waypoint types left out: the checklist, unticked. */
  excludeTypes: string[];
  format: WatchFormat;
}

/** The budget fields' initial values for a brand: its `WATCH_PRESETS` row. */
export function watchBudgetFor(brand: WatchBrandId): WatchBudget {
  const preset = WATCH_PRESETS[WATCH_BRANDS[brand].preset];
  return {
    maxTrackPoints: preset.maxTrackPoints,
    maxCoursePoints: preset.maxCoursePoints,
    courseNameChars: preset.courseNameChars,
    pointNameChars: preset.pointNameChars,
  };
}

/**
 * The settings after the hiker picks `brand`. The budget fields are refilled
 * from the brand's preset (they are that brand's figures), the format falls
 * back to the brand's first when it does not take the current one, and the
 * type checklist is kept. Picking the brand already held changes nothing.
 */
export function watchPrefsForBrand(brand: WatchBrandId, current?: WatchExportPrefs | null): WatchExportPrefs {
  if (current && current.brand === brand) return current;
  const formats = WATCH_BRANDS[brand].formats;
  return {
    brand,
    budget: watchBudgetFor(brand),
    excludeTypes: current ? [...current.excludeTypes] : [...DEFAULT_EXCLUDED_WAYPOINT_TYPES],
    format: current && formats.includes(current.format) ? current.format : formats[0],
  };
}

/**
 * Stored settings made safe to use: whatever was read back from storage, from
 * an older build, or edited by hand. Null without a known brand (the screen
 * then asks for one). A budget figure the field cannot hold becomes the
 * brand's preset figure, a format the brand does not take becomes its first,
 * and the checklist keeps its strings (trimmed, lower-cased, once each) or,
 * when it is no list at all, starts from `DEFAULT_EXCLUDED_WAYPOINT_TYPES`.
 */
export function sanitiseWatchExportPrefs(raw: unknown): WatchExportPrefs | null {
  if (!raw || typeof raw !== 'object') return null;
  const stored = raw as { brand?: unknown; budget?: unknown; excludeTypes?: unknown; format?: unknown };
  if (!isWatchBrandId(stored.brand)) return null;
  const brand = stored.brand;

  const budget = watchBudgetFor(brand);
  const storedBudget: Record<string, unknown> =
    stored.budget && typeof stored.budget === 'object' ? (stored.budget as Record<string, unknown>) : {};
  for (const key of WATCH_BUDGET_KEYS) {
    const value = storedBudget[key];
    if (usableWatchBudget(key, value)) budget[key] = value;
  }

  let excludeTypes: string[] = [...DEFAULT_EXCLUDED_WAYPOINT_TYPES];
  if (Array.isArray(stored.excludeTypes)) {
    const seen = new Set<string>();
    for (const type of stored.excludeTypes) {
      if (typeof type !== 'string') continue;
      const clean = type.trim().toLowerCase();
      if (clean) seen.add(clean);
    }
    excludeTypes = [...seen];
  }

  const formats = WATCH_BRANDS[brand].formats;
  const format = formats.find(f => f === stored.format) ?? formats[0];
  return { brand, budget, excludeTypes, format };
}
