/**
 * The watch-route core against real trails.
 *
 * `public/data/generated/` is gitignored, so the real-trail cases read the
 * committed phone assets (`mobile/assets/trails/`): the same trails with the
 * main route thinned to about 5,000 points, which keeps every route break,
 * waypoint `trackIndex` and alternate these cases need.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { haversineDistance } from './distance';
import { COURSE_POINT_TYPE, legacyCoursePointType } from './fit-course';
import { perpendicularDistance } from './gpx-optimizer';
import { plannableAlternates, plannedRouteFor, plannedRouteTrail, planToRoute } from './plan-alternates';
import { computePlanDays } from './plan-editor';
import type { PlanDocument } from './plan-types';
import { createReversedTrail } from './trail-reverse';
import { WAYPOINT_TYPES } from './waypoint-taxonomy';
import {
  DEFAULT_EXCLUDED_WAYPOINT_TYPES,
  COURSE_POINT_APART_MAX_M,
  COURSE_POINT_APART_MIN_M,
  placedWaypoints,
  rangeOfResupplyLegs,
  START_COURSE_POINT_MAX_M,
  START_COURSE_POINT_MIN_M,
  SUUNTO_WAYPOINT_TYPES,
  WATCH_PRESETS,
  WAYPOINT_SYMBOLS,
  buildWatchRoute,
  chooseCoursePoints,
  courseName,
  distinctNames,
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

const TRAILS = resolve(__dirname, '../../mobile/assets/trails');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type BuiltTrail = any;
const cache = new Map<string, BuiltTrail>();
function load(id: string): BuiltTrail {
  if (!cache.has(id)) cache.set(id, JSON.parse(readFileSync(resolve(TRAILS, `${id}.json`), 'utf8')));
  return cache.get(id);
}

/** The screen's initial checklist, passed explicitly: the core never assumes it. */
const excludeTypes = DEFAULT_EXCLUDED_WAYPOINT_TYPES;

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
    // Only the two ends of the whole slice may be interpolated, and the points added to carry a
    // course point: off the stretch's first point, or off a point another course point holds.
    const inner = stretch.points.slice(1, -1);
    const added = inner.filter(p => p.src < 0);
    const carried = new Set(
      route.coursePoints.filter(cp => cp.stretch === route.stretches.indexOf(stretch)).map(cp => cp.index)
    );
    for (const p of added) expect(carried.has(stretch.points.indexOf(p))).toBe(true);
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

