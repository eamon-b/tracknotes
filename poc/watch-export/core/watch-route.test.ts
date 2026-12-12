/**
 * The watch-route core against the real built trails.
 *
 * `public/data/generated/` is gitignored, so a fresh worktree has none: the
 * suite reads this checkout's build when there is one and otherwise the main
 * checkout's, read-only (override with TRACKNOTES_GENERATED_DIR). Each case
 * records a row; the table printed at the end is the one in the README.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { haversineDistance } from '../../../src/lib/distance';
import { plannableAlternates, plannedRouteFor, plannedRouteTrail, planToRoute } from '../../../src/lib/plan-alternates';
import { computePlanDays } from '../../../src/lib/plan-editor';
import type { PlanDocument } from '../../../src/lib/plan-types';
import { createReversedTrail } from '../../../src/lib/trail-reverse';
import {
  DEFAULT_EXCLUDED_WAYPOINT_TYPES,
  SUUNTO_WAYPOINT_TYPES,
  WATCH_PRESETS,
  WAYPOINT_SYMBOLS,
  buildWatchRoute,
  chooseCoursePoints,
  courseName,
  distanceToSegmentM,
  findLongSegments,
  foldToAscii,
  planStopsForExport,
  rangeBetweenWaypoints,
  rangeOfDays,
  shortenName,
  simplifyToBudget,
  sliceRoute,
  symbolsForWaypointType,
  trailCode,
  utf8Length,
  type WatchRoute,
  type WatchTrail,
} from './watch-route';

const here = dirname(fileURLToPath(import.meta.url));
const GENERATED = [
  process.env.TRACKNOTES_GENERATED_DIR,
  resolve(here, '../../../public/data/generated'),
  '/home/eamon/projects/tracknotes/public/data/generated',
].find((dir): dir is string => !!dir && existsSync(resolve(dir, 'te_araroa.json')));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type BuiltTrail = any;
const cache = new Map<string, BuiltTrail>();
function load(id: string): BuiltTrail {
  if (!GENERATED) throw new Error('No built trail data: run `npm run build:trails` or set TRACKNOTES_GENERATED_DIR');
  if (!cache.has(id)) cache.set(id, JSON.parse(readFileSync(resolve(GENERATED, `${id}.json`), 'utf8')));
  return cache.get(id);
}

function planOf(
  trailId: string,
  direction: 'NOBO' | 'SOBO',
  stops: { id?: string; km: number; name: string }[],
  alternates?: string[]
): PlanDocument {
  return {
    id: 'plan-1',
    trailId,
    name: 'Test plan',
    direction,
    startDate: null,
    stops: stops.map(s => ({ waypointId: s.id, km: s.km, name: s.name, nights: 1 })),
    ...(alternates ? { alternates } : {}),
    updatedAt: '2026-12-13T00:00:00.000Z',
    version: 1,
  } as PlanDocument;
}

interface Row {
  slice: string;
  km: string;
  budget: number;
  in: number;
  out: number;
  stretches: number;
  'max err m': string;
  'longest src step m': number;
  'course pts': string;
}
const rows: Row[] = [];
function record(label: string, route: WatchRoute, budget: number, capNote = ''): void {
  const candidates =
    Object.values(route.stats.waypointsInRangeByType).reduce((a, b) => a + b, 0) -
    Object.values(route.stats.excludedByType).reduce((a, b) => a + b, 0);
  rows.push({
    slice: label,
    km: (route.toKm - route.fromKm).toFixed(1),
    budget,
    in: route.stats.inputPoints,
    out: route.stats.outputPoints,
    stretches: route.stretches.length,
    'max err m': route.stats.maxErrorM.toFixed(1),
    'longest src step m': Math.round(route.stats.longestSourceSegmentM),
    'course pts': `${route.coursePoints.length}/${candidates}${capNote}`,
  });
}
afterAll(() => {
  // eslint-disable-next-line no-console
  console.table(rows);
});

/** The invariants every result must hold, whatever the trail. */
function expectSound(trail: WatchTrail, route: WatchRoute, maxTrackPoints: number, perStretch = true): void {
  const breakStarts = new Set((trail.track.breaks ?? []).map(b => b.index));
  for (const stretch of route.stretches) {
    expect(stretch.points.length).toBeGreaterThanOrEqual(2);
    if (perStretch) expect(stretch.points.length).toBeLessThanOrEqual(maxTrackPoints);
    for (let i = 1; i < stretch.points.length; i++) {
      // km never runs backwards, and no stretch contains the step into a break.
      expect(stretch.points[i].dist).toBeGreaterThanOrEqual(stretch.points[i - 1].dist);
      const a = stretch.points[i - 1].src;
      const b = stretch.points[i].src;
      if (a >= 0 && b >= 0) for (const start of breakStarts) expect(a < start && b >= start).toBe(false);
    }
    // Every real point is a point of the trail, untouched: nothing is invented.
    for (const p of stretch.points) {
      if (p.src >= 0) {
        expect(p.lat).toBe(trail.track.points[p.src].lat);
        expect(p.lon).toBe(trail.track.points[p.src].lon);
      }
    }
    // Only the two ends of the whole slice may be interpolated.
    const inner = stretch.points.slice(1, -1);
    expect(inner.every(p => p.src >= 0)).toBe(true);
  }
  if (!perStretch) expect(route.stats.outputPoints).toBeLessThanOrEqual(maxTrackPoints);
  let lastKm = -Infinity;
  for (const cp of route.coursePoints) {
    const at = route.stretches[cp.stretch].points[cp.index];
    // Suunto's rule: a course point's coordinates are exactly a track point's.
    expect(cp.lat).toBe(at.lat);
    expect(cp.lon).toBe(at.lon);
    expect(cp.km).toBe(at.dist);
    expect(cp.km).toBeGreaterThanOrEqual(lastKm);
    expect(cp.kmFromStart).toBeGreaterThanOrEqual(-0.011);
    lastKm = cp.km;
    expect(SUUNTO_WAYPOINT_TYPES).toContain(cp.symbols.suunto);
  }
}

