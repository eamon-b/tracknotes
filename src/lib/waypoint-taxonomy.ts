/**
 * Waypoint taxonomy — the single vocabulary of waypoint types and the
 * "families" the rest of the app reasons about.
 *
 * Waypoint `type` is a plain `string` throughout (`TrailWaypoint.type`), because
 * a GPX file may carry any `<type>` text and we preserve it verbatim rather than
 * flattening it into our own vocabulary. This module is therefore *descriptive*,
 * not a gate: `WAYPOINT_TYPES` is what our own classifier emits, and the family
 * predicates below additionally accept the common aliases real-world GPX files
 * use so an imported `spring` still counts as water and an imported `supermarket`
 * still counts as a resupply.
 *
 * Before this module the water rule lived in three places
 * (`water-carry-calculator`, `day-calculator`, and the mobile list pane) and the
 * resupply rule in two. Adding a type meant remembering all of them. Import from
 * here instead.
 */

/**
 * Every type our own classifier can produce, plus the ones the curated trail
 * data carries, in a sensible display order.
 *
 * Note this is *not* an exhaustive list of types you will encounter — an
 * imported GPX can name anything. Treat an unlisted type as valid-but-unknown
 * (see `isKnownWaypointType`).
 */
export const WAYPOINT_TYPES = [
  'campsite',
  'hut',
  'water',
  'water-tank',
  'town',
  'resupply',
  'food',
  'accommodation',
  'caravan-park',
  'teahouse',
  'town-access',
  'resupply-access',
  'food-access',
  'hut-access',
  'campsite-access',
  'accommodation-access',
  'caravan-park-access',
  'teahouse-access',
  'trailhead',
  'road-crossing',
  'inlet-crossing',
  'gap',
  'junction',
  'milestone',
  'side-trip',
  'mountain',
  'beach',
  'endpoint',
  'poi',
  'waypoint',
] as const;

/** A type our classifier can emit. Not a constraint on stored data. */
export type WaypointType = (typeof WAYPOINT_TYPES)[number];

/** Human-readable labels for the canonical types (for filter menus, selects). */
export const WAYPOINT_TYPE_LABELS: Record<WaypointType, string> = {
  campsite: 'Campsite',
  hut: 'Hut / shelter',
  water: 'Water source',
  'water-tank': 'Water tank',
  town: 'Town',
  resupply: 'Resupply',
  food: 'Food',
  accommodation: 'Accommodation',
  'caravan-park': 'Caravan park',
  teahouse: 'Teahouse',
  'town-access': 'Town (turn-off)',
  'resupply-access': 'Resupply (turn-off)',
  'food-access': 'Food (turn-off)',
  'hut-access': 'Hut (turn-off)',
  'campsite-access': 'Campsite (turn-off)',
  'accommodation-access': 'Accommodation (turn-off)',
  'caravan-park-access': 'Caravan park (turn-off)',
  'teahouse-access': 'Teahouse (turn-off)',
  trailhead: 'Trailhead',
  'road-crossing': 'Road crossing',
  'inlet-crossing': 'Inlet crossing',
  gap: 'Trail break',
  junction: 'Trail junction',
  milestone: 'Mile marker',
  'side-trip': 'Side trip',
  mountain: 'Mountain',
  beach: 'Beach',
  endpoint: 'Start / end',
  poi: 'Point of interest',
  waypoint: 'Unclassified',
};

/**
 * The suffix marking a *turn-off*: a point on the route where you leave it for
 * a place that is somewhere else. `town-access` is the roadside; `town` is the
 * town. Keeping both facts in the type is what lets a reader tell a shop you
 * walk past from one 15 km down a side road.
 *
 * Curated data carries these; our own classifier never emits one.
 */
export const ACCESS_TYPE_SUFFIX = '-access';

/**
 * The type of the place a turn-off serves — `town-access` → `town` — or the
 * type unchanged when it is not a turn-off.
 *
 * This is the fallback for every map keyed by type: `MAP[type] ?? MAP[base]`
 * gives a turn-off its served type's icon, colour and chip without seven more
 * entries per map, and covers any `<x>-access` added later for free.
 */
export function baseWaypointType(type: string | undefined | null): string {
  if (typeof type !== 'string') return '';
  const key = type.trim().toLowerCase();
  return key.endsWith(ACCESS_TYPE_SUFFIX) ? key.slice(0, -ACCESS_TYPE_SUFFIX.length) : key;
}

/** True when this type is a turn-off rather than the place itself. */
export function isAccessWaypoint(type: string | undefined | null): boolean {
  return typeof type === 'string' && type.trim().toLowerCase().endsWith(ACCESS_TYPE_SUFFIX);
}

/**
 * Labels for type strings that are *not* ours to emit but that a curated source
 * file uses, where the auto-prettified slug would read badly or ambiguously.
 *
 * These deliberately stay out of `WAYPOINT_TYPES`: they are another project's
 * vocabulary, so they should not appear in the "change this waypoint's
 * category" picker, but they should still read as English wherever a type is
 * shown. (`camp-2018` would otherwise prettify to "Camp 2018", `ley-note` to
 * "Ley note" — neither means anything without the map-set context.)
 */
const FOREIGN_TYPE_LABELS: Readonly<Record<string, string>> = {
  'ley-note': 'Ley map note',
  'ley-waypoint': 'Ley map waypoint',
  'camp-2018': 'Camp (2018 walk)',
};

const KNOWN_TYPES: ReadonlySet<string> = new Set<string>(WAYPOINT_TYPES);

