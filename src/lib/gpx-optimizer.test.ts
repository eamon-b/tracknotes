import { describe, it, expect } from 'vitest';
import {
  removeElevationSpikes,
  smoothElevation,
  calculateElevationStats,
  cumulativeElevationChange,
  distanceSmoothedClimb,
  wholeSwingClimb,
  douglasPeuckerIndices,
  perpendicularDistance,
  GPX_OPTIMIZER_DEFAULTS,
} from './gpx-optimizer';
import type { GpxPoint } from './types';

/** The kept points themselves, as `simplifyTrack` returns them. */
function douglasPeucker(points: GpxPoint[], tolerance: number): GpxPoint[] {
  return points.length <= 2 ? points : douglasPeuckerIndices(points, tolerance).map(i => points[i]);
}

describe('douglasPeucker', () => {
  it('should return same points when 2 or fewer points', () => {
    const points: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 50, time: null },
      { lat: -37.82, lon: 144.97, ele: 60, time: null },
    ];

    const result = douglasPeucker(points, 10);

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual(points[0]);
    expect(result[1]).toEqual(points[1]);
  });

  it('should preserve endpoints', () => {
    const points: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 50, time: null },
      { lat: -37.815, lon: 144.965, ele: 55, time: null },
      { lat: -37.82, lon: 144.97, ele: 60, time: null },
    ];

    const result = douglasPeucker(points, 1000);

    expect(result[0]).toEqual(points[0]);
    expect(result[result.length - 1]).toEqual(points[points.length - 1]);
  });

  it('should remove collinear points within tolerance', () => {
    // Three collinear points (in a straight line)
    const points: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 0, time: null },
      { lat: -37.8168, lon: 144.9665, ele: 0, time: null }, // midpoint
      { lat: -37.82, lon: 144.97, ele: 0, time: null },
    ];

    const result = douglasPeucker(points, 100);

    // Should reduce to just endpoints
    expect(result).toHaveLength(2);
  });

  it('should preserve points outside tolerance', () => {
    // L-shaped path - middle point should be preserved
    const points: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 0, time: null },
      { lat: -37.8136, lon: 145.0, ele: 0, time: null }, // significant deviation
      { lat: -37.82, lon: 145.0, ele: 0, time: null },
    ];

    const result = douglasPeucker(points, 10);

    // Should preserve all points due to large deviation
    expect(result).toHaveLength(3);
  });

  it('should handle switchback pattern', () => {
    // Switchback pattern - should preserve turn points
    const points: GpxPoint[] = [
      { lat: -37.8, lon: 144.9, ele: 0, time: null },
      { lat: -37.8001, lon: 144.901, ele: 0, time: null },
      { lat: -37.8002, lon: 144.902, ele: 0, time: null },
      { lat: -37.8, lon: 144.903, ele: 0, time: null }, // turn
      { lat: -37.7998, lon: 144.902, ele: 0, time: null },
      { lat: -37.7997, lon: 144.901, ele: 0, time: null },
      { lat: -37.8, lon: 144.9, ele: 0, time: null }, // back to start
    ];

    const result = douglasPeucker(points, 5);

    // Should preserve enough points to maintain switchback shape
    expect(result.length).toBeGreaterThanOrEqual(3);
    expect(result.length).toBeLessThan(points.length);
  });
});

describe('GPX_OPTIMIZER_DEFAULTS', () => {
  it('holds the elevation-cleaning defaults buildTrail applies', () => {
    expect(GPX_OPTIMIZER_DEFAULTS).toEqual({ spikeThreshold: 50, elevationSmoothingWindow: 7 });
  });
});

