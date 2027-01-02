/**
 * Pure helpers for the waypoint list's category filter chips and the signed,
 * unit-aware distance-from-me shown on each row.
 *
 * React-free so both the grouping and the formatting are unit-testable. A
 * type's home family is derived from the same `waypoint-category` token
 * registry the map and datasheet use (its marker colour). The Water and Town
 * chips also take every type the planner counts as water or resupply
 * (`@lib/waypoint-taxonomy`), so a `teahouse` — drawn as a shelter, but the
 * next water and the next meal on a teahouse trek — is listed under all three,
 * as it is on the web and in the distance strip.
 *
 * The chips scope the OpenStreetMap rows the list interleaves too, which is a
 * separate mapping (`poiCategoriesForFamily`): POI categories are their own
 * vocabulary, and two of the families have no OSM equivalent at all.
 */

import { formatDistance, formatElevation, type DistanceUnit } from '@lib/format-distance';
import { POI_CATEGORIES } from '@lib/poi-display';
import { isWaterPlace, type WaterPlace } from '@lib/recorded-water';
import { isResupplyWaypoint } from '@lib/waypoint-taxonomy';
import type { TrailPOICategory } from '@lib/trail-types';
import { categoryToken, type WaypointColorToken } from '../elevation/waypoint-category';

/**
 * Filter families surfaced as chips. 'all' shows every waypoint; 'favorites'
 * and 'planned' are id-based rather than type-based cuts (starred waypoints,
 * and the resupply stops the hiker ticked on the Plan screen).
 */
export type WaypointFamily =
  'all' | 'favorites' | 'planned' | 'water' | 'camp' | 'town' | 'shelter';

/**
 * The chips, in display order. 'Planned' only renders once a resupply plan
 * exists — the pane hides it while `usePlannedResupplyIds` is null.
 */
export const FILTER_FAMILIES: { value: WaypointFamily; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'favorites', label: 'Favorites' },
  { value: 'planned', label: 'Planned' },
  { value: 'water', label: 'Water' },
  { value: 'camp', label: 'Camp' },
  { value: 'town', label: 'Town' },
  { value: 'shelter', label: 'Shelter' },
];

/** The four filterable families, keyed by their waypoint-category token. */
const TOKEN_TO_FAMILY: Partial<Record<WaypointColorToken, Exclude<WaypointFamily, 'all'>>> = {
  waypointWater: 'water',
  waypointCamp: 'camp',
  waypointTown: 'town',
  waypointShelter: 'shelter',
};

/**
 * The filterable family a waypoint type belongs to, or 'other' for types that
 * only appear under the 'all' chip (junctions, hazards, POIs…).
 */
export function familyForType(type: string): Exclude<WaypointFamily, 'all'> | 'other' {
  return TOKEN_TO_FAMILY[categoryToken(type)] ?? 'other';
}

/**
 * Whether a waypoint is shown under the given family filter. `isFavorite` and
 * `isPlanned` are only consulted for their own families (id-based cuts); the
 * type-based families ignore both.
 *
 * Water and Town widen the home family with the planner's own predicates, so
 * the chip never hides a place the water carry or resupply plan counts, a hut
 * with water recorded at it included. The
 * widening adds no turn-off to Water (`isWaterPlace` takes none); one that
 * is there already is there by its marker colour, as on the map.
 */
export function matchesFamily(
  place: WaterPlace & { type: string },
  family: WaypointFamily,
  isFavorite = false,
  isPlanned = false,
): boolean {
  if (family === 'all') return true;
  if (family === 'favorites') return isFavorite;
  if (family === 'planned') return isPlanned;
  if (familyForType(place.type) === family) return true;
  if (family === 'water') return isWaterPlace(place);
  if (family === 'town') return isResupplyWaypoint(place.type);
  return false;
}

const FAMILY_TO_POI_CATEGORIES: Record<WaypointFamily, readonly TrailPOICategory[]> = {
  all: POI_CATEGORIES,
  favorites: [],
  planned: [],
  water: ['water'],
  camp: ['camping'],
  town: ['resupply', 'restaurant'],
  shelter: [],
};

/**
 * The OSM POI categories a chip shows.
 *
 * 'shelter' has no OSM counterpart the enrichment produces (a hut is either a
 * curated waypoint or nothing); 'favorites' and 'planned' are id-based cuts over
 * curated waypoints — a POI is never starred and never a resupply option — so
 * all three show no POI rows at all.
 * 'town' is the one family that spans two categories: a supermarket and a pub
 * are the same errand to a walker.
 */
export function poiCategoriesForFamily(family: WaypointFamily): readonly TrailPOICategory[] {
  return FAMILY_TO_POI_CATEGORIES[family];
}

/**
 * Whether a POI is shown under the given family filter.
 *
 * 'all' takes an unknown category too, matching `visiblePois`: no chip could
 * ever reach it, so filtering it out would make it unreachable rather than
 * merely unfiltered.
 */
export function matchesPoiFamily(category: string, family: WaypointFamily): boolean {
  if (family === 'all') return true;
  return (poiCategoriesForFamily(family) as readonly string[]).includes(category);
}

export interface SignedDistance {
  /** Human-readable, unit-aware label. */
  label: string;
  /** Sign of the delta relative to the hiker. */
  direction: 'ahead' | 'behind' | 'here';
}

/**
 * Format a waypoint's signed distance from the current km position.
 *
 * @example formatSignedDistance(12.4, 'km')  // "12.4 km ahead"
 * @example formatSignedDistance(-3.1, 'km')  // "3.1 km behind"
 * @example formatSignedDistance(0, 'km')     // "Here"
 * @example formatSignedDistance(0, 'km', { offLine: true }) // "Level with you"
 *
 * `offLine`: the hiker or the place is off the trail line, so being level on
 * the trail is not being there — it reads "Level with you", never "Here".
 */
export function formatSignedDistance(
  deltaKm: number,
  unit: DistanceUnit,
  { offLine = false }: { offLine?: boolean } = {},
): SignedDistance {
  // Collapse sub-50 m deltas — GPS and snap noise make a sign meaningless
  // that close.
  if (Math.abs(deltaKm) < 0.05) {
    return { label: offLine ? 'Level with you' : 'Here', direction: 'here' };
  }
  const magnitude = formatDistance(Math.abs(deltaKm), unit);
  if (deltaKm > 0) {
    return { label: `${magnitude} ahead`, direction: 'ahead' };
  }
  return { label: `${magnitude} behind`, direction: 'behind' };
}

/**
 * A ground distance given in metres — how far off the trail the hiker is — in
 * the unit that reads best: under a kilometre, metres (or feet for imperial
 * users, with `formatElevation`'s rounding); from a kilometre on, the hiker's
 * distance unit to one decimal, so a hiker far from the trail reads
 * "238.1 km", not "238,131 m".
 *
 * @example formatShortDistance(120, 'km') // "120 m"
 * @example formatShortDistance(120, 'mi') // "394 ft"
 * @example formatShortDistance(238_131, 'km') // "238.1 km"
 */
export function formatShortDistance(meters: number, unit: DistanceUnit): string {
  return Math.abs(meters) < 1000
    ? formatElevation(meters, unit)
    : formatDistance(meters / 1000, unit);
}
