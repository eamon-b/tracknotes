/**
 * The hiker's navigation inputs, kept on this phone: when the map calls a GPS
 * fix old or vague, and how far off the route the phone buzzes.
 *
 * These are the hiker's figures, not the app's (the "informs, never decides"
 * rule in CLAUDE.md): each has a default that is shown, and editable, in the
 * map's navigation sheet (`NavSettingsSection`), and nothing reads a figure
 * from anywhere else. Device-local like `plan-inputs-store` — how wary a
 * hiker is of an old fix is not part of any plan — and global rather than per
 * trail, because GPS behaves the same on every trail.
 *
 * Same zustand + AsyncStorage idiom as the settings store; a stored figure
 * outside its input's range falls back to the default on the way in.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export interface NavPrefs {
  /** A fix older than this many minutes is shown as stale (puck dimmed, its age said). */
  staleFixMinutes: number;
  /** A fix less certain than ± this many metres is shown as vague. */
  vagueFixMeters: number;
  /** Buzz once when this many metres off the route (foreground only). */
  offRouteBuzzMeters: number;
  /** Whether the off-route buzz is on at all. */
  offRouteBuzzOn: boolean;
}

/** The inputs' initial values, shown in the sheet where the hiker can change them. */
export const DEFAULT_NAV_PREFS: NavPrefs = {
  staleFixMinutes: 5,
  vagueFixMeters: 50,
  offRouteBuzzMeters: 100,
  // Off until the hiker turns it on: a buzz nobody asked for is a surprise.
  offRouteBuzzOn: false,
};

/** Each numeric input's range and step, used by the sheet's steppers and the clamp. */
export const NAV_PREF_LIMITS = {
  staleFixMinutes: { min: 1, max: 60, step: 1 },
  vagueFixMeters: { min: 10, max: 500, step: 10 },
  offRouteBuzzMeters: { min: 30, max: 2000, step: 10 },
} as const;

export type NavNumberPref = keyof typeof NAV_PREF_LIMITS;

/** A figure brought into its input's range, on its step. */
export function clampNavPref(key: NavNumberPref, value: number): number {
  const { min, max, step } = NAV_PREF_LIMITS[key];
  if (!Number.isFinite(value)) return DEFAULT_NAV_PREFS[key];
  const stepped = Math.round(value / step) * step;
  return Math.min(max, Math.max(min, stepped));
}

/** Persisted prefs read back: anything missing or malformed takes its default. */
export function normaliseNavPrefs(saved: unknown): NavPrefs {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<
    Record<keyof NavPrefs, unknown>
  >;
  const num = (key: NavNumberPref): number => {
    const v = s[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_NAV_PREFS[key];
    const { min, max } = NAV_PREF_LIMITS[key];
    return v < min || v > max ? DEFAULT_NAV_PREFS[key] : v;
  };
  return {
    staleFixMinutes: num('staleFixMinutes'),
    vagueFixMeters: num('vagueFixMeters'),
    offRouteBuzzMeters: num('offRouteBuzzMeters'),
    offRouteBuzzOn:
      typeof s.offRouteBuzzOn === 'boolean' ? s.offRouteBuzzOn : DEFAULT_NAV_PREFS.offRouteBuzzOn,
  };
}

interface NavPrefsState extends NavPrefs {
  setNumber: (key: NavNumberPref, value: number) => void;
  setOffRouteBuzzOn: (on: boolean) => void;
  /** Back to the defaults. */
  reset: () => void;
}

export const useNavPrefsStore = create<NavPrefsState>()(
  persist(
    (set) => ({
      ...DEFAULT_NAV_PREFS,
      setNumber: (key, value) => set({ [key]: clampNavPref(key, value) } as Partial<NavPrefs>),
      setOffRouteBuzzOn: (offRouteBuzzOn) => set({ offRouteBuzzOn }),
      reset: () => set({ ...DEFAULT_NAV_PREFS }),
    }),
    {
      name: 'tracknotes:nav-prefs',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s): NavPrefs => ({
        staleFixMinutes: s.staleFixMinutes,
        vagueFixMeters: s.vagueFixMeters,
        offRouteBuzzMeters: s.offRouteBuzzMeters,
        offRouteBuzzOn: s.offRouteBuzzOn,
      }),
      merge: (persisted, current) => ({ ...current, ...normaliseNavPrefs(persisted) }),
    },
  ),
);
