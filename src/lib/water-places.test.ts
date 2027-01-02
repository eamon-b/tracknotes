/**
 * One rule for when a place's water is doubtful, and the doubt of the water
 * beside a hut or camp put on the hut: on made-up places, and on every
 * committed trail.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import { haversineDistance } from './distance';
import type { PlanWaypoint } from './plan-types';
import { DOUBT_LABEL, isWaterPlace, ownWaterText, recordedWaterAt, waterDoubt } from './recorded-water';
import { extractWaterSources } from './water-carry-calculator';
import { markDoubtBeside } from './water-places';
import { isWaterWaypoint } from './waypoint-taxonomy';

const camp = (over: Partial<PlanWaypoint> = {}): PlanWaypoint => ({
  name: 'Camp',
  type: 'campsite',
  totalDistance: 10,
  recordedWater: { supply: 'tank' },
  ...over,
});
const tap = (note: string | null, over: Partial<PlanWaypoint> = {}): PlanWaypoint => ({
  name: 'Creek',
  type: 'water',
  totalDistance: 10.1,
  waterRecord: note === null ? { status: 'unmarked' } : { status: 'doubtful', note },
  ...over,
});
const beside = (...waypoints: PlanWaypoint[]) => {
  markDoubtBeside(waypoints);
  return waypoints[0].recordedWater?.doubtBeside;
};

describe('markDoubtBeside', () => {
  it('puts the doubt of the water beside it on a camp, naming whose record it is', () => {
    const place = camp();
    expect(beside(place, tap('often dry'))).toEqual([{ text: 'often dry', from: 'Creek' }]);
    expect(ownWaterText(place)).toBe(
      'Water recorded here (tank). Recorded as seasonal, variable or unreliable: “often dry” (said of Creek)'
    );
    expect(beside(camp(), tap('dry', { waterRecord: { status: 'doubtful', note: 'dry', from: 'Top Tank' } }))).toEqual([
      { text: 'dry', from: 'Top Tank' },
    ]);
  });

  it('says so when the water beside it has the same name', () => {
    const place = camp();
    beside(place, tap('often dry', { name: 'Camp' }));
    expect(ownWaterText(place)).toContain('“often dry” (said of the water point Camp)');
  });

  it('only when every drinkable water waypoint there is doubtful', () => {
    expect(beside(camp(), tap('often dry'), tap(null))).toBeUndefined();
    expect(beside(camp())).toBeUndefined();
    const foul = tap(null, { waterRecord: { status: 'not-drinkable', note: 'foul' } });
    expect(beside(camp(), foul)).toBeUndefined();
    expect(beside(camp(), foul, tap('often dry'), tap('low'), tap('low', { name: 'Dam' }))).toEqual([
      { text: 'often dry', from: 'Creek' },
      { text: 'low', from: 'Creek' },
    ]);
  });

  it('only of water at the same place: along the route and off it, or in a straight line off the route', () => {
    expect(beside(camp(), tap('dry', { totalDistance: 10.3 }))).toBeUndefined();
    expect(beside(camp(), tap('dry', { offTrailKm: 0.5 }))).toBeUndefined();
    const off = { totalDistance: undefined, lat: -36, lon: 147 };
    expect(beside(camp(off), tap('dry', { ...off, lat: -36.002 }))).toHaveLength(1);
    expect(beside(camp(off), tap('dry', { ...off, lat: -36.003 }))).toBeUndefined();
  });

  it("leaves a camp's own doubt, a turn-off and the objects other lists share alone", () => {
    const own = { supply: 'tank' as const, unreliable: true as const, note: 'can be empty' };
    expect(beside(camp({ recordedWater: own }), tap('dry'))).toBeUndefined();
    expect(beside(camp({ type: 'campsite-access' }), tap('dry'))).toBeUndefined();
    const shared = { supply: 'tank' as const };
    beside(camp({ recordedWater: shared }), tap('dry'));
    expect(shared).toEqual({ supply: 'tank' });
  });
});

describe('the planner', () => {
  it('reads a marked camp as it does an unmarked one, and keeps the doubt when the tap is not in the list', () => {
    const list = [camp(), tap('often dry')];
    const before = extractWaterSources(list);
    markDoubtBeside(list);
    expect(extractWaterSources(list)).toMatchObject(before);
    expect(extractWaterSources([list[0]])).toMatchObject([
      { doubts: [{ text: 'often dry', from: 'Creek' }], note: before[0].note },
    ]);
  });

  it('goes by the tap, whatever an older mark on the camp says', () => {
    const marked = camp({ recordedWater: { supply: 'tank', doubtBeside: [{ text: 'dry' }] } });
    const [source] = extractWaterSources([marked, tap(null)]);
    expect(source.doubts).toBeUndefined();
    expect(source.note).toBe('water recorded here (tank)');
  });
});

describe('the committed trails', () => {
  const DIR = path.resolve(__dirname, '../../mobile/assets/trails');
  type Listed = PlanWaypoint & { lat: number; lon: number };
  const ids = fs.readdirSync(DIR).filter(file => file.endsWith('.json') && file !== 'index.json');
  const listsOf = (file: string): Listed[][] => {
    const trail = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf-8'));
    const variants = [...(trail.alternates ?? []), ...(trail.sideTrips ?? [])] as { waypoints?: Listed[] }[];
    return [trail.waypoints, trail.offTrailWaypoints ?? [], ...variants.map(v => v.waypoints ?? [])];
  };
  const isCamp = (wp: Listed) => !isWaterWaypoint(wp.type) && recordedWaterAt(wp) !== null;
  /** The list without the build's marks, so that the planner decides from the water waypoints. */
  const unmarked = (list: Listed[]) =>
    list.map(wp => (wp.recordedWater ? { ...wp, recordedWater: { ...wp.recordedWater, doubtBeside: undefined } } : wp));

  it('show no hut or camp the planner calls doubtful without the doubt', () => {
    const bare: string[] = [];
    let checked = 0;
    for (const file of ids) {
      for (const list of listsOf(file)) {
        for (const source of extractWaterSources(unmarked(list))) {
          if (!source.doubts || !source.recorded) continue;
          const camps = list.filter(
            wp => isCamp(wp) && wp.name === source.name && Math.abs((wp.totalDistance ?? 0) - source.km) <= 0.25
          );
          expect(camps.length, `${file} ${source.name}`).toBeGreaterThan(0);
          for (const wp of camps) {
            checked++;
            if (!ownWaterText(wp)!.includes(DOUBT_LABEL)) bare.push(`${file} ${wp.name}`);
          }
        }
      }
    }
    expect(bare).toEqual([]);
    expect(checked).toBeGreaterThan(30);
  });

  // By position alone, not the planner's grouping, and off the route and on side trips too.
  it('show no hut or camp without the doubt when all the water within 250 m of it is doubtful', () => {
    const wrong: string[] = [];
    let checked = 0;
    for (const file of ids) {
      for (const list of listsOf(file)) {
        const taps = list.filter(wp => isWaterWaypoint(wp.type) && isWaterPlace(wp));
        for (const wp of list.filter(isCamp)) {
          const near = taps.filter(t => haversineDistance(wp.lat, wp.lon, t.lat, t.lon) <= 250);
          const doubtful = near.length > 0 && near.every(t => waterDoubt(t));
          if (doubtful) checked++;
          const shown = ownWaterText(wp)!.includes(DOUBT_LABEL);
          if (doubtful ? !shown : shown && !wp.recordedWater!.unreliable) wrong.push(`${file} ${wp.name}`);
        }
      }
    }
    expect(wrong).toEqual([]);
    expect(checked).toBeGreaterThan(30);
  });
});
