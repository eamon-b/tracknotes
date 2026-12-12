/**
 * Remembers the hiker's plan *preferences* per trail: daily hours, pace and the
 * planning thresholds (dry stretch, food per day, long carry).
 *
 * These are device-local by design — they are how fast this hiker walks, how
 * much they eat and how far they will carry water, not part of the plan a
 * browser and a phone share (the web keeps its own in `PlanUiPrefs`, and a
 * shared plan is read against the reader's figures) — which is exactly why the
 * resupply selection is no longer among them: it is the same choice the web
 * writes into the synced `PlanDocument`, so it lives there now
 * (`use-planned-resupply.ts`). `resupplyStops` survives here READ-ONLY, as the
 * fallback for a selection made before that build, and is dropped by Reset.
 *
 * Deliberately does NOT persist the section start/end km. Those live in
 * direction-applied km space, which flips meaning when the guide direction is
 * reversed — persisting them would silently mis-restore a section after a flip.
 * The section is therefore local component state that defaults to the full
 * trail on every open (and recomputes correctly on a direction flip). Pace,
 * hours and thresholds are direction-independent, so they persist safely.
 *
 * The store also keeps the "For your watch" screen's settings (`watch`): the
 * watch brand and the figures in that screen's fields. They are the hiker's
 * device, not a trail's and not the plan's, so there is one set per phone,
 * outside `byTrail`, and never in the synced `PlanDocument`.
 *
 * Same zustand + AsyncStorage idiom as the settings store.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { PACE_KMH, type Pace } from './plan-adapters';
import {
  DEFAULT_PLAN_THRESHOLDS,
  PLAN_THRESHOLD_KEYS,
  clampPlanThreshold,
  usablePlanThreshold,
  type PlanThresholds,
} from '@lib/plan-types';
import { WATCH_BRANDS, type WatchBrandId } from '@lib/watch-brands';
import { usableWatchBudget, type WatchBudget, type WatchFormat } from '@lib/watch-export';
import {
  sanitiseWatchExportPrefs,
  watchPrefsForBrand,
  type WatchExportPrefs,
} from '@lib/watch-prefs';
import { isSuggestPrefs, type SuggestPrefs } from './plan-suggest';

/** Persisted, direction-independent plan preferences. */
export interface PlanPrefs extends PlanThresholds {
  dailyHours: number;
  pace: Pace;
  /**
   * Legacy: waypoint ids of the resupply options the hiker ticked, in trail
   * order. Nothing writes this any more — the selection is a field of the
   * synced plan document — but a phone updated from an older build still holds
   * one here, and it is read whenever the document has none.
   *
   * Absent means no plan has been made: the legs card falls back to every
   * option, and *nothing* is highlighted as planned. An explicit `[]` is a
   * plan with nothing in it, which is a different thing — so this field is
   * deliberately missing from DEFAULT_PREFS rather than defaulting to a list.
   */
  resupplyStops?: string[];
  /**
   * How the "Next days" card suggests stops. Absent until the hiker first
   * changes one of its inputs; the card derives its initial values from the
   * pace and hours above (`plan-suggest.ts` `defaultSuggestPrefs`), so every
   * figure it starts from is one the hiker already chose.
   */
  suggest?: SuggestPrefs;
}

export const DEFAULT_PREFS: PlanPrefs = {
  dailyHours: 8,
  pace: 'average',
  ...DEFAULT_PLAN_THRESHOLDS,
};

/** Daily-hours bounds for the stepper. */
export const MIN_DAILY_HOURS = 3;
export const MAX_DAILY_HOURS = 16;

export interface PlanInputsState {
  /** Per-trail preferences; absent entry means DEFAULT_PREFS. */
  byTrail: Record<string, PlanPrefs>;
  /**
   * The "For your watch" screen's settings (`@lib/watch-prefs`), one set per
   * phone; absent until the hiker picks a brand, which is never guessed.
   */
  watch?: WatchExportPrefs;
  /** Pick the watch brand (`watchPrefsForBrand`: budget refilled, checklist kept). */
  setWatchBrand: (brand: WatchBrandId) => void;
  /** Set one budget field; ignored without a brand or for a figure the field cannot hold. */
  setWatchBudget: (key: keyof WatchBudget, value: number) => void;
  setWatchExcludeTypes: (types: readonly string[]) => void;
  /** Set the format; ignored when the brand does not take it. */
  setWatchFormat: (format: WatchFormat) => void;
  setDailyHours: (trailId: string, hours: number) => void;
  setPace: (trailId: string, pace: Pace) => void;
  /** Set one planning threshold, clamped into its input's range. */
  setThreshold: (trailId: string, key: keyof PlanThresholds, value: number) => void;
  /** Store the "Next days" card's inputs (the whole object — the card owns its shape). */
  setSuggestPrefs: (trailId: string, suggest: SuggestPrefs) => void;
  /**
   * Drop the legacy selection (see PlanPrefs.resupplyStops). Called by the
   * picker's Reset alongside clearing the document's own field, so a
   * pre-document selection cannot come back as the fallback.
   */
  clearResupplyStops: (trailId: string) => void;
  /**
   * Forget a trail's prefs entirely. Called when an imported trail or a
   * community route is removed (`services/local-trail-data`
   * `deleteLocalTrailData`) so the persisted blob doesn't accumulate entries
   * for trails that no longer exist. No-op for an unknown id.
   */
  clearTrail: (trailId: string) => void;
}

