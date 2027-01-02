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

import { isAccessWaypoint, isWaterWaypoint, waypointTypeLabel } from './waypoint-taxonomy';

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
  /**
   * The doubt of the water waypoints beside the place, when every one of them
   * is doubtful and this record says nothing of it. The build puts it here
   * (`markDoubtBeside` in `water-places`), by the planner's own rule.
   */
  doubtBeside?: WaterQuote[];
}

/** What every list calls a source whose record casts doubt on it. The record's own words go beside it. */
export const DOUBT_LABEL = 'seasonal, variable or unreliable';

/** What a person read in a water waypoint's own text. Nobody has read an import's: it has no `waterRecord`. */
export const WATER_POINT_STATUSES = ['unmarked', 'doubtful', 'not-drinkable'] as const;
export type WaterPointStatus = (typeof WATER_POINT_STATUSES)[number];

/**
 * The reviewed reading of a bundled `water`, `water-tank` or `teahouse`
 * waypoint (`data/trails/<dir>/water-points.json`, `scripts/lib/water-points.ts`).
 * `unmarked` says only that the text raises no doubt, not that the water lasts.
 */
export interface WaterPointRecord {
  status: WaterPointStatus;
  /** The record's own words: always with a doubt, sometimes beside an unmarked source. */
  note?: string;
  /** The waypoint `note` was said of, when it is another point on the same water. */
  from?: string;
}

/**
 * Wordings that call a source seasonal, variable, or liable to run low or dry,
 * for waypoints nobody has reviewed (an imported trail's). Read within one
 * sentence. Reading too much into a text only adds to the list of doubtful
 * sources; missing one hides a doubt.
 */