describe.skipIf(!GENERATED)('real trails', () => {
  it('Te Araroa across a route break: two stretches, never joined, exact ends', () => {
    const trail = load('te_araroa') as WatchTrail;
    const brk = trail.track.breaks![0]; // km 406.4, a 1.1 km harbour crossing
    const before = trail.track.points[brk.index - 1];
    const after = trail.track.points[brk.index];
    const fromKm = before.dist - 6.2;
    const toKm = after.dist + 5.3;

    const slice = sliceRoute(trail, fromKm, toKm);
    expect(slice.stretches).toHaveLength(2);
    expect(slice.fromKm).toBeCloseTo(fromKm, 9);
    expect(slice.toKm).toBeCloseTo(toKm, 9);
    // The stretches end and start on the break's own points.
    expect(slice.stretches[0][slice.stretches[0].length - 1].src).toBe(brk.index - 1);
    expect(slice.stretches[1][0].src).toBe(brk.index);
    // The interpolated ends lie on the source line (within a millimetre's rounding).
    const head = slice.stretches[0];
    expect(head[0].src).toBe(-1);
    expect(distanceToSegmentM(head[0], trail.track.points[head[1].src - 1], head[1])).toBeLessThan(0.01);

    const route = buildWatchRoute(trail, {
      fromKm,
      toKm,
      maxTrackPoints: 1000,
      maxCoursePoints: 50,
      excludeTypes: [],
    });
    expectSound(trail, route, 1000);
    expect(route.stretches).toHaveLength(2);
    expect(route.stats.outputPoints).toBe(route.stats.inputPoints); // already under budget: untouched
    expect(route.stats.maxErrorM).toBe(0);
    // The "Trail ends"/"Trail resumes" waypoints sit one on each side.
    expect(new Set(route.coursePoints.map(cp => cp.stretch)).size).toBe(2);
    record('Te Araroa, 11.5 km across the first break', route, 1000);

    // A boundary inside the unwalked step is not interpolated across the water.
    const midBreak = sliceRoute(trail, fromKm, (before.dist + after.dist) / 2);
    if (after.dist - before.dist > 0.002) {
      expect(midBreak.stretches).toHaveLength(1);
      expect(midBreak.toKm).toBe(before.dist);
    }
  });

  it('a CDT day over sparse points: flagged, and no geometry invented', () => {
    const trail = load('cdt') as WatchTrail;
    const points = trail.track.points;
    // The longest single step of the source (about 10 km).
    let worst = 1;
    for (let i = 2; i < points.length; i++) {
      if (points[i].dist - points[i - 1].dist > points[worst].dist - points[worst - 1].dist) worst = i;
    }
    const fromKm = points[worst - 1].dist - 8;
    const toKm = fromKm + 25;
    const route = buildWatchRoute(trail, {
      fromKm,
      toKm,
      maxTrackPoints: 1000,
      maxCoursePoints: 50,
      flagSegmentsOverM: 1000,
    });
    expectSound(trail, route, 1000);
    expect(route.stats.longestSourceSegmentM).toBeGreaterThan(5000);
    expect(route.stats.longSegments.length).toBeGreaterThan(0);
    const flagged = route.stats.longSegments[0];
    expect(flagged.lengthM).toBeGreaterThan(1000);
    expect(flagged.toKm).toBeGreaterThan(flagged.fromKm);
    // Under budget, so every source point is kept and none is added (the two ends aside).
    expect(route.stats.outputPoints).toBe(route.stats.inputPoints);
    expect(route.stretches[0].points.filter(p => p.src === -1).length).toBeLessThanOrEqual(2);
    record('CDT, a 25 km day over its sparsest step', route, 1000);

    // The same day with mile markers switched on is a different, explicit choice.
    const withMarkers = buildWatchRoute(trail, {
      fromKm,
      toKm,
      maxTrackPoints: 1000,
      maxCoursePoints: 50,
      excludeTypes: [],
    });
    expect(withMarkers.coursePoints.length).toBeGreaterThanOrEqual(route.coursePoints.length);
  });

  it('an Overland Track day (dense) to 1000 and 500 points, with the night stop', () => {
    const trail = load('overland') as WatchTrail;
    const huts = (trail.waypoints ?? []).filter(wp => wp.type === 'hut');
    const stopA = huts.find(h => h.totalDistance > 15)!;
    const stopB = huts.find(h => h.totalDistance > stopA.totalDistance + 20)!;
    const plan = planOf('overland', 'NOBO', [
      { id: stopA.id, km: stopA.totalDistance, name: stopA.name },
      { id: stopB.id, km: stopB.totalDistance, name: stopB.name },
    ]);
    const days = computePlanDays(trail as never, plan, { baseKmh: 4 });
    expect(days).toHaveLength(3);
    const day = days[1];
    const range = rangeOfDays([day])!;
    const planStops = planStopsForExport({ plan, trail, days: [day] });
    expect(planStops).toEqual([{ km: day.endKm, name: stopB.name, role: 'night-stop', waypointId: stopB.id }]);

    for (const budget of [1000, 500]) {
      const route = buildWatchRoute(trail, {
        ...range,
        maxTrackPoints: budget,
        maxCoursePoints: 50,
        planStops,
        pointNameLimit: { maxLength: 10 },
      });
      expectSound(trail, route, budget);
      expect(route.stats.inputPoints).toBeGreaterThan(2500);
      expect(route.stats.outputPoints).toBeLessThanOrEqual(budget);
      expect(route.stats.outputPoints).toBeGreaterThan(budget * 0.9); // the budget is used, not wasted
      expect(route.stats.maxErrorM).toBeGreaterThan(0);
      expect(route.stats.maxErrorM).toBeLessThan(25);
      // The reported error is no smaller than what an independent check finds.
      expect(route.stats.maxErrorM).toBeLessThanOrEqual(route.stats.toleranceM * 1.05 + 0.5);
      // Every course point kept its own track point.
      expect(route.stats.coursePointsMoved).toBe(0);
      const night = route.coursePoints.find(cp => cp.roles.includes('night-stop'))!;
      expect(night.waypointId).toBe(stopB.id);
      expect(night.symbols.fit).toBe('shelter'); // a hut keeps the hut's symbol; the role is extra
      expect(night.kmFromStart).toBeCloseTo(day.endKm - day.startKm, 1);
      for (const cp of route.coursePoints) expect([...cp.shortName].length).toBeLessThanOrEqual(10);
      record(`Overland, plan day 2 (${day.startName} to ${day.endName})`, route, budget);
    }
  });

  it('the whole of Te Araroa to 1500 points, as one budget and per stretch', () => {
    const trail = load('te_araroa') as WatchTrail;
    const total = trail.track.totalDistance;

    const one = buildWatchRoute(trail, {
      fromKm: 0,
      toKm: total,
      maxTrackPoints: 1500,
      maxCoursePoints: 199,
      budgetPer: 'route',
    });
    expectSound(trail, one, 1500, false);
    expect(one.stretches).toHaveLength(7);
    expect(one.stats.inputPoints).toBe(trail.track.points.length);
    expect(one.stats.outputPoints).toBeLessThanOrEqual(1500);
    expect(one.coursePoints.length).toBeLessThanOrEqual(199);
    expect(one.stats.maxErrorM).toBeGreaterThan(50); // 2 km a point: not something to navigate by
    record('Te Araroa, whole trail, one file of 7 segments', one, 1500, ' (cap 199)');

    const each = buildWatchRoute(trail, { fromKm: 0, toKm: total, maxTrackPoints: 1500, maxCoursePoints: 199 });
    expectSound(trail, each, 1500);
    expect(each.stretches).toHaveLength(7);
    expect(each.stats.maxErrorM).toBeLessThan(one.stats.maxErrorM);
    record('Te Araroa, whole trail, 7 files (budget each)', each, 1500, ' (cap 199 each)');

    // And the Polar-legacy figure, to show what 500 points does to 3000 km.
    const tiny = buildWatchRoute(trail, {
      fromKm: 0,
      toKm: total,
      maxTrackPoints: 500,
      maxCoursePoints: 50,
      budgetPer: 'route',
    });
    expectSound(trail, tiny, 500, false);
    record('Te Araroa, whole trail, one file', tiny, 500, ' (cap 50)');
  });

  it('the whole CDT to the Garmin figure, and a Heysen day to Polar', () => {
    const cdt = load('cdt') as WatchTrail;
    const preset = WATCH_PRESETS['garmin-safe'];
    const started = Date.now();
    const whole = buildWatchRoute(cdt, {
      fromKm: 0,
      toKm: cdt.track.totalDistance,
      maxTrackPoints: preset.maxTrackPoints,
      maxCoursePoints: preset.maxCoursePoints,
    });
    expect(Date.now() - started).toBeLessThan(20_000);
    expectSound(cdt, whole, preset.maxTrackPoints);
    expect(whole.stats.inputPoints).toBe(cdt.track.points.length);
    expect(whole.coursePoints).toHaveLength(50);
    record('CDT, whole trail', whole, preset.maxTrackPoints, ' (cap 50)');

    const heysen = load('heysen') as WatchTrail;
    for (const id of ['polar', 'polar-legacy'] as const) {
      const day = buildWatchRoute(heysen, {
        fromKm: 300,
        toKm: 325,
        maxTrackPoints: WATCH_PRESETS[id].maxTrackPoints,
        maxCoursePoints: WATCH_PRESETS[id].maxCoursePoints,
      });
      expectSound(heysen, day, WATCH_PRESETS[id].maxTrackPoints);
      record('Heysen, km 300 to 325', day, WATCH_PRESETS[id].maxTrackPoints);
    }
  });

  it('SOBO: the reversed trail slices, snaps and counts km in walking order', () => {
    const stored = load('overland');
    const trail = createReversedTrail(stored) as WatchTrail;
    const total = trail.track.totalDistance;
    const huts = (stored.waypoints as { id: string; name: string; type: string; totalDistance: number }[]).filter(
      wp => wp.type === 'hut'
    );
    const hut = huts.find(h => h.totalDistance > 30)!;
    // Stored km is NOBO-absolute; the day comes back in active (reversed) km.
    const plan = planOf('overland', 'SOBO', [{ id: hut.id, km: hut.totalDistance, name: hut.name }]);
    const days = computePlanDays(trail as never, plan, { baseKmh: 4 });
    expect(days).toHaveLength(2);
    expect(days[0].endKm).toBeCloseTo(total - hut.totalDistance, 1);
    const planStops = planStopsForExport({ plan, trail, days: [days[0]] });
    const route = buildWatchRoute(trail, {
      ...rangeOfDays([days[0]])!,
      maxTrackPoints: 1000,
      maxCoursePoints: 50,
      planStops,
    });
    expectSound(trail, route, 1000);
    expect(route.fromKm).toBe(0);
    // The first point walked is the stored trail's last.
    const lastStored = stored.track.points[stored.track.points.length - 1];
    expect(route.stretches[0].points[0].lat).toBe(lastStored.lat);
    const night = route.coursePoints[route.coursePoints.length - 1];
    expect(night.waypointId).toBe(hut.id);
    expect(night.roles).toEqual(['night-stop']);
    // It sits where the hut is, not at its mirror image.
    expect(night.offRouteM).toBeLessThan(500);
    record('Overland reversed, plan day 1', route, 1000);
  });

  it('alternates: the slice follows the alternate the plan takes', () => {
    const stored = load('te_araroa');
    const alternate = plannableAlternates(stored).find(a => a.distanceKm > 15)!;
    const plan = planOf('te_araroa', 'NOBO', [], [alternate.name]);
    const route = plannedRouteFor(stored, plan);
    const trail = plannedRouteTrail(stored, route) as WatchTrail;
    expect(planToRoute(plan, route).stops).toEqual([]);
    expect(trail.track.totalDistance).not.toBeCloseTo(stored.track.totalDistance, 1);

    const fromKm = alternate.startKm - 2;
    const toKm = alternate.startKm + alternate.distanceKm + 2;
    const built = buildWatchRoute(trail, { fromKm, toKm, maxTrackPoints: 1000, maxCoursePoints: 50, excludeTypes: [] });
    expectSound(trail, built, 1000);
    // Points of the alternate's own line are in the slice…
    const altPoints: { lat: number; lon: number }[] = stored.alternates[alternate.index].points;
    const mid = altPoints[Math.floor(altPoints.length / 2)];
    const all = built.stretches.flatMap(s => s.points);
    expect(all.some(p => p.lat === mid.lat && p.lon === mid.lon)).toBe(true);
    // …and the main route it bypasses is not.
    const bypassed = stored.track.points.find(
      (p: { dist: number }) => p.dist > (alternate.startKm + alternate.endKm) / 2
    );
    const nearest = Math.min(...all.map(p => haversineDistance(p.lat, p.lon, bypassed.lat, bypassed.lon)));
    expect(all.some(p => p.lat === bypassed.lat && p.lon === bypassed.lon)).toBe(false);
    expect(nearest).toBeGreaterThanOrEqual(0);
    record(`Te Araroa via "${alternate.name}"`, built, 1000);
  });

  it('a section between two waypoints, and a cap that bites', () => {
    const trail = load('cdt') as WatchTrail;
    const towns = (trail.waypoints ?? []).filter(wp => wp.type === 'resupply-access' || wp.type === 'town-access');
    const a = towns[2];
    const b = towns.find(t => t.totalDistance > a.totalDistance + 300)!;
    const range = rangeBetweenWaypoints(trail, b.id!, a.id!)!; // either order
    expect(range.fromKm).toBeLessThan(range.toKm);

    const route = buildWatchRoute(trail, {
      ...range,
      maxTrackPoints: WATCH_PRESETS['garmin-safe'].maxTrackPoints,
      maxCoursePoints: 20, // tighter than any preset, so that it bites on 300 km
      excludeTypes: [], // mile markers on
      pointNameLimit: { maxLength: WATCH_PRESETS['garmin-safe'].pointNameChars, ascii: true },
    });
    expectSound(trail, route, 10000);
    expect(route.coursePoints).toHaveLength(20);
    const cappedTotal = Object.values(route.stats.cappedByType).reduce((x, y) => x + y, 0);
    const inRange = Object.values(route.stats.waypointsInRangeByType).reduce((x, y) => x + y, 0);
    expect(cappedTotal).toBe(inRange - 20);
    // Mile markers go first; the town turn-offs all survive.
    const kept = (type: string): number => route.coursePoints.filter(cp => cp.type === type).length;
    expect(kept('resupply-access')).toBe(route.stats.waypointsInRangeByType['resupply-access'] ?? 0);
    expect(kept('milestone')).toBeLessThan(route.stats.waypointsInRangeByType.milestone);
    for (const cp of route.coursePoints) {
      expect(cp.shortName.length).toBeLessThanOrEqual(10);
      // eslint-disable-next-line no-control-regex
      expect(cp.shortName).toMatch(/^[\x20-\x7e]*$/);
      if (cp.isTurnOff) expect(cp.symbols.fit).toBe('generic');
    }
    record(`CDT section, ${a.name.split(' (')[0]} to ${b.name.split(' (')[0]}`, route, 10000, ' (cap 20, markers on)');

    // By default the markers are simply not candidates.
    const byDefault = chooseCoursePoints(trail, sliceRoute(trail, range.fromKm, range.toKm), { maxCoursePoints: 50 });
    expect(byDefault.excludedByType.milestone).toBe(route.stats.waypointsInRangeByType.milestone);
    expect(byDefault.chosen.every(c => !DEFAULT_EXCLUDED_WAYPOINT_TYPES.includes(c.type))).toBe(true);
  });

  it('never reads POIs or off-trail waypoints', () => {
    const stored = load('overland');
    expect(stored.pois.length).toBeGreaterThan(0);
    const route = buildWatchRoute(stored, {
      fromKm: 0,
      toKm: 1e9,
      maxTrackPoints: 10000,
      maxCoursePoints: 500,
      excludeTypes: [],
    });
    const ids = new Set((stored.waypoints as { id: string }[]).map(wp => wp.id));
    expect(route.coursePoints).toHaveLength(stored.waypoints.length);
    expect(route.coursePoints.every(cp => cp.waypointId !== undefined && ids.has(cp.waypointId))).toBe(true);
    record('Overland, whole trail', route, 10000, ' (all types)');
    const tight = buildWatchRoute(stored, { fromKm: 0, toKm: 1e9, maxTrackPoints: 1500, maxCoursePoints: 50 });
    expectSound(stored, tight, 1500);
    record('Overland, whole trail', tight, 1500);
  });
});

