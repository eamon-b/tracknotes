import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { placeIdOf } from '../../src/lib/waypoint-passes';
import { isWaterWaypoint } from '../../src/lib/waypoint-taxonomy';
import { campDescriptionHash } from './camp-water';
import {
  applyWaterPoints,
  entryWaterRecord,
  readWaterPointsFile,
  waterPointProblem,
  type WaterPointEntry,
  type WaterPointWaypoint,
} from './water-points';

const DATA_DIR = path.resolve(__dirname, '../../data/trails');
const BUILT_DIR = path.resolve(__dirname, '../../mobile/assets/trails');

const creek = (id: string, description: string, over: Partial<WaterPointWaypoint> = {}): WaterPointWaypoint => ({
  id,
  name: `Creek ${id}`,
  type: 'water',
  description,
  ...over,
});
const entry = (description: string, over: Partial<WaterPointEntry> = {}): WaterPointEntry => ({
  name: 'Creek',
  status: 'doubtful',
  note: 'seasonal',
  descriptionHash: campDescriptionHash(description),
  ...over,
});

describe('applyWaterPoints', () => {
  it('puts the reading on the waypoint and on a later pass of it', () => {
    const waypoints = [creek('w_1', 'A seasonal creek.'), creek('w_1_2', 'A seasonal creek.')];
    expect(applyWaterPoints(waypoints, new Map([['w_1', entry('A seasonal creek.')]]))).toEqual({
      applied: 2,
      problems: [],
    });
    expect(waypoints.map(wp => wp.waterRecord)).toEqual(Array(2).fill({ status: 'doubtful', note: 'seasonal' }));
  });

  it("names the waypoint another crossing's words were said of, and drops them when those change", () => {
    const entries = new Map([
      ['w_1', entry('A seasonal creek.')],
      ['w_2', entry('The same creek.', { noteFrom: 'w_1' })],
    ]);
    const waypoints = [creek('w_1', 'A seasonal creek.'), creek('w_2', 'The same creek.')];
    applyWaterPoints(waypoints, entries);
    expect(waypoints[1].waterRecord).toEqual({ status: 'doubtful', note: 'seasonal', from: 'Creek w_1' });

    const edited = [creek('w_1', 'A creek.'), creek('w_2', 'The same creek.')];
    expect(applyWaterPoints(edited, entries).problems).toHaveLength(2);
    expect(edited[1].waterRecord).toBeUndefined();
  });

  it('leaves off a reading whose description changed, and names what nobody read', () => {
    const waypoints = [creek('w_1', 'A new text.'), creek('w_3', ''), creek('w_4', '', { type: 'water-access' })];
    const { applied, problems } = applyWaterPoints(waypoints, new Map([['w_1', entry('A seasonal creek.')]]));
    expect(applied).toBe(0);
    expect(problems).toEqual([
      expect.stringContaining('changed since'),
      expect.stringContaining('has not been classified'),
    ]);
  });
});

/** The committed files against the committed app data: `npm run review:camp-water`. */
describe('the committed readings', () => {
  interface Built {
    waypoints: WaterPointWaypoint[];
    offTrailWaypoints?: WaterPointWaypoint[];
    alternates?: { waypoints?: WaterPointWaypoint[] }[];
    sideTrips?: { waypoints?: WaterPointWaypoint[] }[];
  }

  it.each(
    fs
      .readdirSync(DATA_DIR)
      .filter(dir => fs.existsSync(path.join(DATA_DIR, dir, 'trail.json')))
      .map(dir => [dir])
  )('%s: every water waypoint is read from the description it has', dir => {
    const { id } = JSON.parse(fs.readFileSync(path.join(DATA_DIR, dir, 'trail.json'), 'utf-8')) as { id: string };
    const built = JSON.parse(fs.readFileSync(path.join(BUILT_DIR, `${id}.json`), 'utf-8')) as Built;
    const entries = readWaterPointsFile(path.join(DATA_DIR, dir), id);
    const waypoints = [
      ...built.waypoints,
      ...(built.offTrailWaypoints ?? []),
      ...[...(built.alternates ?? []), ...(built.sideTrips ?? [])].flatMap(v => v.waypoints ?? []),
    ];
    const byId = new Map(waypoints.map(wp => [placeIdOf(wp.id!), wp]));
    const seen = new Set<string>();
    const problems: string[] = [];
    for (const wp of waypoints) {
      if (!isWaterWaypoint(wp.type)) {
        expect(wp.waterRecord, wp.name).toBeUndefined();
        continue;
      }
      const placeId = placeIdOf(wp.id!);
      seen.add(placeId);
      const found = entries.get(placeId);
      const problem = waterPointProblem(wp, found, byId);
      if (problem) problems.push(problem);
      else expect(wp.waterRecord, wp.name).toEqual(entryWaterRecord(found!, byId));
    }
    expect(problems).toEqual([]);
    expect([...entries.keys()].filter(key => !seen.has(key))).toEqual([]);
  });
});
