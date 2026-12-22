/**
 * What a hiker added to a stored trail after importing it, kept when the same
 * trail is stored again.
 *
 * An import's id is a hash of its file (and a saved community route's, of its
 * route id), so choosing the same file again, or pressing "Save to my trails"
 * twice, writes over the record it already has. The new copy comes straight
 * from the source: without this the categories fixed by hand, the points of
 * interest and the fetched elevation went with the old one, unannounced.
 */

import type { ProcessedTrail, TrailWaypoint } from '@lib/trail-types';

/** Every list a waypoint can be filed under (one id may be in several). */
function waypointLists(trail: ProcessedTrail): Array<Array<Pick<TrailWaypoint, 'id' | 'type'>>> {
  return [
    trail.waypoints ?? [],
    trail.offTrailWaypoints ?? [],
    ...[...(trail.alternates ?? []), ...(trail.sideTrips ?? [])].map(variant => variant.waypoints ?? []),
  ];
}

/**
 * `fresh` with `stored`'s additions. Neither argument is changed.
 *
 * - Fetched elevation, when the fresh copy has none: the stored trail is kept
 *   whole (its totals and waypoint climbs all follow from that elevation).
 * - The stored category of each waypoint, unless it is still "not
 *   categorised", which a newer importer may now do better on.
 * - The stored points of interest, unless the fresh copy brings its own.
 */
export function keepStoredEdits(fresh: ProcessedTrail, stored: ProcessedTrail): ProcessedTrail {
  if (fresh.config.elevationSource === 'none' && stored.config.elevationSource === 'backfilled') {
    const { name, shortName } = fresh.config;
    const kept = structuredClone(stored);
    kept.config = { ...kept.config, name, shortName };
    return kept;
  }

  const next = structuredClone(fresh);
  const types = new Map<string, string>();
  for (const wp of waypointLists(stored).flat()) {
    if (wp.id && wp.type && wp.type !== 'waypoint') types.set(wp.id, wp.type);
  }
  for (const wp of waypointLists(next).flat()) {
    const type = wp.id ? types.get(wp.id) : undefined;
    if (type) wp.type = type;
  }
  if (!next.pois && stored.pois) next.pois = structuredClone(stored.pois);
  return next;
}
