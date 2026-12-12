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
import { isCatalogTrailId } from '../../services/trail-catalog';
import {
  resolveFullResolutionTrail,
  trackFileStatus,
  type FullTrackMiss,
} from '../../services/track-file';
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
  /**
   * Why it is not, as things stood when this export asked — null when it is.
   * What the note is written from ({@link thinTrackNote}): the phone's state
   * afterwards can be another story (a download too slow for this export has
   * usually landed by the time the share sheet closes).
   */
  reason: ThinTrackReason | null;
}

/**
 * @param baseTrail the guide's trail as stored (NOBO, no alternate spliced in)
 * @param routeTrail the route as planned on it (`usePlanRoute().trail`), the fallback
 * @param plan the stored plan (NOBO-absolute km), for the alternates it takes
 * @param trailMd5 the copy of the trail `baseTrail` is (`useGuide().dataVersion`);
 *   absent, the copy the app reads now
 */
export async function planExportTrail(
  trailId: string,
  baseTrail: TrailJson,
  routeTrail: TrailJson,
  direction: Direction,
  plan: PlanDocument | undefined,
  trailMd5?: string | null,
): Promise<PlanExportTrail> {
  const { trail: full, miss } = await resolveFullResolutionTrail(trailId, baseTrail, {
    downloadWithinMs: TRACK_DOWNLOAD_WAIT_MS,
    ...(trailMd5 ? { trailMd5 } : {}),
  });
  if (!full) {
    // None for the copy on screen, but there is for the one installed since.
    const reload =
      miss === 'no-track' && !!trailMd5 && trackFileStatus(trailId).state !== 'unavailable';
    return {
      trail: routeTrail,
      fullResolution: false,
      reason: reload ? 'reload' : (miss ?? 'no-track'),
    };
  }
  // The same splice and reversal the screen's route went through, on the full
  // track: its km ladder is the thinned copy's, so the plan's days fit it.
  const route = plannedRouteFor(plannableTrail(full), plan);
  return {
    trail: planRouteOf(full, resolveGuideTrail(full, direction), direction, route),
    fullResolution: true,
    reason: null,
  };
}

/**
 * Why a trail has no full-resolution track to export from:
 *
 * - `import`: an imported or community route; none is ever published.
 * - `no-data-url`: one is published, but this build has no data URL to fetch it from.
 * - `not-downloaded`: one is published for this copy and is not on the phone.
 * - `not-in-time`: its download did not finish within the export's wait; it carries on.
 * - `download-failed`: its download failed.
 * - `mismatch`: it is on the phone and did not fit the trail it was laid over.
 * - `reload`: none for the copy on screen, but there is for the copy installed since.
 * - `no-track`: none is published for this copy of the trail.
 */
export type ThinTrackReason = FullTrackMiss | 'reload';

/**
 * Why an export of this trail would use the thinned track, from the phone's
 * state now: for a screen to say before anything is exported. After an export
 * use {@link PlanExportTrail.reason}, which is why that export did — this
 * cannot know that (it never answers `not-in-time` or `download-failed`, and
 * for a track that is on the phone it can only answer `mismatch`).
 *
 * @param trailMd5 the copy of the trail the guide shows (`useGuide().dataVersion`);
 *   absent, the copy the app reads now
 */
export function thinTrackReason(trailId: string, trailMd5?: string | null): ThinTrackReason {
  if (!isCatalogTrailId(trailId)) return 'import';
  const shown = trackFileStatus(trailId, trailMd5);
  if (shown.state === 'cached') return 'mismatch';
  if (shown.state === 'available') return 'not-downloaded';
  const reason = shown.reason ?? 'no-track';
  if (reason !== 'no-track') return reason;
  if (trailMd5 && trackFileStatus(trailId).state !== 'unavailable') return 'reload';
  return 'no-track';
}

const REASON_TEXT: Record<ThinTrackReason, string> = {
  import: 'An imported or community route has no fuller track.',
  'no-data-url': 'This build of the app cannot download the full track.',
  'not-downloaded': "The full track downloads with this trail's offline maps.",
  'not-in-time':
    'The full track was still downloading. The next export uses it once it is on the phone.',
  'download-failed': 'The full track could not be downloaded. The next export tries again.',
  mismatch:
    'The full track on this phone does not match this copy of the trail, so it was not used.',
  reload: 'Updated guide data has downloaded: reload the guide to export its full track.',
  'no-track': 'No full track is published for this copy of the trail yet.',
};

/**
 * {@link ThinTrackReason} as the sentence the Plan screen shows. A screen with
 * its own way to fetch the track words `not-downloaded` itself.
 */
export function thinTrackReasonText(reason: ThinTrackReason): string {
  return REASON_TEXT[reason];
}

/**
 * What the thinned track is made of over a stretch, and nothing else: "9
 * points over 40.0 km, longest gap 5.0 km". No verb and no advice, so it reads
 * the same before an export as after one, on any screen.
 */
export function thinTrackFacts(
  trail: TrailJson,
  fromKm: number,
  toKm: number,
  formatDistance: (km: number) => string,
): string {
  return describeTrackFidelity(trackFidelity(trail, fromKm, toKm), formatDistance);
}

/**
 * What the Plan screen says after an export from the thinned track:
 * {@link thinTrackFacts}, and why as a sentence.
 *
 * @param trailMd5 the copy of the trail the guide shows (`useGuide().dataVersion`);
 *   absent, the copy the app reads now
 * @param reason why that export fell back ({@link PlanExportTrail.reason}).
 *   Pass it: without it the reason is read from the phone's state now
 *   ({@link thinTrackReason}), which may no longer be the export's.
 */
export function thinTrackNote(
  trailId: string,
  trail: TrailJson,
  fromKm: number,
  toKm: number,
  formatDistance: (km: number) => string,
  trailMd5?: string | null,
  reason?: ThinTrackReason | null,
): string {
  const facts = thinTrackFacts(trail, fromKm, toKm, formatDistance);
  const why = thinTrackReasonText(reason ?? thinTrackReason(trailId, trailMd5));
  return `Shared from the app's reduced track: ${facts}. ${why}`;
}