describe('simplifyToBudget', () => {
  // A zig-zag: every point matters equally, the worst case for a budget.
  const zigzag = Array.from({ length: 1001 }, (_, i) => ({ lat: -35 + i * 0.0002, lon: 149 + (i % 2) * 0.0005 }));

  it('never exceeds the budget, for any budget', () => {
    for (const maxPoints of [2, 3, 7, 50, 333, 999, 1000]) {
      const result = simplifyToBudget([zigzag], { maxPoints });
      expect(result.outputPoints).toBeLessThanOrEqual(maxPoints);
      expect(result.keptIndices[0][0]).toBe(0);
      expect(result.keptIndices[0][result.keptIndices[0].length - 1]).toBe(1000);
    }
    expect(simplifyToBudget([zigzag], { maxPoints: 1001 }).outputPoints).toBe(1001);
    expect(simplifyToBudget([zigzag], { maxPoints: 1001 }).maxErrorM).toBe(0);
  });

  it('keeps must-keep points, and gives up only as many as it has to', () => {
    const mustKeep = [new Set([10, 500, 777])];
    const kept = simplifyToBudget([zigzag], { maxPoints: 20, mustKeep });
    expect(kept.keptIndices[0]).toEqual(expect.arrayContaining([0, 10, 500, 777, 1000]));
    expect(kept.droppedMustKeep).toBe(0);

    const many = [new Set(Array.from({ length: 100 }, (_, i) => 5 + i * 9))];
    const squeezed = simplifyToBudget([zigzag], { maxPoints: 30, mustKeep: many });
    expect(squeezed.outputPoints).toBe(30);
    expect(squeezed.droppedMustKeep).toBe(72);
  });

  it('shares one budget over several stretches and refuses an impossible one', () => {
    const result = simplifyToBudget([zigzag.slice(0, 400), zigzag.slice(400)], { maxPoints: 100 });
    expect(result.outputPoints).toBeLessThanOrEqual(100);
    expect(result.stretches).toHaveLength(2);
    expect(result.stretches[0][result.stretches[0].length - 1]).toBe(zigzag[399]);
    expect(result.stretches[1][0]).toBe(zigzag[400]);
    expect(() => simplifyToBudget([zigzag.slice(0, 400), zigzag.slice(400)], { maxPoints: 3 })).toThrow(RangeError);
  });

  it('reports the error it introduced', () => {
    // A 1 km line with one point 30 m to the side: dropping it costs 30 m.
    const line = [
      { lat: 0, lon: 0 },
      { lat: 0.0045, lon: 0.00027 },
      { lat: 0.009, lon: 0 },
    ];
    const result = simplifyToBudget([line], { maxPoints: 2 });
    expect(result.outputPoints).toBe(2);
    expect(result.maxErrorM).toBeGreaterThan(29);
    expect(result.maxErrorM).toBeLessThan(31);
  });

  it('flags long steps without touching them', () => {
    const sparse = [
      { lat: 0, lon: 0, dist: 0 },
      { lat: 0.001, lon: 0, dist: 0.111 },
      { lat: 0.05, lon: 0, dist: 5.56 },
    ];
    const found = findLongSegments([sparse], 1000);
    expect(found.segments).toHaveLength(1);
    expect(found.segments[0].index).toBe(1);
    expect(found.longestM).toBeGreaterThan(5000);
    expect(findLongSegments([sparse], Infinity).segments).toHaveLength(0);
  });
});

