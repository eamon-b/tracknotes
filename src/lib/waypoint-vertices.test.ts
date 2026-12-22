import { describe, it, expect } from 'vitest';
import { addWaypointVertices } from './waypoint-vertices';
import type { GpxPoint } from './types';

const at = (lat: number, lon: number, ele = 0): GpxPoint => ({ lat, lon, ele, time: null });

describe('addWaypointVertices', () => {
  it('adds points in order along the step, at the height of the line there', () => {
    const line = [at(-37, 147, 100), at(-37, 147.1, 200)];
    const result = addWaypointVertices(line, [at(-37.001, 147.075), at(-37, 147.025)], 500);
    expect(result.map(p => Math.round(p.lon * 1000) / 1000)).toEqual([147, 147.025, 147.075, 147.1]);
    expect(result.map(p => Math.round(p.ele))).toEqual([100, 125, 175, 200]);
  });

  it('crosses the antimeridian the short way', () => {
    const result = addWaypointVertices([at(-17, 179.95), at(-17, -179.95)], [at(-17, -179.98)], 500);
    expect(result).toHaveLength(3);
    expect(result[1].lon).toBeCloseTo(-179.98, 6);
  });

  it('leaves short steps, and waypoints out of reach or past an end, alone', () => {
    const short = [at(-37, 147), at(-37, 147.001)];
    expect(addWaypointVertices(short, [at(-37, 147.0005)], 500)).toBe(short);
    const long = [at(-37, 147), at(-37, 147.1)];
    expect(addWaypointVertices(long, [at(-37.01, 147.05), at(-37, 147.101)], 500)).toBe(long);
  });

  it('does not invent a height beside a point that has none', () => {
    const line = [at(-37, 147, 100), { ...at(-37, 147.1), eleMissing: true as const }];
    expect(addWaypointVertices(line, [at(-37, 147.05)], 500)[1].eleMissing).toBe(true);
  });
});
