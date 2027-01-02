/**
 * Water carry distance calculator.
 *
 * Analyzes water source spacing along a trail to identify dry stretches
 * and help hikers plan water carries. Safety-critical for Australian trails.
 *
 * Shared between the web planner and the mobile app.
 */

import type { PlanWaypoint, WaterGap, WaterStretch } from './plan-types';
import { placeWalk } from './day-calculator';
import {
  isWaterPlace,
  recordedWaterAt,
  recordedWaterPhrase,
  saysUnreliable,
  type RecordedWater,
} from './recorded-water';
import { isWaterWaypoint } from './waypoint-taxonomy';

export type { WaterGap, WaterStretch };

export interface WaterSource {
  name: string;
  km: number;
  type: string;
  /** The words that call it seasonal or unreliable. */
  seasonalNote?: string;
  /** Our data calls it seasonal or unreliable, here or in its second record of the same water. */
  unreliable?: true;
  /**
   * The walk from the route to the source, one way, when it is off the route
   * (`placeWalk`): it is carried twice, in to the source on the carry before
   * it and back out on the carry after.
   */
  offTrailKm?: number;
  /** What is recorded there, when the source is a hut or campsite. */
  recorded?: RecordedWater;
}

export interface WaterCarryAnalysis {
  sources: WaterSource[];
  gaps: WaterGap[];
  /** The gaps grouped between sources not marked unreliable: what the flag, the order and the longest go by. */
  stretches: WaterStretch[];
  /** The longest stretch, so an unreliable source never shortens it. */
  longestGapKm: number;
  /** How many stretches reach the hiker's threshold. */
  dryStretchCount: number;
  hasWaterData: boolean;
}

// The dry-stretch threshold is the hiker's (`PlanThresholds.dryStretchKm` in
// plan-types), so the functions below require it rather than defaulting.

/**
 * A hut's own record and a water waypoint this close together are taken as the
 * same water recorded twice, so a doubt recorded about one holds for both.
 */
const SAME_WATER_KM = 0.25;

/**
 * Extract water sources from trail waypoints, sorted by km.
 */
export function extractWaterSources(waypoints: PlanWaypoint[]): WaterSource[] {
  const sources: WaterSource[] = waypoints
    .filter(isWaterPlace)
    .map(wp => {
      // A hut's description is about the hut: what it says of the water was
      // read by a person, and is in the record.
      const recorded = isWaterWaypoint(wp.type) ? null : recordedWaterAt(wp);
      let seasonalNote: string | undefined;
      if (recorded) {
        if (recorded.unreliable) seasonalNote = recorded.note;
      } else if (saysUnreliable(wp.description) || saysUnreliable(wp.name)) {
        seasonalNote = wp.description || wp.name;
      }
      const unreliable = recorded ? recorded.unreliable === true : seasonalNote !== undefined;
      const walk = placeWalk(wp);
      return {
        name: wp.name ?? 'Water',
        km: wp.totalDistance ?? 0,
        type: wp.type ?? 'water',
        seasonalNote,
        ...(unreliable ? { unreliable: true as const } : {}),
        ...(walk ? { offTrailKm: walk.km } : {}),
        ...(recorded ? { recorded } : {}),
      };
    })
    // At one km, the source nearest the route first: it is the one to use.
    .sort((a, b) => a.km - b.km || (a.offTrailKm ?? 0) - (b.offTrailKm ?? 0));
  const sameWater = (a: WaterSource, b: WaterSource) =>
    !a.recorded !== !b.recorded &&
    Math.abs(a.km - b.km) + Math.abs((a.offTrailKm ?? 0) - (b.offTrailKm ?? 0)) <= SAME_WATER_KM;
  const doubted = sources.filter(s => s.unreliable);
  return sources.map(s =>
    !s.unreliable && doubted.some(d => sameWater(s, d)) ? { ...s, unreliable: true as const } : s
  );
}

