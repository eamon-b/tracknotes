import { gzipSync } from 'fflate';
import { readFileSync } from 'fs';
import { join } from 'path';
import { clearPathTileCache, findPathLeg, findPathStart } from '../path-router';

const mockDb = { getFirstAsync: jest.fn(), closeAsync: jest.fn(async () => undefined) };
const mockOpen = jest.fn(async (..._args: unknown[]) => mockDb);
let mockPackExists = true;
jest.mock('expo-sqlite', () => ({ openDatabaseAsync: (...a: unknown[]) => mockOpen(...a) }));
jest.mock('expo-file-system', () => ({
  File: class {
    get exists() {
      return mockPackExists;
    }
  },
}));
jest.mock('../tile-paths', () => ({
  trailTilesDir: () => ({ uri: 'file:///tiles' }),
  uriToPath: (u: string) => u,
}));
jest.mock('../tile-service', () => ({
  packFileNames: () => ({ 'base.mbtiles': 'base.1.mbtiles' }),
}));
jest.mock('../online-style-service', () => ({ getBasemapTileUrl: () => 'https://tiles.test' }));

// Tile 15/31691/20945: the Routeburn Track (© OpenStreetMap contributors).
const X = 31691;
const Y = 20945;
const TILE = new Uint8Array(
  readFileSync(join(__dirname, '../../../../tests/fixtures/basemap-routeburn-z15.pbf')),
);
const url = `https://tiles.test/base/15/${X}/${Y}.pbf`;
const lonLat = (fx: number, fy: number) => ({
  lon: ((X + fx) / 2 ** 15) * 360 - 180,
  lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * (Y + fy)) / 2 ** 15))) * 180) / Math.PI,
});
const CENTRE = lonLat(0.5, 0.5);

const fetchMock = jest.fn();
const reply = (status: number, bytes = new Uint8Array()) => ({
  status,
  ok: status >= 200 && status < 300,
  arrayBuffer: async () => bytes.slice().buffer,
});

beforeEach(() => {
  clearPathTileCache();
  jest.clearAllMocks();
  mockPackExists = true;
  mockDb.getFirstAsync.mockResolvedValue(null);
  fetchMock.mockImplementation(async (u: string) => (u === url ? reply(200, TILE) : reply(204)));
  global.fetch = fetchMock as unknown as typeof fetch;
});

/** Two places on the track inside the tile, found by probing it. */
async function onTrack() {
  const places = [];
  for (let i = 1; i < 10; i++) {
    for (let j = 1; j < 10; j++) {
      const r = await findPathStart(lonLat(i / 10, j / 10), { packId: null });
      if (r.ok) places.push(r.at);
    }
  }
  return places;
}

it('finds a leg along the mapped track from the online tiles', async () => {
  const places = await onTrack();
  expect(places.length).toBeGreaterThan(1);
  const result = await findPathLeg(places[0], places[places.length - 1], { packId: null });
  expect(result.ok).toBe(true);
  if (result.ok) expect(result.route.distanceKm).toBeGreaterThan(0.1);
  expect(mockOpen).not.toHaveBeenCalled();
});

it('fetches a tile once for taps near each other', async () => {
  await findPathStart(CENTRE, { packId: null });
  const calls = fetchMock.mock.calls.length;
  await findPathStart(CENTRE, { packId: null });
  expect(fetchMock).toHaveBeenCalledTimes(calls);
});

it('reads the downloaded pack, zipped, without touching the network', async () => {
  const [place] = await onTrack();
  clearPathTileCache();
  fetchMock.mockClear();
  mockDb.getFirstAsync.mockImplementation(async (_sql: string, [, x, row]: number[]) => ({
    tile_data: x === X && row === 2 ** 15 - 1 - Y ? gzipSync(TILE) : new Uint8Array(),
  }));
  expect((await findPathStart(place, { packId: 'routeburn' })).ok).toBe(true);
  expect(mockOpen.mock.calls[0][0]).toBe('base.1.mbtiles');
  expect(mockDb.closeAsync).toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('never opens a pack file that is not there, and goes online instead', async () => {
  mockPackExists = false;
  await findPathStart(CENTRE, { packId: 'routeburn' });
  expect(mockOpen).not.toHaveBeenCalled();
  expect(fetchMock).toHaveBeenCalled();
});

it('blames the missing map, not the paths, with no signal, and tries again later', async () => {
  fetchMock.mockRejectedValue(new Error('offline'));
  const here = CENTRE;
  const there = lonLat(0.6, 0.6);
  expect(await findPathLeg(here, there, { packId: null })).toEqual({ ok: false, reason: 'no-map' });
  const calls = fetchMock.mock.calls.length;
  await findPathLeg(here, there, { packId: null });
  expect(fetchMock.mock.calls.length).toBeGreaterThan(calls);
});

it('says there is no path where the map has none', async () => {
  fetchMock.mockResolvedValue(reply(204));
  expect(await findPathStart(CENTRE, { packId: null })).toEqual({
    ok: false,
    reason: 'no-path-at-start',
  });
});

it('refuses a leg too long to look for, without fetching', async () => {
  const far = { lat: CENTRE.lat + 1, lon: CENTRE.lon };
  expect(await findPathLeg(CENTRE, far, { packId: null })).toEqual({
    ok: false,
    reason: 'too-far',
  });
  expect(fetchMock).not.toHaveBeenCalled();
});

it('rejects with an AbortError when stopped', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    findPathStart(CENTRE, { packId: null, signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
