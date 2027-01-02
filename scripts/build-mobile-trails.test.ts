/**
 * `processTrail` — the point-budget pass that produces `mobile/assets/trails/*`.
 *
 * Two things are pinned here. First, route breaks: simplifying the whole point
 * array at once lets Douglas-Peucker drop the points either side of a break and
 * join them with a line across the water; on Te Araroa a single pass to 5,000
 * points loses a boundary point at three of its six breaks. So each stretch is
 * simplified alone and the breaks are re-anchored. Second, the POI pass, which
 * decides how much OSM data every phone carries.
 *
 * The rest of `processTrail` (plain track simplification, coordinate
 * truncation) is covered by `src/lib/track-simplify.test.ts`.
 */

import { beforeAll, describe, it, expect } from 'vitest';
import { missingInputProblem, processTrail, trackFileJson, type TrailJson } from './build-mobile-trails.js';
import { parseTrackFile, withFullTrack } from '../src/lib/track-file.js';
import { createReversedTrail } from '../src/lib/trail-reverse.js';
import { calculateElevationBetween } from '../src/lib/track-geometry.js';
import { routeBreakStarts } from '../src/lib/route-breaks.js';
import { stopWalk } from '../src/lib/day-calculator.js';
import { refreshStopKms } from '../src/lib/plan-editor.js';
import type { PlanDocument } from '../src/lib/plan-types.js';
import type { RouteBreak, TrackPoint, TrailPOI } from '../src/lib/trail-types.js';

