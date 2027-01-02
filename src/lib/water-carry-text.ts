/**
 * How the water carries read, for the web planner, the trail page and the
 * phone alike. Each figure says what it assumes, and neither assumption is
 * called the right one: that is the hiker's to judge, from the records quoted.
 *
 * Platform-neutral: no DOM, no React, and nothing here is escaped.
 */

import { convertDistance, formatDistance, type DistanceUnit } from './format-distance';
import type { WaterGap, WaterSpan } from './plan-types';
import { DOUBT_LABEL, waterQuoteText, waterSupplyText } from './recorded-water';
import type { DoubtfulSource, WaterCarryAnalysis } from './water-carry-calculator';

/** "km 126.0", or "mi 78.3". */
export function waterKmLabel(km: number, unit: DistanceUnit): string {
  return `${unit} ${convertDistance(km, unit).toFixed(1)}`;
}

function endLabel(name: string, km: number, unit: DistanceUnit): string {
  if (name === 'Trail Start') return 'start';
  if (name === 'Trail End') return 'end';
  return `${name}, ${waterKmLabel(km, unit)}`;
}

/** "Simsons, km 126.0 → Lake Monibeong, km 151.0"; the range's own ends are "start" and "end". */
export function waterSpanText(span: WaterSpan, unit: DistanceUnit): string {
  return `${endLabel(span.fromName, span.fromKm, unit)} → ${endLabel(span.toName, span.toKm, unit)}`;
}

/** "if all 16 places recorded as seasonal, variable or unreliable are empty" */
export function ifAllEmptyText(count: number): string {
  const places = count === 1 ? 'the one place' : count === 2 ? 'both places' : `all ${count} places`;
  return `if ${places} recorded as ${DOUBT_LABEL} ${count === 1 ? 'is' : 'are'} empty`;
}

export interface WaterHeadline {
  /** What the figure assumes. */
  label: string;
  distance: string;
  where: string;
}

/** The longest carry on each assumption, to be shown at the same size; only the first when nothing is doubtful. */
export function waterHeadlines(
  { longest, longestIfEmpty, doubtful }: Pick<WaterCarryAnalysis, 'longest' | 'longestIfEmpty' | 'doubtful'>,
  unit: DistanceUnit
): WaterHeadline[] {
  const headline = (label: string, span: WaterSpan | null): WaterHeadline[] =>
    span ? [{ label, distance: formatDistance(span.distanceKm, unit), where: waterSpanText(span, unit) }] : [];
  return [
    ...headline('Longest between places with water recorded', longest),
    ...(doubtful.length > 0 ? headline(`Longest ${ifAllEmptyText(doubtful.length)}`, longestIfEmpty) : []),
  ];
}

/** The mark on a gap at the hiker's threshold (already in their unit), or null. The two kinds never read alike. */
export function waterGapMark(gap: WaterGap, threshold: string): { kind: 'recorded' | 'if-empty'; text: string } | null {
  if (gap.isDryStretch) return { kind: 'recorded', text: `No water recorded for ${threshold} or more` };
  if (!gap.ifEmpty) return null;
  const { names } = gap.ifEmpty;
  const empty = names.length === 1 ? `${names[0]} is empty` : `these are empty: ${names.join(', ')}`;
  return { kind: 'if-empty', text: `${threshold} or more if ${empty}` };
}

/** One doubtful place: where it is, what its record says, and the carry past it if it is empty. */
export function doubtfulSourceText(source: DoubtfulSource, unit: DistanceUnit): string {
  const supply = source.recorded ? ` (${waterSupplyText(source.recorded)})` : '';
  const quotes = source.doubts.map(waterQuoteText).join('; ');
  const { ifEmpty } = source;
  return (
    `${source.name}, ${waterKmLabel(source.km, unit)}${supply}: ${quotes}. ` +
    `If this one is empty: ${formatDistance(ifEmpty.distanceKm, unit)}, ${waterSpanText(ifEmpty, unit)}.`
  );
}

/** "Not counted as water: Drinking water, km 12.3: “Tagged in OpenStreetMap as not drinkable.”" */
export function undrinkableText({ name, km, note }: WaterCarryAnalysis['undrinkable'][number], unit: DistanceUnit) {
  return `Not counted as water: ${name}, ${waterKmLabel(km, unit)}: “${note}”`;
}

/** What the marks on the gaps a short list leaves out come to, a line for each kind; empty when none has one. */
export function unlistedGapTexts(unlisted: readonly WaterGap[], threshold: string): string[] {
  const line = (count: number, one: string, many: string) =>
    count === 0 ? [] : [`${count} more ${count === 1 ? `gap ${one}` : `gaps ${many}`}`];
  const red = unlisted.filter(gap => gap.isDryStretch).length;
  const ifEmpty = unlisted.filter(gap => gap.ifEmpty);
  const empty = ifEmpty.some(gap => gap.ifEmpty!.names.length > 1)
    ? 'one or more doubtful places are empty'
    : 'a doubtful place is empty';
  return [
    ...line(red, `has no water recorded for ${threshold} or more`, `have no water recorded for ${threshold} or more`),
    ...line(ifEmpty.length, `reaches ${threshold} if ${empty}`, `reach ${threshold} if ${empty}`),
  ];
}

/** Said when no place measured is free of doubt (the CDT's are all cache boxes), or null. */
export function allDoubtfulText({ sources }: Pick<WaterCarryAnalysis, 'sources'>): string | null {
  return sources.length > 0 && sources.every(source => source.doubts)
    ? 'Every place with water recorded here is one of those, so the second figure is the whole distance.'
    : null;
}