describe('real trails', () => {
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
    expect(perpendicularDistance(head[0], trail.track.points[head[1].src - 1], head[1])).toBeLessThan(0.01);

    const route = buildWatchRoute(trail, {
      fromKm,
      toKm,
      maxTrackPoints: 1000,
      maxCoursePoints: 50,
      excludeTypes: [],
    });
    expectSound(trail, route, 1000);
    expect(route.stretches).toHaveLength(2);
    // Every point of the trail's, and the one a start-point waypoint is moved onto.
    const addedPoints = route.stretches.reduce((n, st) => n + st.points.slice(1, -1).filter(p => p.src < 0).length, 0);
    expect(route.stats.outputPoints).toBe(route.stats.inputPoints + addedPoints);
    expect(route.stats.maxErrorM).toBe(0);
    // The "Trail ends"/"Trail resumes" waypoints sit one on each side.
    expect(new Set(route.coursePoints.map(cp => cp.stretch)).size).toBe(2);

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
      excludeTypes,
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
    // The Overland asset's waypoints still carry the full track's `trackIndex`: placed by km instead.
    const trail = load('overland') as WatchTrail;
    const huts = placedWaypoints(trail).filter(wp => wp.type === 'hut');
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
        excludeTypes,
        planStops,
        pointNameLimit: { maxLength: 10 },
      });
      expectSound(trail, route, budget);
      expect(route.stats.inputPoints).toBeGreaterThan(1200);
      expect(route.stats.outputPoints).toBeLessThanOrEqual(budget);
      expect(route.stats.outputPoints).toBeGreaterThan(budget * 0.9); // the budget is used, not wasted
      expect(route.stats.maxErrorM).toBeGreaterThan(0);
      expect(route.stats.maxErrorM).toBeLessThan(25);
      // The reported error is no smaller than what an independent check finds.
      expect(route.stats.maxErrorM).toBeLessThanOrEqual(route.stats.toleranceM * 1.05 + 0.5);
      // Every course point kept its own track point, but those at the day's start, moved in off the first point.
      const moved = route.coursePoints.filter(cp => cp.snapM > 0);
      expect(moved.every(cp => cp.index > 0 && cp.snapM <= START_COURSE_POINT_MAX_M)).toBe(true);
      expect(route.stats.coursePointsMoved).toBe(moved.length);
      expect(route.stats.coursePointsOnFirstPoint).toBe(0);
      const night = route.coursePoints.find(cp => cp.roles.includes('night-stop'))!;
      expect(night.waypointId).toBe(stopB.id);
      expect(night.symbols.fit).toBe('shelter'); // a hut keeps the hut's symbol; the role is extra
      expect(night.kmFromStart).toBeCloseTo(day.endKm - day.startKm, 1);
      for (const cp of route.coursePoints) expect([...cp.shortName].length).toBeLessThanOrEqual(10);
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
      excludeTypes,
      budgetPer: 'route',
    });
    expectSound(trail, one, 1500, false);
    expect(one.stretches).toHaveLength(7);
    expect(one.stats.inputPoints).toBe(trail.track.points.length);
    expect(one.stats.outputPoints).toBeLessThanOrEqual(1500);
    expect(one.coursePoints.length).toBeLessThanOrEqual(199);
    expect(one.stats.maxErrorM).toBeGreaterThan(50); // 2 km a point: not something to navigate by

    const each = buildWatchRoute(trail, {
      fromKm: 0,
      toKm: total,
      maxTrackPoints: 1500,
      maxCoursePoints: 199,
      excludeTypes,
    });
    expectSound(trail, each, 1500);
    expect(each.stretches).toHaveLength(7);
    expect(each.stats.maxErrorM).toBeLessThan(one.stats.maxErrorM);

    // And the Polar-legacy figure, to show what 500 points does to 3000 km.
    const tiny = buildWatchRoute(trail, {
      fromKm: 0,
      toKm: total,
      maxTrackPoints: 500,
      maxCoursePoints: 50,
      excludeTypes,
      budgetPer: 'route',
    });
    expectSound(trail, tiny, 500, false);
  });

  it('the whole CDT to the Garmin figure, and a Heysen day to Polar', () => {
    const cdt = load('cdt') as WatchTrail;
    const preset = WATCH_PRESETS.garmin;
    const started = Date.now();
    const whole = buildWatchRoute(cdt, {
      fromKm: 0,
      toKm: cdt.track.totalDistance,
      maxTrackPoints: preset.maxTrackPoints,
      maxCoursePoints: preset.maxCoursePoints,
      excludeTypes,
    });
    expect(Date.now() - started).toBeLessThan(20_000);
    expectSound(cdt, whole, preset.maxTrackPoints);
    expect(whole.stats.inputPoints).toBe(cdt.track.points.length);
    expect(whole.coursePoints).toHaveLength(50);

    const heysen = load('heysen') as WatchTrail;
    for (const maxTrackPoints of [
      WATCH_PRESETS.polar.maxTrackPoints,
      WATCH_PRESETS.polar.olderModels!.maxTrackPoints,
    ]) {
      const day = buildWatchRoute(heysen, {
        fromKm: 300,
        toKm: 325,
        maxTrackPoints,
        maxCoursePoints: WATCH_PRESETS.polar.maxCoursePoints,
        excludeTypes,
      });
      expectSound(heysen, day, maxTrackPoints);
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
      excludeTypes,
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
  });

  it('a section between two waypoints, and a cap that bites', () => {
    const trail = load('cdt') as WatchTrail;
    const towns = placedWaypoints(trail).filter(wp => wp.type === 'resupply-access' || wp.type === 'town-access');
    const a = towns[2];
    const b = towns.find(t => t.totalDistance > a.totalDistance + 300)!;
    const range = rangeBetweenWaypoints(trail, b.id!, a.id!)!; // either order
    expect(range.fromKm).toBeLessThan(range.toKm);

    const route = buildWatchRoute(trail, {
      ...range,
      maxTrackPoints: WATCH_PRESETS.garmin.maxTrackPoints,
      maxCoursePoints: 20, // tighter than any preset, so that it bites on 300 km
      excludeTypes: [], // mile markers on
      pointNameLimit: { maxLength: 10, ascii: true },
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
      expect(cp.shortName).toMatch(/^[\x20-\x7e]*$/);
      if (cp.isTurnOff) expect(cp.symbols.fit).toBe('generic');
    }

    // By default the markers are simply not candidates.
    const byDefault = chooseCoursePoints(trail, sliceRoute(trail, range.fromKm, range.toKm), {
      maxCoursePoints: 50,
      excludeTypes,
    });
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
    const tight = buildWatchRoute(stored, {
      fromKm: 0,
      toKm: 1e9,
      maxTrackPoints: 1500,
      maxCoursePoints: 50,
      excludeTypes,
    });
    expectSound(stored, tight, 1500);
  });
});

