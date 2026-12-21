import { describe, it, expect } from 'vitest';
import { haversineDistance } from './distance';
import { PathNetwork, tilesAround, tilesForLeg, walkingCost, type PathPoint, type PathTile } from './path-network';
import type { TileLine } from './vector-tile-lines';

const Z = 15;
const X = 30000;
const Y = 19600;
const EXTENT = 4096;

/** The lat/lon of a tile coordinate in tile (X + tx, Y). */
function at(x: number, y: number, tx = 0): PathPoint {
  const world = 2 ** Z * EXTENT;
  const merc = Math.PI * (1 - (2 * (Y * EXTENT + y)) / world);
  return {
    lat: (Math.atan(Math.sinh(merc)) * 180) / Math.PI,
    lon: (((X + tx) * EXTENT + x) / world) * 360 - 180,
  };
}

const path = (coords: number[], properties: TileLine['properties'] = {}): TileLine => ({
  coords,
  properties: { kind: 'path', ...properties },
});
const tile = (lines: TileLine[], tx = 0): PathTile => ({ z: Z, x: X + tx, y: Y, data: { extent: EXTENT, lines } });

function km(...points: PathPoint[]): number {
  let m = 0;
  for (let i = 1; i < points.length; i++) {
    m += haversineDistance(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
  }
  return m / 1000;
}

function route(lines: TileLine[], from: PathPoint, to: PathPoint, reach = 100) {
  const result = new PathNetwork([tile(lines)]).route(from, to, reach);
  if (!result.ok) throw new Error(result.reason);
  return result.route;
}

describe('PathNetwork.route', () => {
  it('follows a bent path rather than cutting across', () => {
    const r = route([path([500, 500, 2500, 500, 2500, 2500])], at(500, 500), at(2500, 2500));
    expect(r.distanceKm).toBeCloseTo(km(at(500, 500), at(2500, 500), at(2500, 2500)), 3);
    expect(r.points).toHaveLength(3);
  });

  it('starts and ends part-way along, at the points nearest the taps', () => {
    const r = route([path([500, 500, 3500, 500])], at(1000, 600), at(3000, 420));
    expect(r.distanceKm).toBeCloseTo(km(at(1000, 500), at(3000, 500)), 3);
    expect(r.start.offsetM).toBeCloseTo(km(at(1000, 500), at(1000, 600)) * 1000, 0);
    expect(r.end.lon).toBeCloseTo(at(3000, 500).lon, 6);
  });

  it('goes either way along a line, whichever way it was mapped', () => {
    const line = [path([500, 500, 3500, 500, 3500, 3500])];
    const there = route(line, at(500, 500), at(3500, 3500));
    const back = route(line, at(3500, 3500), at(500, 500));
    expect(back.distanceKm).toBeCloseTo(there.distanceKm, 6);
    expect(back.points[0].lat).toBeCloseTo(there.points[2].lat, 9);
  });

  it('turns onto a path that ends on another with no shared vertex', () => {
    // The through path's junction vertex was simplified away.
    const lines = [path([500, 1000, 3500, 1000]), path([2000, 1003, 2000, 3000])];
    const r = route(lines, at(500, 1000), at(2000, 3000));
    expect(r.distanceKm).toBeCloseTo(km(at(500, 1000), at(2000, 1000), at(2000, 3000)), 2);
  });

  it('turns where two paths cross', () => {
    const lines = [path([500, 1000, 3500, 1000]), path([2000, 200, 2000, 3000])];
    const r = route(lines, at(500, 1000), at(2000, 3000));
    expect(r.distanceKm).toBeCloseTo(km(at(500, 1000), at(2000, 1000), at(2000, 3000)), 3);
  });

  it('does not turn off a bridge part-way, but does at its end', () => {
    const under = path([2000, 200, 2000, 3000]);
    const bridge = path([500, 1000, 2000, 1000, 3500, 1000], { is_bridge: true });
    const network = new PathNetwork([tile([bridge, under])]);
    expect(network.route(at(500, 1000), at(2000, 3000), 50)).toEqual({ ok: false, reason: 'not-connected' });
    const landing = path([3500, 1000, 3500, 3000]);
    expect(route([bridge, landing], at(500, 1000), at(3500, 3000)).points).toHaveLength(4);
  });

  it('carries on across a tile edge, counting the overlap once', () => {
    // Each tile draws the shared path a little past the edge between them.
    const left = tile([path([3000, 500, 4160, 500])]);
    const right = tile([path([-64, 500, 1000, 500])], 1);
    const result = new PathNetwork([left, right]).route(at(3000, 500), at(1000, 500, 1), 50);
    expect(result.ok && result.route.distanceKm).toBeCloseTo(km(at(3000, 500), at(1000, 500, 1)), 3);
  });

  it('carries on over steps the wide tiles leave out, but not over a real gap', () => {
    // A z14 unit is two z15 ones on the ground.
    const wide = (gap: number) =>
      new PathNetwork([
        { ...tile([path([500, 500, 2000, 500]), path([2000 + gap, 500, 3500, 500])]), z: 14, x: X / 2, y: Y / 2 },
      ]);
    const place = (x: number): PathPoint => ({ lat: at(0, 1000).lat, lon: at(2 * x, 0).lon });
    expect(wide(15).route(place(600), place(3400), 50).ok).toBe(true);
    expect(wide(100).route(place(600), place(3400), 50)).toEqual({ ok: false, reason: 'not-connected' });
    // The steps can come out part-way along another path, too.
    const onto = new PathNetwork([
      { ...tile([path([500, 500, 2000, 500]), path([2015, 100, 2015, 3000])]), z: 14, x: X / 2, y: Y / 2 },
    ]);
    expect(onto.route(place(600), { lat: at(0, 5000).lat, lon: at(4030, 0).lon }, 50).ok).toBe(true);
    // The deepest tiles have the steps, so a gap there is one.
    const detail = new PathNetwork([tile([path([500, 500, 2000, 500]), path([2030, 500, 3500, 500])])]);
    expect(detail.route(at(600, 500), at(3400, 500), 50)).toEqual({ ok: false, reason: 'not-connected' });
  });

  it('takes the shorter way round', () => {
    const lines = [path([500, 500, 3500, 500]), path([500, 500, 500, 3500, 3500, 3500, 3500, 500])];
    expect(route(lines, at(500, 500), at(3500, 500)).points).toHaveLength(2);
  });

  it('prefers a slightly longer path to a main road', () => {
    const road: TileLine = { coords: [500, 500, 3500, 500], properties: { kind: 'major_road' } };
    const lines = [road, path([500, 500, 2000, 1000, 3500, 500])];
    const r = route(lines, at(500, 500), at(3500, 500));
    expect(r.points).toHaveLength(3);
    expect(r.distanceKm).toBeCloseTo(km(at(500, 500), at(2000, 1000), at(3500, 500)), 3);
  });

  it('looks past a nearer stub that joins nothing', () => {
    const lines = [path([500, 500, 3500, 500]), path([3000, 560, 3100, 560])];
    const r = route(lines, at(500, 500), at(3050, 570));
    expect(r.end.lat).toBeCloseTo(at(3050, 500).lat, 6);
  });

  it('says which end has no path near it', () => {
    const network = new PathNetwork([tile([path([500, 500, 1000, 500])])]);
    expect(network.route(at(3500, 3500), at(500, 500), 50)).toEqual({ ok: false, reason: 'no-path-at-start' });
    expect(network.route(at(500, 500), at(3500, 3500), 50)).toEqual({ ok: false, reason: 'no-path-at-end' });
  });

  it('measures zero, not nothing, between a place and itself', () => {
    expect(route([path([500, 500, 3500, 500])], at(1000, 500), at(1000, 500)).distanceKm).toBe(0);
  });
});

describe('PathNetwork.nearest', () => {
  it('finds the closest place on any path within reach', () => {
    const network = new PathNetwork([tile([path([500, 500, 3500, 500]), path([500, 900, 3500, 900])])]);
    expect(network.nearest(at(2000, 860), 100)?.lat).toBeCloseTo(at(2000, 900).lat, 6);
    expect(network.nearest(at(2000, 3500), 100)).toBeNull();
  });

  it('is empty, and finds nothing, with no tiles or no paths', () => {
    expect(new PathNetwork([]).isEmpty).toBe(true);
    expect(new PathNetwork([]).nearest(at(0, 0), 100)).toBeNull();
    const rail: TileLine = { coords: [0, 0, 100, 0], properties: { kind: 'rail' } };
    expect(new PathNetwork([tile([rail])]).isEmpty).toBe(true);
  });
});

describe('walkingCost', () => {
  it('leaves out what nobody walks along', () => {
    for (const kind of ['rail', 'ferry', 'aerialway', 'highway']) expect(walkingCost({ kind })).toBeNull();
  });
  it('keeps private ways as a last resort', () => {
    expect(walkingCost({ kind: 'path', access: 'private' })).toBeGreaterThan(walkingCost({ kind: 'major_road' })!);
  });
});

describe('which tiles', () => {
  const here = { lat: -33.7, lon: 150.3 };
  it('covers a tap with a few of the deepest tiles', () => {
    const tiles = tilesAround(here, 250);
    expect(tiles.length).toBeLessThanOrEqual(4);
    expect(tiles.every(t => t.z === 15)).toBe(true);
  });
  it('widens the second look, and drops a zoom rather than fetch a great many', () => {
    const [near, wide] = tilesForLeg(here, { lat: -33.715, lon: 150.315 });
    expect(near[0].z).toBe(15);
    expect(wide[0].z).toBe(14);
    expect(wide.length).toBeLessThanOrEqual(64);
  });
  it('has no area for places too far apart', () => {
    expect(tilesForLeg(here, { lat: -34.7, lon: 151.3 })).toEqual([]);
  });
});
