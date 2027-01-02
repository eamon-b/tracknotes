/**
 * What the phone says beside a "next water" that is a hut's or campsite's own
 * (`@lib/recorded-water`) rather than a water waypoint: that the water is on
 * record there, never that it is there today.
 */

import { formatDistance, type DistanceUnit } from '@lib/format-distance';
import { recordedWaterAt, recordedWaterPhrase, type WaterPlace } from '@lib/recorded-water';
import type { NextNeed } from '@lib/waypoint-legs';
import type { DistanceWaypoint } from '../../services/distance-calculator';

/**
 * For the distance strip's chip: where it is recorded, whether the record calls
 * it seasonal or unreliable, how far from the place it is, and the walk in, which the chip's distance along
 * the trail leaves out.
 */
export function waterChipNote(waypoint: DistanceWaypoint | undefined, units: DistanceUnit): string {
  const water = waypoint && recordedWaterAt(waypoint);
  if (!water) return '';
  const walk = waypoint.offTrailKm
    ? ` + ${formatDistance(waypoint.offTrailKm, units)} off trail`
    : '';
  const unreliable = water.unreliable ? ', seasonal or unreliable' : '';
  const away = water.away ? `, ${water.away} away` : '';
  return `${walk} · recorded at ${waypoint.name}${away}${unreliable}`;
}

/** For a list row's "Next water" line: " – water recorded here (tap, treated)". */
export function recordedWaterSuffix(need: NextNeed, waypoint: WaterPlace): string {
  const water = need === 'water' ? recordedWaterAt(waypoint) : null;
  return water ? ` – ${recordedWaterPhrase(water)}` : '';
}