describe('removeElevationSpikes', () => {
  it('should return same points when less than 3 points', () => {
    const singlePoint: GpxPoint[] = [{ lat: -37.8136, lon: 144.9631, ele: 50, time: null }];
    expect(removeElevationSpikes(singlePoint, 50)).toHaveLength(1);
    expect(removeElevationSpikes(singlePoint, 50)[0].ele).toBe(50);

    const twoPoints: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 50, time: null },
      { lat: -37.82, lon: 144.97, ele: 150, time: null },
    ];
    const result = removeElevationSpikes(twoPoints, 50);
    expect(result).toHaveLength(2);
    expect(result[0].ele).toBe(50);
    expect(result[1].ele).toBe(150); // Not modified - need 3+ points to detect spikes
  });

  it('should not modify points within threshold', () => {
    const points: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 50, time: null },
      { lat: -37.815, lon: 144.965, ele: 55, time: null },
      { lat: -37.82, lon: 144.97, ele: 60, time: null },
    ];

    const result = removeElevationSpikes(points, 50);

    expect(result[0].ele).toBe(50);
    expect(result[1].ele).toBe(55);
    expect(result[2].ele).toBe(60);
  });

  it('should interpolate elevation spikes linearly', () => {
    const points: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 100, time: null },
      { lat: -37.815, lon: 144.965, ele: 200, time: null }, // spike (+100m)
      { lat: -37.82, lon: 144.97, ele: 105, time: null },
    ];

    const result = removeElevationSpikes(points, 50);

    expect(result[0].ele).toBe(100);
    // Spike should be interpolated halfway between 100 and 105
    expect(result[1].ele).toBeCloseTo(102.5, 1);
    expect(result[2].ele).toBe(105);
  });

  it('should handle isolated spikes in sequence', () => {
    // Create a pattern with two isolated spikes separated by valid points
    // Each spike is higher than BOTH its immediate neighbors
    const points: GpxPoint[] = [
      { lat: -37.81, lon: 144.96, ele: 100, time: null }, // valid
      { lat: -37.811, lon: 144.961, ele: 250, time: null }, // spike: 250 > 100 and 250 > 102
      { lat: -37.812, lon: 144.962, ele: 102, time: null }, // valid
      { lat: -37.813, lon: 144.963, ele: 103, time: null }, // valid
      { lat: -37.814, lon: 144.964, ele: 280, time: null }, // spike: 280 > 103 and 280 > 105
      { lat: -37.815, lon: 144.965, ele: 105, time: null }, // valid
    ];

    const result = removeElevationSpikes(points, 50);

    expect(result[0].ele).toBe(100);
    // First spike interpolated between 100 and 102
    expect(result[1].ele).toBeCloseTo(101, 0);
    expect(result[2].ele).toBe(102);
    expect(result[3].ele).toBe(103);
    // Second spike interpolated between 103 and 105
    expect(result[4].ele).toBeCloseTo(104, 0);
    expect(result[5].ele).toBe(105);
  });

  it('should not treat gradual elevation changes as spikes', () => {
    // This tests the case where elevation steadily increases then drops -
    // the middle points should NOT be treated as spikes since they're part
    // of a consistent trend, not isolated outliers
    const points: GpxPoint[] = [
      { lat: -37.81, lon: 144.96, ele: 100, time: null },
      { lat: -37.812, lon: 144.962, ele: 200, time: null }, // +100 from prev
      { lat: -37.814, lon: 144.964, ele: 300, time: null }, // +100 from prev
      { lat: -37.816, lon: 144.966, ele: 105, time: null }, // -195 from prev
    ];

    const result = removeElevationSpikes(points, 50);

    // Point 1 is NOT a spike: it's higher than point 0 but LOWER than point 2
    // (different directions), so it's part of a climb, not an outlier
    expect(result[0].ele).toBe(100);
    expect(result[1].ele).toBe(200); // Not modified - part of upward trend

    // Point 2 IS a spike: it's higher than BOTH neighbors (300 vs 200 and 105)
    // So it should be interpolated between 200 and 105
    expect(result[2].ele).toBeCloseTo(152.5, 0); // midpoint between 200 and 105

    expect(result[3].ele).toBe(105);
  });

  it('should handle downward spikes (dips)', () => {
    // Test that the algorithm also catches downward spikes (valleys)
    const points: GpxPoint[] = [
      { lat: -37.81, lon: 144.96, ele: 200, time: null },
      { lat: -37.812, lon: 144.962, ele: 50, time: null }, // dip: 50 < 200 and 50 < 195
      { lat: -37.814, lon: 144.964, ele: 195, time: null },
    ];

    const result = removeElevationSpikes(points, 50);

    expect(result[0].ele).toBe(200);
    // Dip should be interpolated between 200 and 195
    expect(result[1].ele).toBeCloseTo(197.5, 1);
    expect(result[2].ele).toBe(195);
  });

  it('should preserve endpoints even if they look like spikes', () => {
    // First and last points should never be modified since they can't be
    // compared to both neighbors
    const points: GpxPoint[] = [
      { lat: -37.81, lon: 144.96, ele: 500, time: null }, // high start
      { lat: -37.812, lon: 144.962, ele: 100, time: null },
      { lat: -37.814, lon: 144.964, ele: 600, time: null }, // high end
    ];

    const result = removeElevationSpikes(points, 50);

    // Endpoints should be preserved exactly
    expect(result[0].ele).toBe(500);
    expect(result[2].ele).toBe(600);
    // Middle point is a dip, should be interpolated
    expect(result[1].ele).toBeCloseTo(550, 0);
  });

  it('should handle all points at same elevation', () => {
    const points: GpxPoint[] = [
      { lat: -37.81, lon: 144.96, ele: 100, time: null },
      { lat: -37.812, lon: 144.962, ele: 100, time: null },
      { lat: -37.814, lon: 144.964, ele: 100, time: null },
      { lat: -37.816, lon: 144.966, ele: 100, time: null },
    ];

    const result = removeElevationSpikes(points, 50);

    // All points should remain unchanged
    result.forEach(p => expect(p.ele).toBe(100));
  });
});