/** Seeded LCG in [0, 1), so every run sees the same track. */
function seeded(seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

/**
 * A stretch of `count` points running south from `startLat`, 11 m apart, made
 * to wander so Douglas-Peucker cannot collapse it to its two endpoints the way
 * it would a straight line.
 *
 * The wander is a random walk, not a sine. A constant-amplitude wiggle on a
 * straight line is Douglas-Peucker's worst case: every peak is equally far
 * from the chord, the first one wins, and each split peels a handful of points
 * off one end — quadratic per pass, times the twenty passes of the tolerance
 * search. That took 5–8 s per `processTrail` on a CI runner (a 5 s timeout)
 * against 0.4 s locally. A random walk's farthest point lands mid-segment, so
 * the recursion stays balanced and one call is ~30× cheaper.
 */
function stretch(startLat: number, count: number, startDist: number): TrackPoint[] {
  const rand = seeded(count + Math.round(startLat * 1000));
  let lon = 174;
  return Array.from({ length: count }, (_, i) => {
    lon += (rand() - 0.5) * 0.0004;
    return {
      lat: startLat - i * 0.0001,
      lon,
      ele: 100 + (i % 7),
      dist: startDist + i * 0.011,
    };
  });
}

/** Two 8,000-point stretches with a 50 km jump between them. */
function brokenTrail() {
  const first = stretch(-41, 8000, 0);
  const second = stretch(-41.5, 8000, first[first.length - 1].dist);
  const points = [...first, ...second];
  const breaks: RouteBreak[] = [
    {
      index: first.length,
      displayIndex: 2,
      km: first[first.length - 1].dist,
      straightLineKm: 52.7,
      fromTrack: 'Stretch 1',
      toTrack: 'Stretch 2',
    },
  ];
  return {
    config: { id: 'test', name: 'Test', shortName: 'Test', lengthKm: 176 },
    track: {
      points,
      displayPoints: [points[0], points[1], points[first.length], points[points.length - 1]],
      totalDistance: 176,
      totalAscent: 100,
      totalDescent: 100,
      breaks,
    },
    waypoints: [],
  };
}

function poi(over: Partial<TrailPOI> = {}): TrailPOI {
  return {
    id: 1,
    type: 'node',
    category: 'water',
    lat: -34.1234567891,
    lon: 138.9876543219,
    name: 'Tank',
    tags: {},
    distanceAlongTrail: 12.3456,
    distanceFromTrail: 0.056789,
    ...over,
  };
}

function trailJson(pois?: TrailPOI[]): TrailJson {
  const points = [
    { lat: -34, lon: 138, ele: 100, dist: 0 },
    { lat: -34.05, lon: 138.05, ele: 150, dist: 5 },
    { lat: -34.1, lon: 138.1, ele: 120, dist: 10 },
  ];
  return {
    config: { id: 'test', name: 'Test Trail' },
    track: {
      points,
      displayPoints: points,
      totalDistance: 10.04,
      totalAscent: 50.4,
      totalDescent: 30.6,
    },
    waypoints: [],
    ...(pois ? { pois } : {}),
  };
}

describe('processTrail route breaks', () => {
  it('carries the breaks onto the phone', () => {
    const out = processTrail(brokenTrail());

    expect(out.track.breaks).toHaveLength(1);
    expect(out.track.breaks?.[0]).toMatchObject({
      straightLineKm: 52.7,
      fromTrack: 'Stretch 1',
      toTrack: 'Stretch 2',
    });
  });

  it('re-anchors index onto the simplified array, at the same place', () => {
    const source = brokenTrail();
    const firstPointAfterBreak = source.track.points[source.track.breaks[0].index];

    const out = processTrail(source);
    const rebuilt = out.track.points[out.track.breaks![0].index];

    // Coordinates are rounded to 6dp by truncatePoints, so compare rounded.
    expect(rebuilt.lat).toBeCloseTo(firstPointAfterBreak.lat, 6);
    expect(rebuilt.lon).toBeCloseTo(firstPointAfterBreak.lon, 6);
    // And the point before it is still the last one walked, 0.5 degrees north.
    expect(out.track.points[out.track.breaks![0].index - 1].lat).toBeCloseTo(-41.7999, 3);
  });

  it('simplifies to roughly the point budget despite the extra pass', () => {
    const out = processTrail(brokenTrail());

    // simplifyToTarget stops once within 10% of its target, and each of the two
    // stretches is given half the budget, so the sum can land anywhere in that
    // band either side of 5,000.
    expect(out.track.points.length).toBeLessThanOrEqual(5500);
    expect(out.track.points.length).toBeGreaterThan(4500);
  });

  it('leaves a display copy that is already under budget untouched', () => {
    const out = processTrail(brokenTrail());

    expect(out.track.displayPoints).toHaveLength(4);
    expect(out.track.breaks?.[0].displayIndex).toBe(2);
  });

  it('thins an oversized display copy to the budget and re-anchors displayIndex', () => {
    // Since the tolerance ceiling went into buildTrail, a long trail's web
    // displayPoints is tens of thousands of points. The phone draws a line no
    // coarser than its own `points` array, and no finer.
    const source = brokenTrail();
    source.track.displayPoints = source.track.points;
    source.track.breaks[0].displayIndex = source.track.breaks[0].index;
    const firstPointAfterBreak = source.track.points[source.track.breaks[0].index];

    const out = processTrail(source);

    expect(out.track.displayPoints.length).toBeLessThanOrEqual(5500);
    expect(out.track.displayPoints.length).toBeGreaterThan(4500);

    // The break still falls between the two stretches, not part-way along one.
    const displayIndex = out.track.breaks![0].displayIndex;
    expect(out.track.displayPoints[displayIndex].lat).toBeCloseTo(firstPointAfterBreak.lat, 6);
    expect(out.track.displayPoints[displayIndex - 1].lat).toBeCloseTo(-41.7999, 3);

    // ...and `index` is still anchored to its own array, independently.
    expect(out.track.points[out.track.breaks![0].index].lat).toBeCloseTo(firstPointAfterBreak.lat, 6);
  });

  it('emits no breaks field for a continuous trail', () => {
    const trail = brokenTrail();
    const continuous = {
      ...trail,
      track: { ...trail.track, breaks: undefined },
    };

    const out = processTrail(continuous);

    expect(out.track.breaks).toBeUndefined();
    expect(out.track.points.length).toBeGreaterThan(1000);
  });
});

describe('processTrail POIs', () => {
  it('ships a POI with only the tag keys the app reads', () => {
    const fat = poi({
      tags: {
        amenity: 'drinking_water',
        description: 'Rainwater tank',
        operator: 'DBCA',
        source: 'survey',
        'source:date': '2024-01-01',
        check_date: '2024-01-01',
        note: 'behind the shelter',
        fixme: 'position approximate',
        material: 'steel',
        colour: 'green',
        wheelchair: 'limited',
        indoor: 'no',
        bottle: 'yes',
        seasonal: 'no',
        'ref:water': 'W-1',
        survey: 'yes',
        'addr:city': 'Hawker',
        'addr:street': 'Elder Terrace',
        image: 'https://example.com/tank.jpg',
        website: 'https://example.com',
      },
    });

    const [shipped] = processTrail(trailJson([fat])).pois!;
    expect(Object.keys(shipped.tags).sort()).toEqual(['amenity', 'description', 'operator', 'website']);
    expect(shipped.lat).toBe(-34.123457);
    expect(shipped.distanceAlongTrail).toBe(12.3);
    expect(shipped.distanceFromTrail).toBe(0.06);
  });

  it('keeps the duplicate flag and drops the review-only distance', () => {
    const [shipped] = processTrail(trailJson([poi({ duplicateOf: 'w_abc', duplicateDistanceM: 11.7 })])).pois!;
    expect(shipped.duplicateOf).toBe('w_abc');
    expect('duplicateDistanceM' in shipped).toBe(false);
  });

  it('omits the pois key entirely for a trail that was never enriched', () => {
    // Not `[]`: the app reads an absent `pois` as "never fetched", which the
    // app shows differently from "found nothing".
    const built = processTrail(trailJson());
    expect('pois' in built).toBe(false);
  });

  it('leaves everything but the POIs alone when a trail has them', () => {
    const withPois = processTrail(trailJson([poi()]));
    const without = processTrail(trailJson());
    const { pois: _pois, ...rest } = withPois;
    expect(rest).toEqual(without);
  });
});

/**
 * The other half of the phone's point budget: thinning the track throws away
 * most of its small climbs, so the climb has to be measured before the thinning
 * and carried on the points that survive it (issue #69).
 */
describe('processTrail cumulative climb', () => {
  /**
   * Within half a percent. Not exact, because a query km lands between two kept
   * points and snaps to the nearer one — a metre or two of climb either side of
   * the boundary — which is the whole of what thinning still costs.
   */
  function expectNearly(actual: number, expected: number) {
    expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.max(3, expected * 0.005));
  }

  /** Gain summed the old way: point-to-point over the thinned track. */
  function walkGain(points: TrackPoint[]): number {
    let gain = 0;
    for (let i = 1; i < points.length; i++) {
      const diff = points[i].ele - points[i - 1].ele;
      if (diff > 0) gain += diff;
    }
    return Math.round(gain);
  }

  /**
   * A wandering 12,000-point trail — two and a half times the phone's budget —
   * whose elevation carries the metre-scale jitter a real GPS track has on top
   * of its hills. That jitter is most of the climb and none of the shape, so
   * Douglas-Peucker drops it: exactly the loss issue #69 measured. The line
   * itself is a random walk, for the reason given on `stretch`.
   */
  function bumpyTrail() {
    const rand = seeded(13579);
    let lon = 115;
    const points: TrackPoint[] = Array.from({ length: 12000 }, (_, i) => {
      lon += (rand() - 0.5) * 0.0004;
      return {
        lat: -33 - i * 0.0001,
        lon,
        ele: 300 + Math.sin(i / 400) * 120 + (rand() - 0.5) * 8,
        dist: i * 0.01,
      };
    });
    return {
      config: { id: 'test', name: 'Test', shortName: 'Test', lengthKm: 120 },
      track: {
        points,
        // Every 3rd point, so displayPoints is a genuine subsequence, as
        // Douglas-Peucker leaves it.
        displayPoints: points.filter((_, i) => i % 3 === 0 || i === points.length - 1),
        totalDistance: points[points.length - 1].dist,
        totalAscent: 0,
        totalDescent: 0,
      },
      waypoints: [],
    };
  }

  // The unmodified trail is thinned once and read by every test that does not
  // change it: `processTrail` is the expensive part of this file.
  let bumpy: ReturnType<typeof bumpyTrail>;
  let thinnedBumpy: ReturnType<typeof processTrail>;
  beforeAll(() => {
    bumpy = bumpyTrail();
    thinnedBumpy = processTrail(bumpy);
  });

  it('reports the full-resolution climb off the thinned points', () => {
    const endKm = bumpy.track.totalDistance;
    const full = calculateElevationBetween(0, endKm, bumpy.track.points);

    expect(thinnedBumpy.track.points.length).toBeLessThan(bumpy.track.points.length);
    // The bug: walking the thinned points loses most of the small climbs.
    expect(walkGain(thinnedBumpy.track.points)).toBeLessThan(full.gain * 0.9);
    // The fix: the carried sums still have all of it.
    const climb = calculateElevationBetween(0, endKm, thinnedBumpy.track.points);
    expectNearly(climb.gain, full.gain);
    expectNearly(climb.loss, full.loss);
  });

  it('keeps the climb the build counted for a trail with a climb setting, rather than summing its steps', () => {
    const counted = bumpyTrail();
    counted.track.points.forEach((p, i) => Object.assign(p, { cumAscent: i, cumDescent: 2 * i }));
    const out = processTrail(counted);
    const last = counted.track.points.length - 1;
    for (const points of [out.track.points, out.track.displayPoints]) {
      expect(points.at(-1)).toMatchObject({ cumAscent: last, cumDescent: 2 * last });
    }
  });

  it('gives displayPoints the same numbers — custom routes are measured on them', () => {
    const endKm = bumpy.track.totalDistance;
    const full = calculateElevationBetween(0, endKm, bumpy.track.points);

    expect(walkGain(thinnedBumpy.track.displayPoints)).toBeLessThan(full.gain * 0.95);
    const climb = calculateElevationBetween(0, endKm, thinnedBumpy.track.displayPoints);
    expectNearly(climb.gain, full.gain);
    expectNearly(climb.loss, full.loss);
  });

  it('agrees with the full-resolution walk over an interior span too', () => {
    const full = calculateElevationBetween(30, 70, bumpy.track.points);

    const climb = calculateElevationBetween(30, 70, thinnedBumpy.track.points);
    expectNearly(climb.gain, full.gain);
    expectNearly(climb.loss, full.loss);
  });

  it('rounds the pair to whole metres', () => {
    for (const point of [thinnedBumpy.track.points[10], thinnedBumpy.track.displayPoints[10]]) {
      expect(point.cumAscent).toBe(Math.round(point.cumAscent as number));
      expect(point.cumDescent).toBe(Math.round(point.cumDescent as number));
    }
  });

  it('does not climb the step across a route break', () => {
    const source = brokenTrail();
    // Lift the second stretch 500 m: the jump across the water is not walked,
    // so it must not appear in the sums.
    source.track.points = source.track.points.map((p, i) =>
      i >= source.track.breaks[0].index ? { ...p, ele: p.ele + 500 } : p
    );
    source.track.displayPoints = [
      source.track.points[0],
      source.track.points[1],
      source.track.points[source.track.breaks[0].index],
      source.track.points[source.track.points.length - 1],
    ];
    const full = calculateElevationBetween(
      0,
      source.track.totalDistance,
      source.track.points,
      routeBreakStarts(source.track.breaks, 'points')
    );

    const out = processTrail(source);

    const climb = calculateElevationBetween(0, source.track.totalDistance, out.track.points);
    expectNearly(climb.gain, full.gain);
    // Not the 500 m jump: counting it would add a third again.
    expect(climb.gain).toBeLessThan(full.gain + 100);
    expect(out.track.points[out.track.breaks![0].index].cumAscent).toBe(
      out.track.points[out.track.breaks![0].index - 1].cumAscent
    );
  });

  it('gives a return-pass display point its own climb on an out-and-back', () => {
    // Out 9 steps uphill, then back down over the very same coordinates. The
    // display copy keeps a point on the way back but not its outbound twin, so
    // a coordinate-only walk stopped on the outbound pass and handed the
    // return point the climb from half way up, with none of the descent.
    const coords = Array.from({ length: 10 }, (_, i) => ({ lat: -35 - i * 0.001, lon: 149 }));
    const points: TrackPoint[] = Array.from({ length: 20 }, (_, j) => {
      const c = j < 10 ? coords[j] : coords[19 - j];
      const ele = j < 10 ? 100 + 10 * j : 100 + 10 * (19 - j);
      return { ...c, ele, dist: j * 0.111 };
    });
    const source: TrailJson = {
      config: { id: 'test', name: 'Test' },
      track: {
        points,
        displayPoints: [points[0], points[13], points[19]],
        totalDistance: points[19].dist,
        totalAscent: 90,
        totalDescent: 90,
      },
      waypoints: [],
    };

    const out = processTrail(source);

    const display = out.track.displayPoints[1];
    const own = out.track.points[13];
    expect(display.dist).toBe(own.dist);
    expect(display.cumAscent).toBe(own.cumAscent);
    expect(display.cumDescent).toBe(own.cumDescent);
    expect(display.cumDescent).toBeGreaterThan(0);
  });

  it('falls back to the nearest point by km when displayPoints is not a subsequence', () => {
    const source = bumpyTrail();
    const endKm = source.track.totalDistance;
    const full = calculateElevationBetween(0, endKm, source.track.points);
    // Coordinates nudged off the full-resolution ones, so the coordinate walk
    // cannot match a single point.
    source.track.displayPoints = source.track.points
      .filter((_, i) => i % 3 === 0 || i === source.track.points.length - 1)
      .map(p => ({ ...p, lat: p.lat + 1e-9 }));

    const out = processTrail(source);

    const climb = calculateElevationBetween(0, endKm, out.track.displayPoints);
    expectNearly(climb.gain, full.gain);
    expectNearly(climb.loss, full.loss);
  });

  it('leaves a trail alone when it has no elevation to speak of', () => {
    const source = bumpyTrail();
    source.track.points = source.track.points.map(p => ({ ...p, ele: 0 }));
    source.track.displayPoints = source.track.points.filter((_, i) => i % 3 === 0);

    const out = processTrail(source);

    expect(out.track.points.every(p => p.cumAscent === 0 && p.cumDescent === 0)).toBe(true);
  });
});

