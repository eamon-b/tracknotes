/**
 * Where the hiker stands on today's day of the plan, from the guide's GPS
 * session; null with location off, off the trail, or no walking day. Location
 * is never started from here: it is the hiker's to turn on.
 */

import { useMemo } from 'react';
import type { ComputedDay } from '@lib/plan-types';
import { selectPlan, usePlansStore } from '../../state/plans-store';
import { useGuide } from '../guide/GuideContext';
import { useGuidePositionContext } from '../guide/GuidePositionContext';
import { hereOnDay, type HereOnDay } from './today-plan';
import { routeKmOfFix, usePlanRoute } from './use-plan-route';

export function useHereToday(day: ComputedDay | null): HereOnDay | null {
  const { trailId } = useGuide();
  const { route, trail } = usePlanRoute(usePlansStore(selectPlan(trailId)));
  const { status, currentKm, position } = useGuidePositionContext();
  return useMemo(() => {
    if (!day) return null;
    const km = routeKmOfFix({ status, currentKm, position }, route, trail);
    return km === null ? null : hereOnDay(trail, day, km);
  }, [day, status, currentKm, position, route, trail]);
}
