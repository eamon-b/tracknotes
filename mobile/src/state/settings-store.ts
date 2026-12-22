/**
 * App-wide user settings, persisted across launches.
 *
 * What lives here:
 *  - `units` — km vs mi, the global distance-display preference.
 *  - `perTrailDirection` — the chosen hiking direction for each guide
 *    ('default' | 'reversed'), keyed by trail id. A guide's direction
 *    can be flipped; the guide shell re-applies this via
 *    `createReversedTrail` whenever it changes.
 *  - `poiFilter` — which OpenStreetMap points of interest to draw. One global
 *    state, not per trail: it is the phone's twin of the web page's
 *    `localStorage` filter, and a walker who has turned transport POIs off
 *    means it everywhere.
 *  - `gpsOnGuideOpen` — whether opening a guide starts the foreground GPS
 *    watch by itself. Off until the hiker taps "Show my location"; turning
 *    location off in a guide clears it again. GPS is opt-in, never a side
 *    effect of having once granted the OS permission.
 *  - `showResupplyLegs` — whether the guide map draws the resupply legs
 *    (the layers sheet's switch). Off until the hiker turns it on: the
 *    coloured bands are a planning view, not how the trail is drawn.
 *  - `nzBasemap` — the background map on a New Zealand guide: OpenFreeMap
 *    (`'default'`) or NZ Topo50 (the layers sheet's "Background map"). One
 *    value for every NZ guide, as the website's one localStorage key is; a
 *    display preference of this phone, never part of a synced plan.
 *  - `basemap` — the same choice on every other guide: the standard map, LiDAR
 *    relief, the bush map where there is one or, in Australia, vegetation cover.
 *  - `currentTrailId` — the guide the walker is on right now, or null. My
 *    Guides lists it first, and a fresh launch opens straight into it, so a
 *    walker mid-trail is not scrolling past every other trail each time.
 *
 * Persistence uses zustand's `persist` middleware backed by AsyncStorage.
 * Only the data fields are persisted (see `partialize`); action functions are
 * re-created on each launch.
 */

import {
  defaultPoiFilterState,
  normalisePoiFilterState,
  type PoiFilterState,
} from '@lib/poi-display';
import type { TrailPOICategory } from '@lib/trail-types';
import type { MapBasemap } from '../features/map/map-style';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export type Units = 'km' | 'mi';
export type Direction = 'default' | 'reversed';

export interface SettingsState {
  units: Units;
  /** Chosen direction per trail id; absent entry means 'default'. */
  perTrailDirection: Record<string, Direction>;
  /** Master switch + per-category switches for OSM points of interest. */
  poiFilter: PoiFilterState;
  /** Start GPS when a guide opens (the hiker's last on/off choice). */
  gpsOnGuideOpen: boolean;
  /** The trail being hiked now, or null when none is chosen. */
  currentTrailId: string | null;
  /** Draw the resupply legs on the guide map (the layers sheet's switch). */
  showResupplyLegs: boolean;
  /** Background map on a New Zealand guide (the layers sheet's choice). */
  nzBasemap: MapBasemap;
  /** Background map on every other guide. */
  basemap: MapBasemap;

  setUnits: (units: Units) => void;
  setDirection: (trailId: string, direction: Direction) => void;
  toggleDirection: (trailId: string) => void;
  /** Forget a trail's direction (its guide left the phone). */
  clearDirection: (trailId: string) => void;
  setPoiEnabled: (enabled: boolean) => void;
  setPoiCategory: (category: TrailPOICategory, visible: boolean) => void;
  setGpsOnGuideOpen: (on: boolean) => void;
  setShowResupplyLegs: (on: boolean) => void;
  setNzBasemap: (basemap: MapBasemap) => void;
  setBasemap: (basemap: MapBasemap) => void;
  /** Mark a trail as the one being hiked now; null clears it. */
  setCurrentTrail: (trailId: string | null) => void;
  /** Clear the current trail only if it is `trailId` (e.g. that guide was deleted). */
  clearCurrentTrailIf: (trailId: string) => void;
  /** Imperative read (non-reactive). Components should select the field. */
  getDirection: (trailId: string) => Direction;
}

