import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { findPathLeg, findPathStart, type PathLegResult } from '../../../services/path-router';
import { useRouteBuilder, type RouteBuilder, type RouteBuilderInput } from '../use-route-builder';

jest.mock('../../../services/path-router', () => ({
  findPathLeg: jest.fn(),
  findPathStart: jest.fn(),
}));
const leg = jest.mocked(findPathLeg);
const start = jest.mocked(findPathStart);

const INPUT: RouteBuilderInput = {
  track: [0, 1, 2, 3, 4].map((km) => ({ lat: 0, lon: km / 100, ele: 100 * km, dist: km })),
  breakStarts: new Set(),
  direction: 'NOBO',
  trackKm: 4,
  packId: null,
  position: null,
  startGps: jest.fn(),
  gpsError: null,
};

let b: RouteBuilder;
let tree: ReactTestRenderer;
function Probe(props: RouteBuilderInput) {
  const builder = useRouteBuilder(props);
  React.useEffect(() => {
    b = builder;
  });
  return null;
}
const render = (over: Partial<RouteBuilderInput> = {}) =>
  act(() => {
    const el = <Probe {...INPUT} {...over} />;
    if (tree) tree.update(el);
    else tree = TestRenderer.create(el);
  });
const run = (fn: () => void) => act(async () => fn());

const found = (lat: number, lon: number): PathLegResult => ({
  ok: true,
  route: {
    start: { lat: 0, lon: 0, offsetM: 0 },
    end: { lat, lon, offsetM: 0 },
    points: [
      { lat: 0, lon: 0 },
      { lat, lon },
    ],
    distanceKm: 1.5,
  },
});

beforeEach(async () => {
  jest.clearAllMocks();
  render();
  await run(() => b.open());
  await run(() => b.setMode('trail'));
});
afterAll(() => act(() => tree.unmount()));

it('gives the total and what the last tap added after every tap', async () => {
  await run(() => b.tap(0, 0));
  expect([b.totalKm, b.lastKm]).toEqual([0, null]);
  await run(() => b.tap(0, 0.01));
  await run(() => b.tap(0, 0.03));
  expect(b.totalKm).toBeCloseTo(3, 6);
  expect(b.lastKm).toBeCloseTo(2, 6);
  expect(b.climbPartial).toBe(false);
});

it('mixes modes, and undoes a tap that added a hop as one', async () => {
  await run(() => b.setMode('straight'));
  await run(() => b.tap(0.01, 0.01));
  await run(() => b.setMode('trail'));
  await run(() => b.tap(0, 0.03));
  expect(b.points).toHaveLength(3);
  expect(b.lastKm).toBeCloseTo(b.totalKm, 6);
  expect(b.climbPartial).toBe(true);
  await run(() => b.undo());
  expect(b.points).toHaveLength(1);
});

it('adds a path leg when it is found, ignoring taps meanwhile', async () => {
  start.mockResolvedValue({ ok: true, at: { lat: 0, lon: 0 } });
  let resolve!: (r: PathLegResult) => void;
  leg.mockReturnValue(new Promise((r) => (resolve = r)));
  await run(() => b.setMode('path'));
  await run(() => b.tap(0.0001, 0));
  await run(() => b.tap(0.01, 0.01));
  expect(b.searching).toBe(true);
  await run(() => b.tap(0.02, 0.02));
  expect(leg).toHaveBeenCalledTimes(1);
  await run(() => resolve(found(0.01, 0.01)));
  expect(b.searching).toBe(false);
  expect(b.totalKm).toBe(1.5);
});

it('says why no path was found, and offers that tap as a straight line', async () => {
  leg.mockResolvedValue({ ok: false, reason: 'not-connected' });
  await run(() => b.tap(0, 0));
  await run(() => b.setMode('path'));
  await run(() => b.tap(0.01, 0));
  expect(b.points).toHaveLength(1);
  expect(b.problem).toBe('No mapped paths join these two points.');
  expect(b.canGoStraight).toBe(true);
  await run(() => b.straightInstead());
  expect(b.problem).toBeNull();
  expect(b.points[1]).toMatchObject({ lat: 0.01, lon: 0, leg: { mode: 'straight' } });
});

it('stops a search on undo, keeping the route, and drops a late answer', async () => {
  let resolve!: (r: PathLegResult) => void;
  leg.mockReturnValue(new Promise((r) => (resolve = r)));
  await run(() => b.tap(0, 0));
  await run(() => b.setMode('path'));
  await run(() => b.tap(0.01, 0));
  await run(() => b.undo());
  expect(leg.mock.calls[0][2].signal?.aborted).toBe(true);
  expect(b.searching).toBe(false);
  await run(() => resolve(found(0.01, 0)));
  expect(b.points).toHaveLength(1);
});

it('waits for a fix to start from, turning GPS on', async () => {
  await run(() => b.startHere());
  expect(INPUT.startGps).toHaveBeenCalled();
  expect(b.locating).toBe(true);
  render({ position: { lat: 0.0002, lon: 0.02 } });
  expect(b.locating).toBe(false);
  expect(b.points).toHaveLength(1);
  expect(b.points[0].km).toBeCloseTo(2, 6);
});

it('starts from a tap made while waiting for a fix, not from the fix as well', async () => {
  start.mockReturnValue(new Promise(() => {}));
  await run(() => b.startHere());
  await run(() => b.setMode('path'));
  await run(() => b.tap(0.01, 0.01));
  render({ position: { lat: 0, lon: 0.02 } });
  expect(b.locating).toBe(false);
  expect(b.points).toHaveLength(0);
});

it('says why there is no fix instead of waiting for ever', async () => {
  await run(() => b.startHere());
  render({ gpsError: 'Location permission denied' });
  expect(b.locating).toBe(false);
  expect(b.problem).toBe('Location permission denied');
  expect(b.canGoStraight).toBe(false);
});

it('returns to the first point for a loop', async () => {
  await run(() => b.tap(0, 0));
  await run(() => b.tap(0, 0.02));
  await run(() => b.backToStart());
  expect(b.totalKm).toBeCloseTo(4, 6);
  expect(b.points[2].km).toBeCloseTo(0, 6);
});

it('keeps a route half drawn in place when the direction is flipped', async () => {
  await run(() => b.tap(0, 0));
  await run(() => b.tap(0, 0.01));
  const flipped = [...INPUT.track].reverse().map((p) => ({ ...p, dist: 4 - p.dist }));
  render({ direction: 'SOBO', track: flipped });
  expect(b.points.map((p) => p.km)).toEqual([4, 3]);
  expect(b.totalKm).toBeCloseTo(1, 6);
});
