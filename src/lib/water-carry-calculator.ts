/**
 * Water carry distance calculator.
 *
 * Analyzes water source spacing along a trail to identify dry stretches
 * and help hikers plan water carries. Safety-critical for Australian trails.
 *
 * Shared between the web planner and the mobile app.
 */

import type { PlanWaypoint, WaterGap, WaterSpan } from './plan-types';
import { placeWalk } from './day-calculator';
import {
  DOUBT_LABEL,
  isWaterPlace,
  recordedWaterAt,
  undrinkableNote,
  waterDoubt,
  waterPlaceNote,
  waterQuoteText,
  type RecordedWater,
  type WaterQuote,
} from './recorded-water';
import { isWaterWaypoint } from './waypoint-taxonomy';

export type { WaterGap, WaterSpan };

/** A place with water recorded: a water waypoint, a hut or camp, or the two side by side. */
export interface WaterSource {
  name: string;
  km: number;
  type: string;
  /** The record's words that call it seasonal, variable or unreliable; absent when none do. */
  doubts?: WaterQuote[];
  /**
   * The walk from the route to the source, one way, when it is off the route
   * (`placeWalk`): it is carried twice, in to the source on the carry before
   * it and back out on the carry after.
   */
  offTrailKm?: number;
  /** What is recorded there, when the source is a hut or campsite. */
  recorded?: RecordedWater;
  /** What to say of the record beside the name (`waterPlaceNote`). */
  note?: string;
}

/** A place whose record casts doubt on its water, and the carry past it when it is empty. */
export interface DoubtfulSource extends WaterSource {
  doubts: WaterQuote[];
  /** From the place with water recorded before it to the one after, whatever is recorded of those two. */
  ifEmpty: WaterSpan;
}

export interface WaterCarryAnalysis {
  sources: WaterSource[];
  /** Between consecutive places with water recorded, in route order: what the red flag goes by. */
  gaps: WaterGap[];
  /** The longest of `gaps`; null with none. */
  longest: WaterSpan | null;
  /** The longest when every place in `doubtful` is empty; the same as `longest` when there are none. */
  longestIfEmpty: WaterSpan | null;
  /** The places recorded as seasonal, variable or unreliable, the longest carry past one first. */
  doubtful: DoubtfulSource[];
  /** Water waypoints recorded as not drinkable: on no other list here. */
  undrinkable: { name: string; km: number; note: string }[];
  longestGapKm: number;
  dryStretchCount: number;
  hasWaterData: boolean;
}

// The dry-stretch threshold is the hiker's (`PlanThresholds.dryStretchKm` in
// plan-types), so the functions below require it rather than defaulting.

/** A hut or camp and what is recorded within this of it, along the route and off it, are one place. */
const SAME_PLACE_KM = 0.25;

/**
 * The places with water recorded, sorted by km.
 *
 * A hut, its campsite and the tap marked beside them are one place. It is
 * doubtful when every water waypoint there is, and a hut's or camp's own record
 * is asked only where there is none: the waypoint is about the water, and the
 * hut's may say no more than "tank".
 */