describe('smoothElevation', () => {
  it('should return same points when fewer than window size', () => {
    const points: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 50, time: null },
      { lat: -37.82, lon: 144.97, ele: 60, time: null },
    ];

    const result = smoothElevation(points, 5);

    expect(result).toEqual(points);
  });

  it('should smooth elevation data with moving average', () => {
    const points: GpxPoint[] = [
      { lat: -37.81, lon: 144.96, ele: 100, time: null },
      { lat: -37.811, lon: 144.961, ele: 100, time: null },
      { lat: -37.812, lon: 144.962, ele: 150, time: null }, // outlier
      { lat: -37.813, lon: 144.963, ele: 100, time: null },
      { lat: -37.814, lon: 144.964, ele: 100, time: null },
    ];

    const result = smoothElevation(points, 3);

    // Middle point should be smoothed
    expect(result[2].ele).toBeLessThan(150);
    expect(result[2].ele).toBeGreaterThan(100);
  });

  it('should preserve coordinates while smoothing', () => {
    const points: GpxPoint[] = [
      { lat: -37.81, lon: 144.96, ele: 100, time: '2024-01-01T10:00:00Z' },
      { lat: -37.811, lon: 144.961, ele: 110, time: '2024-01-01T10:01:00Z' },
      { lat: -37.812, lon: 144.962, ele: 120, time: '2024-01-01T10:02:00Z' },
    ];

    const result = smoothElevation(points, 3);

    expect(result[0].lat).toBe(-37.81);
    expect(result[0].lon).toBe(144.96);
    expect(result[0].time).toBe('2024-01-01T10:00:00Z');
  });
});