describe('processTrail list-only config', () => {
  it('leaves country/states/featured out of the per-trail file', () => {
    const trail = trailJson();
    trail.config = { ...trail.config, region: 'Somewhere', country: 'AU', states: ['VIC'], featured: true };
    const out = processTrail(trail);
    expect(out.config).toEqual({ id: 'test', name: 'Test Trail', region: 'Somewhere' });
    // The input is not mutated.
    expect(trail.config.country).toBe('AU');
  });

  it('keeps a config without them as it was', () => {
    const trail = trailJson();
    expect(processTrail(trail).config).toBe(trail.config);
  });
});

describe('processTrail off-route walk in', () => {
  it('rounds an offTrailPath to 1e-5 degrees', () => {
    const trail = trailJson();
    trail.waypoints = [
      {
        id: 'w_1',
        name: 'Hut',
        type: 'hut',
        lat: -34.0512345678,
        lon: 138.0498765432,
        offTrailKm: 0.4,
        offTrailPath: [
          [-34.0500001234, 138.0500004321],
          [-34.0512345678, 138.0498765432],
        ],
      },
    ];
    const out = processTrail(trail);
    expect(out.waypoints[0].offTrailPath).toEqual([
      [-34.05, 138.05],
      [-34.05123, 138.04988],
    ]);
  });
});

