/**
 * Tests for imported-trail-store — JSON on disk + registry row, and the
 * ordering guarantees that make a torn save/delete recoverable.
 *
 * expo-file-system is mocked locally (the global jest.setup.js only stubs the
 * legacy readAsStringAsync/writeAsStringAsync surface, not `File`/`Directory`/
 * `Paths`) — same shape as the tile-service spec's mock, trimmed to the
 * operations this module uses.
 */

import {
  saveImportedTrail,
  saveImportedTrailPois,
  readImportedTrail,
  deleteImportedTrailEverywhere,
  importedTrailFile,
  importedTrailsRoot,
} from '../imported-trail-store';
import { getImportedTrail, listImportedTrails } from '../../db/imported-trails-repo';
import { usePlanInputsStore } from '../../features/plan/plan-inputs-store';
import { createMigratedTestDb } from '../../db/__tests__/test-helpers';
import type { TrailPOI } from '@lib/trail-types';
import type { TrailJson } from '../trail-assets';

// ---------------------------------------------------------------------------
// Mock filesystem
// ---------------------------------------------------------------------------

const mockFiles: Record<string, string> = {};
const mockDirs: Record<string, boolean> = {};
let mockDiskFull = false;

jest.mock('expo-file-system', () => {
  function join(args: unknown[]): string {
    const parts: string[] = [];
    for (const a of args) {
      if (typeof a === 'string') {
        parts.push(a.replace('file://', '').replace(/\/$/, ''));
      } else if (a && typeof a === 'object' && 'uri' in a) {
        parts.push((a as { uri: string }).uri.replace('file://', '').replace(/\/$/, ''));
      }
    }
    return 'file://' + parts.join('/');
  }

  const MockFile = jest.fn().mockImplementation((...args: unknown[]) => {
    const uri = join(args);
    return {
      get uri() {
        return uri;
      },
      get exists() {
        return mockFiles[uri] !== undefined;
      },
      text: jest.fn(async () => {
        if (mockFiles[uri] === undefined) throw new Error('ENOENT');
        return mockFiles[uri];
      }),
      writeSync: jest.fn((data: string) => {
        const parent = uri.slice(0, uri.lastIndexOf('/'));
        if (!mockDirs[parent]) throw new Error('ENOENT: parent directory missing');
        // As the real one: truncated first, so a failure leaves a torn file.
        if (mockDiskFull) {
          mockFiles[uri] = data.slice(0, 20);
          throw new Error('ENOSPC');
        }
        mockFiles[uri] = data;
      }),
      delete: jest.fn(() => {
        delete mockFiles[uri];
      }),
      rename: jest.fn((name: string) => {
        mockFiles[`${uri.slice(0, uri.lastIndexOf('/'))}/${name}`] = mockFiles[uri];
        delete mockFiles[uri];
      }),
    };
  });

  const MockDirectory = jest.fn().mockImplementation((...args: unknown[]) => {
    const uri = join(args);
    return {
      get uri() {
        return uri;
      },
      get exists() {
        return mockDirs[uri] === true;
      },
      create: jest.fn(() => {
        mockDirs[uri] = true;
      }),
      delete: jest.fn(() => {
        delete mockDirs[uri];
      }),
    };
  });

  return {
    __esModule: true,
    File: MockFile,
    Directory: MockDirectory,
    Paths: { document: '/mock/document', cache: '/mock/cache' },
  };
});

