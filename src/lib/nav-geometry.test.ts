import { describe, expect, it } from 'vitest';
import { haversineDistance } from './distance';
import {
  bearingAndDistance,
  compassPoint,
  destinationPoint,
  elevationAtKm,
  formatBearing,
  initialBearing,
  normaliseDegrees,
  pointAtKm,
  relativeBearing,
} from './nav-geometry';

describe('initialBearing', () => {
  it('reads the four cardinal directions', () => {
    const o = { lat: -33, lon: 151 };
    expect(initialBearing(o, { lat: -32.9, lon: 151 })).toBeCloseTo(0, 6);
    expect(initialBearing(o, { lat: -33, lon: 151.1 })).toBeCloseTo(90, 1);
    expect(initialBearing(o, { lat: -33.1, lon: 151 })).toBeCloseTo(180, 6);
    expect(initialBearing(o, { lat: -33, lon: 150.9 })).toBeCloseTo(270, 1);
  });

  it('matches the closed form on the equator', () => {
    // From (0, 0): tan θ = sin Δλ cos φ2 / sin φ2, so to (1°, 1°) θ = atan2(cos 1°, 1).
    const expected = (Math.atan2(Math.cos(Math.PI / 180), 1) * 180) / Math.PI;
    expect(initialBearing({ lat: 0, lon: 0 }, { lat: 1, lon: 1 })).toBeCloseTo(expected, 10);
  });

  it('is 0 for the same point and measures across the antimeridian the short way', () => {
    expect(initialBearing({ lat: 1, lon: 1 }, { lat: 1, lon: 1 })).toBe(0);
    expect(initialBearing({ lat: -40, lon: 179.99 }, { lat: -40, lon: -179.99 })).toBeCloseTo(90, 1);
  });
});

describe('bearingAndDistance', () => {
  it('uses the shared haversine distance', () => {
    const a = { lat: -41.29, lon: 174.78 };
    const b = { lat: -41.3, lon: 174.8 };
    expect(bearingAndDistance(a, b).distanceM).toBe(haversineDistance(a.lat, a.lon, b.lat, b.lon));
  });
});

describe('relativeBearing', () => {
  it('is positive to the right, negative to the left, 180 behind', () => {
    expect(relativeBearing(90, 0)).toBe(90);
    expect(relativeBearing(350, 10)).toBe(-20);
    expect(relativeBearing(10, 350)).toBe(20);
    expect(relativeBearing(180, 0)).toBe(180);
    expect(relativeBearing(0, 180)).toBe(180);
    expect(relativeBearing(45, 45)).toBe(0);
  });
});

describe('compassPoint / formatBearing / normaliseDegrees', () => {
  it('names the 16 winds and wraps at north', () => {
    expect(compassPoint(0)).toBe('N');
    expect(compassPoint(11)).toBe('N');
    expect(compassPoint(12)).toBe('NNE');
    expect(compassPoint(45)).toBe('NE');
    expect(compassPoint(200)).toBe('SSW');
    expect(compassPoint(349)).toBe('N');
    expect(compassPoint(-90)).toBe('W');
  });

  it('formats three-digit degrees, north as 000', () => {
    expect(formatBearing(45)).toBe('045° NE');
    expect(formatBearing(359.6)).toBe('000° N');
    expect(formatBearing(270.2)).toBe('270° W');
  });

  it('folds any figure into [0, 360)', () => {
    expect(normaliseDegrees(-10)).toBe(350);
    expect(normaliseDegrees(720)).toBe(0);
    expect(Object.is(normaliseDegrees(-0), 0)).toBe(true);
  });
});

describe('destinationPoint', () => {
  it('lands the given distance away on the given bearing', () => {
    const from = { lat: -37.95, lon: 144.42 };
    for (const bearing of [0, 33, 90, 145, 260]) {
      const to = destinationPoint(from, bearing, 5000);
      expect(haversineDistance(from.lat, from.lon, to.lat, to.lon)).toBeCloseTo(5000, 3);
      expect(relativeBearing(initialBearing(from, to), bearing)).toBeCloseTo(0, 6);
    }
  });

  it('wraps longitude across the antimeridian', () => {
    const to = destinationPoint({ lat: -40, lon: 179.99 }, 90, 5000);
    expect(to.lon).toBeLessThan(-179.9);
  });
});

describe('pointAtKm', () => {
  const pts = [
    { lat: 0, lon: 0, dist: 0 },
    { lat: 0, lon: 1, dist: 10 },
    { lat: 1, lon: 1, dist: 20 },
    // A route break: the next point starts the far stretch at the same km.
    { lat: 5, lon: 5, dist: 20 },
    { lat: 5, lon: 6, dist: 30 },
  ];

  it('interpolates between the points either side', () => {
    expect(pointAtKm(pts, 5)).toEqual({ lat: 0, lon: 0.5 });
    expect(pointAtKm(pts, 15)).toEqual({ lat: 0.5, lon: 1 });
    expect(pointAtKm(pts, 25)).toEqual({ lat: 5, lon: 5.5 });
  });

  it('clamps to the ends and gives null for no track', () => {
    expect(pointAtKm(pts, -3)).toEqual({ lat: 0, lon: 0 });
    expect(pointAtKm(pts, 99)).toEqual({ lat: 5, lon: 6 });
    expect(pointAtKm([], 1)).toBeNull();
  });

  it('never returns a point on the line across a route break', () => {
    const at = pointAtKm(pts, 20);
    expect([
      { lat: 1, lon: 1 },
      { lat: 5, lon: 5 },
    ]).toContainEqual(at);
  });
});

describe('elevationAtKm', () => {
  it('interpolates heights and clamps to the ends', () => {
    const pts = [
      { dist: 0, ele: 100 },
      { dist: 2, ele: 300 },
      { dist: 4, ele: 200 },
    ];
    expect(elevationAtKm(pts, 1)).toBe(200);
    expect(elevationAtKm(pts, 3)).toBe(250);
    expect(elevationAtKm(pts, -1)).toBe(100);
    expect(elevationAtKm(pts, 9)).toBe(200);
  });

  it('is null without heights', () => {
    expect(elevationAtKm([], 1)).toBeNull();
    expect(elevationAtKm([{ dist: 0 }, { dist: 1 }], 0.5)).toBeNull();
    expect(elevationAtKm([{ dist: 0, ele: 5 }, { dist: 1 }], 0.5)).toBe(5);
  });
});
