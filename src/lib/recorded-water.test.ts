import { describe, expect, it } from 'vitest';
import { countWaterSources } from './day-calculator';
import { isWaterPlace, readRecordedWater, recordedWaterText, type RecordedWater } from './recorded-water';
import { analyzeWaterCarry } from './water-carry-calculator';
import { nextPlaces } from './waypoint-legs';

const TAP: RecordedWater = { supply: 'tap', treatment: 'boil' };
const TANK: RecordedWater = {
  supply: 'tank',
  treatment: 'untreated',
  unreliable: true,
  note: 'can be empty late in summer',
};

describe('isWaterPlace', () => {
  it('takes a water waypoint, and a hut or camp with water recorded', () => {
    expect(isWaterPlace({ type: 'water-tank' })).toBe(true);
    expect(isWaterPlace({ type: 'hut', recordedWater: TAP })).toBe(true);
    expect(isWaterPlace({ type: 'hut' })).toBe(false);
  });

  it('never takes a turn-off, whatever it carries', () => {
    expect(isWaterPlace({ type: 'hut-access', recordedWater: TAP })).toBe(false);
    expect(isWaterPlace({ type: 'water-access' })).toBe(false);
  });
});

describe('recordedWaterText', () => {
  it('never prints a blank for a supply or treatment from newer data', () => {
    const newer = { supply: 'bore', treatment: 'ozone' } as unknown as RecordedWater;
    expect(recordedWaterText(newer)).toBe('source not stated');
  });

  it('says how far off the water is', () => {
    expect(recordedWaterText({ supply: 'creek', away: 'about 600 m' })).toBe('creek, about 600 m away');
  });

  it('keeps what the record says of treatment and reliability', () => {
    expect(recordedWaterText(TAP)).toBe('tap, untreated, boiling advised');
    expect(recordedWaterText(TANK)).toBe('tank, untreated, seasonal or unreliable: “can be empty late in summer”');
    expect(recordedWaterText({ supply: 'supply' })).toBe('source not stated');
  });
});

describe('readRecordedWater', () => {
  it('keeps only known fields of a well-formed record', () => {
    expect(readRecordedWater({ ...TANK, extra: 1 })).toEqual(TANK);
    expect(readRecordedWater({ supply: 'tap', away: '', treatment: 'blessed', unreliable: 'yes', note: 3 })).toEqual({
      supply: 'tap',
    });
    for (const bad of [null, 'tap', {}, { supply: 'constructor' }]) expect(readRecordedWater(bad)).toBeNull();
  });
});

describe('the calculators', () => {
  const waypoints = [
    { name: 'Low Hut', type: 'hut', totalDistance: 10, recordedWater: TAP, description: 'May be dry in town.' },
    { name: 'Bare Camp', type: 'campsite', totalDistance: 20, description: 'No water here.' },
    { name: 'Side Hut', type: 'hut', totalDistance: 30, recordedWater: TANK, offTrailKm: 1.5 },
  ];

  it('counts a hut with water, and the walk in to one off the route', () => {
    const analysis = analyzeWaterCarry(waypoints, 40, 15);
    expect(analysis.hasWaterData).toBe(true);
    expect(analysis.sources.map(s => s.name)).toEqual(['Low Hut', 'Side Hut']);
    expect(analysis.gaps.map(g => g.distanceKm)).toEqual([10, 21.5, 11.5]);
    expect(analysis.gaps[1]).toMatchObject({ toOffTrailKm: 1.5, fromRecorded: TAP, toRecorded: TANK });
  });

  it("takes the seasonal note from the record, not the hut's description", () => {
    const { sources } = analyzeWaterCarry(waypoints, 40, 15);
    expect(sources.map(s => s.seasonalNote)).toEqual([undefined, TANK.note]);
  });

  it("counts it in a day's water and as the next water", () => {
    expect(countWaterSources(0, 40, waypoints)).toBe(2);
    expect(nextPlaces(waypoints, 1)[0]).toMatchObject({ need: 'water', next: { km: 10 } });
  });
});