describe('calculateElevationStats', () => {
  it('should return zero for empty or single point', () => {
    expect(calculateElevationStats([])).toEqual({ gain: 0, loss: 0 });
    expect(calculateElevationStats([{ lat: 0, lon: 0, ele: 100, time: null }])).toEqual({ gain: 0, loss: 0 });
  });

  it('should calculate elevation gain', () => {
    const points: GpxPoint[] = [
      { lat: 0, lon: 0, ele: 100, time: null },
      { lat: 0, lon: 0, ele: 110, time: null },
      { lat: 0, lon: 0, ele: 120, time: null },
    ];

    const stats = calculateElevationStats(points);

    expect(stats.gain).toBe(20);
    expect(stats.loss).toBe(0);
  });

  it('should calculate elevation loss', () => {
    const points: GpxPoint[] = [
      { lat: 0, lon: 0, ele: 120, time: null },
      { lat: 0, lon: 0, ele: 110, time: null },
      { lat: 0, lon: 0, ele: 100, time: null },
    ];

    const stats = calculateElevationStats(points);

    expect(stats.gain).toBe(0);
    expect(stats.loss).toBe(20);
  });

  it('should calculate both gain and loss', () => {
    const points: GpxPoint[] = [
      { lat: 0, lon: 0, ele: 100, time: null },
      { lat: 0, lon: 0, ele: 150, time: null }, // +50 gain
      { lat: 0, lon: 0, ele: 130, time: null }, // -20 loss
      { lat: 0, lon: 0, ele: 160, time: null }, // +30 gain
    ];

    const stats = calculateElevationStats(points);

    expect(stats.gain).toBe(80);
    expect(stats.loss).toBe(20);
  });

  it('should filter out changes below threshold', () => {
    const points: GpxPoint[] = [
      { lat: 0, lon: 0, ele: 100, time: null },
      { lat: 0, lon: 0, ele: 101, time: null }, // +1, below threshold
      { lat: 0, lon: 0, ele: 102, time: null }, // +1, below threshold
      { lat: 0, lon: 0, ele: 110, time: null }, // +8, above default threshold (3)
    ];

    const stats = calculateElevationStats(points, 3);

    // The +1 steps are not lost: they count once the climb from the last
    // counted elevation (100) reaches the threshold, so the whole 10 m is in.
    expect(stats.gain).toBe(10);
  });

  it('keeps a dense, smooth climb that no single step reaches the threshold on', () => {
    // 1,000 m up and back down in 0.5 m steps, the shape of a smoothed
    // 5,000-point import. A per-step threshold counted none of it.
    const points = [
      ...Array.from({ length: 2001 }, (_, i) => ({ ele: 100 + i * 0.5 })),
      ...Array.from({ length: 2000 }, (_, i) => ({ ele: 1100 - (i + 1) * 0.5 })),
    ];
    const stats = calculateElevationStats(points, 3);
    expect(stats.gain).toBeGreaterThanOrEqual(997);
    expect(stats.gain).toBeLessThanOrEqual(1000);
    expect(stats.loss).toBeGreaterThanOrEqual(997);
  });

  it('ignores wiggles inside the threshold band however often they repeat', () => {
    const points = Array.from({ length: 1000 }, (_, i) => ({ ele: 100 + (i % 2) * 2 }));
    expect(calculateElevationStats(points, 3)).toEqual({ gain: 0, loss: 0 });
  });

  it('is the plain sum of every step at threshold 0', () => {
    const eles = [100, 101.5, 101, 104, 103.2, 103.2, 110, 95];
    const points = eles.map(ele => ({ ele }));
    let gain = 0;
    let loss = 0;
    for (let i = 1; i < eles.length; i++) {
      const d = eles[i] - eles[i - 1];
      if (d > 0) gain += d;
      else loss += Math.abs(d);
    }
    expect(calculateElevationStats(points, 0)).toEqual({ gain, loss });
  });

  it('does not climb the step into a route break', () => {
    const points = [{ ele: 0 }, { ele: 10 }, { ele: 500 }, { ele: 510 }];
    expect(calculateElevationStats(points, 3, new Set([2]))).toEqual({ gain: 20, loss: 0 });
  });
});

