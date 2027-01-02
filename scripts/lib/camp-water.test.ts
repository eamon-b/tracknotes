import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { firstPassIdOf } from '../../src/lib/waypoint-passes';
import {
  applyCampWater,
  campDescriptionHash,
  campWaterProblem,
  entryRecordedWater,
  isCampWaterPlace,
  readCampWaterFile,
  type CampWaterEntry,
  type CampWaterWaypoint,
} from './camp-water';

const DATA_DIR = path.resolve(__dirname, '../../data/trails');
const BUILT_DIR = path.resolve(__dirname, '../../mobile/assets/trails');

const description = 'Hut with an untreated tap.';
const entry: CampWaterEntry = {
  name: 'Hut',
  status: 'water',
  supply: 'tap',
  treatment: 'untreated',
  evidence: ['an untreated tap'],
  descriptionHash: campDescriptionHash(description),
};
const hut = (over: Partial<CampWaterWaypoint> = {}): CampWaterWaypoint => ({
  id: 'w_1',
  name: 'Hut',
  type: 'hut',
  description,
  ...over,
});

describe('applyCampWater', () => {
  it('puts the record on the waypoint', () => {
    const wp = hut();
    expect(applyCampWater([wp], new Map([['w_1', entry]]))).toEqual({ applied: 1, problems: [] });
    expect(wp.recordedWater).toEqual({ supply: 'tap', treatment: 'untreated' });
  });

  it('claims nothing once the description has changed, and says so', () => {
    const wp = hut({ description: 'Hut. The tap has been removed.' });
    const { applied, problems } = applyCampWater([wp], new Map([['w_1', entry]]));
    expect(applied).toBe(0);
    expect(wp.recordedWater).toBeUndefined();
    expect(problems[0]).toContain('changed since');
  });

  it('claims nothing for none, unclear, a turn-off or an unclassified place', () => {
    const none: CampWaterEntry = { ...entry, status: 'none', supply: undefined, treatment: undefined };
    const waypoints = [hut(), hut({ id: 'w_2', type: 'hut-access' }), hut({ id: 'w_3' })];
    const { applied, problems } = applyCampWater(waypoints, new Map([['w_1', none]]));
    expect(applied).toBe(0);
    expect(waypoints.every(wp => wp.recordedWater === undefined)).toBe(true);
    expect(problems).toEqual(['"Hut" (w_3) has not been classified']);
  });

  it('names an entry whose waypoint is gone', () => {
    expect(applyCampWater([], new Map([['w_1', entry]])).problems[0]).toContain('matches no hut or campsite');
  });
});

describe('the description hash', () => {
  it("ignores the km Te Araroa's descriptions start with, which moves with the route", () => {
    expect(campDescriptionHash('km 12.5 | Category: Basic')).toBe(campDescriptionHash('km 13.1 | Category: Basic'));
    expect(campDescriptionHash('km 12.5 | Category: Basic')).not.toBe(campDescriptionHash('Category: Standard'));
  });
});

describe('entryRecordedWater', () => {
  it("refuses an unreliable source without the record's words, and a supply on a place with none", () => {
    expect(() => entryRecordedWater({ ...entry, status: 'unreliable' }, 'x')).toThrow('note');
    expect(() => entryRecordedWater({ ...entry, status: 'none' }, 'x')).toThrow('cannot have');
    expect(() => entryRecordedWater({ ...entry, supply: 'taps' }, 'x')).toThrow('supply');
  });
});

/**
 * The committed files against the committed app data, so a changed description
 * fails here with the place named: `npm run review:camp-water`.
 */
describe('the committed classifications', () => {
  interface Built {
    waypoints: CampWaterWaypoint[];
    offTrailWaypoints?: CampWaterWaypoint[];
    alternates?: { waypoints?: CampWaterWaypoint[] }[];
    sideTrips?: { waypoints?: CampWaterWaypoint[] }[];
  }

  it.each(
    fs
      .readdirSync(DATA_DIR)
      .filter(dir => fs.existsSync(path.join(DATA_DIR, dir, 'trail.json')))
      .map(dir => [dir])
  )('%s: every hut and campsite is classified from the description it has', dir => {
    const { id } = JSON.parse(fs.readFileSync(path.join(DATA_DIR, dir, 'trail.json'), 'utf-8')) as { id: string };
    const built = JSON.parse(fs.readFileSync(path.join(BUILT_DIR, `${id}.json`), 'utf-8')) as Built;
    const entries = readCampWaterFile(path.join(DATA_DIR, dir), id);
    const waypoints = [
      ...built.waypoints,
      ...(built.offTrailWaypoints ?? []),
      ...[...(built.alternates ?? []), ...(built.sideTrips ?? [])].flatMap(v => v.waypoints ?? []),
    ];

    const problems: string[] = [];
    const seen = new Set<string>();
    for (const wp of waypoints) {
      if (!isCampWaterPlace(wp.type)) {
        expect(wp.recordedWater, wp.name).toBeUndefined();
        continue;
      }
      const placeId = firstPassIdOf(wp.id!) ?? wp.id!;
      seen.add(placeId);
      const found = entries.get(placeId);
      const problem = campWaterProblem(wp, found);
      if (problem) problems.push(problem);
      else {
        // Said of the water beside it, not of this place: `water-places.test.ts`.
        const own = wp.recordedWater && { ...wp.recordedWater };
        delete own?.doubtBeside;
        expect(own ?? null, wp.name).toEqual(entryRecordedWater(found!, wp.id!));
      }
    }
    expect(problems).toEqual([]);
    expect([...entries.keys()].filter(key => !seen.has(key))).toEqual([]);
  });
});
