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
    expect(waterChipNote(hut, 'km')).toBe(' · recorded at Top Hut, seasonal or unreliable');
    expect(waterChipNote({ ...hut, offTrailKm: 1.5 }, 'km')).toBe(
      ' + 1.5 km off trail · recorded at Top Hut, seasonal or unreliable',
    );
  });
});

it('says how far from the camp the water is', () => {
  const bay = {
    ...hut,
    name: 'Zoe Bay',
    recordedWater: { supply: 'creek' as const, away: 'about 600 m' },
  };
  expect(waterChipNote(bay, 'km')).toBe(' · recorded at Zoe Bay, about 600 m away');
});

describe('recordedWaterSuffix', () => {
  it('is for the water line only', () => {
    expect(recordedWaterSuffix('water', hut)).toBe(
      ' – water recorded here (tank, seasonal or unreliable: “can run low”)',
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

  it('feeds no water from a hut without, or a turn-off', () => {
    expect(next({ recordedWater: undefined }).water).toBeUndefined();
    expect(next({ type: 'hut-access' }).water).toBeUndefined();
  });
});