/** A saved background map, or the default when it is not one of `choices`. */
function knownBasemap(saved: unknown, choices: MapBasemap[]): MapBasemap {
  return choices.find((choice) => choice === saved) ?? 'default';
}

export const useSettingsStore = create<SettingsState>()(
  persist(
    (set, get) => ({
      units: 'km',
      perTrailDirection: {},
      poiFilter: defaultPoiFilterState(),
      gpsOnGuideOpen: false,
      currentTrailId: null,
      showResupplyLegs: false,
      nzBasemap: 'default',
      basemap: 'default',

      setUnits: (units) => set({ units }),

      setDirection: (trailId, direction) =>
        set((s) => ({
          perTrailDirection: { ...s.perTrailDirection, [trailId]: direction },
        })),

      toggleDirection: (trailId) =>
        set((s) => {
          const current = s.perTrailDirection[trailId] ?? 'default';
          return {
            perTrailDirection: {
              ...s.perTrailDirection,
              [trailId]: current === 'default' ? 'reversed' : 'default',
            },
          };
        }),

      clearDirection: (trailId) =>
        set((s) => {
          if (!(trailId in s.perTrailDirection)) return s;
          const perTrailDirection = { ...s.perTrailDirection };
          delete perTrailDirection[trailId];
          return { perTrailDirection };
        }),

      setPoiEnabled: (enabled) => set((s) => ({ poiFilter: { ...s.poiFilter, enabled } })),

      setPoiCategory: (category, visible) =>
        set((s) => ({
          poiFilter: {
            ...s.poiFilter,
            categories: { ...s.poiFilter.categories, [category]: visible },
          },
        })),

      setGpsOnGuideOpen: (gpsOnGuideOpen) => set({ gpsOnGuideOpen }),
      setShowResupplyLegs: (showResupplyLegs) => set({ showResupplyLegs }),
      setNzBasemap: (nzBasemap) => set({ nzBasemap }),
      setBasemap: (basemap) => set({ basemap }),
      setCurrentTrail: (trailId) => set({ currentTrailId: trailId }),

      clearCurrentTrailIf: (trailId) =>
        set((s) => (s.currentTrailId === trailId ? { currentTrailId: null } : s)),

      getDirection: (trailId) => get().perTrailDirection[trailId] ?? 'default',
    }),
    {
      name: 'tracknotes:settings',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (s) => ({
        units: s.units,
        perTrailDirection: s.perTrailDirection,
        poiFilter: s.poiFilter,
        gpsOnGuideOpen: s.gpsOnGuideOpen,
        currentTrailId: s.currentTrailId,
        showResupplyLegs: s.showResupplyLegs,
        nzBasemap: s.nzBasemap,
        basemap: s.basemap,
      }),
      // A blob written by an older build knows nothing about categories added
      // since, and a corrupted one knows nothing at all; normalising on the way
      // in means neither can leave the store without a usable filter.
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<SettingsState>;
        return {
          ...current,
          ...saved,
          poiFilter: normalisePoiFilterState(saved.poiFilter),
          gpsOnGuideOpen: saved.gpsOnGuideOpen === true,
          currentTrailId: typeof saved.currentTrailId === 'string' ? saved.currentTrailId : null,
          showResupplyLegs: saved.showResupplyLegs === true,
          // Anything but a choice that store offers (an older build's blob, or a
          // value a later build added) reads as the default map.
          nzBasemap: knownBasemap(saved.nzBasemap, ['nz-topo50', 'relief', 'bush']),
          basemap: knownBasemap(saved.basemap, ['relief', 'vegetation', 'bush']),
        };
      },
    },
  ),
);

/** Reactive selector for the POI filter, the one state every POI surface reads. */
export function selectPoiFilter(s: SettingsState): PoiFilterState {
  return s.poiFilter;
}

/** Reactive selector helper for a single trail's direction. */
export function selectDirection(trailId: string) {
  return (s: SettingsState): Direction => s.perTrailDirection[trailId] ?? 'default';
}
