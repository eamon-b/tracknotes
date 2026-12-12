/**
 * Two more chips for the distance strip: the next decision point ahead (a
 * junction, ford or hazard, or where an alternate or side trip leaves), and
 * the daylight left set beside the walking time to the next stop or camp.
 *
 * The daylight chip states two figures and nothing else. Whether to push on,
 * camp early or walk by headtorch is the hiker's decision (CLAUDE.md: the app
 * informs, it never decides), so no wording here says "should" or "stop". The
 * walking time is the strip's own Naismith ETA at the hiker's pace (the shared
 * `distance-calculator` over `@lib/day-calculator`), never a second estimate.
 *
 * Sunrise and sunset are instants (`@lib/sun-times`), compared with the
 * phone's clock, so no time zone is involved.
 */

import { useEffect, useMemo, useState } from 'react';
import { formatDistance, type DistanceUnit } from '@lib/format-distance';
import { nextDecisionPoint, type DecisionPoint, type DecisionVariant } from '@lib/decision-points';
import { bearingAndDistance, formatBearing, type LatLon } from '@lib/nav-geometry';
import { planToRoute, type PlannedRoute } from '@lib/plan-alternates';
import { stopsToActive, type PlanDirection } from '@lib/plan-direction';
import type { PlanDocument } from '@lib/plan-types';
import { daylightLeft, type DaylightLeft } from '@lib/sun-times';
import { routeBreakStarts } from '@lib/route-breaks';
import type { TrailJson } from '../../services/trail-assets';
import { formatEtaMinutes, tripAlongTrail } from '../../services/distance-calculator';

export interface StripChip {
  key: string;
  label: string;
  value: string;
}

const KIND_LABEL: Record<DecisionPoint['kind'], string> = {
  junction: 'Next junction',
  ford: 'Next crossing',
  hazard: 'Next hazard',
};

/** "Next junction · 1.2 km · 045° NE" (trail distance, straight-line bearing from you). */
export function decisionChip(
  point: DecisionPoint | null,
  currentKm: number,
  position: LatLon | null,
  units: DistanceUnit,
): StripChip | null {
  if (!point) return null;
  const parts = [formatDistance(point.km - currentKm, units)];
  if (position) parts.push(formatBearing(bearingAndDistance(position, point).bearingDeg));
  return { key: 'decision', label: KIND_LABEL[point.kind], value: parts.join(' · ') };
}

/** "2 h 10 min", "45 min" — a duration, to the minute. */
export function durationText(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m > 0 ? `${h} h ${m} min` : `${h} h`;
}

/**
 * The daylight chip. `eta` is the walking time to the next stop (or camp) and
 * what to call it; null leaves the daylight on its own.
 */
export function daylightChip(
  daylight: DaylightLeft,
  nowMs: number,
  eta: { label: string; minutes: number } | null,
): StripChip {
  const etaPart = eta ? ` · ${eta.label} ${formatEtaMinutes(eta.minutes)}` : '';
  switch (daylight.state) {
    case 'day':
      return {
        key: 'daylight',
        label: 'Sunset in',
        value: `${durationText(daylight.msToSunset ?? 0)}${etaPart}`,
      };
    case 'night':
      return {
        key: 'daylight',
        label: 'After sunset',
        value:
          daylight.nextSunriseMs != null
            ? `sunrise in ${durationText(daylight.nextSunriseMs - nowMs)}${etaPart}`
            : `dark${etaPart}`,
      };
    case 'polar-day':
      return { key: 'daylight', label: 'Daylight', value: `sun up all day${etaPart}` };
    case 'polar-night':
      return { key: 'daylight', label: 'Daylight', value: `no sunrise today${etaPart}` };
  }
}

/** The clock, a minute at a time (enough for a "sunset in" figure). */
function useMinuteClock(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, [enabled]);
  return now;
}

/**
 * The strip's navigation chips for the current fix. Everything comes in from
 * the strip, which already reads it: `routeKm` is the fix on the route the
 * plan walks (`guideKmOnRoute`), `campMinutes` the strip's own ETA to the next
 * camp, used when no planned stop is ahead.
 */
export function useNavStripChips({
  trail,
  currentKm,
  position,
  units,
  baseKmh,
  routeKm,
  plan,
  route,
  routeTrail,
  direction,
  campMinutes,
  fixTimestamp,
}: {
  trail: TrailJson;
  currentKm: number | null;
  position: LatLon | null;
  units: DistanceUnit;
  baseKmh: number;
  routeKm: number | null;
  /** The saved plan (NOBO-absolute km), if any. */
  plan: PlanDocument | undefined | null;
  route: PlannedRoute;
  /** The route the plan walks, direction applied (`usePlanRoute`). */
  routeTrail: TrailJson;
  direction: PlanDirection;
  campMinutes: number | null;
  /** When the fix was taken: a clock reading at least that late. */
  fixTimestamp?: number | null;
}): StripChip[] {
  // The minute clock, moved on by each fix (a fix's time is a fresh reading
  // of the clock, so the strip is never a minute behind after a long pause).
  const now = Math.max(useMinuteClock(position !== null), fixTimestamp ?? 0);

  const decision = useMemo(
    () =>
      currentKm == null
        ? null
        : nextDecisionPoint(
            currentKm,
            trail.waypoints,
            {
              alternates: trail.alternates as DecisionVariant[] | undefined,
              sideTrips: trail.sideTrips as DecisionVariant[] | undefined,
            },
            trail.track.points,
          ),
    [currentKm, trail],
  );

  // The plan's stops on the route it walks, in the hiker's direction: stored
  // km are NOBO-absolute, so they go through `planToRoute` and `stopsToActive`.
  const activeStops = useMemo(() => {
    if (!plan || plan.stops.length === 0) return [];
    const onRoute = planToRoute(plan, route);
    return stopsToActive(onRoute.stops, direction, routeTrail.track.totalDistance);
  }, [plan, route, direction, routeTrail]);

  // The next planned stop ahead, timed along that route at the hiker's pace;
  // else the next camp, as the strip times it.
  const eta = useMemo(() => {
    if (routeKm != null) {
      const stop = activeStops.find((s) => s.km > routeKm);
      if (stop) {
        const trip = tripAlongTrail(
          routeKm,
          stop.km,
          routeTrail.track.points,
          baseKmh,
          routeBreakStarts(routeTrail.track.breaks, 'points'),
        );
        return { label: 'next stop', minutes: trip.etaMinutes };
      }
    }
    return campMinutes != null ? { label: 'next camp', minutes: campMinutes } : null;
  }, [routeKm, activeStops, routeTrail, baseKmh, campMinutes]);

  return useMemo(() => {
    if (currentKm == null || !position) return [];
    const chips: StripChip[] = [];
    const d = decisionChip(decision, currentKm, position, units);
    if (d) chips.push(d);
    chips.push(daylightChip(daylightLeft(position.lat, position.lon, now), now, eta));
    return chips;
  }, [currentKm, position, decision, units, now, eta]);
}
