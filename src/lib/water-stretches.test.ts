/**
 * A source recorded as seasonal or unreliable never shortens the headline
 * carry: on made-up routes, and on the two committed trails it was reported on.
 */
import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';
import type { PlanWaypoint } from './plan-types';
import { saysUnreliable } from './recorded-water';
import { analyzeWaterCarry, analyzeWaterCarryForSection, gapEndNote } from './water-carry-calculator';

const tank = (name: string, km: number, over: Partial<PlanWaypoint> = {}): PlanWaypoint => ({
  name,
  type: 'water-tank',
  totalDistance: km,
  ...over,
});
const creek = (name: string, km: number, over: Partial<PlanWaypoint> = {}): PlanWaypoint =>
  tank(name, km, { type: 'water', description: 'A small seasonal creek.', ...over });
const camp = (name: string, km: number, over: Partial<PlanWaypoint> = {}): PlanWaypoint =>
  tank(name, km, { type: 'campsite', recordedWater: { supply: 'tank' }, ...over });

const shape = (a: ReturnType<typeof analyzeWaterCarry>) =>
  a.stretches.map(s => [s.fromName, s.toName, s.distanceKm, s.isDryStretch, s.gaps.map(g => g.distanceKm)]);

function builtTrail(id: string): { waypoints: PlanWaypoint[]; km: number } {
  const file = path.resolve(__dirname, `../../mobile/assets/trails/${id}.json`);
  const trail = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return { waypoints: trail.waypoints, km: trail.track.totalDistance };
}
const reversed = (waypoints: PlanWaypoint[], km: number) =>
  waypoints.map(wp => ({ ...wp, totalDistance: km - wp.totalDistance! })).reverse();

describe('stretches between sources not marked unreliable', () => {
  const route = [tank('A', 0), creek('B', 8), creek('C', 20), tank('D', 28), tank('E', 40)];

  it('measures past the unreliable ones and keeps the carry to each', () => {
    const analysis = analyzeWaterCarry(route, 50, 15);
    expect(shape(analysis)).toEqual([
      ['A', 'D', 28, true, [8, 12, 8]],
      ['D', 'E', 12, false, [12]],
      ['E', 'Trail End', 10, false, [10]],
    ]);
    expect(analysis.gaps.some(g => g.isDryStretch)).toBe(false);
    expect(analysis).toMatchObject({ longestGapKm: 28, dryStretchCount: 1 });
    expect(analysis.gaps.map(gapEndNote)[0]).toBe('B: recorded as seasonal or unreliable');
  });

  it('gives the same figures walked the other way', () => {
    expect(shape(analyzeWaterCarry(reversed(route, 50), 50, 15))).toEqual([
      ['Trail Start', 'E', 10, false, [10]],
      ['E', 'D', 12, false, [12]],
      ['D', 'A', 28, true, [8, 12, 8]],
    ]);
  });

  it('runs to the ends of a partial range, not to a source outside it', () => {
    expect(shape(analyzeWaterCarryForSection(route, 5, 25, 15))).toEqual([
      ['Trail Start', 'Trail End', 20, true, [3, 12, 5]],
    ]);
  });

  it('runs to the end of the trail when the last source is unreliable', () => {
    expect(shape(analyzeWaterCarry([tank('A', 0), creek('B', 12)], 22, 15))).toEqual([
      ['A', 'Trail End', 22, true, [12, 10]],
    ]);
  });

  it('never drops an unmarked tank off the route for a seasonal creek at the same km', () => {
    const analysis = analyzeWaterCarry([tank('A', 0), creek('B', 10), tank('C', 10, { offTrailKm: 0.5 })], 20, 30);
    expect(shape(analysis)).toEqual([
      ['A', 'C', 10.5, false, [10]],
      ['C', 'Trail End', 10.5, false, [10.5]],
    ]);
  });

  it('lets an unmarked source at the same spot stand for the unreliable one', () => {
    const analysis = analyzeWaterCarry([creek('B', 10), tank('C', 10)], 20, 30);
    expect(shape(analysis).map(s => s.slice(0, 2))).toEqual([
      ['Trail Start', 'C'],
      ['C', 'Trail End'],
    ]);
  });

  it("takes a camp's record and the water waypoint beside it as one supply, doubt and all", () => {
    const beside = (km: number) =>
      analyzeWaterCarry([tank('Tank', 10, { description: 'The level varies.' }), camp('Camp', km)], 20, 15);
    expect(beside(10.1).longestGapKm).toBe(20);
    expect(beside(10.1).gaps.map(gapEndNote)).toContain(
      'Camp: water recorded here (tank); recorded as seasonal or unreliable'
    );
    expect(beside(11).longestGapKm).toBe(11);
  });
});

describe('the committed trails', () => {
  it('flags the Six Foot Track past Coxs River at 15 km', () => {
    const { waypoints, km } = builtTrail('six_foot_track');
    const analysis = analyzeWaterCarry(waypoints, km, 15);
    const last = analysis.stretches.at(-1)!;
    expect(last).toMatchObject({ toName: 'Trail End', distanceKm: 29.2, isDryStretch: true });
    expect(last.fromName).toContain('Coxs River');
    expect(last.gaps.map(g => g.distanceKm)).toEqual([6.1, 13.1, 10]);
    expect(analysis.longestGapKm).toBe(29.2);
    expect(analyzeWaterCarry(reversed(waypoints, km), km, 15).longestGapKm).toBe(29.2);
  });

  it("does not let two unreliable tanks shorten the Bibbulmun's longest carry", () => {
    const { waypoints, km } = builtTrail('bibbulmun');
    const analysis = analyzeWaterCarry(waypoints, km, 15);
    const longest = analysis.stretches.find(s => s.distanceKm === analysis.longestGapKm)!;
    expect(longest).toMatchObject({
      fromName: 'Harris Dam Campsite',
      toName: 'Grimwade Campsite',
      distanceKm: 77.3,
    });
    expect(longest.gaps.slice(0, -1).map(g => g.toName)).toEqual(['Yabberup Campsite', 'Noggerup Campsite']);
  });
});

describe('saysUnreliable', () => {
  it.each([
    'Water (unreliable)',
    'Small upland water that runs with the season, and untreated.',
    'The water is untreated and the level varies.',
    'It can stop running in a dry late summer.',
    'Tanks in this dry ridge country are sometimes empty.',
    'The flow falls away through summer.',
    'It is untreated and depends on rainfall.',
    'Water can be short late in the dry season.',
    'At much the same height as the first and drying at much the same time.',
    'Supply is limited when demand is high in the busy season.',
    'Who stocks it and how often is unverified.',
  ])('reads "%s" as unreliable', text => expect(saysUnreliable(text)).toBe(true));

  it.each([
    undefined,
    'Drinking water tap.',
    'Serviced water tank at the Sturgeon Road crossing. The water is untreated.',
    'The site is closed during the CFS Fire Danger Season, whose dates vary each year.',
    'Crossings can be deep and pushy after rain or heavy snowmelt, and the water is untreated.',
    'Lobuche: lodges busy and often crowded; book ahead in peak season.',
    'Permanent spring, with a dry campsite above it.',
  ])('leaves "%s" unmarked', text => expect(saysUnreliable(text)).toBe(false));
});
