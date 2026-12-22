/**
 * Today's plan for the open guide — the hook over `today-plan.ts`.
 *
 * Reads the plan at a glance (`use-plan-glance`: the saved plan's days over the
 * route it walks) and picks out the day dated today. The date is the phone's
 * local one, re-read at local midnight and whenever the app comes back to the
 * foreground, so a guide left open overnight moves on to the next day.
 *
 * The day's OSM points of interest come through the guide's one POI filter
 * (`usePoiFilter`, the map's layers sheet and the Today screen's chips edit
 * it), so the list, the map and the planner agree on which kinds are shown.
 */

import { useEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import { visiblePois } from '@lib/poi-display';
import type { ComputedDay, PlanStop } from '@lib/plan-types';
import type { TrailPOI } from '@lib/trail-types';
import type { TrailJson } from '../../services/trail-assets';
import { usePoiFilter } from '../guide/use-visible-pois';
import {
  localIsoDate,
  msUntilLocalMidnight,
  todayEntries,
  todayPlan,
  todayPois,
  todayRows,
  type TodayEntry,
  type TodayPlan,
  type TodayRow,
} from './today-plan';
import { stopAtActiveKm } from './plan-stops';
import { planGlance } from './plan-glance';
import { usePlanBasis, usePlanGlance } from './use-plan-glance';

export interface TodayPlanState {
  /** Today's day of the plan, or null when the plan has none for today. */
  today: TodayPlan | null;
  /** The walking day's rows; empty on a rest day or with no plan for today. */
  rows: TodayRow[];
  /** The rows with the POIs the filter shows among them, in walking order. */
  entries: TodayEntry[];
  /** Every POI along the walking day, unfiltered — what the filter chips count. */
  pois: TrailPOI[];
  /** The stop tonight is at (or a rest day is spent at), with its note and booking. */
  stop: PlanStop | undefined;
  /** Today's date, `YYYY-MM-DD`. */
  date: string;
  /** The route the rows are measured on. */
  trail: TrailJson;
  /** False until the plan has a start date — without one no day has a date. */
  hasStartDate: boolean;
  /** False until the plan has a stop. */
  hasStops: boolean;
}

/**
 * The local date, refreshed at local midnight and on every return to the
 * foreground (a timer can fire late, or not at all, while the app is in the
 * background).
 */
export function useLocalDate(): string {
  const [date, setDate] = useState(() => localIsoDate(new Date()));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (status) => {
      if (status === 'active') setDate(localIsoDate(new Date()));
    });
    return () => sub.remove();
  }, []);
  // Bumped by every firing, so a timer that fires early (the date has not
  // changed yet) still arms the next one.
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setTimeout(
      () => {
        setDate(localIsoDate(new Date()));
        setTick((t) => t + 1);
      },
      msUntilLocalMidnight(new Date()) + 1000,
    );
    return () => clearTimeout(timer);
  }, [date, tick]);
  return date;
}

/**
 * One day's rows, and the POIs among them through the guide's filter, on
 * `trail` (the route the plan walks). Empty for no day. Shared by the Today
 * screen and the Day screen the Plan screen's day cards open.
 */
export function useDayEntries(
  trail: TrailJson,
  day: ComputedDay | null,
): { rows: TodayRow[]; entries: TodayEntry[]; pois: TrailPOI[] } {
  const filter = usePoiFilter();
  const rows = useMemo(() => (day ? todayRows(trail, day) : []), [trail, day]);
  const pois = useMemo(() => (day ? todayPois(trail, day) : []), [trail, day]);
  const entries = useMemo(
    () => (day ? todayEntries(rows, visiblePois(pois, filter), day) : []),
    [rows, pois, filter, day],
  );
  return { rows, entries, pois };
}

export function useTodayPlan(): TodayPlanState {
  const glance = usePlanGlance();
  const date = useLocalDate();
  const today = useMemo(() => todayPlan(glance, date, glance.plan.startDate), [glance, date]);
  const walk = today?.kind === 'walk' ? today.day : null;
  const { rows, entries, pois } = useDayEntries(glance.trail, walk);
  return useMemo(() => {
    return {
      today,
      stop:
        today && today.kind !== 'start-rest'
          ? stopAtActiveKm(
              glance.plan,
              today.day.endKm,
              glance.options.direction,
              glance.trail.track.totalDistance,
            )
          : undefined,
      rows,
      entries,
      pois,
      date,
      trail: glance.trail,
      hasStartDate: glance.plan.startDate !== null,
      hasStops: glance.hasStops,
    };
  }, [today, rows, entries, pois, date, glance]);
}

/**
 * Whether the plan has a day (walking or rest) dated today — `useTodayPlan`'s
 * `today !== null` without the day's rows, POIs and filter, for the guide
 * header's button. Before the start date, or with none, it answers without
 * working out the days at all.
 */
export function useHasPlanToday(): boolean {
  const { plan, options, trail } = usePlanBasis();
  const date = useLocalDate();
  return useMemo(() => {
    const start = plan.startDate;
    // Every day is dated from the start date on, so nothing is today before it.
    if (!start || date < start) return false;
    return todayPlan(planGlance(trail, plan, options), date, start) !== null;
  }, [plan, options, trail, date]);
}
