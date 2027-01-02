/**
 * Water our own data records at a hut or campsite.
 *
 * A hut's type says "hut", so the water family in `waypoint-taxonomy` never
 * sees the tap its description lists. `recordedWater` is that fact, put on the
 * waypoint at build time from the reviewed classification beside the trail
 * (`data/trails/<dir>/camp-water.json`, `scripts/lib/camp-water.ts`). Only a
 * place whose record says there is water carries it: "no water" and "unclear"
 * both leave it off, because claiming water that is not there is the dangerous
 * way to be wrong.
 *
 * {@link isWaterPlace} is the one test for "water can be had here", for every
 * calculator and list on web and phone. Everything here says what a record
 * says, never that the water is there today.
 *
 * Platform-neutral: no DOM, no React.
 */

import { isAccessWaypoint, isWaterWaypoint } from './waypoint-taxonomy';

/** What the water comes from. `supply` is a record that says only "water". */
export const WATER_SUPPLY_LABELS = {
  tap: 'tap',
  tank: 'tank',
  creek: 'creek',
  stream: 'stream',
  river: 'river',
  lake: 'lake',
  dam: 'dam',
  spring: 'spring',
  falls: 'waterfall',
  supply: 'source not stated',
} as const;

export type WaterSupply = keyof typeof WATER_SUPPLY_LABELS;

/** What the record says about treatment; absent when it says nothing. */
export const WATER_TREATMENT_LABELS = {
  treated: 'treated',
  untreated: 'untreated',
  boil: 'untreated, boiling advised',
  treat: 'treatment advised before drinking',
} as const;

export type WaterTreatment = keyof typeof WATER_TREATMENT_LABELS;

export interface RecordedWater {
  supply: WaterSupply;
  treatment?: WaterTreatment;
  /** The record calls it seasonal, variable or not guaranteed; `note` has its words. */
  unreliable?: true;
  /** How far from the place the water is, in the record's words ("about 600 m"). */
  away?: string;
  /** The record's own words, where supply and treatment do not say it all. */
  note?: string;
}

/**
 * Wordings that call a source seasonal, variable, or liable to run low or dry.
 * Read within one sentence. Reading too much into a text only lengthens the
 * distance shown to the next unmarked source; missing one shortens it.
 */
const UNRELIABLE_WORDINGS: readonly RegExp[] = [
  /\bseasonal(?:ly)?\b/,
  /\bun-?reliable\b|\bnot (?:always |very )?(?:reliable|dependable|guaranteed)\b|\bintermittent\b|\bephemeral\b/,
  /\b(?:runs?|runn?ing|var(?:y|ies)|fades?|fail|weakens?|drops?|drying|dr(?:y|ies)|thins?|thinner|low|short)\b[^.]{0,40}\b(?:seasons?|summer|winter|(?:dry|hot) spells?|dry years?)\b/,
  /\b(?:levels?|flows?|supply)\b[^.]{0,30}\b(?:var(?:y|ies)|depends?|drops?|falls?|low|limited)\b/,
  /\bdepend(?:s|ent|ing)? on (?:recent )?rain/,
  /\b(?:runs?|flows?|water) (?:only )?after rain\b/,
  /\b(?:can|may|might|often|sometimes) (?:\w+ )?(?:dry|empty|low|short|stagnant)\b/,
  /\bdries (?:up|out)\b|\bdrying at\b|\bstops? running\b|\blow flow\b|\bthinner later\b|\bdoes not last\b/,
  /\buncertain source\b|\bsometimes holds\b|\bstocking is unverified\b|\bhow often is unverified\b/,
];

/** Whether a water waypoint's own name or description calls it seasonal or unreliable. */
export function saysUnreliable(text: string | null | undefined): boolean {
  const lower = (text ?? '').toLowerCase();
  return UNRELIABLE_WORDINGS.some(wording => wording.test(lower));
}

/** The waypoint fields read here. */
export interface WaterPlace {
  type?: string | null;
  recordedWater?: RecordedWater;
}

/**
 * The water recorded at a place, or null. A turn-off never has any, whatever
 * it carries: the water is at the place it serves.
 */
export function recordedWaterAt(place: WaterPlace): RecordedWater | null {
  return place.recordedWater && !isAccessWaypoint(place.type) ? place.recordedWater : null;
}

/** True when a place is water by its type, or is a hut or camp with water recorded at it. */
export function isWaterPlace(place: WaterPlace): boolean {
  return isWaterWaypoint(place.type) || recordedWaterAt(place) !== null;
}

/** "tank, untreated, seasonal or unreliable: “can be empty late in summer”" */
export function recordedWaterText(water: RecordedWater): string {
  // Newer trail data may name a supply or treatment this build has never heard of.
  const parts: string[] = [
    isKey(WATER_SUPPLY_LABELS, water.supply) ? WATER_SUPPLY_LABELS[water.supply] : WATER_SUPPLY_LABELS.supply,
  ];
  if (water.away) parts.push(`${water.away} away`);
  if (isKey(WATER_TREATMENT_LABELS, water.treatment)) parts.push(WATER_TREATMENT_LABELS[water.treatment]);
  if (water.unreliable) parts.push('seasonal or unreliable');
  return parts.join(', ') + (water.note ? `: “${water.note}”` : '');
}

/** "water recorded here (tap, untreated, boiling advised)": what to say beside such a place's name. */
export function recordedWaterPhrase(water: RecordedWater): string {
  return `water recorded here (${recordedWaterText(water)})`;
}

/** Shown with every list of carries: what a gap between two records does not say. */
export const WATER_CARRY_CAVEAT =
  'Distances are between places with water recorded. Creeks and other water in between may not be recorded. ' +
  'A source with no mark against it is not guaranteed either.';

function isKey<T extends object>(table: T, value: unknown): value is keyof T {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(table, value);
}

/** A `recordedWater` read from a file we did not write, or null when it is not one. */
export function readRecordedWater(value: unknown): RecordedWater | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (!isKey(WATER_SUPPLY_LABELS, raw.supply)) return null;
  const water: RecordedWater = { supply: raw.supply };
  if (isKey(WATER_TREATMENT_LABELS, raw.treatment)) water.treatment = raw.treatment;
  if (raw.unreliable === true) water.unreliable = true;
  if (typeof raw.away === 'string' && raw.away.length > 0 && raw.away.length <= 40) water.away = raw.away;
  if (typeof raw.note === 'string' && raw.note.length > 0 && raw.note.length <= 300) water.note = raw.note;
  return water;
}