/** Persisted map shape (what `partialize` writes / `migrate` returns). */
type PersistedPlanInputs = Pick<PlanInputsState, 'byTrail' | 'watch'>;

/**
 * Migrate persisted state across schema versions. Anything absent, non-object,
 * or missing a well-formed `byTrail` collapses to an empty map — a sane default
 * that simply falls every trail back to DEFAULT_PREFS. Field-level back-fill of
 * an individual PlanPrefs (e.g. a field added in a future version) is handled in
 * `selectPrefs`, so this only has to guarantee the map's SHAPE, not per-entry
 * completeness. Exported so it can be unit-tested directly.
 */
export function migratePlanInputs(persisted: unknown, _version: number): PersistedPlanInputs {
  if (!persisted || typeof persisted !== 'object') return { byTrail: {} };
  const { byTrail, watch } = persisted as Partial<PlanInputsState>;
  return {
    byTrail: byTrail && typeof byTrail === 'object' ? byTrail : {},
    // Carried as stored; `selectWatchPrefs` is what scrubs it.
    ...(watch && typeof watch === 'object' ? { watch } : {}),
  };
}

export const usePlanInputsStore = create<PlanInputsState>()(
  persist(
    (set) => ({
      byTrail: {},
      setDailyHours: (trailId, hours) =>
        set((s) => ({
          byTrail: {
            ...s.byTrail,
            [trailId]: {
              ...(s.byTrail[trailId] ?? DEFAULT_PREFS),
              dailyHours: clampHours(hours),
            },
          },
        })),
      setPace: (trailId, pace) =>
        set((s) => ({
          byTrail: {
            ...s.byTrail,
            [trailId]: { ...(s.byTrail[trailId] ?? DEFAULT_PREFS), pace },
          },
        })),
      setThreshold: (trailId, key, value) =>
        set((s) => ({
          byTrail: {
            ...s.byTrail,
            [trailId]: {
              ...(s.byTrail[trailId] ?? DEFAULT_PREFS),
              [key]: clampPlanThreshold(key, value),
            },
          },
        })),
      setSuggestPrefs: (trailId, suggest) =>
        set((s) => ({
          byTrail: {
            ...s.byTrail,
            [trailId]: { ...(s.byTrail[trailId] ?? DEFAULT_PREFS), suggest },
          },
        })),
      clearResupplyStops: (trailId) =>
        set((s) => {
          const stored = s.byTrail[trailId];
          if (!stored || stored.resupplyStops === undefined) return s;
          // Drop the field, keep pace/hours — this is "unplan", not "reset".
          const { resupplyStops: _dropped, ...rest } = stored;
          return { byTrail: { ...s.byTrail, [trailId]: rest } };
        }),
      clearTrail: (trailId) =>
        set((s) => {
          if (!(trailId in s.byTrail)) return s;
          // Omit the key rather than setting undefined — `partialize` writes
          // `byTrail` verbatim, and an undefined value would serialise away
          // anyway; dropping it keeps in-memory and persisted state identical.
          const next = { ...s.byTrail };
          delete next[trailId];
          return { byTrail: next };
        }),
      setWatchBrand: (brand) =>
        set((s) => {
          const current = selectWatchPrefs(s);
          const next = watchPrefsForBrand(brand, current);
          return next === current ? s : { watch: next };
        }),
      setWatchBudget: (key, value) =>
        set((s) => {
          const current = selectWatchPrefs(s);
          if (!current || !usableWatchBudget(key, value)) return s;
          return { watch: { ...current, budget: { ...current.budget, [key]: value } } };
        }),
      setWatchExcludeTypes: (types) =>
        set((s) => {
          const current = selectWatchPrefs(s);
          return current ? { watch: { ...current, excludeTypes: [...types] } } : s;
        }),
      setWatchFormat: (format) =>
        set((s) => {
          const current = selectWatchPrefs(s);
          if (!current || !WATCH_BRANDS[current.brand].formats.includes(format)) return s;
          return { watch: { ...current, format } };
        }),
    }),
    {
      name: 'tracknotes:plan-inputs',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({ byTrail: s.byTrail, ...(s.watch ? { watch: s.watch } : {}) }),
      version: 1,
      migrate: migratePlanInputs,
      // Accepted tradeoff: no hydration gate. On cold start the store renders
      // DEFAULT_PREFS for one frame before AsyncStorage rehydrates, so a
      // customised pace/hours can flash to defaults briefly. The plan is a live
      // recompute with no side effects, so the flash is harmless and not worth a
      // loading state.
    },
  ),
);

