/**
 * What a list row says about the ground between places: the walk from the row
 * above it, or — while measuring — the walk between it and the place measured
 * from. Figures come from `@lib/waypoint-legs`; this is their wording, on
 * screen and for a screen reader.
 *
 * React-free. Facts only: a figure is never called long or steep.
 */

import { formatDistance, formatElevation, type DistanceUnit } from '@lib/format-distance';
import { sectionBetween, type Section } from '@lib/waypoint-legs';
import type { TrailJson } from '../../services/trail-loader';
import type { WaypointListRow } from './list-rows';

type Waypoint = TrailJson['waypoints'][number];

/** Closer than this two places are level: the 50 m `formatSignedDistance` calls "Here". */
const LEVEL_KM = 0.05;

/** A line of a row, and the same thing said aloud. */
export interface RowLine {
  text: string;
  spoken: string;
}

/**
 * The walk into each row from the one above it, by row key. `rows` are every
 * waypoint row the filter keeps, folded ones included, so unfolding does not
 * change a figure. The first row has none, nor does a row with no km.
 */
export function legsByRow(
  rows: readonly WaypointListRow[],
  hasElevation: boolean,
): Map<string, Section<Waypoint>> {
  const legs = new Map<string, Section<Waypoint>>();
  for (let i = 1; i < rows.length; i++) {
    const section = sectionBetween(rows[i - 1].waypoint, rows[i].waypoint);
    if (section) legs.set(rows[i].key, hasElevation ? section : withoutClimb(section));
  }
  return legs;
}

/**
 * The leg without its climb, for a trail whose file had no heights: they are
 * stored as 0, and "↑ 0 m ↓ 0 m" would say the ground is flat.
 */
function withoutClimb<W>(section: Section<W>): Section<W> {
  return { ...section, ascent: null, descent: null };
}

/** "↑ 340 m ↓ 210 m", or null where the data carries no climb. */
function climb(section: Section<unknown>, units: DistanceUnit): RowLine | null {
  if (section.ascent == null || section.descent == null) return null;
  const up = formatElevation(section.ascent, units);
  const down = formatElevation(section.descent, units);
  return { text: `↑ ${up} ↓ ${down}`, spoken: `${up} up, ${down} down` };
}

/** "12.4 km from Tank Hill · ↑ 340 m ↓ 210 m". */
export function legLine(section: Section<Waypoint>, units: DistanceUnit): RowLine {
  if (section.km < LEVEL_KM) {
    // A turn-off and the town it serves share a km: "0.0 km" says less than this.
    const text = `Level with ${section.from.name}`;
    return { text, spoken: `level with ${section.from.name}` };
  }
  const distance = `${formatDistance(section.km, units)} from ${section.from.name}`;
  const up = climb(section, units);
  return {
    text: up ? `${distance} · ${up.text}` : distance,
    spoken: up ? `${distance}, ${up.spoken}` : distance,
  };
}

/**
 * "14.4 km", in metres or feet where a tenth of one says too little: a tank
 * 20 m before its camp is not "0.0 km" away.
 */
export function shortDistance(km: number, units: DistanceUnit): string {
  if (km < 0.0005) return 'at the same km';
  return km < 0.1 ? formatElevation(km * 1000, units) : formatDistance(km, units);
}

/** What a row shows while measuring, in place of its distance and leg. */
export interface AnchorDelta {
  distance: RowLine;
  /** The climb of the walk between the two, in walking order; null with none. */
  climb: RowLine | null;
  /** Before the anchor on the trail, as "behind" is for the hiker. */
  back: boolean;
}

/** "28.0 km on" / "7.4 km back" / "Level", for a km measured from another. */
export function kmFromAnchor(
  km: number,
  anchor: { km: number; name: string },
  units: DistanceUnit,
): RowLine & { back: boolean } {
  const delta = km - anchor.km;
  if (Math.abs(delta) < LEVEL_KM) {
    return { text: 'Level', spoken: `level with ${anchor.name}`, back: false };
  }
  const text = `${formatDistance(Math.abs(delta), units)} ${delta > 0 ? 'on' : 'back'}`;
  return { text, spoken: `${text} from ${anchor.name}`, back: delta < 0 };
}

/**
 * A place measured from the anchor. The climb is for walking the trail the way
 * it is shown, so a place further back reads "To Tank Hill", not "From".
 * Null when either has no km.
 */
export function anchorDelta(
  anchor: Waypoint,
  waypoint: Waypoint,
  units: DistanceUnit,
  hasElevation: boolean,
): AnchorDelta | null {
  const section = sectionBetween(anchor, waypoint);
  if (!section) return null;
  const { text, spoken, back } = kmFromAnchor(
    waypoint.totalDistance!,
    { km: anchor.totalDistance!, name: anchor.name },
    units,
  );
  const up = section.km < LEVEL_KM || !hasElevation ? null : climb(section, units);
  return {
    distance: { text, spoken },
    climb: up && {
      text: `${back ? 'To' : 'From'} ${anchor.name}: ${up.text}`,
      spoken: `${up.spoken} walking ${back ? 'to' : 'from'} ${anchor.name}`,
    },
    back,
  };
}