/**
 * The gaps between consecutive water sources, including the range's start and
 * end, grouped into the stretches between sources not marked unreliable.
 *
 * A carry is measured as walked: the route km between the two sources, plus
 * the walk back to the route from the one it starts at and the walk in to the
 * one it ends at when they are off the route. A source 2 km down a side
 * valley adds 2 km to the carry on each side of it, which is how far the
 * water has to last.
 *
 * A source recorded as seasonal or unreliable ends a gap but never a stretch:
 * when it is empty the water has to last from the source before it to the one
 * after. The threshold is held against the whole stretch.
 *
 * With no sources the whole range is one gap, start to end. Whether that
 * means "dry" or "unmapped" is the caller's to say (`hasWaterData`); what this
 * must never do is report a waterless range as having no carry at all.
 */
export function computeWaterStretches(
  sources: WaterSource[],
  trailStartKm: number,
  trailEndKm: number,
  dryStretchThreshold: number
): WaterStretch[] {
  // NaN would flag nothing, which is the dangerous way to be wrong.
  if (!Number.isFinite(dryStretchThreshold)) {
    throw new RangeError(
      `computeWaterStretches: dryStretchThreshold must be a number, got ${String(dryStretchThreshold)}`
    );
  }
  const effectiveThreshold = Math.max(0, dryStretchThreshold);

  // A source is no use when another is reached for no more walking: one at the
  // same km nearer the route, or one on the route a short way along from a
  // tap 2.4 km down a side valley. Keeping it would list a carry from the far
  // tap to the near one that nobody walks. An unreliable source never makes
  // one that is not marked so redundant; between two alike, ties keep the first.
  const reach = (s: End) => s.offTrailKm ?? 0;
  const deduped = sources.filter(
    (s, i) =>
      !sources.some((t, j) => {
        if (j === i || (t.unreliable && !s.unreliable)) return false;
        const cost = Math.abs(t.km - s.km) + reach(t);
        if (cost !== reach(s)) return cost < reach(s);
        return t.km === s.km && (j < i || (s.unreliable === true && !t.unreliable));
      })
  );

  type End = Pick<WaterSource, 'name' | 'km' | 'offTrailKm' | 'recorded' | 'unreliable'>;
  const walked = (from: End, to: End) => to.km - from.km + reach(from) + reach(to);
  const rounded = (km: number) => Math.round(km * 10) / 10;

  const ends: End[] = [{ name: 'Trail Start', km: trailStartKm }, ...deduped, { name: 'Trail End', km: trailEndKm }];
  const stretches: WaterStretch[] = [];
  let first = 0;
  for (let last = 1; last < ends.length; last++) {
    if (ends[last].unreliable) continue;
    const legs: [End, End][] = [];
    for (let i = first + 1; i <= last; i++) {
      if (ends[i].km > ends[i - 1].km) legs.push([ends[i - 1], ends[i]]);
    }
    const [from, to] = [ends[first], ends[last]];
    first = last;
    if (legs.length === 0) continue;
    // A detour to an unreliable source near the range's end can outrun the stretch itself.
    const distance = Math.max(walked(from, to), ...legs.map(([a, b]) => walked(a, b)));
    stretches.push({
      fromName: from.name,
      toName: to.name,
      fromKm: from.km,
      toKm: to.km,
      distanceKm: rounded(distance),
      isDryStretch: distance >= effectiveThreshold,
      gaps: legs.map(([a, b]) => ({
        fromName: a.name,
        toName: b.name,
        fromKm: a.km,
        toKm: b.km,
        distanceKm: rounded(walked(a, b)),
        isDryStretch: walked(a, b) >= effectiveThreshold,
        ...(a.unreliable ? { fromUnreliable: true as const } : {}),
        ...(b.unreliable ? { toUnreliable: true as const } : {}),
        ...(reach(a) > 0 ? { fromOffTrailKm: reach(a) } : {}),
        ...(reach(b) > 0 ? { toOffTrailKm: reach(b) } : {}),
        ...(a.recorded ? { fromRecorded: a.recorded } : {}),
        ...(b.recorded ? { toRecorded: b.recorded } : {}),
      })),
    });
  }
  return stretches;
}

