/**
 * What a source recorded as seasonal, variable or unreliable does to the
 * carries: both figures, the two marks and the list, on made-up routes and on
 * the committed trails the rules were settled on.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import type { PlanWaypoint } from './plan-types';
import { analyzeWaterCarry, analyzeWaterCarryForSection, type WaterCarryAnalysis } from './water-carry-calculator';
import {
  allDoubtfulText,
  unlistedGapTexts,
  doubtfulSourceText,
  ifAllEmptyText,
  undrinkableText,
  waterGapMark,
  waterHeadlines,
} from './water-carry-text';

const tank = (name: string, km: number, over: Partial<PlanWaypoint> = {}): PlanWaypoint => ({
  name,
  type: 'water-tank',
  totalDistance: km,
  ...over,
});
const creek = (name: string, km: number, over: Partial<PlanWaypoint> = {}): PlanWaypoint =>
  tank(name, km, { type: 'water', waterRecord: { status: 'doubtful', note: 'often dry' }, ...over });
const camp = (name: string, km: number, over: Partial<PlanWaypoint> = {}): PlanWaypoint =>
  tank(name, km, { type: 'campsite', recordedWater: { supply: 'tank' }, ...over });

const marks = (a: WaterCarryAnalysis) => a.gaps.map(g => [g.distanceKm, waterGapMark(g, '15 km')?.text ?? '']);
const figures = (a: WaterCarryAnalysis) => [a.longest?.distanceKm, a.longestIfEmpty?.distanceKm];

function builtTrail(id: string): { waypoints: PlanWaypoint[]; km: number } {
  const file = path.resolve(__dirname, `../../mobile/assets/trails/${id}.json`);
  const trail = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return { waypoints: trail.waypoints, km: trail.track.totalDistance };
}
const reversed = (waypoints: PlanWaypoint[], km: number) =>
  waypoints.map(wp => ({ ...wp, totalDistance: km - wp.totalDistance! })).reverse();

describe('doubtful sources', () => {
  const route = [tank('A', 0), creek('B', 8), creek('C', 20), tank('D', 28), tank('E', 44)];

  it('leave the red flag to gaps between any two places, and mark the others in other words', () => {
    const analysis = analyzeWaterCarry(route, 50, 15);
    expect(marks(analysis)).toEqual([
      [8, '15 km or more if B is empty'],
      [12, '15 km or more if B is empty'],
      [8, '15 km or more if C is empty'],
      [16, 'No water recorded for 15 km or more'],
      [6, ''],
    ]);
    expect(figures(analysis)).toEqual([16, 28]);
    expect(analysis).toMatchObject({ longestGapKm: 16, dryStretchCount: 1 });
  });

  it('say so when it takes more than one', () => {
    expect(marks(analyzeWaterCarry(route, 50, 25))[0]).toEqual([8, '15 km or more if these are empty: B, C']);
    expect(marks(analyzeWaterCarry(route, 50, 29)).map(([, mark]) => mark)).toEqual(['', '', '', '', '']);
  });

  it('are listed with the carry past each alone, the longest first', () => {
    const { doubtful } = analyzeWaterCarry(route, 50, 15);
    expect(doubtful.map(s => [s.name, s.ifEmpty.fromName, s.ifEmpty.toName, s.ifEmpty.distanceKm])).toEqual([
      ['B', 'A', 'C', 20],
      ['C', 'B', 'D', 20],
    ]);
    expect(doubtfulSourceText(doubtful[0], 'km')).toBe(
      'B, km 8.0: “often dry”. If this one is empty: 20.0 km, A, km 0.0 → C, km 20.0.'
    );
  });

  it('give the same figures walked the other way', () => {
    const back = analyzeWaterCarry(reversed(route, 50), 50, 15);
    expect(figures(back)).toEqual([16, 28]);
    expect(back.gaps.filter(g => g.ifEmpty)).toHaveLength(3);
  });

  it('run to the ends of a partial range, not to a source outside it', () => {
    const part = analyzeWaterCarryForSection(route, 5, 25, 15);
    expect(part.longestIfEmpty).toEqual({
      fromName: 'Trail Start',
      toName: 'Trail End',
      fromKm: 5,
      toKm: 25,
      distanceKm: 20,
    });
    expect(part.doubtful).toHaveLength(2);
  });

  it('run to the end of the trail when the last source is one', () => {
    const analysis = analyzeWaterCarry([tank('A', 0), creek('B', 12)], 22, 15);
    expect(figures(analysis)).toEqual([12, 22]);
    expect(analysis.gaps[1].ifEmpty).toMatchObject({ distanceKm: 22, toName: 'Trail End', names: ['B'] });
  });

  it('never drop an unmarked tank off the route for a doubtful creek at the same km', () => {
    const analysis = analyzeWaterCarry([tank('A', 0), creek('B', 10), tank('C', 10, { offTrailKm: 0.5 })], 20, 30);
    expect(analysis.longestIfEmpty).toMatchObject({ fromName: 'A', toName: 'C', distanceKm: 10.5 });
  });

  it('do not count at all when an unmarked source is at the same spot', () => {
    expect(analyzeWaterCarry([creek('B', 10), tank('C', 10)], 20, 30).doubtful).toEqual([]);
  });
});

describe('a camp and the water beside it', () => {
  const at = (km: number, tap: PlanWaypoint) => analyzeWaterCarry([tap, camp('Camp', km)], 20, 15);

  it('are one place, named for the camp, with the doubt of the tap', () => {
    const { sources } = at(10.1, creek('Tank', 10));
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({
      name: 'Camp',
      doubts: [{ text: 'often dry' }],
      note: 'water recorded here (tank); recorded as seasonal, variable or unreliable: “often dry” (said of Tank)',
    });
    expect(at(11, creek('Tank', 10)).sources).toHaveLength(2);
  });

  it('leave an unmarked tap unmarked, whatever the camp says of its tank', () => {
    const swan = camp('Swan', 10, { recordedWater: { supply: 'tank', unreliable: true, note: 'seasonal tank' } });
    const { sources } = analyzeWaterCarry([tank('Tap', 10), swan], 20, 15);
    expect(sources).toHaveLength(1);
    expect(sources[0].doubts).toBeUndefined();
    expect(sources[0].note).toContain('beside it, without that mark: Tap');
  });
});

describe('the words', () => {
  it('count the places', () => {
    expect([1, 2, 16].map(ifAllEmptyText)).toEqual([
      'if the one place recorded as seasonal, variable or unreliable is empty',
      'if both places recorded as seasonal, variable or unreliable are empty',
      'if all 16 places recorded as seasonal, variable or unreliable are empty',
    ]);
  });

  it('show one figure when nothing is doubtful, and use miles when asked', () => {
    const sure = analyzeWaterCarry([tank('A', 16.09344)], 20, 15);
    expect(waterHeadlines(sure, 'mi')).toEqual([
      { label: 'Longest between places with water recorded', distance: '10.0 mi', where: 'start → A, mi 10.0' },
    ]);
  });
});

describe('the lines beside the list', () => {
  const route = [tank('A', 0), creek('B', 8), creek('C', 20), tank('D', 28), tank('E', 44)];

  it('count the gaps a short list leaves out, by mark', () => {
    const { gaps } = analyzeWaterCarry(route, 50, 15);
    expect(unlistedGapTexts(gaps, '15 km')).toEqual([
      '1 more gap has no water recorded for 15 km or more',
      '3 more gaps reach 15 km if a doubtful place is empty',
    ]);
    expect(unlistedGapTexts(analyzeWaterCarry(route, 50, 25).gaps.slice(0, 1), '25 km')).toEqual([
      '1 more gap reaches 25 km if one or more doubtful places are empty',
    ]);
    expect(unlistedGapTexts(gaps.slice(-1), '15 km')).toEqual([]);
  });

  it('say when every place is doubtful, and not when one is not', () => {
    expect(allDoubtfulText(analyzeWaterCarry([creek('B', 8)], 50, 15))).toMatch(
      /^Every place with water recorded here/
    );
    expect(allDoubtfulText(analyzeWaterCarry(route, 50, 15))).toBeNull();
    expect(allDoubtfulText(analyzeWaterCarry([], 50, 15))).toBeNull();
  });
});

describe('the committed trails, at 15 km', () => {
  const read = (id: string) => {
    const { waypoints, km } = builtTrail(id);
    return analyzeWaterCarry(waypoints, km, 15);
  };
  const lines = (a: WaterCarryAnalysis) => waterHeadlines(a, 'km').map(h => `${h.label}: ${h.distance} (${h.where})`);

  it('Six Foot Track: warns past Coxs River in the second mark', () => {
    const analysis = read('six_foot_track');
    expect(lines(analysis)).toEqual([
      'Longest between places with water recorded: 15.3 km (start → Coxs River Camp Area, km 15.3)',
      'Longest if both places recorded as seasonal, variable or unreliable are empty: 29.2 km (Coxs River Camp Area, km 15.3 → end)',
    ]);
    expect(marks(analysis)).toEqual([
      [15.3, 'No water recorded for 15 km or more'],
      [6.1, '15 km or more if Alum Creek Campground is empty'],
      [13.1, '15 km or more if Black Range Camp Ground is empty'],
      [10, '15 km or more if Black Range Camp Ground is empty'],
    ]);
    expect(analysis.doubtful.map(s => [s.name, s.ifEmpty.distanceKm])).toEqual([
      ['Black Range Camp Ground', 23.1],
      ['Alum Creek Campground', 19.2],
    ]);
  });

  it('Great South West Walk: flags 61% of the route, not all of it', () => {
    const analysis = read('great_south_west_walk');
    expect(figures(analysis)).toEqual([25, 167.3]);
    expect(analysis.doubtful).toHaveLength(15);
    expect(analysis.doubtful[0]).toMatchObject({
      name: 'Simsons Hike-in Campground',
      ifEmpty: { distanceKm: 42.8 },
    });
    const red = analysis.gaps.filter(g => g.isDryStretch).reduce((sum, g) => sum + g.toKm - g.fromKm, 0);
    expect(Math.round((red / builtTrail('great_south_west_walk').km) * 100)).toBe(61);
    expect(analysis.gaps.filter(g => g.ifEmpty).length).toBeGreaterThan(5);
  });

  it('Larapinta: quotes "the level varies"', () => {
    const analysis = read('larapinta');
    expect(figures(analysis)).toEqual([29.2, 117.1]);
    expect(analysis.doubtful).toHaveLength(13);
    expect(doubtfulSourceText(analysis.doubtful[0], 'km')).toBe(
      'Serpentine Chalet Dam, km 151.7 (dam, untreated): “the level varies”; “It holds water after rain and can be dry otherwise”. ' +
        'If this one is empty: 42.2 km, Serpentine Gorge, km 138.7 → Ormiston Gorge, km 180.9.'
    );
    const junction = analysis.doubtful.find(s => s.name === '4/5 Junction')!;
    expect(junction.doubts).toEqual([{ text: 'the level varies' }]);
  });

  it('Bibbulmun: two doubtful tanks do not hide the longer carry', () => {
    expect(figures(read('bibbulmun'))).toEqual([47.2, 77.3]);
  });

  it('AAWT: second crossings share the doubt of the first', () => {
    const names = read('aawt').doubtful.map(s => s.name);
    for (const name of ['Cascade Creek 2', 'Thredbo River 2', 'Dunns Flat Creek 2', 'Booroomba Creek 2']) {
      expect(names).toContain(name);
    }
  });

  it('Great North Walk: says what it does not count as water', () => {
    const { undrinkable } = read('great_north_walk');
    expect(undrinkable).toHaveLength(4);
    expect(undrinkableText(undrinkable[0], 'km')).toMatch(
      /^Not counted as water: Drinking water, km [\d.]+: “.*not drinkable\.”$/
    );
  });
});