describe('plan stops across the web and the phone (issue 142)', () => {
  // Every km ending in 5 in the second decimal: the web keeps it, the phone's
  // 0.1 rounding moves it by exactly 0.05 — the edge of `STOP_AT_PLACE_KM`.
  const kms = Array.from({ length: 100 }, (_, i) => Math.round((i * 0.1 + 0.05) * 100) / 100);
  const web = trailJson();
  web.waypoints = kms.map((km, i) => ({
    id: `w_${i}`,
    name: `Place ${i}`,
    type: 'campsite',
    lat: -34,
    lon: 138,
    totalDistance: km,
    offTrailKm: 0.4,
    accessMode: 'foot',
  }));
  const phone = processTrail(web);

  const planAt = (km: number, waypointId: string): PlanDocument => ({
    id: 'p',
    trailId: 'test',
    name: '',
    direction: 'NOBO',
    startDate: null,
    stops: [{ km, name: 'Stop', nights: 1, waypointId }],
    updatedAt: '2026-10-01T00:00:00.000Z',
    version: 1,
  });
  const places = (trail: TrailJson) => trail.waypoints as Array<{ id: string; totalDistance: number }>;

  it('rounds the phone copy to 0.1 km, up to 0.05 km from the web', () => {
    const gaps = places(web).map((wp, i) => Math.abs(wp.totalDistance - places(phone)[i].totalDistance));
    expect(Math.max(...gaps)).toBeGreaterThan(0.05 - 1e-9);
  });

  it('leaves a stop saved on either platform where it is on the other', () => {
    for (let i = 0; i < kms.length; i++) {
      const webPlace = places(web)[i];
      const phonePlace = places(phone)[i];
      const savedOnWeb = planAt(webPlace.totalDistance, webPlace.id);
      const savedOnPhone = planAt(phonePlace.totalDistance, phonePlace.id);
      expect(refreshStopKms(savedOnWeb, { waypoints: places(phone) }), `web stop at ${webPlace.totalDistance}`).toBe(
        savedOnWeb
      );
      expect(
        refreshStopKms(savedOnPhone, { waypoints: places(web) }),
        `phone stop at ${phonePlace.totalDistance}`
      ).toBe(savedOnPhone);
      // And both count the walk in to it.
      expect(stopWalk(phone.waypoints[i], webPlace.totalDistance)).not.toBeNull();
      expect(stopWalk(web.waypoints[i], phonePlace.totalDistance)).not.toBeNull();
    }
  });
});