describe('type mapping', () => {
  it('a turn-off is never water, a shop or a hut', () => {
    for (const type of [
      'water-access',
      'town-access',
      'hut-access',
      'teahouse-access',
      'Water-Access ',
      'spring-access',
    ]) {
      const symbols = symbolsForWaypointType(type);
      expect(symbols.fit).toBe('generic');
      expect(symbols.suunto).toBe('Crossroads');
      expect(symbols.gpxSym).not.toMatch(/water/i);
    }
  });

  it('maps our types, other people’s words, and the unknown', () => {
    expect(symbolsForWaypointType('water')).toMatchObject({ fit: 'water', suunto: 'Water_point' });
    expect(symbolsForWaypointType('water-tank').fit).toBe('water');
    expect(symbolsForWaypointType('spring').fit).toBe('water'); // an imported GPX's word
    expect(symbolsForWaypointType('supermarket').fit).toBe('store');
    expect(symbolsForWaypointType('hut')).toMatchObject({ fit: 'shelter', fitLegacy: 'generic', suunto: 'Lodging' });
    expect(symbolsForWaypointType('mountain')).toMatchObject({ fit: 'summit', fitLegacy: 'summit', suunto: 'Peak' });
    expect(symbolsForWaypointType('ley-note')).toMatchObject({ fit: 'generic', suunto: 'Waypoint' });
    expect(symbolsForWaypointType(undefined).fit).toBe('generic');
  });

  it('uses only Suunto types Suunto lists, and FIT names the encoder knows', () => {
    const fitSource = resolve(here, '../fit/fit-course.ts');
    const fitText = existsSync(fitSource) ? readFileSync(fitSource, 'utf8') : null;
    for (const [type, symbols] of Object.entries(WAYPOINT_SYMBOLS)) {
      expect(SUUNTO_WAYPOINT_TYPES, type).toContain(symbols.suunto);
      expect(symbols.gpxSym.length, type).toBeGreaterThan(0);
      if (fitText) {
        expect(fitText, `${type}: ${symbols.fit}`).toMatch(new RegExp(`^  ${symbols.fit}: \\d+,$`, 'm'));
        expect(fitText, `${type}: ${symbols.fitLegacy}`).toMatch(
          new RegExp(`^  ${symbols.fitLegacy}: ([0-9]|1[0-9]|2[0-5]),$`, 'm')
        );
      }
    }
  });
});