describe('waypoint placement', () => {
  // 101 points 100 m apart, due south, with a route break before point 60 (km does not advance across it).
  const points = Array.from({ length: 101 }, (_, i) => ({
    lat: -35 - i * 0.0009 - (i >= 60 ? 0.05 : 0),
    lon: 149,
    ele: 500 + i,
    dist: (i >= 60 ? i - 1 : i) * 0.1,
  }));
  const trail = (waypoints: WatchTrail['waypoints']): WatchTrail => ({
    config: { name: 'Fixture Track' },
    track: { points, totalDistance: points[100].dist, breaks: [{ index: 60 }] },
    waypoints,
  });
  const options = { fromKm: 0, toKm: 99, maxTrackPoints: 1000, maxCoursePoints: 50, excludeTypes: [] };

  it('puts a waypoint on its own track point when the index is this track’s', () => {
    // Attached at a junction: its km is on the line, its vertex the nearer end of the segment.
    const wp = {
      id: 'w_a',
      name: 'Tank',
      type: 'water-tank',
      lat: -35.0181,
      lon: 149.001,
      totalDistance: 2.04,
      trackIndex: 20,
    };
    const [cp] = buildWatchRoute(trail([wp]), options).coursePoints;
    expect(cp.km).toBe(points[20].dist);
    expect([cp.lat, cp.lon]).toEqual([points[20].lat, points[20].lon]);
    expect(cp.offRouteM).toBeGreaterThan(50);
  });

  it('ignores a track index from another copy of the track and places by km', () => {
    // What the phone's thinned trails carry: an index into the full-resolution track.
    const wp = { id: 'w_b', name: 'Hut', type: 'hut', lat: points[30].lat, lon: 149, totalDistance: 3, trackIndex: 77 };
    const [cp] = buildWatchRoute(trail([wp]), options).coursePoints;
    expect(cp.km).toBeCloseTo(3, 9);
    expect(cp.offRouteM).toBeLessThan(1);
    expect(
      rangeBetweenWaypoints(trail([wp, { ...wp, id: 'w_c', totalDistance: 7, trackIndex: 2 }]), 'w_c', 'w_b')
    ).toEqual({
      fromKm: 3,
      toKm: 7,
    });
  });

  it('keeps each landing of a route break on its own side, with or without an index', () => {
    const ends = { name: 'Trail ends', type: 'gap', lat: points[59].lat, lon: 149, totalDistance: points[59].dist };
    const resumes = {
      name: 'Trail resumes',
      type: 'gap',
      lat: points[60].lat,
      lon: 149,
      totalDistance: points[60].dist,
    };
    for (const indexed of [true, false]) {
      const route = buildWatchRoute(
        trail([
          { ...ends, id: 'w_e', ...(indexed ? { trackIndex: 59 } : {}) },
          { ...resumes, id: 'w_r', ...(indexed ? { trackIndex: 60 } : {}) },
        ]),
        options
      );
      expect(route.stretches).toHaveLength(2);
      expect(route.coursePoints.map(cp => [cp.name, cp.stretch])).toEqual([
        ['Trail ends', 0],
        ['Trail resumes', 1],
      ]);
      // The far landing is the first point of its file: its marker is moved in off it, a short way.
      expect(route.coursePoints[0].offRouteM).toBeLessThan(1);
      expect(route.coursePoints[1].index).toBeGreaterThan(0);
      expect(route.coursePoints[1].offRouteM).toBeLessThanOrEqual(START_COURSE_POINT_MAX_M);
      // Counts are per stretch, since each is a file of its own.
      expect(route.stretches.map(st => st.waypoints?.inRangeByType)).toEqual([{ gap: 1 }, { gap: 1 }]);
    }
  });

  it('keeps the night stop when its own track point is just past the day’s end', () => {
    // Stop km are the waypoint's rounded km; its vertex can sit a few tens of metres further on.
    const wp = {
      id: 'w_n',
      name: 'Hut',
      type: 'hut',
      lat: points[20].lat,
      lon: 149,
      totalDistance: 1.96,
      trackIndex: 20,
    };
    const route = buildWatchRoute(trail([wp]), {
      ...options,
      toKm: 1.96,
      planStops: [{ km: 1.96, name: 'Hut', role: 'night-stop', waypointId: 'w_n' }],
    });
    expect(route.coursePoints).toHaveLength(1);
    expect(route.coursePoints[0]).toMatchObject({ roles: ['night-stop'], km: 1.96, waypointId: 'w_n' });
    expect(route.coursePoints[0].index).toBe(route.stretches[0].points.length - 1);
    // A range that stops at a break does not take the far landing's waypoint.
    const far = {
      id: 'w_f',
      name: 'Trail resumes',
      type: 'gap',
      lat: points[60].lat,
      lon: 149,
      totalDistance: points[60].dist,
    };
    for (const indexed of [true, false]) {
      const near = buildWatchRoute(trail([{ ...far, ...(indexed ? { trackIndex: 60 } : {}) }]), {
        ...options,
        toKm: points[59].dist,
      });
      expect(near.stretches).toHaveLength(1);
      expect(near.coursePoints).toEqual([]);
    }
  });

  it('never makes a turn-off water, and ranks it with the place it serves', () => {
    const wps = [
      {
        id: 'w_1',
        name: 'Creek turn-off',
        type: 'water-access',
        lat: points[10].lat,
        lon: 149,
        totalDistance: 1,
        offTrailKm: 0.8,
      },
      { id: 'w_2', name: 'Lookout', type: 'poi', lat: points[20].lat, lon: 149, totalDistance: 2 },
    ];
    const route = buildWatchRoute(trail(wps), { ...options, maxCoursePoints: 1 });
    expect(route.coursePoints).toHaveLength(1);
    const [cp] = route.coursePoints;
    expect(cp.name).toBe('Creek turn-off'); // water's rank…
    expect(cp).toMatchObject({ isTurnOff: true, baseType: 'water', offTrailKm: 0.8 });
    expect(cp.symbols.fit).toBe('generic'); // …but never water's symbol
    expect(route.stats.cappedByType).toEqual({ poi: 1 });
  });
});

