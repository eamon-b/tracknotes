/**
 * The trail a plan's GPX is written from: the route as planned over the
 * full-resolution track when the phone has (or can quickly fetch) it, else the
 * app's own thinned copy, with the facts about that copy for the screen to show.
 *
 * The app's track is thinned to about 5,000 points a trail, so a day's worth of
 * it can be a few dozen points with kilometres between them. The file still
 * exports; what it is made of is said in numbers, and whether that will do is
 * the hiker's call.
 */

import { plannedRouteFor } from '@lib/plan-alternates';
import type { PlanDocument } from '@lib/plan-types';
import { describeTrackFidelity, trackFidelity } from '@lib/track-file';
import type { TrailJson } from '../../services/trail-assets';
import { fullResolutionTrail, trackFileStatus } from '../../services/track-file';
import type { Direction } from '../../state/settings-store';
import { resolveGuideTrail } from '../guide/guide-trail';
import { planRouteOf, plannableTrail } from './use-plan-route';

/**
 * How long an export waits for a track file that is not on the phone yet. Past
 * it the export goes ahead from the thinned track and the download carries on
 * for the next one.
 */
export const TRACK_DOWNLOAD_WAIT_MS = 8000;

export interface PlanExportTrail {
  /** The route as planned, direction applied: what `planToGpx` takes as `trail`. */
  trail: TrailJson;
  /** Whether `trail` is built on the full-resolution track. */
  fullResolution: boolean;
}

/**
 * @param baseTrail the guide's trail as stored (NOBO, no alternate spliced in)
 * @param routeTrail the route as planned on it (`usePlanRoute().trail`), the fallback
 * @param plan the stored plan (NOBO-absolute km), for the alternates it takes
 */
export async function planExportTrail(
  trailId: string,
  baseTrail: TrailJson,
  routeTrail: TrailJson,
  direction: Direction,
  plan: PlanDocument | undefined,
): Promise<PlanExportTrail> {
  const full = await fullResolutionTrail(trailId, baseTrail, {
    downloadWithinMs: TRACK_DOWNLOAD_WAIT_MS,
  });
  if (!full) return { trail: routeTrail, fullResolution: false };
  // The same splice and reversal the screen's route went through, on the full
  // track: its km ladder is the thinned copy's, so the plan's days fit it.
  const route = plannedRouteFor(plannableTrail(full), plan);
  return {
    trail: planRouteOf(full, resolveGuideTrail(full, direction), direction, route),
    fullResolution: true,
  };
}

/**
 * What to say after an export from the thinned track: the points and the
 * longest gap over the exported km, and where the full track comes from when
 * there is one to fetch.
 */
export function thinTrackNote(
  trailId: string,
  trail: TrailJson,
  fromKm: number,
  toKm: number,
  formatDistance: (km: number) => string,
): string {
  const facts = describeTrackFidelity(trackFidelity(trail, fromKm, toKm), formatDistance);
  const more =
    trackFileStatus(trailId).state === 'available'
      ? " The full track downloads with this trail's offline maps."
      : '';
  return `Shared from the app's reduced track: ${facts}.${more}`;
}
