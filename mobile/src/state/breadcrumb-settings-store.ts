/**
 * The hiker's breadcrumb and off-route alert choices, kept on this device
 * (AsyncStorage), never in a synced document.
 *
 *  - `autoRecordOffTrail` / `autoRecordOffTrackSections`: the two automatic
 *    triggers. Off until the hiker turns them on.
 *  - `backOnTrailMinutes`: how long back on the trail before a recording that
 *    stops that way stops. A hiker input; the default is only the visible,
 *    editable starting value of the field.
 *  - `offRouteAlertM`: the distance from the trail that sets off an off-route
 *    alert, or null when alerts are off. Again the hiker's figure: turning
 *    alerts on fills the field with `DEFAULT_OFF_ROUTE_ALERT_M`, which they
 *    can change.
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
/** The off-route alert field's starting value, in metres. */
export const DEFAULT_OFF_ROUTE_ALERT_M = 100;

export interface BreadcrumbSettingsState {
  autoRecordOffTrail: boolean;
  autoRecordOffTrackSections: boolean;
  backOnTrailMinutes: number;
  offRouteAlertM: number | null;
  backgroundExplained: boolean;

  setAutoRecordOffTrail: (on: boolean) => void;
  setAutoRecordOffTrackSections: (on: boolean) => void;
  setBackOnTrailMinutes: (minutes: number) => void;
  setOffRouteAlertM: (metres: number | null) => void;
  setBackgroundExplained: (seen: boolean) => void;
}

function positiveOr<T>(value: unknown, fallback: T): number | T {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
}

export const useBreadcrumbSettingsStore = create<BreadcrumbSettingsState>()(
  persist(
    (set) => ({
      autoRecordOffTrail: false,
      autoRecordOffTrackSections: false,
      backOnTrailMinutes: DEFAULT_BACK_ON_TRAIL_MINUTES,
      offRouteAlertM: null,
      backgroundExplained: false,

      setAutoRecordOffTrail: (autoRecordOffTrail) => set({ autoRecordOffTrail }),
      setAutoRecordOffTrackSections: (autoRecordOffTrackSections) =>
        set({ autoRecordOffTrackSections }),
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
        autoRecordOffTrail: s.autoRecordOffTrail,
        autoRecordOffTrackSections: s.autoRecordOffTrackSections,
        backOnTrailMinutes: s.backOnTrailMinutes,
        offRouteAlertM: s.offRouteAlertM,
        backgroundExplained: s.backgroundExplained,
      }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<BreadcrumbSettingsState>;
        return {
          ...current,
          autoRecordOffTrail: saved.autoRecordOffTrail === true,
          autoRecordOffTrackSections: saved.autoRecordOffTrackSections === true,
          backOnTrailMinutes: positiveOr(saved.backOnTrailMinutes, DEFAULT_BACK_ON_TRAIL_MINUTES),
          offRouteAlertM: positiveOr(saved.offRouteAlertM, null),
          backgroundExplained: saved.backgroundExplained === true,
        };
      },
    },
  ),
);