/** The gaps of {@link computeWaterStretches}, in route order. */
export function computeWaterGaps(...args: Parameters<typeof computeWaterStretches>): WaterGap[] {
  return computeWaterStretches(...args).flatMap(stretch => stretch.gaps);
}

/**
 * Full water carry analysis for a trail.
 *
 * Returns sources, gaps between them, dry stretch warnings, and whether
 * the trail has any water data at all.
 */
export function analyzeWaterCarry(
  waypoints: PlanWaypoint[],
  totalDistanceKm: number,
  dryStretchThreshold: number
): WaterCarryAnalysis {
  const sources = extractWaterSources(waypoints);
  const hasWaterData = sources.length > 0;

  if (!hasWaterData) {
    return { sources: [], gaps: [], stretches: [], longestGapKm: 0, dryStretchCount: 0, hasWaterData: false };
  }

  const stretches = computeWaterStretches(sources, 0, totalDistanceKm, dryStretchThreshold);
  const gaps = stretches.flatMap(stretch => stretch.gaps);
  const longestGapKm = stretches.reduce((max, g) => Math.max(max, g.distanceKm), 0);
  const dryStretchCount = stretches.filter(g => g.isDryStretch).length;

  return { sources, gaps, stretches, longestGapKm, dryStretchCount, hasWaterData };
}

/**
 * Get water sources and gaps scoped to a section of trail.
 *
 * A section with no source in it, on a trail that maps water elsewhere, is one
 * carry from the section start to its end — a dry stretch when it is long
 * enough — and `hasWaterData` stays true: no water recorded for that far is the
 * most important carry to report, not a reason to report none. Only a trail with no water sources at all is `hasWaterData:
 * false` ("no mapped water sources"), because then the absence says nothing.
 */
export function analyzeWaterCarryForSection(
  waypoints: PlanWaypoint[],
  startKm: number,
  endKm: number,
  dryStretchThreshold: number
): WaterCarryAnalysis {
  const allSources = extractWaterSources(waypoints);
  const sectionSources = allSources.filter(s => s.km >= startKm && s.km <= endKm);

  if (allSources.length === 0) {
    return { sources: [], gaps: [], stretches: [], longestGapKm: 0, dryStretchCount: 0, hasWaterData: false };
  }

  const stretches = computeWaterStretches(sectionSources, startKm, endKm, dryStretchThreshold);
  const gaps = stretches.flatMap(stretch => stretch.gaps);
  const longestGapKm = stretches.reduce((max, g) => Math.max(max, g.distanceKm), 0);
  const dryStretchCount = stretches.filter(g => g.isDryStretch).length;

  return {
    sources: sectionSources,
    gaps,
    stretches,
    longestGapKm,
    dryStretchCount,
    hasWaterData: true,
  };
}

/** What is on record at a source, for the line under a gap; null when that is nothing beyond its name. */
function sourceNote(name: string, recorded: RecordedWater | undefined, unreliable: boolean | undefined) {
  const parts: string[] = [];
  if (recorded) parts.push(recordedWaterPhrase(recorded));
  // Its other record, as a water waypoint, may be the one that says so.
  if (unreliable && !recorded?.unreliable) parts.push('recorded as seasonal or unreliable');
  return parts.length > 0 ? `${name}: ${parts.join('; ')}` : null;
}

export function gapStartNote(gap: WaterGap): string | null {
  return sourceNote(gap.fromName, gap.fromRecorded, gap.fromUnreliable);
}

export function gapEndNote(gap: WaterGap): string | null {
  return sourceNote(gap.toName, gap.toRecorded, gap.toUnreliable);
}

/** True when a stretch passes sources recorded as unreliable, so its figure and its gaps' differ. */
export function passesUnreliableWater(stretch: WaterStretch): boolean {
  return stretch.gaps.length > 1;
}

/** What a stretch's own figure means, said after it when it passes unreliable sources. */
export const UNRELIABLE_BETWEEN = 'with only water recorded as seasonal or unreliable in between';
