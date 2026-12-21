import type { PathRoute } from '@lib/path-network';
import { addAlongPath, addAlongTrail, addStraight, startAtPosition } from '../route-builder';
import { computeRouteLegs, type RouteTrackPoint } from '../route-geometry';

const TRACK: RouteTrackPoint[] = [0, 1, 2, 3, 4].map((km) => ({
  lat: 0,
  lon: km / 100,
  ele: 100 * km,
  dist: km,
}));
/** Out to km 2 and back over the same ground, then on north to km 5. */
const OUT_AND_BACK: RouteTrackPoint[] = [
  { lat: 0, lon: 0, ele: 0, dist: 0 },
  { lat: 0, lon: 0.02, ele: 0, dist: 2 },
  { lat: 0, lon: 0, ele: 0, dist: 4 },
  { lat: 0.01, lon: 0, ele: 0, dist: 5 },
];
const NONE = new Set<number>();
const modes = (points: ReturnType<typeof addStraight>) => points.map((p) => p.leg?.mode);

describe('addAlongTrail', () => {
  it('snaps every tap to the trail, however far from it', () => {
    let points = addAlongTrail([], { lat: 0.05, lon: 0.005 }, TRACK, NONE);
    points = addAlongTrail(points, { lat: -0.05, lon: 0.035 }, TRACK, NONE);
    expect(points.map((p) => p.km)).toEqual([expect.closeTo(0.5, 6), expect.closeTo(3.5, 6)]);
    expect(modes(points)).toEqual([undefined, 'trail']);
    expect(computeRouteLegs(points, TRACK)[0].distanceKm).toBeCloseTo(3, 6);
  });

  it('hops in a straight line to the trail from a point off it', () => {
    const points = addAlongTrail(
      addStraight([], { lat: 0.01, lon: 0.01 }),
      { lat: 0, lon: 0.03 },
      TRACK,
      NONE,
    );
    expect(modes(points)).toEqual([undefined, 'straight', 'trail']);
    expect(points.map((p) => p.km && Math.round(p.km))).toEqual([null, 1, 3]);
  });

  it('needs no hop from a point that is on the trail but was not snapped', () => {
    const start = addStraight([], { lat: 0.00001, lon: 0.01 });
    const points = addAlongTrail(start, { lat: 0, lon: 0.03 }, TRACK, NONE);
    expect(modes(points)).toEqual([undefined, 'trail']);
    expect(points[0].kind).toBe('snap');
  });

  it('takes the nearer pass where the trail doubles back', () => {
    // Near the start going out is also near km 4 coming back; onward is km 5.
    const start = addAlongTrail([], { lat: 0, lon: 0.001 }, OUT_AND_BACK, NONE);
    const points = addAlongTrail(start, { lat: 0.005, lon: 0 }, OUT_AND_BACK, NONE);
    expect(points[0].km).toBeCloseTo(3.9, 6);
    expect(points[1].km).toBeCloseTo(4.5, 6);
  });

  it('leaves a pass a trail leg already arrives at alone', () => {
    let points = addAlongTrail([], { lat: 0, lon: 0 }, OUT_AND_BACK, NONE);
    points = addAlongTrail(points, { lat: 0, lon: 0.001 }, OUT_AND_BACK, NONE);
    const settled = points[1].km;
    points = addAlongTrail(points, { lat: 0.005, lon: 0 }, OUT_AND_BACK, NONE);
    expect(points[1].km).toBe(settled);
  });
});

describe('addAlongPath', () => {
  const route: PathRoute = {
    start: { lat: 0.01, lon: 0.01, offsetM: 0 },
    end: { lat: 0.02, lon: 0.02, offsetM: 4 },
    points: [
      { lat: 0.01, lon: 0.01 },
      { lat: 0.02, lon: 0.01 },
      { lat: 0.02, lon: 0.02 },
    ],
    distanceKm: 2.2,
  };

  it('keeps the line and length found', () => {
    const points = addAlongPath(addStraight([], { lat: 0.01, lon: 0.01 }), route);
    expect(modes(points)).toEqual([undefined, 'path']);
    expect(points[1].leg).toEqual({
      mode: 'path',
      km: 2.2,
      path: [
        [0.01, 0.01],
        [0.01, 0.02],
        [0.02, 0.02],
      ],
    });
  });

  it('hops to the path from a point away from it', () => {
    const points = addAlongPath(addStraight([], { lat: 0.0085, lon: 0.01 }), route);
    expect(modes(points)).toEqual([undefined, 'straight', 'path']);
  });
});

describe('startAtPosition', () => {
  it('starts on the trail only when drawing along it and at it', () => {
    const near = { lat: 0.0005, lon: 0.01 };
    expect(startAtPosition(near, 'trail', TRACK, NONE)[0]).toMatchObject({ kind: 'snap' });
    expect(startAtPosition(near, 'straight', TRACK, NONE)[0]).toMatchObject(near);
    const far = { lat: 0.05, lon: 0.01 };
    expect(startAtPosition(far, 'trail', TRACK, NONE)[0]).toMatchObject({ kind: 'sketch', ...far });
  });
});
