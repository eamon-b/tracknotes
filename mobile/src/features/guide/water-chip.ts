/**
 * What the phone says beside a "next water": what is on record of a hut's or
 * campsite's own (`@lib/recorded-water`), and what the record says against a
 * water waypoint. Never that the water is there today.
 */

import { formatDistance, type DistanceUnit } from '@lib/format-distance';
import {
  DOUBT_LABEL,
  recordedWaterAt,
  waterDoubts,
  waterPlaceNote,
  type WaterPlace,
} from '@lib/recorded-water';
import type { NextNeed } from '@lib/waypoint-legs';
import type { DistanceWaypoint } from '../../services/distance-calculator';

/**
 * Under the distance strip's water figure: whether the record calls the water
 * seasonal, variable or unreliable (for a hut's own, also when only the water
 * beside it is) and, for a hut's own, where it is recorded,
 * how far from the place it is, and the walk in, which the figure's distance
 * along the trail leaves out.
 */
export function waterChipNote(waypoint: DistanceWaypoint | undefined, units: DistanceUnit): string {
  if (!waypoint) return '';
  const doubt = waterDoubts(waypoint).length > 0 ? DOUBT_LABEL : '';
  const water = recordedWaterAt(waypoint);
  if (!water) return doubt && `recorded as ${doubt}`;
  const walk = waypoint.offTrailKm
    ? `+ ${formatDistance(waypoint.offTrailKm, units)} off trail · `
    : '';
  const away = water.away ? `, ${water.away} away` : '';
  return `${walk}recorded at ${waypoint.name}${away}${doubt && `, ${doubt}`}`;
}

/** For a list row's "Next water" line: " – water recorded here (tap, treated)". */
export function recordedWaterSuffix(need: NextNeed, waypoint: WaterPlace): string {
  const note = need === 'water' ? waterPlaceNote(waypoint) : null;
  return note ? ` – ${note}` : '';
}