describe('processTrail web-only fields', () => {
  it("drops the web build's data time, which would move the md5 on every build", () => {
    const out = processTrail({ ...trailJson(), dataUpdatedAt: '2026-10-17T00:01:47.265Z' });
    expect(out).not.toHaveProperty('dataUpdatedAt');
  });
});

describe('missingInputProblem', () => {
  const all = () => true;

  it('passes complete input', () => {
    expect(missingInputProblem(['a', 'b'], ['a', 'b'], all)).toBeNull();
    expect(missingInputProblem(['a', 'b', 'new'], ['a', 'b'], all)).toBeNull();
  });

  it('fails when the generated index lists a trail with no generated file', () => {
    expect(missingInputProblem(['a', 'b'], ['a', 'b'], id => id !== 'b')).toMatch(
      /lists b but there is no generated file for it.*npm run sync:te-araroa && npm run build:trails/
    );
  });

  it('fails when a bundled trail is missing from the generated index (build:trails failed it)', () => {
    expect(missingInputProblem(['a'], ['a', 'te_araroa'], all)).toMatch(
      /the app bundles te_araroa but public\/data\/generated\/index.json does not list it/
    );
  });
});

describe('the track file beside the phone trail', () => {
  /** The broken trail with waypoints either side of the break and an alternate over it. */
  function trackedTrail(): TrailJson {
    const trail = brokenTrail();
    const points = trail.track.points;
    return {
      ...trail,
      waypoints: [
        { id: 'w_a', name: 'North end', totalDistance: 0, trackIndex: 0 },
        { id: 'w_b', name: 'Ferry south', totalDistance: points[8003].dist, trackIndex: 8003 },
        { id: 'w_c', name: 'South end', totalDistance: points[15999].dist, trackIndex: 15999 },
      ],
      alternates: [
        {
          name: 'Ridge',
          type: 'alternate',
          points: stretch(-41.2, 3000, 0).map(({ lat, lon, ele }) => ({ lat, lon, ele })) as TrackPoint[],
          distance: 33,
          elevation: { ascent: 10, descent: 10 },
          startTrackIndex: 2000,
          startDistance: points[2000].dist,
          endTrackIndex: 5000,
          endDistance: points[5000].dist,
          waypoints: [{ id: 'w_d', name: 'Tarn', totalDistance: points[2000].dist + 10, variantTrackIndex: 1500 }],
        },
      ],
      sideTrips: [],
    };
  }

  let source: TrailJson;
  let phone: TrailJson;
  let full: TrailJson;
  beforeAll(() => {
    source = trackedTrail();
    phone = JSON.parse(JSON.stringify(processTrail(source))) as TrailJson;
    const file = parseTrackFile(JSON.parse(trackFileJson('test', source)), 'test');
    full = withFullTrack(phone, file!) as TrailJson;
  });

  it('is deterministic: the same build writes the same bytes', () => {
    expect(trackFileJson('test', trackedTrail())).toBe(trackFileJson('test', source));
  });

  it('gives the thinned phone trail its full track back', () => {
    expect(phone.track.points.length).toBeLessThan(6000);
    expect(phone.alternates![0].points!.length).toBeLessThanOrEqual(1100);
    expect(full.track.points).toHaveLength(16000);
    expect(full.alternates![0].points).toHaveLength(3000);
    const at = source.track.points[8003];
    expect(full.track.points[8003]).toMatchObject({
      lat: Math.round(at.lat * 1e6) / 1e6,
      lon: Math.round(at.lon * 1e6) / 1e6,
      ele: at.ele,
      dist: Math.round(at.dist * 1e4) / 1e4,
    });
  });

  it('puts the break, the waypoints and the junctions on the vertices the web build has them on', () => {
    expect(phone.track.breaks![0].index).not.toBe(8000);
    expect(full.track.breaks![0].index).toBe(8000);
    expect(full.track.breaks![0].displayIndex).toBe(phone.track.breaks![0].displayIndex);
    expect(full.waypoints.map(wp => wp.trackIndex)).toEqual([0, 8003, 15999]);
    expect(full.alternates![0]).toMatchObject({ startTrackIndex: 2000, endTrackIndex: 5000 });
    expect((full.alternates![0].waypoints as Array<{ variantTrackIndex: number }>)[0].variantTrackIndex).toBe(1500);
    // Each waypoint's vertex is where its km says it is.
    for (const wp of full.waypoints) {
      const point = full.track.points[wp.trackIndex as number];
      expect(Math.abs(point.dist - (wp.totalDistance as number))).toBeLessThan(0.06);
    }
  });

  it('keeps everything else the phone trail carries', () => {
    expect(full.track.displayPoints).toEqual(phone.track.displayPoints);
    expect(full.track.totalDistance).toBe(phone.track.totalDistance);
    expect(full.config).toEqual(phone.config);
    expect(full.waypoints.map(wp => wp.name)).toEqual(['North end', 'Ferry south', 'South end']);
  });

  it('reverses like any trail, the break still between its two stretches', () => {
    const reversed = createReversedTrail(full as unknown as Parameters<typeof createReversedTrail>[0]);
    const index = reversed.track.breaks![0].index;
    expect(index).toBe(8000);
    expect((reversed.track.points[index - 1] as TrackPoint).lat).toBe(full.track.points[8000].lat);
    expect(reversed.track.points[0].dist).toBeGreaterThanOrEqual(0);
  });

  it('refuses the track of a build with a waypoint this copy lacks', () => {
    const other = trackedTrail();
    other.waypoints.splice(1, 0, { id: 'w_new', name: 'New hut', totalDistance: 40, trackIndex: 4000 });
    const file = parseTrackFile(JSON.parse(trackFileJson('test', other)), 'test');
    expect(withFullTrack(phone, file!)).toBeNull();
  });

  it('stops the build on a waypoint with no id', () => {
    const bad = trackedTrail();
    bad.waypoints[1] = { name: 'Ferry south', totalDistance: 88, trackIndex: 8003 };
    expect(() => trackFileJson('test', bad)).toThrow(/waypoint 1 has no id/);
  });

  it('stops the build on a waypoint index outside the track', () => {
    const bad = trackedTrail();
    bad.waypoints[2] = { ...bad.waypoints[2], trackIndex: 16000 };
    expect(() => trackFileJson('test', bad)).toThrow(/waypoint 2 trackIndex/);
  });
});