describe('a range boundary at a route break', () => {
  // Full-resolution shape: points 20 m apart, the landings 1.2 km apart across water at km 4.0035
  // (the track's own km, not a round one), where a waypoint's and a stop's km are rounded to 10 m.
  const landingKm = 4.0035;
  const before = Array.from({ length: 201 }, (_, i) => ({
    lat: -36 - i * 0.00018,
    lon: 174.8,
    dist: landingKm - (200 - i) * 0.02,
  }));
  const after = Array.from({ length: 201 }, (_, i) => ({
    lat: -36.05 - i * 0.00018,
    lon: 174.8,
    dist: landingKm + i * 0.02,
  }));
  const trail: WatchTrail = {
    config: { name: 'Harbour Track' },
    track: { points: [...before, ...after], totalDistance: after[200].dist, breaks: [{ index: 201 }] },
    waypoints: [
      {
        id: 'w_e',
        name: 'Trail ends - Harbour',
        type: 'gap',
        lat: before[200].lat,
        lon: 174.8,
        totalDistance: 4.0,
        trackIndex: 200,
      },
      {
        id: 'w_r',
        name: 'Trail resumes - Harbour',
        type: 'gap',
        lat: after[0].lat,
        lon: 174.8,
        totalDistance: 4.0,
        trackIndex: 201,
      },
    ],
  };
  const build = (fromKm: number, toKm: number): WatchRoute =>
    buildWatchRoute(trail, { fromKm, toKm, maxTrackPoints: 1000, maxCoursePoints: 50, excludeTypes: [] });

  it('a day ending within metres of the landing is one stretch, ending on the landing', () => {
    // 4.0 is 3.5 m short of the landing, 4.01 is 6.5 m past it (the stub the review found), 4.0035 is exact.
    for (const toKm of [4.0, 4.01, 4.0035, 4.0125]) {
      const route = build(1, toKm);
      expect(route.stretches, String(toKm)).toHaveLength(1);
      const points = route.stretches[0].points;
      expect(points[points.length - 1].src).toBe(200);
      expect(route.toKm).toBe(landingKm);
      expect(route.coursePoints.map(cp => cp.name)).toEqual(['Trail ends - Harbour']);
    }
  });

  it('a day starting within metres of the landing is one stretch, starting where the route resumes', () => {
    for (const fromKm of [4.0, 4.01, 4.0035, 3.9945]) {
      const route = build(fromKm, 7);
      expect(route.stretches, String(fromKm)).toHaveLength(1);
      expect(route.stretches[0].points[0].src).toBe(201);
      expect(route.fromKm).toBe(landingKm);
      expect(route.coursePoints.map(cp => cp.name)).toEqual(['Trail resumes - Harbour']);
    }
  });

  it('still cuts a range that really crosses the break into its two sides', () => {
    const route = build(3.9, 4.1);
    expect(route.stretches.map(st => st.toKm - st.fromKm)).toEqual([
      expect.closeTo(0.1035, 6),
      expect.closeTo(0.0965, 6),
    ]);
    // Beyond the tolerance a short piece is the hiker's range, not rounding: 30 m past is kept.
    expect(build(1, 4.0335).stretches).toHaveLength(2);
  });

  it('on the phone’s trails, a day to or from each gap waypoint’s own km is one file', () => {
    // `dist` is rounded to 0.1 km there, so several points can share a break's km.
    for (const id of ['te_araroa', 'great_north_walk']) {
      for (const stored of [load(id), createReversedTrail(load(id))] as WatchTrail[]) {
        const total = stored.track.totalDistance;
        const points = stored.track.points;
        expect(stored.track.breaks!.length).toBeGreaterThan(0);
        for (const brk of stored.track.breaks!) {
          const km = points[brk.index].dist;
          for (const [fromKm, toKm] of [
            [Math.max(0, km - 20), km],
            [km, Math.min(total, km + 20)],
            [Math.max(0, km - 20), km + 0.004],
            [km - 0.004, Math.min(total, km + 20)],
          ]) {
            const slice = sliceRoute(stored, fromKm, toKm);
            const breaksInside = stored.track.breaks!.filter(
              other => points[other.index].dist > fromKm + 0.02 && points[other.index].dist < toKm - 0.02
            ).length;
            expect(slice.stretches.length, `${id} ${fromKm}-${toKm}`).toBe(breaksInside + 1);
            for (const stretch of slice.stretches) {
              expect(stretch[stretch.length - 1].dist - stretch[0].dist).toBeGreaterThan(0.01);
            }
          }
        }
      }
    }
  });
});