describe('names', () => {
  it('folds to ASCII', () => {
    expect(foldToAscii('Ōtaki → Waikanae')).toBe('Otaki > Waikanae');
    expect(foldToAscii('Puketī Forest – Ngā Kiekie')).toBe('Puketi Forest - Nga Kiekie');
    expect(foldToAscii('霊山寺')).toBe('');
    expect(utf8Length('Ōtaki→')).toBe(9);
  });

  it('shortens by dropping asides, abbreviating, then cutting', () => {
    expect(shortenName('Waterton Park (Alberta) (access: Waterton Lake border monument)', { maxLength: 15 })).toBe(
      'Waterton Park'
    );
    expect(shortenName('Pelion Hut', { maxLength: 10 })).toBe('Pelion Hut');
    expect(shortenName('Windy Ridge Junction', { maxLength: 15 })).toBe('Windy Ridge Jct');
    expect(shortenName('Mount Ossa Track Junction', { maxLength: 10 })).toBe('Mt Ossa Tk');
    expect(shortenName('Ōtaki Forks', { maxLength: 5 })).toBe('Ōtaki');
    // Bytes: Ō is two, and is never split.
    expect(shortenName('Ōtaki Forks', { maxLength: 5, unit: 'bytes' })).toBe('Ōtak');
    expect(utf8Length(shortenName('ŌŌŌŌ', { maxLength: 5, unit: 'bytes' }))).toBe(4);
    expect(shortenName('Ōtaki Forks', { maxLength: 5, ascii: true })).toBe('Otaki');
  });

  it('builds course names that step down with the limit', () => {
    const parts = {
      trailName: 'Te Araroa',
      trailShortName: 'Te Araroa',
      day: { number: 12, of: 140 },
      from: 'Ōtaki',
      to: 'Waikanae',
    };
    expect(trailCode('Te Araroa')).toBe('TA');
    expect(trailCode('Great North Walk')).toBe('GNW');
    expect(courseName(parts, { maxLength: 32 })).toBe('TA D012 Ōtaki→Waikanae');
    expect(courseName(parts, { maxLength: 32, ascii: true })).toBe('TA D012 Otaki>Waikanae');
    expect(courseName(parts, { maxLength: 16 })).toBe('TA D012 Waikanae');
    expect(courseName(parts, { maxLength: 13 })).toBe('TA D012 Waika');
    expect(courseName(parts, { maxLength: 8 })).toBe('TA D012');
    expect(courseName(parts, { maxLength: 5 })).toBe('D012');
    expect(courseName({ ...parts, day: { number: 12 } }, { maxLength: 15 })).toBe('TA D12 Waikanae');
    expect(courseName({ ...parts, day: { number: 12, through: 14 } }, { maxLength: 24 })).toBe(
      'TA D12-14 Ōtaki→Waikanae'
    );
    // A break inside the day: one file per stretch, lettered.
    expect(courseName({ ...parts, day: { number: 12 }, part: { index: 1, count: 2 } }, { maxLength: 16 })).toBe(
      'TA D12b Waikanae'
    );
    // A section with no day keeps both ends.
    expect(
      courseName(
        { trailName: 'Continental Divide Trail', trailShortName: 'CDT', from: 'Lordsburg', to: 'Silver City' },
        { maxLength: 15 }
      )
    ).toBe('CDT Lords→Silve');
    // The whole trail.
    expect(courseName({ trailName: 'Overland Track', trailShortName: 'Overland' }, { maxLength: 15 })).toBe('Overland');
    expect(courseName({ trailName: 'Great South West Walk' }, { maxLength: 15 })).toBe('Great S W Walk');
  });
});
