import { describe, expect, it } from 'vitest';
import { nextPlaces, sectionBetween, stretchShape, type LegWaypoint } from './waypoint-legs';

const wp = (name: string, type: string, km: number, up = km * 10, down = km * 4): LegWaypoint => ({
  name,
  type,
  totalDistance: km,
  totalAscent: up,
  totalDescent: down,
});

describe('sectionBetween', () => {
  const a = wp('A', 'hut', 5, 100, 20);
  const b = wp('B', 'town', 12, 250, 80);

  it('measures in walking order, whichever end is named first', () => {
    const expected = { from: a, to: b, km: 7, ascent: 150, descent: 60 };
    expect(sectionBetween(a, b)).toEqual(expected);
    expect(sectionBetween(b, a)).toEqual(expected);
  });

  it('leaves out a figure it does not have, and says nothing without a km', () => {
    expect(sectionBetween({ ...a, totalAscent: undefined }, b)).toMatchObject({ km: 7, ascent: null, descent: 60 });
    expect(sectionBetween({ name: 'Off route' }, b)).toBeNull();
  });
});

describe('nextPlaces', () => {
  const waypoints = [
    wp('Start', 'trailhead', 0),
    wp('Turn-off to a spring', 'water-access', 3),
    wp('Tank', 'water-tank', 8),
    wp('Hut turn-off', 'hut-access', 10),
    wp('Hut', 'hut', 14),
    wp('Shop turn-off', 'town-access', 20),
    wp('Lodge', 'teahouse', 31),
  ];
  const summary = (index: number) =>
    nextPlaces(waypoints, index).map(p => [p.need, p.next?.waypoint.name ?? null, p.next?.km ?? null]);

  it('never offers a turn-off as water or as a bed, but does as food', () => {
    expect(summary(0)).toEqual([
      ['water', 'Tank', 8],
      ['resupply', 'Shop turn-off', 20],
      ['sleep', 'Hut', 14],
    ]);
  });

  it('looks past the place itself, and reports nothing left as nothing', () => {
    expect(summary(2)[0]).toEqual(['water', 'Lodge', 23]);
    expect(summary(6)).toEqual([
      ['water', null, null],
      ['resupply', null, null],
      ['sleep', null, null],
    ]);
  });

  it('counts a place at the same km, whichever of the two is listed first', () => {
    const level = [wp('Tank', 'water-tank', 5), wp('Camp', 'campsite', 5), wp('Creek', 'water', 9)];
    expect(nextPlaces(level, 1)[0]).toMatchObject({
      level: { index: 0, km: 0 },
      next: { index: 2, km: 4 },
      behind: null,
    });
    expect(nextPlaces(level, 0)[2]).toMatchObject({ level: { index: 1, km: 0 }, next: null, behind: null });
    expect(nextPlaces(level, 0)[0]).toMatchObject({ level: null, next: { index: 2, km: 4 }, behind: null });
  });

  it('gives the place behind, with its distance, when it is the nearer one', () => {
    const camp = [wp('Creek', 'water', 1), wp('Tank', 'water-tank', 4.98), wp('Camp', 'campsite', 5)];
    expect(nextPlaces(camp, 2)[0]).toMatchObject({ next: null, behind: { index: 1 } });
    expect(nextPlaces(camp, 2)[0].behind!.km).toBeCloseTo(0.02, 6);
    const ahead = [...camp, wp('Bore', 'water', 20)];
    expect(nextPlaces(ahead, 2)[0]).toMatchObject({ next: { index: 3, km: 15 }, behind: { index: 1 } });
    // Nearer ahead: the one behind is not worth a line.
    expect(nextPlaces([...camp, wp('Bore', 'water', 5.01)], 2)[0]).toMatchObject({ next: { index: 3 }, behind: null });
  });

  it('never gives a water turn-off behind as water', () => {
    expect(nextPlaces([wp('Turn-off', 'water-access', 4.9), wp('Camp', 'campsite', 5)], 1)[0].behind).toBeNull();
  });
});

describe('stretchShape', () => {
  const points = Array.from({ length: 101 }, (_, i) => ({ dist: i / 10, ele: i === 43 ? 900 : 100 }));

  it('keeps a summit however hard it is thinned', () => {
    const [shape] = stretchShape(points, 0, 10, 4);
    expect(shape.length).toBeLessThanOrEqual(10);
    expect(Math.max(...shape.map(p => p.ele))).toBe(900);
    expect(shape[0].x).toBe(0);
    expect(shape.at(-1)!.x).toBe(1);
    expect(shape.every((p, i) => i === 0 || p.x >= shape[i - 1].x)).toBe(true);
  });

  it('interpolates a leg that falls between two track points', () => {
    const sparse = [
      { dist: 0, ele: 0 },
      { dist: 10, ele: 100 },
    ];
    expect(stretchShape(sparse, 2, 4, 8)).toEqual([
      [
        { x: 0, ele: 20 },
        { x: 1, ele: 40 },
      ],
    ]);
  });

  it('cuts the shape at a route break instead of drawing the crossing', () => {
    const shape = stretchShape(points, 2, 4, 50, new Set([30]));
    expect(shape).toHaveLength(2);
    expect(shape[0].at(-1)!.x).toBeCloseTo(0.45);
    expect(shape[1][0].x).toBeCloseTo(0.5);
  });

  it('has nothing to draw for no distance or no track', () => {
    expect(stretchShape(points, 4, 4, 8)).toEqual([]);
    expect(stretchShape([], 0, 4, 8)).toEqual([]);
  });
});