describe('douglasPeuckerIndices', () => {
  it('keeps exactly the points a scan with perpendicularDistance keeps', () => {
    // The loop is inlined for speed; a build whose kept points move is a changed trail.
    const reference = (points: { lat: number; lon: number }[], tolerance: number): number[] => {
      const keep = new Set([0, points.length - 1]);
      const stack: [number, number][] = [[0, points.length - 1]];
      while (stack.length > 0) {
        const [start, end] = stack.pop()!;
        let maxDist = 0;
        let maxIndex = start;
        for (let i = start + 1; i < end; i++) {
          const dist = perpendicularDistance(points[i], points[start], points[end]);
          if (dist > maxDist) {
            maxDist = dist;
            maxIndex = i;
          }
        }
        if (maxDist > tolerance) {
          keep.add(maxIndex);
          stack.push([start, maxIndex], [maxIndex, end]);
        }
      }
      return [...keep].sort((a, b) => a - b);
    };
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (const [lat, lon] of [
      [-37, 147],
      [48.9, -113.9],
      [0, 0],
      [-77, 166],
    ]) {
      const points = [{ lat, lon }];
      for (let i = 1; i < 800; i++) {
        const last = points[i - 1];
        // Every tenth point repeats the one before it.
        points.push(
          i % 10 === 0
            ? { ...last }
            : { lat: last.lat + (random() - 0.4) * 2e-4, lon: last.lon + (random() - 0.5) * 2e-4 }
        );
      }
      const loop = [...points, ...points.slice(0, -1).reverse()];
      for (const tolerance of [0, 1, 7.5, 60]) {
        expect(douglasPeuckerIndices(points, tolerance)).toEqual(reference(points, tolerance));
        expect(douglasPeuckerIndices(loop, tolerance)).toEqual(reference(loop, tolerance));
      }
    }
  });

  it('names the kept points by index, so a retraced coordinate keeps its own pass', () => {
    // Out and back: the outward and return passes share every coordinate.
    const out = Array.from({ length: 50 }, (_, i) => ({ lat: -34 + i * 0.001, lon: 138 + (i % 7) * 0.0003 }));
    const points = [...out, ...out.slice(0, -1).reverse()];
    const kept = douglasPeuckerIndices(points, 5);
    expect(kept[0]).toBe(0);
    expect(kept[kept.length - 1]).toBe(points.length - 1);
    for (let i = 1; i < kept.length; i++) expect(kept[i]).toBeGreaterThan(kept[i - 1]);
    expect(
      douglasPeucker(
        points.map(p => ({ ...p, ele: 0, time: null })),
        5
      )
    ).toHaveLength(kept.length);
  });
});

describe('cumulativeElevationChange', () => {
  it('ends on the calculateElevationStats totals', () => {
    const points = [100, 101, 102, 110, 108, 104, 105].map(ele => ({ ele }));
    const { ascent, descent } = cumulativeElevationChange(points, 3);
    expect(ascent).toEqual([0, 0, 0, 10, 10, 10, 10]);
    expect(descent).toEqual([0, 0, 0, 0, 0, 6, 6]);
    expect(calculateElevationStats(points, 3)).toEqual({ gain: 10, loss: 6 });
  });
});

describe('wholeSwingClimb', () => {
  const total = (heights: number[], threshold: number) => {
    const { ascent, descent } = wholeSwingClimb(heights, threshold);
    return [ascent.at(-1), descent.at(-1)];
  };

  it('counts a swing from its low point to its high point, where the import count stops short', () => {
    const heights = [0, 1, 2, 3, 4, 5, 6, 7, 8, 7, 6, 5, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7, 8];
    expect(total(heights, 3)).toEqual([16, 8]);
    expect(
      calculateElevationStats(
        heights.map(ele => ({ ele })),
        3
      )
    ).toEqual({ gain: 12, loss: 6 });
  });

  it('ignores swings under the threshold, on the flat and inside a climb', () => {
    expect(total([0, 2, 0, 2, 0, 2], 3)).toEqual([0, 0]);
    expect(total([0, 5, 4, 10, 8, 20], 3)).toEqual([20, 0]);
    // A dip that does reach it counts both ways.
    expect(total([0, 10, 7, 20], 3)).toEqual([23, 3]);
  });

  it('runs up to each point, never falling, with the climb where it happens', () => {
    expect(wholeSwingClimb([1, 0, 5, 4, 10, 2, 3], 3)).toEqual({
      ascent: [0, 0, 5, 5, 10, 10, 10],
      descent: [0, 0, 0, 0, 0, 8, 8],
    });
  });

  it('climbs backwards what it descends forwards', () => {
    let seed = 7;
    let height = 100;
    const walk = Array.from({ length: 2000 }, () => {
      seed = (seed * 16807) % 2147483647;
      return (height += (seed / 2147483647) * 4 - 2);
    });
    const [up, down] = total(walk, 3);
    const [backUp, backDown] = total([...walk].reverse(), 3);
    expect(backUp).toBeCloseTo(down!, 6);
    expect(backDown).toBeCloseTo(up!, 6);
  });

  it('is every step with a threshold of 0, and nothing for no heights', () => {
    expect(total([0, 1, 0, 1], 0)).toEqual([2, 1]);
    expect(wholeSwingClimb([], 3)).toEqual({ ascent: [], descent: [] });
  });
});