export function extractWaterSources(waypoints: PlanWaypoint[]): WaterSource[] {
  const points = waypoints
    .filter(isWaterPlace)
    .map(wp => {
      const walk = placeWalk(wp);
      const recorded = isWaterWaypoint(wp.type) ? null : recordedWaterAt(wp);
      return { wp, km: wp.totalDistance ?? 0, reach: walk?.km ?? 0, recorded, doubt: waterDoubt(wp) };
    })
    // At one km, the source nearest the route first: it is the one to use.
    .sort((a, b) => a.km - b.km || a.reach - b.reach);
  type Point = (typeof points)[number];

  const placeOf = new Map<Point, Point[]>();
  for (const camp of points) {
    if (!camp.recorded || placeOf.has(camp)) continue;
    const place = points.filter(
      p => !placeOf.has(p) && Math.abs(p.km - camp.km) + Math.abs(p.reach - camp.reach) <= SAME_PLACE_KM
    );
    for (const p of place) placeOf.set(p, place);
  }
  const places = new Set(points.map(p => placeOf.get(p) ?? [p]));

  return [...places]
    .map(place => {
      const camp = place.find(p => p.recorded);
      const taps = place.filter(p => !p.recorded);
      // The nearest to the route is the one walked to; the camp gives the name.
      const nearest = place.reduce((best, p) => (p.reach < best.reach ? p : best), camp ?? place[0]);
      const doubtful = (taps.length > 0 ? taps : place).every(p => p.doubt);
      const quotes = doubtful ? place.flatMap(p => p.doubt ?? []) : [];
      const doubts = quotes.filter((d, i) => quotes.findIndex(other => other.text === d.text) === i);
      const named = (camp ?? place[0]).wp;
      // The camp's own record may say no more than "tank", with the doubt on the
      // tap beside it; or be doubtful itself, beside a tap that is not.
      const sure = taps.filter(p => !p.doubt).map(p => p.wp.name ?? 'water');
      const beside = !camp
        ? null
        : !camp.doubt && doubts.length > 0
          ? `recorded as ${DOUBT_LABEL}: ${doubts.map(waterQuoteText).join('; ')}`
          : camp.doubt && sure.length > 0
            ? `beside it, without that mark: ${[...new Set(sure)].join(', ')}`
            : null;
      const note = [waterPlaceNote(named), beside].filter(Boolean).join('; ');
      return {
        name: named.name ?? 'Water',
        km: nearest.km,
        type: named.type ?? 'water',
        ...(doubts.length > 0 ? { doubts } : {}),
        ...(nearest.reach > 0 ? { offTrailKm: nearest.reach } : {}),
        ...(camp?.recorded ? { recorded: camp.recorded } : {}),
        ...(note ? { note } : {}),
      };
    })
    .sort((a, b) => a.km - b.km || (a.offTrailKm ?? 0) - (b.offTrailKm ?? 0));
}

/** What {@link computeWaterCarries} measures. */
type WaterCarries = Pick<WaterCarryAnalysis, 'gaps' | 'longest' | 'longestIfEmpty' | 'doubtful'>;

/**
 * The carries between consecutive places with water recorded, including the
 * range's start and end, and what they come to when the doubtful ones are empty.
 *
 * A carry is measured as walked: the route km between the two sources, plus
 * the walk back to the route from the one it starts at and the walk in to the
 * one it ends at when they are off the route. A source 2 km down a side
 * valley adds 2 km to the carry on each side of it, which is how far the
 * water has to last.
 *
 * A source recorded as seasonal, variable or unreliable ends a carry like any
 * other, and the red flag (`isDryStretch`) is for these. A shorter one that
 * reaches the threshold only once such sources are empty says which (`ifEmpty`).
 *
 * With no sources the whole range is one gap, start to end. Whether that
 * means "dry" or "unmapped" is the caller's to say (`hasWaterData`); what this
 * must never do is report a waterless range as having no carry at all.
 */
