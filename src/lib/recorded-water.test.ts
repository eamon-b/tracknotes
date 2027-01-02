import { placedWaypoints, type WatchTrail } from './watch-route';
import { describe, expect, it } from 'vitest';
import { countWaterSources } from './day-calculator';
import {
  isWaterPlace,
  readRecordedWater,
  recordedWaterPhrase,
  recordedWaterText,
  type RecordedWater,
  doubtfulSentence,
  placeKindLabel,
  readWaterPointRecord,
  undrinkableNote,
  waterDoubt,
  waterPlaceNote,
  type WaterPointRecord,
} from './recorded-water';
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
    expect(recordedWaterText(TANK)).toBe(
      'tank, untreated, seasonal, variable or unreliable: “can be empty late in summer”'
    );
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

describe('water waypoints', () => {
  const point = (waterRecord?: WaterPointRecord, description = 'Seasonal and untreated.') => ({
    type: 'water',
    description,
    waterRecord,
  });

  it('go by what a person read, and by the wording only when nobody has', () => {
    expect(waterDoubt(point())).toEqual({ text: 'Seasonal and untreated.' });
    expect(waterDoubt(point({ status: 'unmarked' }))).toBeNull();
    expect(waterDoubt(point({ status: 'doubtful', note: 'the level varies' }, 'Tank.'))).toEqual({
      text: 'the level varies',
    });
    expect(waterDoubt({ type: 'water-access', description: 'Seasonal.' })).toBeNull();
  });

  it('quote the record, and say whose words they are', () => {
    expect(waterPlaceNote(point({ status: 'doubtful', note: 'small, seasonal.', from: 'Creek 1' }))).toBe(
      'recorded as seasonal, variable or unreliable: “small, seasonal” (said of Creek 1)'
    );
    expect(waterPlaceNote(point({ status: 'unmarked', note: 'holds on' }))).toBe('the record says “holds on”');
    expect(waterPlaceNote(point({ status: 'unmarked' }))).toBeNull();
  });

  it('are not water when recorded as not drinkable', () => {
    const tap = point({ status: 'not-drinkable', note: 'Tagged as not drinkable.' });
    expect(isWaterPlace(tap)).toBe(false);
    expect(undrinkableNote(tap)).toBe('Tagged as not drinkable.');
    expect(undrinkableNote(point())).toBeNull();
    expect(waterPlaceNote(tap)).toBeNull();
    expect(placeKindLabel(tap)).toBe('Water source, recorded as not drinkable');
    expect(placeKindLabel(point())).toBe('Water source');
    const onWatch = placedWaypoints({
      track: { points: [] },
      waypoints: [{ ...tap, name: 'Drinking water', lat: 1, lon: 2, totalDistance: 5 }],
    } as unknown as WatchTrail);
    expect(onWatch).toMatchObject([{ name: 'Not drinkable: Drinking water', type: 'waypoint' }]);
    const places = [
      { ...tap, name: 'Tap', totalDistance: 5 },
      { name: 'Creek', type: 'water', totalDistance: 20 },
    ];
    expect(nextPlaces([{ totalDistance: 0 }, ...places], 0)[0].next?.waypoint).toMatchObject({ name: 'Creek' });
    expect(countWaterSources(0, 40, places)).toBe(1);
    expect(analyzeWaterCarry(places, 40, 15)).toMatchObject({
      longest: { distanceKm: 20 },
      undrinkable: [{ name: 'Tap', km: 5, note: 'Tagged as not drinkable.' }],
    });
  });

  it('keep only a well-formed reading from a file we did not write', () => {
    expect(readWaterPointRecord({ status: 'doubtful', note: 'dry', from: 'A', x: 1 })).toEqual({
      status: 'doubtful',
      note: 'dry',
      from: 'A',
    });
    for (const bad of [null, {}, { status: 'fine' }, 'doubtful']) expect(readWaterPointRecord(bad)).toBeNull();
  });
});

describe("doubtfulSentence, placeKindLabel, for an import's own text", () => {
  it.each([
    'Water (unreliable)',
    'Usually dry',
    'No water in summer',
    'Only flows in winter',
    'Occasional water',
    'Trickle',
    'Small upland water that runs with the season, and untreated.',
    'The level varies.',
    'It can stop running in a dry late summer.',
    'Tanks here are sometimes empty.',
    'It is untreated and depends on rainfall.',
    'Never dries up in winter. Often dry by March.',
    'Never runs dry in winter, but is usually dry by March',
  ])('reads a doubt in "%s"', text => expect(doubtfulSentence(text)).not.toBeNull());

  it.each([
    undefined,
    'Spring that never dries up, even in dry years',
    "Doesn't run dry, even in summer.",
    'Creek flows all year and never dries up, even in a hot summer',
    'Seasonal cafe nearby; tap is mains water',
    'Drinking water tap.',
    'The site is closed during the Fire Danger Season, whose dates vary each year.',
    'Crossings can be deep and pushy after rain, and the water is untreated.',
  ])('reads none in "%s"', text => expect(doubtfulSentence(text)).toBeNull());

  it('quotes the sentence, not the whole text', () => {
    expect(doubtfulSentence('Tank by the road. The level varies. Toilets.')).toBe('The level varies.');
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
    expect(analysis.gaps[1]).toMatchObject({ toOffTrailKm: 1.5, toNote: recordedWaterPhrase(TANK), toDoubtful: true });
  });

  it("takes the seasonal note from the record, not the hut's description", () => {
    const { sources } = analyzeWaterCarry(waypoints, 40, 15);
    expect(sources.map(s => s.doubts)).toEqual([undefined, [{ text: TANK.note }]]);
  });

  it("counts it in a day's water and as the next water", () => {
    expect(countWaterSources(0, 40, waypoints)).toBe(2);
    expect(nextPlaces(waypoints, 1)[0]).toMatchObject({ need: 'water', next: { km: 10 } });
  });
});