describe('distanceSmoothedClimb', () => {
  const METRES_PER_DEGREE = 111194.93;
  /** A due-north line with a point every `spacing` metres, its height from `ele(metres)`. */
  const line = (lengthM: number, spacing: number, ele: (m: number) => number) =>
    Array.from({ length: Math.round(lengthM / spacing) + 1 }, (_, i) => ({
      lat: -35 + (i * spacing) / METRES_PER_DEGREE,
      lon: 149,
      ele: ele(i * spacing),
    }));
  const total = (climb: { ascent: number[]; descent: number[] }) => [climb.ascent.at(-1)!, climb.descent.at(-1)!];
  const setting = { smoothingMetres: 150, thresholdMetres: 2 };

  it('counts a steady climb in full, and none of the noise on it', () => {
    // 200 m up over 4 km, with ±4 m of jitter on alternate points.
    const noisy = line(4000, 20, m => m / 20 + ((m / 20) % 2 === 0 ? 4 : -4));
    expect(calculateElevationStats(noisy, 0).gain).toBeGreaterThan(800);
    const [ascent, descent] = total(distanceSmoothedClimb(noisy, setting));
    expect(Math.abs(ascent - 200)).toBeLessThan(12);
    expect(descent).toBeLessThan(5);
  });

  it('smooths by metres walked, so the sampling density does not change the answer', () => {
    const hills = (m: number) => 40 * Math.sin(m / 150);
    const smoothingOnly = { smoothingMetres: 150, thresholdMetres: 0 };
    const [dense] = total(distanceSmoothedClimb(line(12000, 5, hills), smoothingOnly));
    const [sparse] = total(distanceSmoothedClimb(line(12000, 40, hills), smoothingOnly));
    expect(Math.abs(dense / sparse - 1)).toBeLessThan(0.02);
    // A window counted in points does not agree with itself.
    const byPoints = (spacing: number) =>
      calculateElevationStats(
        smoothElevation(
          line(12000, spacing, hills).map(p => ({ ...p, time: null })),
          7
        ),
        0
      ).gain;
    expect(Math.abs(byPoints(5) / byPoints(40) - 1)).toBeGreaterThan(0.1);
  });

  it('keeps the whole height difference of a line shorter than the window', () => {
    const [ascent, descent] = total(
      distanceSmoothedClimb(
        line(100, 20, m => m / 2),
        setting
      )
    );
    expect(ascent).toBeCloseTo(50, 5);
    expect(descent).toBe(0);
  });

  it('is the plain sum of every step with both figures 0', () => {
    const points = line(1000, 50, m => (m * 7) % 90);
    const [ascent, descent] = total(distanceSmoothedClimb(points, { smoothingMetres: 0, thresholdMetres: 0 }));
    expect({ gain: ascent, loss: descent }).toEqual(calculateElevationStats(points, 0));
  });

  it('neither climbs nor averages across a route break', () => {
    // Both stretches are climbing where they meet, so averaging over the gap would show.
    const near = line(600, 20, m => m / 10);
    const far = line(600, 20, m => 500 + m / 5).map(p => ({ ...p, lat: p.lat - 1 }));
    const climb = distanceSmoothedClimb([...near, ...far], setting, new Set([near.length]));
    const [first, second] = [near, far].map(stretch => distanceSmoothedClimb(stretch, setting));
    expect(climb.ascent).toEqual([...first.ascent, ...second.ascent.map(m => m + first.ascent.at(-1)!)]);
    expect(total(climb)[0]).toBeCloseTo(60 + 120, 5);
    expect(total(climb)[1]).toBe(0);
  });

  it('shrinks the window at the ends, so the first and last heights count as recorded', () => {
    // Flat, then 40 m up in the last 40 m, and the same at the start.
    const points = line(1000, 20, m => (m <= 40 ? 40 - m : m >= 960 ? m - 960 : 0));
    const climb = total(distanceSmoothedClimb(points, { smoothingMetres: 150, thresholdMetres: 0 }));
    expect(climb[0]).toBeGreaterThan(33);
    expect(climb[0]).toBeLessThanOrEqual(40);
    // Climb less descent is the height between the two ends, exactly.
    const rising = line(1000, 20, m => (m >= 960 ? m - 960 : 0));
    const [up, down] = total(distanceSmoothedClimb(rising, { smoothingMetres: 150, thresholdMetres: 0 }));
    expect(up - down).toBeCloseTo(40, 5);
  });

  it('averages over the metres it is given', () => {
    // A mean over half a wavelength leaves 2/π of a sine, and one over a whole wavelength none of it.
    const wave = line(9000, 5, m => 20 * Math.sin((2 * Math.PI * m) / 300));
    const over = (smoothingMetres: number) =>
      total(distanceSmoothedClimb(wave, { smoothingMetres, thresholdMetres: 0 }))[0];
    expect(over(0)).toBeCloseTo(30 * 40, 0);
    expect(Math.abs(over(150) / (30 * 40) - 2 / Math.PI)).toBeLessThan(0.02);
    expect(over(300)).toBeLessThan(50);
  });

  it('removes noise from flat ground and keeps hills a few metres high, apart and together', () => {
    // Repeatable noise of about ±2 m on points 20 m apart, over 10 km.
    let seed = 1;
    const noise = Array.from({ length: 501 }, () => {
      seed = (seed * 16807) % 2147483647;
      return (seed / 2147483647) * 4 - 2;
    });
    const count = (ele: (m: number) => number) => total(distanceSmoothedClimb(line(10000, 20, ele), setting))[0];
    expect(
      calculateElevationStats(
        line(10000, 20, m => noise[m / 20]),
        0
      ).gain
    ).toBeGreaterThan(300);
    expect(count(m => noise[m / 20])).toBeLessThan(10);
    for (const height of [5, 10, 50]) {
      const hills = (m: number) => (height / 2) * (1 - Math.cos((2 * Math.PI * m) / 1000));
      const real = 10 * height;
      expect(count(hills) / real).toBeGreaterThan(0.95);
      expect(count(hills) / real).toBeLessThanOrEqual(1);
      const both = count(m => hills(m) + noise[m / 20]) / real;
      expect(both).toBeGreaterThan(0.95);
      expect(both).toBeLessThan(1.25);
    }
  });

  it('copes with points on top of each other, and with no points', () => {
    const still = Array.from({ length: 5 }, () => ({ lat: -35, lon: 149, ele: 100 }));
    expect(total(distanceSmoothedClimb(still, setting))).toEqual([0, 0]);
    expect(distanceSmoothedClimb([], setting)).toEqual({ ascent: [], descent: [] });
  });
});

