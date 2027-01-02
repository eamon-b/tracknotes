import { recordedWaterSuffix, waterChipNote } from '../water-chip';
import { getNextWaypointsByType } from '../../../services/distance-calculator';

const hut = {
  name: 'Top Hut',
  type: 'hut',
  totalDistance: 5,
  recordedWater: { supply: 'tank' as const, unreliable: true as const, note: 'can run low' },
};

describe('waterChipNote', () => {
  it('says nothing for a water waypoint', () => {
    expect(waterChipNote({ name: 'Creek', type: 'water' }, 'km')).toBe('');
    expect(waterChipNote(undefined, 'km')).toBe('');
  });

  it('says where it is recorded, the walk in and that it is unreliable', () => {
    expect(waterChipNote(hut, 'km')).toBe('recorded at Top Hut, seasonal, variable or unreliable');
    expect(waterChipNote({ ...hut, offTrailKm: 1.5 }, 'km')).toBe(
      '+ 1.5 km off trail · recorded at Top Hut, seasonal, variable or unreliable',
    );
  });
});

it('says how far from the camp the water is', () => {
  const bay = {
    ...hut,
    name: 'Zoe Bay',
    recordedWater: { supply: 'creek' as const, away: 'about 600 m' },
  };
  expect(waterChipNote(bay, 'km')).toBe('recorded at Zoe Bay, about 600 m away');
});

it('says what the record says against a water waypoint', () => {
  const tank = {
    name: 'Junction',
    type: 'water-tank',
    waterRecord: { status: 'doubtful' as const, note: 'the level varies' },
  };
  expect(waterChipNote(tank, 'km')).toBe('recorded as seasonal, variable or unreliable');
  expect(recordedWaterSuffix('water', tank)).toBe(
    ' – recorded as seasonal, variable or unreliable: “the level varies”',
  );
});

it('says it of a hut whose own record does not, when the water beside it is doubtful', () => {
  const gorge = {
    name: 'Hugh Gorge',
    type: 'campsite',
    recordedWater: {
      supply: 'tank' as const,
      doubtBeside: [{ text: 'can run out', from: 'Hugh Gorge' }],
    },
  };
  expect(waterChipNote(gorge, 'km')).toBe(
    'recorded at Hugh Gorge, seasonal, variable or unreliable',
  );
  expect(recordedWaterSuffix('water', gorge)).toBe(
    ' – water recorded here (tank); recorded as seasonal, variable or unreliable: “can run out” (said of the water point Hugh Gorge)',
  );
});

describe('recordedWaterSuffix', () => {
  it('is for the water line only', () => {
    expect(recordedWaterSuffix('water', hut)).toBe(
      ' – water recorded here (tank, seasonal, variable or unreliable: “can run low”)',
    );
    expect(recordedWaterSuffix('sleep', hut)).toBe('');
  });
});

describe('getNextWaypointsByType', () => {
  const points = [
    { lat: 0, lon: 0, ele: 0, dist: 0 },
    { lat: 0, lon: 0.1, ele: 0, dist: 10 },
  ];
  const next = (place: object) =>
    getNextWaypointsByType(0, [{ ...hut, ...place }], points, undefined, 4);

  it('feeds both buckets from a hut with water recorded', () => {
    expect(next({}).shelter?.waypoint.name).toBe('Top Hut');
    expect(next({}).water?.waypoint.name).toBe('Top Hut');
  });

  it('passes over water recorded as not drinkable', () => {
    const tap = { type: 'water', recordedWater: undefined };
    expect(next(tap).water?.waypoint.name).toBe('Top Hut');
    expect(next({ ...tap, waterRecord: { status: 'not-drinkable' } }).water).toBeUndefined();
  });

  it('feeds no water from a hut without, or a turn-off', () => {
    expect(next({ recordedWater: undefined }).water).toBeUndefined();
    expect(next({ type: 'hut-access' }).water).toBeUndefined();
  });
});