describe('the ends of a file (COROS device test, 13 December 2026)', () => {
  const metres = (a: { lat: number; lon: number }, b: { lat: number; lon: number }): number =>
    haversineDistance(a.lat, a.lon, b.lat, b.lon);

  /** A straight track, `stepM` between points, with exact km. */
  function line(count: number, stepM: number): WatchTrail {
    const points = Array.from({ length: count }, (_, i) => ({
      lat: -35 - (i * stepM) / 111_320,
      lon: 149,
      ele: 500 + i,
      dist: (i * stepM) / 1000,
    }));
    return { config: { name: 'Line Track' }, track: { points, totalDistance: points[count - 1].dist }, waypoints: [] };
  }
  const at = (trail: WatchTrail, i: number, name: string, type = 'hut') => ({
    id: `l_${i}_${name}`,
    name,
    type,
    lat: trail.track.points[i].lat,
    lon: trail.track.points[i].lon,
    totalDistance: trail.track.points[i].dist,
    trackIndex: i,
  });
  const options = { maxTrackPoints: 1000, maxCoursePoints: 50, excludeTypes: [] };

  it('Six Foot Track day 1: nothing on the first point, the night stop on the last', () => {
    // The plan of the device test: day 1 ends at Old Ford Reserve, km 7.9 in the phone's copy.
    const trail = load('six_foot_track') as WatchTrail;
    const stop = placedWaypoints(trail).find(wp => wp.name === 'Old Ford Reserve')!;
    const route = buildWatchRoute(trail, {
      ...options,
      fromKm: 0,
      toKm: stop.totalDistance,
      planStops: [{ km: stop.totalDistance, name: stop.name, role: 'night-stop', waypointId: stop.id }],
    });
    const [stretch] = route.stretches;
    const first = stretch.points[0];
    const last = stretch.points[stretch.points.length - 1];
    expect(route.coursePoints.map(cp => cp.name)).toEqual(
      [
        'Pulpit Hill',
        'Katoomba (2 km east)',
        'Six Foot Track Information Shelter',
        'Norths Lookout',
        'Therabulat Lookout',
        'Old Ford Reserve',
      ].slice(0, route.coursePoints.length)
    );
    expect(route.coursePoints).toHaveLength(6);

    // The two places at km 0 were on the first track point, where COROS showed no checkpoint.
    expect(route.coursePoints.filter(cp => cp.index === 0)).toEqual([]);
    expect(route.stats.coursePointsOnFirstPoint).toBe(0);
    for (const cp of route.coursePoints.slice(0, 2)) {
      const fromStart = metres(cp, first);
      expect(fromStart).toBeGreaterThanOrEqual(START_COURSE_POINT_MIN_M);
      expect(fromStart).toBeLessThanOrEqual(START_COURSE_POINT_MAX_M);
      expect(cp.snapM).toBeGreaterThan(0);
    }
    // The first is on a point of the trail's own track, 19 m in. The second shared it, and COROS
    // kept one checkpoint per position (Katoomba was lost): it has a point of its own, a little on.
    const [pulpit, katoomba] = route.coursePoints;
    expect(stretch.points[pulpit.index].src).toBe(1);
    // The track's next point is 4 m on, too near to be another place, and the one after is out of
    // reach: a point is added between them, 10 m from the first.
    expect(katoomba.index).toBe(pulpit.index + 2);
    expect(stretch.points[katoomba.index].src).toBe(-1);
    expect(stretch.points.filter(p => p.src < 0)).toHaveLength(1);
    const apart = metres(pulpit, katoomba);
    expect(apart).toBeGreaterThanOrEqual(COURSE_POINT_APART_MIN_M);
    expect(apart).toBeLessThanOrEqual(COURSE_POINT_APART_MAX_M);
    expect(katoomba.snapM).toBeGreaterThan(pulpit.snapM);
    expect(new Set(route.coursePoints.map(cp => `${cp.lat},${cp.lon}`)).size).toBe(6);
    expect(route.stats.coursePointsSharingAPoint).toBe(0);
    expect(route.stats.coursePointsMoved).toBe(2);
    expect(route.stats.inputPoints).toBe(264);

    // The night stop was two points and 59 m short of the end of its own day.
    const night = route.coursePoints[5];
    expect(night.roles).toEqual(['night-stop']);
    expect(night.index).toBe(stretch.points.length - 1);
    expect(metres(night, last)).toBe(0);
  });

  it('a place at either end of a range sits on that end, whichever of several points at that km is its own', () => {
    // 20 m steps with km rounded to 0.1, as the phone's copies are: five points read "1.0".
    const trail = line(200, 20);
    const points = trail.track.points.map(p => ({ ...p, dist: Math.round(p.dist * 10) / 10 }));
    const rounded: WatchTrail = { ...trail, track: { ...trail.track, points } };
    const firstAt = (km: number): number => points.findIndex(p => p.dist === km);
    const a = firstAt(1);
    const b = firstAt(2);
    rounded.waypoints = [
      { ...at(trail, a, 'Camp A', 'campsite'), totalDistance: 1 },
      { ...at(trail, b, 'Camp B', 'campsite'), totalDistance: 2 },
    ];
    const route = buildWatchRoute(rounded, {
      ...options,
      fromKm: 1,
      toKm: 2,
      planStops: [{ km: 2, name: 'Camp B', role: 'night-stop', waypointId: rounded.waypoints[1].id }],
    });
    const [stretch] = route.stretches;
    const [campA, campB] = route.coursePoints;
    expect(campB.name).toBe('Camp B');
    expect(campB.index).toBe(stretch.points.length - 1);
    // The start of the day is last night's camp: on the start, then moved in off the first point.
    expect(campA.name).toBe('Camp A');
    expect(campA.index).toBeGreaterThan(0);
    expect(metres(campA, stretch.points[0])).toBeLessThanOrEqual(START_COURSE_POINT_MAX_M);
    // A place a little further in is nobody's end and stays on its own point.
    rounded.waypoints = [...rounded.waypoints, { ...at(trail, firstAt(1.5), 'Midway', 'hut'), totalDistance: 1.5 }];
    const again = buildWatchRoute(rounded, { ...options, fromKm: 1, toKm: 2 });
    const mid = again.coursePoints.find(cp => cp.name === 'Midway')!;
    expect(again.stretches[0].points[mid.index].src).toBe(firstAt(1.5));
  });

  it('a start-point waypoint on a sparse track is carried by a point added 25 m in, inside the budget', () => {
    const trail = line(40, 180);
    trail.waypoints = [at(trail, 0, 'Trailhead', 'trailhead'), at(trail, 20, 'Hut')];
    for (const maxTrackPoints of [1000, 10, 4]) {
      const route = buildWatchRoute(trail, { ...options, maxTrackPoints, fromKm: 0, toKm: trail.track.totalDistance });
      const [stretch] = route.stretches;
      expect(stretch.points.length).toBeLessThanOrEqual(maxTrackPoints);
      const head = route.coursePoints[0];
      expect(head.name).toBe('Trailhead');
      expect(head.index).toBe(1);
      expect(stretch.points[1].src).toBe(-1);
      expect(metres(head, stretch.points[0])).toBeCloseTo(25, 0);
      expect(head.snapM).toBeCloseTo(25, 5);
      expect(head.ele).toBeCloseTo(500 + 25 / 180, 3);
      // The added point is not one of the trail's.
      expect(stretch.inputPoints).toBe(40);
      expect(route.stats.inputPoints).toBe(40);
      expect(route.stats.coursePointsOnFirstPoint).toBe(0);
    }
    // A day that starts between two points: its interpolated start, then the added point.
    const mid = buildWatchRoute(trail, {
      ...options,
      fromKm: 1.0,
      toKm: 3,
      planStops: [{ km: 1.0, name: 'Last night', role: 'night-stop' }],
    });
    expect(mid.coursePoints[0].name).toBe('Last night');
    expect(mid.coursePoints[0].index).toBe(1);
    expect(metres(mid.coursePoints[0], mid.stretches[0].points[0])).toBeCloseTo(25, 0);
    // With no waypoint at the start, nothing is added.
    trail.waypoints = [at(trail, 20, 'Hut')];
    const plain = buildWatchRoute(trail, { ...options, fromKm: 0, toKm: trail.track.totalDistance });
    expect(plain.stretches[0].points.every(p => p.src >= 0)).toBe(true);
  });

  it('no two course points of a file share a position, anywhere along it', () => {
    // Dense track: the next point is in reach. Three places on one point mid-route, three on the last.
    const dense = line(200, 12);
    dense.waypoints = [
      at(dense, 50, 'Town', 'town'),
      at(dense, 50, 'Tap', 'water'),
      at(dense, 50, 'Shop', 'resupply'),
      at(dense, 51, 'Bridge', 'road-crossing'),
      at(dense, 199, 'Lookout', 'mountain'),
      at(dense, 199, 'Camp', 'campsite'),
      at(dense, 199, 'Shelter', 'hut'),
    ];
    const camp = dense.waypoints[5];
    const route = buildWatchRoute(dense, {
      ...options,
      fromKm: 0,
      toKm: dense.track.totalDistance,
      planStops: [{ km: dense.track.totalDistance, name: 'Camp', role: 'night-stop', waypointId: camp.id }],
    });
    const last = route.stretches[0].points.length - 1;
    expect(route.coursePoints.map(cp => [cp.name, cp.index])).toEqual([
      ['Town', 50],
      ['Tap', 51],
      ['Shop', 52],
      // The bridge's own point was taken by the tap, so it moves on too.
      ['Bridge', 53],
      ['Lookout', last - 2],
      ['Shelter', last - 1],
      // The place the plan ends the day at keeps the end.
      ['Camp', last],
    ]);
    expect(route.stretches[0].points.every(p => p.src >= 0)).toBe(true);
    expect(route.stats.coursePointsSharingAPoint).toBe(0);
    expect(route.stats.coursePointsMoved).toBe(5);
    expect(route.coursePoints.find(cp => cp.name === 'Shop')!.snapM).toBeCloseTo(24, 0);

    // Sparse track: points are added, 10 m apart, and the budget still holds.
    const sparse = line(40, 180);
    sparse.waypoints = [
      at(sparse, 10, 'Town', 'town'),
      at(sparse, 10, 'Tap', 'water'),
      at(sparse, 10, 'Shop', 'resupply'),
      at(sparse, 39, 'Lookout', 'mountain'),
      at(sparse, 39, 'Camp', 'campsite'),
    ];
    for (const maxTrackPoints of [1000, 12]) {
      const thin = buildWatchRoute(sparse, { ...options, maxTrackPoints, fromKm: 0, toKm: sparse.track.totalDistance });
      const points = thin.stretches[0].points;
      expect(points.length).toBeLessThanOrEqual(maxTrackPoints);
      const [town, tap, shop, lookout, campEnd] = thin.coursePoints;
      expect([town.name, tap.name, shop.name, lookout.name, campEnd.name]).toEqual([
        'Town',
        'Tap',
        'Shop',
        'Lookout',
        'Camp',
      ]);
      expect(metres(town, tap)).toBeCloseTo(10, 0);
      expect(metres(tap, shop)).toBeCloseTo(10, 0);
      expect(metres(lookout, campEnd)).toBeCloseTo(10, 0);
      expect(campEnd.index).toBe(points.length - 1);
      expect(thin.stats.coursePointsSharingAPoint).toBe(0);
      expect(thin.stretches[0].inputPoints).toBe(40);
      // Each added point is one a course point sits on, in route order.
      expect(points.map(p => p.dist)).toEqual([...points.map(p => p.dist)].sort((x, y) => x - y));
    }

    // A budget with no room for them says so.
    const tight = buildWatchRoute(sparse, {
      ...options,
      maxTrackPoints: 3,
      fromKm: 0,
      toKm: sparse.track.totalDistance,
    });
    expect(tight.stretches[0].points.length).toBeLessThanOrEqual(3);
    expect(tight.stats.coursePointsSharingAPoint).toBeGreaterThan(0);
  });

  it('the bundled trails: every file of a whole trail, no position twice', () => {
    for (const id of ['te_araroa', 'cdt', 'great_north_walk', 'overland', 'shikoku', 'bibbulmun']) {
      const trail = load(id) as WatchTrail;
      const route = buildWatchRoute(trail, {
        maxTrackPoints: 10000,
        maxCoursePoints: 1000,
        excludeTypes: [],
        fromKm: 0,
        toKm: trail.track.totalDistance,
      });
      expect(route.coursePoints.length).toBeGreaterThan(20);
      expect(route.stats.coursePointsSharingAPoint).toBe(0);
      expect(route.stats.coursePointsOnFirstPoint).toBe(0);
      const seen = new Set(route.coursePoints.map(cp => `${cp.stretch}:${cp.lat},${cp.lon}`));
      expect(seen.size).toBe(route.coursePoints.length);
      // In the order a watch meets them.
      for (let i = 1; i < route.coursePoints.length; i++) {
        const a = route.coursePoints[i - 1];
        const b = route.coursePoints[i];
        expect(b.stretch > a.stretch || b.index > a.index).toBe(true);
      }
      for (const st of route.stretches) expect(st.points.length).toBeLessThanOrEqual(10000);
    }
  });

  it('each file of a range cut by a break is treated alone, and a two-point budget is reported, not hidden', () => {
    const trail = line(40, 180);
    trail.track.breaks = [{ index: 20 }];
    trail.waypoints = [at(trail, 0, 'Trailhead', 'trailhead'), at(trail, 20, 'Far wharf', 'trailhead')];
    const route = buildWatchRoute(trail, { ...options, fromKm: 0, toKm: trail.track.totalDistance });
    expect(route.coursePoints.map(cp => [cp.name, cp.stretch, cp.index])).toEqual([
      ['Trailhead', 0, 1],
      ['Far wharf', 1, 1],
    ]);
    // Two points cannot hold a third: the waypoint stays on the first, and the stats say so.
    const tiny = buildWatchRoute(trail, { ...options, maxTrackPoints: 2, fromKm: 0, toKm: trail.track.totalDistance });
    expect(tiny.stretches.map(st => st.points.length)).toEqual([2, 2]);
    expect(tiny.stats.coursePointsOnFirstPoint).toBe(tiny.coursePoints.filter(cp => cp.index === 0).length);
    expect(tiny.stats.coursePointsOnFirstPoint).toBeGreaterThan(0);
  });
});