describe('edge cases', () => {
  it('douglasPeucker with single point returns that point', () => {
    const points: GpxPoint[] = [{ lat: -37.8136, lon: 144.9631, ele: 50, time: null }];
    const result = douglasPeucker(points, 10);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual(points[0]);
  });

  it('douglasPeucker with empty array returns empty array', () => {
    const result = douglasPeucker([], 10);
    expect(result).toHaveLength(0);
  });

  it('douglasPeucker with very large tolerance reduces to endpoints', () => {
    const points: GpxPoint[] = [];
    for (let i = 0; i < 100; i++) {
      points.push({
        lat: -37 + i * 0.001 + Math.sin(i) * 0.0001,
        lon: 144 + i * 0.001 + Math.cos(i) * 0.0001,
        ele: 50,
        time: null,
      });
    }
    const result = douglasPeucker(points, 1_000_000);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual(points[0]);
    expect(result[result.length - 1]).toEqual(points[points.length - 1]);
  });

  it('douglasPeucker with zero tolerance keeps all points', () => {
    const points: GpxPoint[] = [
      { lat: -37.8136, lon: 144.9631, ele: 50, time: null },
      { lat: -37.814, lon: 144.964, ele: 55, time: null },
      { lat: -37.815, lon: 144.965, ele: 60, time: null },
    ];
    const result = douglasPeucker(points, 0);
    expect(result).toHaveLength(3);
  });

  it('calculateElevationStats with empty array returns zeros', () => {
    const stats = calculateElevationStats([]);
    expect(stats.gain).toBe(0);
    expect(stats.loss).toBe(0);
  });

  it('removeElevationSpikes with empty array returns empty', () => {
    expect(removeElevationSpikes([], 50)).toHaveLength(0);
  });

  it('smoothElevation with empty array returns empty', () => {
    expect(smoothElevation([], 5)).toHaveLength(0);
  });
});
