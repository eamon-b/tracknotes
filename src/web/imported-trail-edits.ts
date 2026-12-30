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
function waypointLists(trail: ProcessedTrail): Array<ReadonlyArray<Pick<TrailWaypoint, 'id' | 'type'>>> {
  return [
    trail.waypoints ?? [],
    trail.offTrailWaypoints ?? [],
    ...[...(trail.alternates ?? []), ...(trail.sideTrips ?? [])].map(variant => variant.waypoints ?? []),
  ];
}

/**
 * `fresh` with `stored`'s additions. Neither argument is changed; what is the
 * same in the result is shared with them rather than copied (`structuredClone`
 * is newer than the oldest browsers the site supports, Safari 14 among them).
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
    return { ...stored, config: { ...stored.config, name, shortName } };
  }

  const types = new Map<string, string>();
  for (const wp of waypointLists(stored).flat()) {
    if (wp.id && wp.type && wp.type !== 'waypoint') types.set(wp.id, wp.type);
  }
  const retype = <W extends { id?: string; type: string }>(waypoints: W[]): W[] =>
    waypoints.map(wp => ({ ...wp, type: (wp.id && types.get(wp.id)) || wp.type }));
  const retypeVariant = <V extends { waypoints?: TrailWaypoint[] }>(variant: V): V =>
    variant.waypoints ? { ...variant, waypoints: retype(variant.waypoints) } : variant;

  const next: ProcessedTrail = { ...fresh, config: { ...fresh.config } };
  if (fresh.waypoints) next.waypoints = retype(fresh.waypoints);
  if (fresh.offTrailWaypoints) next.offTrailWaypoints = retype(fresh.offTrailWaypoints);
  if (fresh.alternates) next.alternates = fresh.alternates.map(retypeVariant);
  if (fresh.sideTrips) next.sideTrips = fresh.sideTrips.map(retypeVariant);
  if (!fresh.pois && stored.pois) next.pois = stored.pois;
  return next;
}
