import type { TrailPOI } from '@lib/trail-types';
import {
  nearestRowIndex,
  rowsRange,
  stepRowIndex,
  stripKmAt,
  stripTicks,
  stripXAt,
} from '../list-strip';
import type { ListRow } from '../list-rows';
import { createVisibleRange } from '../visible-range';

const plot = { left: 16, chartWidth: 200 };

const waypointRow = (km: number, type: string): ListRow =>
  ({ kind: 'waypoint', key: `${type}-${km}`, km, waypoint: { type } }) as unknown as ListRow;
const poiRow = (km: number, category: TrailPOI['category']): ListRow =>
  ({ kind: 'poi', key: `poi-${km}`, km, poi: { category } }) as unknown as ListRow;

describe('strip x and km', () => {
  it('are each other’s inverse across the plot', () => {
    expect(stripXAt(50, 100, plot)).toBe(116);
    expect(stripKmAt(116, 100, plot)).toBe(50);
  });

  it('stay on the trail past either end', () => {
    expect(stripKmAt(0, 100, plot)).toBe(0);
    expect(stripKmAt(400, 100, plot)).toBe(100);
    expect(stripXAt(120, 100, plot)).toBe(216);
  });
});

describe('nearestRowIndex', () => {
  const rows = [0, 10, 10, 30].map((km) => ({ km }));

  it('finds the nearest either side', () => {
    expect(nearestRowIndex(rows, 4)).toBe(0);
    expect(nearestRowIndex(rows, 21)).toBe(3);
    expect(nearestRowIndex(rows, 99)).toBe(3);
  });

  it('takes the first of several rows at one km', () => {
    expect(nearestRowIndex(rows, 9)).toBe(1);
    expect(nearestRowIndex(rows, 12)).toBe(1);
  });

  it('has none in an empty list', () => {
    expect(nearestRowIndex([], 5)).toBe(-1);
  });
});

describe('stepRowIndex', () => {
  it('carries the last row on screen to the top, and back', () => {
    expect(stepRowIndex(4, 9, 50, 1)).toBe(9);
    expect(stepRowIndex(9, 14, 50, -1)).toBe(4);
  });

  it('always moves, and stops at the ends', () => {
    expect(stepRowIndex(4, 4, 50, 1)).toBe(5);
    expect(stepRowIndex(47, 49, 50, 1)).toBe(49);
    expect(stepRowIndex(1, 6, 50, -1)).toBe(0);
  });
});

describe('stripTicks', () => {
  it('ticks each place in its family’s colour', () => {
    const rows = [waypointRow(10, 'creek'), poiRow(50, 'camping'), waypointRow(90, 'town')];
    expect(stripTicks(rows, 100, plot, 4)).toEqual([
      { x: 36, token: 'waypointWater' },
      { x: 116, token: 'waypointCamp' },
      { x: 196, token: 'waypointTown' },
    ]);
  });

  it('keeps one tick a slot on a crowded trail, and the lone town among the creeks', () => {
    const rows = Array.from({ length: 700 }, (_, i) =>
      waypointRow(i, i === 350 ? 'town' : 'creek'),
    );
    const ticks = stripTicks(rows, 700, plot, 4);
    expect(ticks.length).toBeLessThanOrEqual(plot.chartWidth / 4 + 1);
    expect(ticks.filter((tick) => tick.token === 'waypointTown')).toHaveLength(1);
  });

  it('puts a waypoint before an OSM place in the same slot', () => {
    const rows = [waypointRow(10, 'creek'), waypointRow(20, 'creek'), poiRow(10.1, 'camping')].sort(
      (a, b) => a.km - b.km,
    );
    expect(stripTicks(rows, 100, plot, 4).map((tick) => tick.token)).toEqual([
      'waypointWater',
      'waypointWater',
    ]);
  });
});

describe('the rows on screen', () => {
  it('span their first to last km', () => {
    expect(rowsRange([{ km: 3 }, { km: 8 }, { km: 11 }])).toEqual({ startKm: 3, endKm: 11 });
    expect(rowsRange([])).toBeNull();
  });

  it('are announced only when they change', () => {
    const range = createVisibleRange();
    const listener = jest.fn();
    const stop = range.subscribe(listener);
    range.set({ startKm: 1, endKm: 2 });
    range.set({ startKm: 1, endKm: 2 });
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
    range.set(null);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