const DOUBTFUL_WORDINGS: readonly RegExp[] = [
  /\bseasonal(?:ly)?\b(?! (?:closures?|closed|caf[eé]|kiosk|shop|store|restaurant|caravan|camp|road|track|ranger|staff|ferry|bus))/,
  /\bun-?reliable\b|\bnot (?:always |very )?(?:reliable|dependable|guaranteed)\b|\bintermittent\b|\bephemeral\b/,
  /\boccasional(?:ly)?\b[^.]{0,20}\b(?:water|flow|dry)|\btrickle\b|\blow flow\b|\buncertain source\b|\bsometimes holds\b/,
  /\b(?:runs?|runn?ing|flows?|var(?:y|ies)|fades?|fails?|weakens?|drops?|drying|dr(?:y|ies)|thins?|thinner|low|lower|short)\b[^.]{0,40}\b(?:seasons?|summer|winter|spring|(?:dry|hot) spells?|dry years?)\b/,
  /\b(?:levels?|flows?|supply)\b[^.]{0,30}\b(?:var(?:y|ies)|depends?|drops?|falls?|low|limited)\b/,
  /\bdepend(?:s|ent|ing)? on (?:recent )?rain/,
  /\b(?:runs?|flows?|water) (?:only )?after rain\b/,
  /\b(?:can|may|might|often|sometimes|usually|mostly|generally|normally) (?:\w+ )?(?:dry|empty|low|short|stagnant)\b/,
  /\b(?:no|not|n't) (?:\w+ )?(?:water|run|flow)\b[^.]{0,30}\b(?:summer|winter|autumn|spring|season|dry)\b/,
  /\bdries (?:up|out)\b|\bdrying at\b|\bstops? running\b|\bthinner later\b|\bdoes not last\b/,
];

/** "never dries up, even in dry years" is the opposite of a doubt. */
const NEVER_DRY =
  /\b(?:never|does(?: not|n't)|has(?: not|n't| never)) (?:been known to |known to )?(?:dr(?:y|ies|ied)|runs? (?:dry|low|out)|fails?)\b(?: up| out)?(?:,? (?:not )?even [^,;.]*)?/g;

/** The first sentence of a text that casts doubt on a source, or null. */
export function doubtfulSentence(text: string | null | undefined): string | null {
  const sentences = (text ?? '').split(/(?<=[.!?])\s+|\n+/);
  const found = sentences.find(sentence => {
    const read = sentence.toLowerCase().replace(NEVER_DRY, '');
    return DOUBTFUL_WORDINGS.some(wording => wording.test(read));
  });
  return found === undefined ? null : found.trim().slice(0, 200);
}

/** The waypoint fields read here. */
export interface WaterPlace {
  type?: string | null;
  recordedWater?: RecordedWater;
  waterRecord?: WaterPointRecord;
  name?: string | null;
  description?: string | null;
}

/**
 * The water recorded at a place, or null. A turn-off never has any, whatever
 * it carries: the water is at the place it serves.
 */
export function recordedWaterAt(place: WaterPlace): RecordedWater | null {
  return place.recordedWater && !isAccessWaypoint(place.type) ? place.recordedWater : null;
}

/**
 * True when a place is water by its type, or is a hut or camp with water
 * recorded at it. A water waypoint recorded as not drinkable is neither: see
 * {@link undrinkableNote}.
 */
export function isWaterPlace(place: WaterPlace): boolean {
  if (isWaterWaypoint(place.type)) return place.waterRecord?.status !== 'not-drinkable';
  return recordedWaterAt(place) !== null;
}

/** The words that call a water waypoint not drinkable, or null. */
export function undrinkableNote(place: WaterPlace): string | null {
  const record = isWaterWaypoint(place.type) ? place.waterRecord : undefined;
  return record?.status === 'not-drinkable' ? (record.note ?? 'not drinkable') : null;
}

/** A waypoint's type as a list, popup or heading prints it: water recorded as not drinkable never reads as plain water. */
export function placeKindLabel(place: WaterPlace): string {
  const label = waypointTypeLabel(place.type);
  return undrinkableNote(place) === null ? label : `${label}, recorded as not drinkable`;
}

/** Words quoted from a record, and the waypoint they were said of when it is another one. */
export interface WaterQuote {
  text: string;
  from?: string;
}

/**
 * The record's own words that call a place's water seasonal, variable or
 * unreliable, or null when none do. A reviewed reading settles it either way;
 * the wordings are read only where there is none.
 */
export function waterDoubt(place: WaterPlace): WaterQuote | null {
  if (!isWaterPlace(place)) return null;
  if (!isWaterWaypoint(place.type)) {
    const water = recordedWaterAt(place)!;
    return water.unreliable ? { text: water.note ?? DOUBT_LABEL } : null;
  }
  const record = place.waterRecord;
  if (record) {
    if (record.status !== 'doubtful') return null;
    return { text: record.note ?? DOUBT_LABEL, ...(record.from ? { from: record.from } : {}) };
  }
  const text = doubtfulSentence(place.description) ?? doubtfulSentence(place.name);
  return text === null ? null : { text };
}

/** Every doubt to show with a place: its own record's or, where a hut's has none, that of the water beside it. */
export function waterDoubts(place: WaterPlace): WaterQuote[] {
  const own = waterDoubt(place);
  if (own) return [own];
  return isWaterWaypoint(place.type) ? [] : (recordedWaterAt(place)?.doubtBeside ?? []);
}

/** "“seasonal like all of them” (said of Cascade Creek 1)" */
export function waterQuoteText({ text, from }: WaterQuote): string {
  return `“${text.replace(/\.$/, '')}”${from ? ` (said of ${from})` : ''}`;
}

/** What the record says of a water place, one statement each: none when it says nothing more. */
function waterPlaceStatements(place: WaterPlace): string[] {
  const water = isWaterWaypoint(place.type) ? null : recordedWaterAt(place);
  const own = water ? [recordedWaterPhrase(water)] : [];
  // A hut's own doubt is in its phrase already.
  const doubts = water?.unreliable ? [] : waterDoubts(place);
  if (doubts.length > 0) {
    // A camp and the tap beside it often share a name.
    const quotes = doubts.map(({ text, from }) =>
      waterQuoteText({ text, ...(from ? { from: from === place.name ? `the water point ${from}` : from } : {}) })
    );
    return [...own, `recorded as ${DOUBT_LABEL}: ${quotes.join('; ')}`];
  }
  const note = !water && isWaterPlace(place) ? place.waterRecord?.note : undefined;
  return note ? [`the record says ${waterQuoteText({ text: note })}`] : own;
}

/** What to say of the record beside a water place's name, or null when it says nothing more. */
export function waterPlaceNote(place: WaterPlace): string | null {
  return waterPlaceStatements(place).join('; ') || null;
}

/** The same as a line of its own, for the place being looked at: "Water recorded here (tap, untreated)". */
export function ownWaterText(place: WaterPlace): string | null {
  return (
    waterPlaceStatements(place)
      .map(text => text[0].toUpperCase() + text.slice(1))
      .join('. ') || null
  );
}

/** "tank, about 600 m away, untreated": the supply, without what casts doubt on it. */
export function waterSupplyText(water: RecordedWater): string {
  // Newer trail data may name a supply or treatment this build has never heard of.
  const parts: string[] = [
    isKey(WATER_SUPPLY_LABELS, water.supply) ? WATER_SUPPLY_LABELS[water.supply] : WATER_SUPPLY_LABELS.supply,
  ];
  if (water.away) parts.push(`${water.away} away`);
  if (isKey(WATER_TREATMENT_LABELS, water.treatment)) parts.push(WATER_TREATMENT_LABELS[water.treatment]);
  return parts.join(', ');
}

/** "tank, untreated, seasonal, variable or unreliable: “can be empty late in summer”" */
export function recordedWaterText(water: RecordedWater): string {
  return (
    waterSupplyText(water) + (water.unreliable ? `, ${DOUBT_LABEL}` : '') + (water.note ? `: “${water.note}”` : '')
  );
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

const isQuotedText = (field: unknown): field is string =>
  typeof field === 'string' && field.length > 0 && field.length <= 300;

function readWaterQuote(value: unknown): WaterQuote[] {
  const { text, from } = (value ?? {}) as Record<string, unknown>;
  return isQuotedText(text) ? [{ text, ...(isQuotedText(from) ? { from } : {}) }] : [];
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
  if (isQuotedText(raw.note)) water.note = raw.note;
  const beside = Array.isArray(raw.doubtBeside) ? raw.doubtBeside.slice(0, 10).flatMap(readWaterQuote) : [];
  if (beside.length > 0) water.doubtBeside = beside;
  return water;
}

/** A `waterRecord` read from a file we did not write, or null when it is not one. */
export function readWaterPointRecord(value: unknown): WaterPointRecord | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const status = WATER_POINT_STATUSES.find(known => known === raw.status);
  if (!status) return null;
  const record: WaterPointRecord = { status };
  if (isQuotedText(raw.note)) record.note = raw.note;
  if (isQuotedText(raw.from)) record.from = raw.from;
  return record;
}
