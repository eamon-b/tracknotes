/**
 * What another program's GPX says a waypoint *is*, in our vocabulary.
 *
 * Imports only (`importGpx`): the curated build takes `<type>` verbatim. Every
 * type-keyed lookup in the apps (icon, colour, water and resupply families,
 * overnight stops) matches exact slugs, so `Water Tank` and `Campsite` are
 * unknown words until they are written our way.
 */

import {
  ACCESS_TYPE_SUFFIX,
  RESUPPLY_TYPE_ALIASES,
  WATER_TYPE_ALIASES,
  isKnownWaypointType,
  type WaypointType,
} from './waypoint-taxonomy';

/** `<type>` values that only say "this is a waypoint": Garmin BaseCamp writes `user` on every one. */
const EMPTY_TYPES: ReadonlySet<string> = new Set(['user', 'waypoint', 'wpt']);

/** Other words for one of our types, none of which is in the taxonomy's own alias lists. */
const TYPE_SYNONYMS: ReadonlyMap<string, WaypointType> = new Map([
  ['drinking-water', 'water'],
  ['water-point', 'water'],
  ['camping', 'campsite'],
  ['campground', 'campsite'],
  ['camp-site', 'campsite'],
]);

/**
 * Garmin's symbol names that can only mean one of our types. Ambiguous ones are
 * left to the name: `Lodge` is a hut to some and a hotel to others, and a city
 * or a building is never enough to promise a hiker food.
 */
const SYMBOL_TYPES: ReadonlyMap<string, WaypointType> = new Map([
  ['drinking water', 'water'],
  ['water source', 'water'],
  ['campground', 'campsite'],
  ['rv park', 'caravan-park'],
  ['lodging', 'accommodation'],
  ['shopping center', 'resupply'],
  ['restaurant', 'food'],
  ['trail head', 'trailhead'],
  ['summit', 'mountain'],
  ['beach', 'beach'],
  ['scenic area', 'poi'],
  ['mile marker', 'milestone'],
]);

/**
 * An imported `<type>`: undefined when it says nothing, our own spelling when
 * it is a word we know in any case or spacing, otherwise the text as it came.
 */
export function importedWaypointType(type: string | undefined): string | undefined {
  const trimmed = type?.trim();
  if (!trimmed) return undefined;
  const slug = trimmed.toLowerCase().replace(/[\s_]+/g, '-');
  if (EMPTY_TYPES.has(slug)) return undefined;
  const synonym = TYPE_SYNONYMS.get(slug);
  if (synonym) return synonym;
  // A turn-off keeps its suffix, so a `Water Access` can never be read as water.
  const known =
    isKnownWaypointType(slug) ||
    WATER_TYPE_ALIASES.has(slug) ||
    RESUPPLY_TYPE_ALIASES.has(slug) ||
    slug.endsWith(ACCESS_TYPE_SUFFIX);
  return known ? slug : trimmed;
}

/** The type a waypoint's `<sym>` stands for, or undefined when it does not settle one. */
export function waypointTypeFromSymbol(sym: string | undefined): WaypointType | undefined {
  return sym === undefined ? undefined : SYMBOL_TYPES.get(sym.trim().toLowerCase());
}