describe('rangeOfResupplyLegs', () => {
  const legs = [
    { fromName: 'Start', toName: 'Twizel', fromKm: 0, toKm: 61.2, distanceKm: 61.2 },
    { fromName: 'Twizel', toName: 'Lake Ōhau Lodge', fromKm: 61.2, toKm: 93, distanceKm: 31.8 },
    { fromName: 'Lake Ōhau Lodge', toName: 'End', fromKm: 93, toKm: 140.5, distanceKm: 47.5 },
  ];

  it('one leg is its own km and names', () => {
    expect(rangeOfResupplyLegs([legs[1]])).toEqual({
      fromKm: 61.2,
      toKm: 93,
      fromName: 'Twizel',
      toName: 'Lake Ōhau Lodge',
    });
  });

  it('several consecutive legs run from the first one’s start to the last one’s end', () => {
    expect(rangeOfResupplyLegs(legs.slice(0, 2))).toEqual({
      fromKm: 0,
      toKm: 93,
      fromName: 'Start',
      toName: 'Lake Ōhau Lodge',
    });
  });

  it('no legs is no range, and bare km need no names', () => {
    expect(rangeOfResupplyLegs([])).toBeNull();
    expect(rangeOfResupplyLegs([{ fromKm: 3, toKm: 9 }])).toEqual({ fromKm: 3, toKm: 9 });
  });
});