beforeEach(() => {
  for (const k of Object.keys(mockFiles)) delete mockFiles[k];
  for (const k of Object.keys(mockDirs)) delete mockDirs[k];
  mockDiskFull = false;
  usePlanInputsStore.setState({ byTrail: {} });
  jest.clearAllMocks();
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeTrail(id = 'u_abc123'): TrailJson {
  return {
    config: {
      id,
      name: 'My Weekend Loop',
      shortName: 'Weekend Loop',
      region: 'Imported',
      lengthKm: 42.5,
      direction: { default: 'northbound', reversed: 'southbound' },
    },
    waypoints: [{ id: 'uw_1', name: 'Trailhead', lat: -23.7, lon: 133.8, type: 'endpoint' }],
    track: {
      points: [
        { lat: -23.7, lon: 133.8, ele: 600, dist: 0 },
        { lat: -23.71, lon: 133.81, ele: 620, dist: 1.4 },
      ],
      displayPoints: [{ lat: -23.7, lon: 133.8, ele: 600, dist: 0 }],
      totalDistance: 42.5,
      totalAscent: 900,
      totalDescent: 880,
    },
  };
}

const META = { hasElevation: true, pointCount: 2, waypointCount: 1 };

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

describe('imported-trail-store — paths', () => {
  it('puts trail JSON under {documentDir}/trails/{id}.json', () => {
    expect(importedTrailsRoot().uri).toBe('file:///mock/document/trails');
    expect(importedTrailFile('u_abc123').uri).toBe('file:///mock/document/trails/u_abc123.json');
  });

  it('accepts a bundled trail id, since delete is called with those too', () => {
    expect(importedTrailFile('cape-to-cape').uri).toBe(
      'file:///mock/document/trails/cape-to-cape.json',
    );
  });

  /**
   * The id becomes a path, and one route to it (`@lib/trail-handoff`) reads a
   * file handed over by a share sheet. The handoff parser re-mints anything
   * malformed, so this is the second lock on the same door — but it is the one
   * standing between a crafted id and a write over the app's own database.
   */
  it.each(['u_../../../../databases/tracknotes.db', 'u_/etc/passwd', '../escape', 'has space', ''])(
    'refuses %p as a file name',
    (hostileId) => {
      expect(() => importedTrailFile(hostileId)).toThrow(/Refusing to use/);
    },
  );
});

// ---------------------------------------------------------------------------
// Save
// ---------------------------------------------------------------------------

describe('saveImportedTrail', () => {
  it('keeps the only copy when a swap was cut short and the phone is now full', async () => {
    const db = await createMigratedTestDb();
    await saveImportedTrail(db as never, makeTrail(), META);
    // The app was killed between the delete and the rename.
    const live = 'file:///mock/document/trails/u_abc123.json';
    mockFiles[`${live}.tmp`] = mockFiles[live];
    delete mockFiles[live];

    mockDiskFull = true;
    await expect(saveImportedTrailPois('u_abc123', [])).rejects.toThrow('ENOSPC');
    expect(await readImportedTrail('u_abc123')).toEqual(makeTrail());
  });

  it('creates the trails directory, writes the file, then registers the row', async () => {
    const db = await createMigratedTestDb();
    const trail = makeTrail();

    await saveImportedTrail(db as never, trail, META);

    expect(mockDirs['file:///mock/document/trails']).toBe(true);
    expect(JSON.parse(mockFiles['file:///mock/document/trails/u_abc123.json'])).toEqual(trail);

    const row = await getImportedTrail(db as never, 'u_abc123');
    expect(row).toMatchObject({
      id: 'u_abc123',
      name: 'My Weekend Loop',
      shortName: 'Weekend Loop',
      lengthKm: 42.5,
      source: 'imported',
      hasElevation: true,
      pointCount: 2,
      waypointCount: 1,
    });
  });

  it('records a missing-elevation import', async () => {
    const db = await createMigratedTestDb();
    await saveImportedTrail(db as never, makeTrail(), { ...META, hasElevation: false });
    expect((await getImportedTrail(db as never, 'u_abc123'))?.hasElevation).toBe(false);
  });

  it('is idempotent — re-importing the same file overwrites, never duplicates', async () => {
    const db = await createMigratedTestDb();
    await saveImportedTrail(db as never, makeTrail(), META);

    const renamed = makeTrail();
    renamed.config.name = 'Renamed Loop';
    await saveImportedTrail(db as never, renamed, { ...META, pointCount: 3 });

    const rows = await listImportedTrails(db as never);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Renamed Loop');
    expect(rows[0].pointCount).toBe(3);
    expect(JSON.parse(mockFiles['file:///mock/document/trails/u_abc123.json']).config.name).toBe(
      'Renamed Loop',
    );
  });

  /**
   * A `.tracknotes.json` handoff arrives with the OSM element's full tag set;
   * only the keys the UI reads are worth permanent space on the device.
   */
  it('slims POI tags and precision before writing them to disk', async () => {
    const db = await createMigratedTestDb();
    const trail = makeTrail();
    trail.pois = [
      {
        id: 12345,
        type: 'node',
        category: 'water',
        lat: -23.7000004,
        lon: 133.8000004,
        name: 'Tap',
        tags: {
          amenity: 'drinking_water',
          description: 'Rainwater tank',
          'survey:date': '2024-03-01',
          source: 'survey',
          check_date: '2024-03-01',
        },
        distanceAlongTrail: 12.3456,
        distanceFromTrail: 0.01234,
        duplicateOf: 'uw_1',
        duplicateDistanceM: 8,
      },
    ];

    await saveImportedTrail(db as never, trail, META);

    const written = JSON.parse(mockFiles['file:///mock/document/trails/u_abc123.json']);
    expect(written.pois).toEqual([
      {
        id: 12345,
        type: 'node',
        category: 'water',
        lat: -23.7,
        lon: 133.8,
        name: 'Tap',
        tags: { amenity: 'drinking_water', description: 'Rainwater tank' },
        distanceAlongTrail: 12.3,
        distanceFromTrail: 0.01,
        // The flag survives: the waypoint detail screen reads it.
        duplicateOf: 'uw_1',
      },
    ]);
  });

  it('leaves a trail that was never enriched without a pois key', async () => {
    // Absent means "never fetched"; an empty array would read as "searched and
    // found nothing" and would light up a POI control with no POIs behind it.
    const db = await createMigratedTestDb();
    await saveImportedTrail(db as never, makeTrail(), META);

    const written = JSON.parse(mockFiles['file:///mock/document/trails/u_abc123.json']);
    expect('pois' in written).toBe(false);
  });

  it('keeps the places found on the phone when the same file is imported again', async () => {
    const db = await createMigratedTestDb();
    await saveImportedTrail(db as never, makeTrail(), META);
    const tap: TrailPOI = {
      id: 7,
      type: 'node',
      category: 'water',
      lat: -23.7,
      lon: 133.8,
      name: 'Tap',
      tags: { amenity: 'drinking_water' },
      distanceAlongTrail: 1,
      distanceFromTrail: 0.1,
    };
    await saveImportedTrailPois('u_abc123', [tap]);

    await saveImportedTrail(db as never, makeTrail(), META);
    expect((await readImportedTrail('u_abc123'))?.pois).toEqual([tap]);

    // A file that brings its own replaces them.
    await saveImportedTrail(db as never, { ...makeTrail(), pois: [{ ...tap, id: 8 }] }, META);
    expect((await readImportedTrail('u_abc123'))?.pois?.map((p) => p.id)).toEqual([8]);
  });

  it('does not register a row when the file write fails', async () => {
    // File first, row second: a failed write must leave NOTHING listed, rather
    // than a guide that lists fine and then opens onto missing data.
    const db = await createMigratedTestDb();
    mockDiskFull = true;

    let message = '';
    try {
      await saveImportedTrail(db as never, makeTrail(), META);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe('ENOSPC');
    expect(await listImportedTrails(db as never)).toHaveLength(0);
    // Nor the torn copy, on a phone that is short of space.
    expect(mockFiles).toEqual({});
  });

  it('leaves the guide already on the phone whole when writing over it fails', async () => {
    const db = await createMigratedTestDb();
    const trail = makeTrail();
    await saveImportedTrail(db as never, trail, META);

    mockDiskFull = true;
    await expect(saveImportedTrail(db as never, trail, META)).rejects.toThrow('ENOSPC');
    expect(await readImportedTrail('u_abc123')).toEqual(trail);

    await expect(saveImportedTrailPois('u_abc123', [])).rejects.toThrow('ENOSPC');
    expect(await readImportedTrail('u_abc123')).toEqual(trail);
  });

  it('still opens a guide whose replacement was stopped before the rename', async () => {
    const db = await createMigratedTestDb();
    const trail = makeTrail();
    await saveImportedTrail(db as never, trail, META);
    const live = 'file:///mock/document/trails/u_abc123.json';
    mockFiles[`${live}.tmp`] = mockFiles[live];
    delete mockFiles[live];

    expect(await readImportedTrail('u_abc123')).toEqual(trail);

    await deleteImportedTrailEverywhere(db as never, 'u_abc123');
    expect(await readImportedTrail('u_abc123')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

describe('readImportedTrail', () => {
  it('round-trips a saved trail', async () => {
    const db = await createMigratedTestDb();
    const trail = makeTrail();
    await saveImportedTrail(db as never, trail, META);

    expect(await readImportedTrail('u_abc123')).toEqual(trail);
  });

  it('returns null for a trail that was never imported', async () => {
    expect(await readImportedTrail('u_missing')).toBeNull();
  });

  it('returns null for a corrupt file instead of throwing', async () => {
    mockDirs['file:///mock/document/trails'] = true;
    mockFiles['file:///mock/document/trails/u_torn.json'] = '{"config":';

    expect(await readImportedTrail('u_torn')).toBeNull();
  });

  it('returns null for a path-unsafe id — loadTrail is reached with a raw route param', async () => {
    expect(await readImportedTrail('../../secrets')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

describe('deleteImportedTrailEverywhere', () => {
  it('removes the row, the file, and the plan-inputs entry', async () => {
    const db = await createMigratedTestDb();
    await saveImportedTrail(db as never, makeTrail(), META);
    await db.runAsync("INSERT INTO favorites (trail_id, waypoint_id) VALUES ('u_abc123', 'uw_1')");
    usePlanInputsStore.getState().setDailyHours('u_abc123', 6);
    usePlanInputsStore.getState().setDailyHours('larapinta', 10);

    await deleteImportedTrailEverywhere(db as never, 'u_abc123');

    expect(await getImportedTrail(db as never, 'u_abc123')).toBeNull();
    expect(mockFiles['file:///mock/document/trails/u_abc123.json']).toBeUndefined();
    expect(await readImportedTrail('u_abc123')).toBeNull();

    const favorites = await db.getAllAsync<{ waypoint_id: string }>(
      "SELECT waypoint_id FROM favorites WHERE trail_id = 'u_abc123'",
    );
    expect(favorites).toHaveLength(0);

    const byTrail = usePlanInputsStore.getState().byTrail;
    expect(byTrail['u_abc123']).toBeUndefined();
    // Other trails' prefs survive.
    expect(byTrail['larapinta']?.dailyHours).toBe(10);
  });

  it('tolerates a missing file (torn earlier delete)', async () => {
    const db = await createMigratedTestDb();
    await saveImportedTrail(db as never, makeTrail(), META);
    delete mockFiles['file:///mock/document/trails/u_abc123.json'];

    await expect(deleteImportedTrailEverywhere(db as never, 'u_abc123')).resolves.toBeUndefined();
    expect(await getImportedTrail(db as never, 'u_abc123')).toBeNull();
  });

  it('is a no-op for a bundled trail id', async () => {
    const db = await createMigratedTestDb();
    await saveImportedTrail(db as never, makeTrail(), META);

    await deleteImportedTrailEverywhere(db as never, 'larapinta');

    expect(await listImportedTrails(db as never)).toHaveLength(1);
    expect(mockFiles['file:///mock/document/trails/u_abc123.json']).toBeDefined();
  });
});