/** True when `type` is one of the types our classifier produces. */
export function isKnownWaypointType(type: string | undefined | null): type is WaypointType {
  return typeof type === 'string' && KNOWN_TYPES.has(type);
}

/**
 * Display label for any type string: the curated label for a canonical type,
 * the curated label for a type another project's data uses, otherwise the raw
 * slug prettified (`fire-trail` → `Fire trail`) so an imported GPX's own
 * vocabulary still reads properly.
 */
export function waypointTypeLabel(type: string | undefined | null): string {
  if (!type) return WAYPOINT_TYPE_LABELS.waypoint;
  if (isKnownWaypointType(type)) return WAYPOINT_TYPE_LABELS[type];
  // An own-property read: a type is user-supplied text, and `constructor` must not find Object's.
  const foreign = Object.prototype.hasOwnProperty.call(FOREIGN_TYPE_LABELS, type)
    ? FOREIGN_TYPE_LABELS[type]
    : undefined;
  if (foreign) return foreign;
  const words = type.replace(/[_-]+/g, ' ').trim();
  if (!words) return WAYPOINT_TYPE_LABELS.waypoint;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Canonical water types — what our classifier emits for a water source.
 *
 * `water-tank` is kept distinct from `water` because a tank is a built,
 * usually-reliable store while a `water` point may be a creek.
 *
 * `teahouse` is here too: on a teahouse trek (the Everest Three Passes) every
 * lodge village sells boiled, filtered or bottled water, so it is a water stop
 * as surely as a tank. It is the one type in both this family and the resupply
 * family. Its turn-off, `teahouse-access`, is deliberately *not* water — the
 * water is down the side track, for the reason `RESUPPLY_TYPES` gives.
 */
export const WATER_TYPES: ReadonlySet<string> = new Set(['water', 'water-tank', 'teahouse']);

/**
 * Type strings from *other* people's GPX files that mean "you can get water
 * here". Used only by `isWaterWaypoint`, never emitted by us.
 */
export const WATER_TYPE_ALIASES: ReadonlySet<string> = new Set([
  'spring',
  'creek',
  'stream',
  'river',
  'tap',
  'tank',
  'rainwater',
  'water-source',
  'watersource',
  'waterhole',
  'well',
  'soak',
  'bore',
  'trough',
]);

/**
 * Canonical types at which a hiker can obtain food supplies.
 *
 * `accommodation` and `caravan-park` are deliberately excluded — they are
 * shelter, and do not reliably mean food can be obtained. `teahouse` is not:
 * a teahouse is a lodge on a trek where every lodge feeds you and most villages
 * have a shop, so it is curated as a teahouse precisely because food can be had
 * there (it is a water stop as well — see `WATER_TYPES`).
 */
export const RESUPPLY_TYPES: ReadonlySet<string> = new Set([
  'town',
  'food',
  'resupply',
  'teahouse',
  // A turn-off to a shop is a place you can resupply — it is where your feet
  // leave the trail and the km your food has to reach. Leaving these out is
  // what had Te Araroa reading a 271.7 km carry from Queenstown to Riverton
  // with seven towns inside it, all of them reached from a turn-off.
  //
  // Listed one by one rather than derived by stripping the suffix, because the
  // *water* family must not get the same treatment: a `water-access` would tell
  // `water-carry-calculator` there is water on the route when it is down a side
  // road, and under-reporting a dry stretch is the dangerous direction to err.
  // Turn-offs to huts, campsites, accommodation and caravan parks are
  // deliberately absent for the same reason `hut` and `campsite` are.
  'town-access',
  'food-access',
  'resupply-access',
  // A turn-off to a teahouse village counts like one to a town: the food is
  // there, and the turn-off is where your feet leave the route. It is *not*
  // in `WATER_TYPES` — see the note above.
  'teahouse-access',
]);

/**
 * Type strings from *other* people's GPX files that mean "you can get food
 * here". Used only by `isResupplyWaypoint`, never emitted by us.
 */
export const RESUPPLY_TYPE_ALIASES: ReadonlySet<string> = new Set([
  'store',
  'shop',
  'supermarket',
  'grocery',
  'groceries',
  'kiosk',
  'cafe',
  'restaurant',
  'post-office',
  'postoffice',
  'roadhouse',
  'village',
  'settlement',
]);

function inFamily(
  type: string | undefined | null,
  canonical: ReadonlySet<string>,
  aliases: ReadonlySet<string>
): boolean {
  if (typeof type !== 'string') return false;
  const key = type.trim().toLowerCase();
  if (!key) return false;
  return canonical.has(key) || aliases.has(key);
}

/** True when water can be collected at a waypoint of this type. */
export function isWaterWaypoint(type: string | undefined | null): boolean {
  return inFamily(type, WATER_TYPES, WATER_TYPE_ALIASES);
}

/** True when food supplies can be obtained at a waypoint of this type. */
export function isResupplyWaypoint(type: string | undefined | null): boolean {
  return inFamily(type, RESUPPLY_TYPES, RESUPPLY_TYPE_ALIASES);
}

/**
 * The waypoint families the datasheet filter offers.
 *
 * `all` is not listed here — it is the absence of a filter and needs no
 * predicate.
 */
export const WAYPOINT_FAMILIES = ['water', 'resupply'] as const;

/** A filterable waypoint family (excluding the implicit "all"). */
export type WaypointFamily = (typeof WAYPOINT_FAMILIES)[number];

/** True when a waypoint of this type belongs to `family`. */
export function matchesWaypointFamily(type: string | undefined | null, family: WaypointFamily): boolean {
  return family === 'water' ? isWaterWaypoint(type) : isResupplyWaypoint(type);
}