describe('simplifyToBudget', () => {
  // A zig-zag: every point matters equally, the worst case for a budget.
  const zigzag = Array.from({ length: 1001 }, (_, i) => ({ lat: -35 + i * 0.0002, lon: 149 + (i % 2) * 0.0005 }));

  // Each run bisects Douglas-Peucker over a line built to be its worst case: seconds on a busy machine.
  it('never exceeds the budget, for any budget', { timeout: 30_000 }, () => {
    for (const maxPoints of [2, 3, 7, 50, 333, 999, 1000]) {
      const result = simplifyToBudget([zigzag], { maxPoints });
      expect(result.outputPoints).toBeLessThanOrEqual(maxPoints);
      expect(result.keptIndices[0][0]).toBe(0);
      expect(result.keptIndices[0][result.keptIndices[0].length - 1]).toBe(1000);
    }
    const whole = simplifyToBudget([zigzag], { maxPoints: 1001 });
    expect(whole.outputPoints).toBe(1001);
    expect(whole.maxErrorM).toBe(0);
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

  it('has a row for every waypoint type, in Suunto’s words and the encoder’s', () => {
    for (const type of WAYPOINT_TYPES) expect(WAYPOINT_SYMBOLS[type], type).toBeDefined();
    for (const [type, symbols] of Object.entries(WAYPOINT_SYMBOLS)) {
      expect(SUUNTO_WAYPOINT_TYPES, type).toContain(symbols.suunto);
      expect(symbols.gpxSym.length, type).toBeGreaterThan(0);
      expect(COURSE_POINT_TYPE[symbols.fit], `${type}: ${symbols.fit}`).toBeTypeOf('number');
      // The legacy column is the encoder's own fallback, so the two cannot drift.
      expect(symbols.fitLegacy, type).toBe(legacyCoursePointType(symbols.fit));
      expect(COURSE_POINT_TYPE[symbols.fitLegacy], type).toBeLessThanOrEqual(25);
      if (type.endsWith('-access')) expect(symbols.fit, type).toBe('generic');
    }
  });
});

describe('names', () => {
  it('ASCII: a name that folding would reduce to its stray digits or brackets is kept as written', () => {
    const limit = { maxLength: 16, ascii: true };
    expect(shortenName('第1番 霊山寺', limit)).toBe('第1番 霊山寺');
    expect(shortenName('第88番札所 大窪寺', limit)).toBe('第88番札所 大窪寺');
    expect(shortenName('Камень 3', limit)).toBe('Камень 3');
    expect(shortenName('霊山寺 (T1)', limit)).toBe('霊山寺 (T1)');
    expect(shortenName('霊山寺', limit)).toBe('霊山寺');
    // Mostly Latin: folded as before, the rest dropped.
    expect(shortenName('Ōtaki Forks', limit)).toBe('Otaki Forks');
    expect(shortenName('Café 東京', limit)).toBe('Cafe');
    expect(shortenName('Hut 12 (2 km)', limit)).toBe('Hut 12 (2 km)');
    expect(shortenName('12', limit)).toBe('12');
    // The course between two such places is named by them, not "S 1>2".
    expect(
      courseName({ trailName: 'Shikoku', from: '第1番 霊山寺', to: '第2番 極楽寺' }, { maxLength: 30, ascii: true })
    ).toBe('S 第1番 霊山寺>第2番 極楽寺');
  });

  it('a byte limit costs the same however large the length typed', () => {
    const name = 'Ōtaki Forks campsite and shelter beside the river terrace';
    const started = Date.now();
    for (let i = 0; i < 200; i++) {
      expect(shortenName(name, { maxLength: 1e9, maxBytes: 31 })).toBe(
        shortenName(name, { maxLength: 64, maxBytes: 31 })
      );
    }
    expect(Date.now() - started).toBeLessThan(2000);
    expect(
      utf8Length(shortenName('霊山寺第一番札所徳島県鳴門市大麻町', { maxLength: 1e9, maxBytes: 31 }))
    ).toBeLessThanOrEqual(31);
  });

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
    expect(shortenName('Trail ends - Whangārei Heads', { maxLength: 15 })).toBe('Trail ends');
    expect(shortenName('Windy Ridge Junction', { maxLength: 15 })).toBe('Windy Ridge Jct');
    expect(shortenName('Mount Ossa Track Junction', { maxLength: 10 })).toBe('Mt Ossa Tk');
    expect(shortenName('Ōtaki Forks', { maxLength: 5 })).toBe('Ōtaki');
    // Bytes: Ō is two, and is never split.
    expect(shortenName('Ōtaki Forks', { maxLength: 5, unit: 'bytes' })).toBe('Ōtak');
    expect(utf8Length(shortenName('ŌŌŌŌ', { maxLength: 5, unit: 'bytes' }))).toBe(4);
    expect(shortenName('Ōtaki Forks', { maxLength: 5, ascii: true })).toBe('Otaki');
    // A name with no Latin letters is never folded to nothing.
    expect(shortenName('霊山寺', { maxLength: 10, ascii: true })).toBe('霊山寺');
    expect(shortenName('霊山寺 (Ryōzenji)', { maxLength: 20, ascii: true })).toBe('(Ryozenji)');
  });

  it('holds a name to a byte cap as well, before names are made distinct', () => {
    const fit = { maxLength: 16, maxBytes: 31 };
    // 16 kanji are 48 bytes: cut to the 10 that fit 31, not to 16 and again by a writer.
    const temples = [
      '霊山寺第一番札所徳島県鳴門市大麻町',
      '霊山寺第一番札所徳島県板野郡板野町',
      '霊山寺第一番札所徳島県阿波市土成町',
    ];
    const cut = temples.map(name => shortenName(name, fit));
    expect(cut).toEqual(['霊山寺第一番札所徳島', '霊山寺第一番札所徳島', '霊山寺第一番札所徳島']);
    const distinct = distinctNames(cut, fit);
    expect(new Set(distinct).size).toBe(3);
    for (const name of distinct) {
      expect(utf8Length(name)).toBeLessThanOrEqual(31);
      expect([...name].length).toBeLessThanOrEqual(16);
    }
    expect(distinct[1]).toBe('霊山寺第一番札所徳島2');
    // A length the hiker raised past what the field carries.
    const long = { maxLength: 40, maxBytes: 31 };
    const tanks = [
      'Water tank at the northern end of the airstrip',
      'Water tank at the northern end of the paddock',
    ].map(n => shortenName(n, long));
    expect(distinctNames(tanks, long)).toEqual(['Water tank at the northern end', 'Water tank at the northern end2']);
    // ASCII and macron names at the preset lengths are untouched by the cap.
    expect(shortenName('Ōtaki Forks', fit)).toBe('Ōtaki Forks');
    expect(
      courseName(
        {
          trailName: '四国遍路',
          day: { number: 3, of: 45 },
          from: '霊山寺第一番札所',
          to: '極楽寺第二番札所徳島県鳴門市',
        },
        { maxLength: 40, maxBytes: 47 }
      )
    ).toBe('D03 極楽寺第二番札所徳島県鳴門市');
  });

  it('numbers names that come out equal after cutting', () => {
    expect(distinctNames(['Water tank', 'Hut', 'Water tank', 'Water tank'], { maxLength: 10 })).toEqual([
      'Water tank',
      'Hut',
      'Water tan2',
      'Water tan3',
    ]);
    expect(distinctNames(['Tank', 'Tank'], { maxLength: 10 })).toEqual(['Tank', 'Tank2']);
    const many = distinctNames(
      Array.from({ length: 12 }, () => 'Creek'),
      { maxLength: 5 }
    );
    expect(new Set(many).size).toBe(12);
    expect(many.every(name => name.length <= 5)).toBe(true);
    // Through the whole pipeline: two tanks cut to the same ten characters.
    const points = Array.from({ length: 11 }, (_, i) => ({ lat: -35 - i * 0.001, lon: 149, dist: i * 0.111 }));
    const route = buildWatchRoute(
      {
        config: { name: 'T' },
        track: { points, totalDistance: 1.11 },
        waypoints: [3, 7].map(i => ({
          id: `w_${i}`,
          name: `Rainwater tank number ${i}`,
          type: 'water-tank',
          lat: points[i].lat,
          lon: 149,
          totalDistance: points[i].dist,
        })),
      },
      {
        fromKm: 0,
        toKm: 2,
        maxTrackPoints: 100,
        maxCoursePoints: 10,
        excludeTypes: [],
        pointNameLimit: { maxLength: 10 },
      }
    );
    expect(route.coursePoints.map(cp => cp.shortName)).toEqual(['Rainwater', 'Rainwater2']);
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
