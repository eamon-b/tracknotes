/**
 * The hiker's breadcrumb and off-route alert choices, kept on this device
 * (AsyncStorage), never in a synced document.
 *
 *  - `autoRecordByTrail`: the two automatic triggers, turned on PER TRAIL.
 *    Off on every trail until the hiker turns one on for that trail; turning
 *    it on for one trail never turns it on for another. Only a trail with a
 *    trigger on may use background location to watch for it (while its guide
 *    has location on); on every other trail nothing runs in the background.
 *  - `backOnTrailMinutes`: how long back on the trail before a recording that
 *    stops that way stops. A hiker input; the default is only the visible,
 *    editable starting value of the field.
 *  - `offRouteAlertM`: the distance from the trail that sets off an off-route
 *    alert, or null when alerts are off (the default). Turning alerts on
 *    fills the field with `DEFAULT_OFF_ROUTE_ALERT_M`, which the hiker can
 *    change.
 *  - `backgroundExplained`: the hiker has seen the background-location
 *    explanation, so the app does not show it before every recording.
 *
 * Kept out of `settings-store` so the breadcrumb feature's fields can change
 * without touching the store every screen reads.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/** The back-on-trail field's starting value, in minutes. */
export const DEFAULT_BACK_ON_TRAIL_MINUTES = 10;
/** The off-route alert field's starting value, in metres, when turned on. */
export const DEFAULT_OFF_ROUTE_ALERT_M = 100;

export type AutoTriggerKind = 'offTrail' | 'offTrackSections';

/** One trail's automatic triggers, with its name for the list of trails. */
export interface TrailAutoRecord {
  name: string;
  offTrail: boolean;
  offTrackSections: boolean;
}

export const NO_AUTO_RECORD: Readonly<Omit<TrailAutoRecord, 'name'>> = {
  offTrail: false,
  offTrackSections: false,
};

export interface BreadcrumbSettingsState {
  autoRecordByTrail: Record<string, TrailAutoRecord>;
  backOnTrailMinutes: number;
  offRouteAlertM: number | null;
  backgroundExplained: boolean;

  /** Turn one trigger on or off for one trail. */
  setAutoRecord: (trailId: string, trailName: string, kind: AutoTriggerKind, on: boolean) => void;
  /** Turn both triggers off for one trail. */
  clearAutoRecord: (trailId: string) => void;
  setBackOnTrailMinutes: (minutes: number) => void;
  setOffRouteAlertM: (metres: number | null) => void;
  setBackgroundExplained: (seen: boolean) => void;
}

/** A trail's triggers (both off when it has no entry). */
export function autoRecordFor(
  state: Pick<BreadcrumbSettingsState, 'autoRecordByTrail'>,
  trailId: string,
): Omit<TrailAutoRecord, 'name'> {
  const entry = state.autoRecordByTrail[trailId];
  return entry
    ? { offTrail: entry.offTrail, offTrackSections: entry.offTrackSections }
    : NO_AUTO_RECORD;
}

function positiveOr<T>(value: unknown, fallback: T): number | T {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Keep only well-formed entries with a trigger on. */
function normaliseByTrail(raw: unknown): Record<string, TrailAutoRecord> {
  const out: Record<string, TrailAutoRecord> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const e = v as Record<string, unknown>;
    const offTrail = e.offTrail === true;
    const offTrackSections = e.offTrackSections === true;
    if (!offTrail && !offTrackSections) continue;
    out[id] = { name: typeof e.name === 'string' ? e.name : id, offTrail, offTrackSections };
  }
  return out;
}

export const useBreadcrumbSettingsStore = create<BreadcrumbSettingsState>()(
  persist(
    (set) => ({
      autoRecordByTrail: {},
      backOnTrailMinutes: DEFAULT_BACK_ON_TRAIL_MINUTES,
      offRouteAlertM: null,
      backgroundExplained: false,

      setAutoRecord: (trailId, trailName, kind, on) =>
        set((s) => {
          const current = s.autoRecordByTrail[trailId] ?? { name: trailName, ...NO_AUTO_RECORD };
          const next = { ...current, name: trailName, [kind]: on };
          const byTrail = { ...s.autoRecordByTrail };
          if (next.offTrail || next.offTrackSections) byTrail[trailId] = next;
          else delete byTrail[trailId];
          return { autoRecordByTrail: byTrail };
        }),
      clearAutoRecord: (trailId) =>
        set((s) => {
          if (!(trailId in s.autoRecordByTrail)) return s;
          const byTrail = { ...s.autoRecordByTrail };
          delete byTrail[trailId];
          return { autoRecordByTrail: byTrail };
        }),
      setBackOnTrailMinutes: (minutes) =>
        set((s) => ({ backOnTrailMinutes: positiveOr(minutes, s.backOnTrailMinutes) })),
      setOffRouteAlertM: (metres) =>
        set((s) => ({
          offRouteAlertM: metres === null ? null : positiveOr(metres, s.offRouteAlertM),
        })),
      setBackgroundExplained: (backgroundExplained) => set({ backgroundExplained }),
    }),
    {
      name: 'tracknotes:breadcrumb-settings',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({
        autoRecordByTrail: s.autoRecordByTrail,
        backOnTrailMinutes: s.backOnTrailMinutes,
        offRouteAlertM: s.offRouteAlertM,
        backgroundExplained: s.backgroundExplained,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<BreadcrumbSettingsState>;
        return {
          ...current,
          autoRecordByTrail: normaliseByTrail(saved.autoRecordByTrail),
          backOnTrailMinutes: positiveOr(saved.backOnTrailMinutes, DEFAULT_BACK_ON_TRAIL_MINUTES),
          offRouteAlertM: positiveOr(saved.offRouteAlertM, null),
          backgroundExplained: saved.backgroundExplained === true,
        };
      },
    },
  ),
);