export function computeWaterCarries(
  sources: WaterSource[],
  trailStartKm: number,
  trailEndKm: number,
  dryStretchThreshold: number
): WaterCarries {
  // NaN would flag nothing, which is the dangerous way to be wrong.
  if (!Number.isFinite(dryStretchThreshold)) {
    throw new RangeError(
      `computeWaterCarries: dryStretchThreshold must be a number, got ${String(dryStretchThreshold)}`
    );
  }
  const threshold = Math.max(0, dryStretchThreshold);

  // A source is no use when another is reached for no more walking: one at the
  // same km nearer the route, or one on the route a short way along from a
  // tap 2.4 km down a side valley. Keeping it would list a carry from the far
  // tap to the near one that nobody walks. A doubtful source never makes one
  // that is not redundant; between two alike, ties keep the first.
  const reach = (s: Pick<WaterSource, 'offTrailKm'>) => s.offTrailKm ?? 0;
  const deduped = sources.filter(
    (s, i) =>
      !sources.some((t, j) => {
        if (j === i || (t.doubts && !s.doubts)) return false;
        const cost = Math.abs(t.km - s.km) + reach(t);
        if (cost !== reach(s)) return cost < reach(s);
        return t.km === s.km && (j < i || (s.doubts !== undefined && !t.doubts));
      })
  );

  const ends: Omit<WaterSource, 'type'>[] = [
    { name: 'Trail Start', km: trailStartKm },
    ...deduped,
    { name: 'Trail End', km: trailEndKm },
  ];
  /** Km walked from one end to another with nothing between. A detour to one between can outrun the whole. */
  const walked = (from: number, to: number): number => {
    let km = ends[to].km - ends[from].km + reach(ends[from]) + reach(ends[to]);
    for (let i = from; to - from > 1 && i < to; i++) {
      if (ends[i + 1].km > ends[i].km) km = Math.max(km, walked(i, i + 1));
    }
    return km;
  };
  const span = (from: number, to: number): WaterSpan => ({
    fromName: ends[from].name,
    toName: ends[to].name,
    fromKm: ends[from].km,
    toKm: ends[to].km,
    distanceKm: Math.round(walked(from, to) * 10) / 10,
  });
  const allDoubtful = (from: number, to: number) => ends.slice(from + 1, to).every(end => end.doubts);

  /** The fewest neighbouring doubtful sources whose being empty makes gap `i` reach the threshold. */
  const ifEmpty = (i: number): WaterGap['ifEmpty'] => {
    for (let extra = 1; extra < ends.length - 1; extra++) {
      let best: [number, number] | null = null;
      let open = false;
      for (let from = Math.max(0, i - extra); from <= i; from++) {
        const to = from + extra + 1;
        if (to >= ends.length || !allDoubtful(from, to)) continue;
        open = true;
        const longer = !best || walked(from, to) > walked(...best);
        if (walked(from, to) >= threshold && longer) best = [from, to];
      }
      if (best) {
        const names = ends.slice(best[0] + 1, best[1]).map(end => end.name);
        return { ...span(...best), names: [...new Set(names)] };
      }
      if (!open) return undefined;
    }
    return undefined;
  };

  const gaps: WaterGap[] = [];
  const doubtful: DoubtfulSource[] = [];
  const spans: WaterSpan[] = [];
  let sure = 0;
  for (let i = 1; i < ends.length; i++) {
    const [from, to] = [ends[i - 1], ends[i]];
    if (to.km > from.km) {
      const isDryStretch = walked(i - 1, i) >= threshold;
      const mark = isDryStretch ? undefined : ifEmpty(i - 1);
      gaps.push({
        ...span(i - 1, i),
        isDryStretch,
        ...(mark ? { ifEmpty: mark } : {}),
        ...(reach(from) > 0 ? { fromOffTrailKm: reach(from) } : {}),
        ...(reach(to) > 0 ? { toOffTrailKm: reach(to) } : {}),
        ...(to.note ? { toNote: to.note } : {}),
        ...(to.doubts ? { toDoubtful: true as const } : {}),
      });
    }
    const source = deduped[i - 1];
    if (to.doubts) {
      doubtful.push({ ...source, doubts: to.doubts, ifEmpty: span(i - 1, i + 1) });
    } else {
      if (to.km > ends[sure].km) spans.push(span(sure, i));
      sure = i;
    }
  }
  doubtful.sort((a, b) => b.ifEmpty.distanceKm - a.ifEmpty.distanceKm);
  return { gaps, longest: longestSpan(gaps), longestIfEmpty: longestSpan(spans), doubtful };
}

/** The first of the longest, without a gap's other fields. */
function longestSpan(spans: readonly WaterSpan[]): WaterSpan | null {
  if (spans.length === 0) return null;
  const { fromName, toName, fromKm, toKm, distanceKm } = spans.reduce((best, s) =>
    s.distanceKm > best.distanceKm ? s : best
  );
  return { fromName, toName, fromKm, toKm, distanceKm };
}

/** The gaps of {@link computeWaterCarries}. */
export function computeWaterGaps(...args: Parameters<typeof computeWaterCarries>): WaterGap[] {
  return computeWaterCarries(...args).gaps;
}

/** Full water carry analysis for a whole trail. */
export function analyzeWaterCarry(
  waypoints: PlanWaypoint[],
  totalDistanceKm: number,
  dryStretchThreshold: number
): WaterCarryAnalysis {
  return analyzeWaterCarryForSection(waypoints, 0, totalDistanceKm, dryStretchThreshold);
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
  const undrinkable = waypoints.flatMap(wp => {
    const note = undrinkableNote(wp);
    const km = wp.totalDistance ?? 0;
    return note !== null && km >= startKm && km <= endKm ? [{ name: wp.name ?? 'Water', km, note }] : [];
  });
  if (allSources.length === 0) {
    return {
      sources: [],
      gaps: [],
      longest: null,
      longestIfEmpty: null,
      doubtful: [],
      undrinkable,
      longestGapKm: 0,
      dryStretchCount: 0,
      hasWaterData: false,
    };
  }

  const sources = allSources.filter(s => s.km >= startKm && s.km <= endKm);
  const carries = computeWaterCarries(sources, startKm, endKm, dryStretchThreshold);
  return {
    sources,
    ...carries,
    undrinkable,
    longestGapKm: carries.longest?.distanceKm ?? 0,
    dryStretchCount: carries.gaps.filter(g => g.isDryStretch).length,
    hasWaterData: true,
  };
}