/** Clamp daily hours to the allowed range, rounded to whole hours. */
export function clampHours(hours: number): number {
  return Math.min(MAX_DAILY_HOURS, Math.max(MIN_DAILY_HOURS, Math.round(hours)));
}

/**
 * Merged-prefs cache keyed by the STORED entry's identity. selectPrefs must
 * return a stable reference for a given stored object: zustand compares selector
 * output with Object.is, so returning a fresh `{...DEFAULT_PREFS, ...stored}`
 * on every call would flap the reference and drive useStore into an infinite
 * re-render loop. A WeakMap keyed on the stored object gives one merged result
 * per stored identity; a `set*` action produces a new stored object (spread), so
 * updates correctly miss the cache and recompute.
 */
const mergedPrefsCache = new WeakMap<PlanPrefs, PlanPrefs>();

/**
 * Reactive selector for a trail's prefs. Merges the stored entry over
 * DEFAULT_PREFS field-by-field so a PlanPrefs field added in a future version is
 * never `undefined` for an entry persisted before it existed (migrate only
 * guarantees the map shape, not per-field completeness). Returns a stable
 * reference — see `mergedPrefsCache`.
 *
 * `resupplyStops` is the one field that needs scrubbing here rather than in
 * `migrate`: it is optional, so a hand-edited or corrupt blob would otherwise
 * reach the selection surfaces as garbage. Anything that is not an array of
 * strings collapses to `undefined` — "no plan made", the safe reading. A
 * planning threshold outside its input's range falls back to DEFAULT_PREFS',
 * since the calculators throw on a figure they cannot use.
 */
export function selectPrefs(trailId: string) {
  return (s: PlanInputsState): PlanPrefs => {
    const stored = s.byTrail[trailId];
    if (!stored) return DEFAULT_PREFS;
    let merged = mergedPrefsCache.get(stored);
    if (!merged) {
      merged = { ...DEFAULT_PREFS, ...stored };
      if (merged.resupplyStops !== undefined && !isStringArray(merged.resupplyStops)) {
        delete merged.resupplyStops;
      }
      if (merged.suggest !== undefined && !isSuggestPrefs(merged.suggest)) {
        delete merged.suggest;
      }
      // A threshold the calculators would refuse goes back to the input's
      // initial value rather than reaching them.
      for (const key of PLAN_THRESHOLD_KEYS) {
        if (usablePlanThreshold(key, merged[key]) === undefined) merged[key] = DEFAULT_PREFS[key];
      }
      mergedPrefsCache.set(stored, merged);
    }
    return merged;
  };
}

const scrubbedWatchCache = new WeakMap<object, WatchExportPrefs | null>();

/**
 * The watch export settings, or null until a brand is picked. A stored blob is
 * untrusted, so it is read through `sanitiseWatchExportPrefs`. Returns a
 * stable reference per stored object (see `mergedPrefsCache`).
 */
export function selectWatchPrefs(s: Pick<PlanInputsState, 'watch'>): WatchExportPrefs | null {
  const stored: unknown = s.watch;
  if (!stored || typeof stored !== 'object') return null;
  let scrubbed = scrubbedWatchCache.get(stored);
  if (scrubbed === undefined) {
    scrubbed = sanitiseWatchExportPrefs(stored);
    scrubbedWatchCache.set(stored, scrubbed);
  }
  return scrubbed;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string');
}

/**
 * Reactive selector for a trail's Naismith base speed (km/h) — the pace preset
 * (Slow 3 / Average 4 / Fast 5) resolved to its walking speed. Used by the Hike
 * views' ETA readouts so planner and hike can never disagree about pace. Returns
 * a primitive number, so it is re-render-safe under zustand's Object.is compare.
 * A trail the hiker never gave a pace falls through DEFAULT_PREFS ('average') to
 * 4 km/h — identical to the pre-pace behaviour.
 */
export function selectPaceBaseKmh(trailId: string) {
  return (s: PlanInputsState): number => PACE_KMH[selectPrefs(trailId)(s).pace];
}
