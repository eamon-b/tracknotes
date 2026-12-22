/**
 * Tests for tile-service.ts — buildOfflineStyle, getTrailTileStatus, deleteTrailTiles.
 */

// ---------------------------------------------------------------------------
// Mock state shared between File / Directory mocks and the tests
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Imports — after mocks are set up
// ---------------------------------------------------------------------------

import {
  buildOfflineStyle,
  OFFLINE_FONT,
  packHasCanopy,
  getTrailTileStatus,
  deleteTrailTiles,
  downloadTrailTiles,
  keptDownloadBytes,
  MANIFEST_TIMEOUT_MS,
  resetDigestWarningForTests,
  packFileNames,
  validateMbtiles,
  validateMbtilesCached,
  clearMbtilesValidationCache,
  manifestUrl,
  checkForTileUpdate,
  parseTileManifest,
  TileManifestError,
  rasterPackUrl,
  buildTopo50PackBase,
} from '../tile-service';
import {
  isTileFileName,
  nextTileFileName,
  packFilesOf,
  packKindOf,
  VECTOR_TILE_FILES as TILE_FILE_NAMES,
  type VectorTileFileName as TileFileName,
} from '../tile-paths';
import { Platform } from 'react-native';
import { Directory, DownloadTask, File, Paths } from 'expo-file-system';
import { openDatabaseAsync } from 'expo-sqlite';

const mockFiles: Record<string, { exists: boolean; size: number; md5?: string | null }> = {};
const mockDirs: Record<string, { exists: boolean; deleted: boolean }> = {};
const mockFileContents: Record<string, string> = {};
/** Every `File.digest` call, as `{ uri, algorithm }`, in call order. */
const mockDigestCalls: { uri: string; algorithm: string }[] = [];

// ---------------------------------------------------------------------------
// Local mocks — the global jest.setup.js only provides readAsStringAsync /
// writeAsStringAsync / documentDirectory / cacheDirectory.  tile-service.ts
// imports { File, Directory, Paths } which need to be mocked here.
// ---------------------------------------------------------------------------

jest.mock('expo-file-system', () => {
  const MockFile = jest.fn().mockImplementation((...args: unknown[]) => {
    const parts: string[] = [];
    for (const a of args) {
      if (typeof a === 'string') {
        parts.push(a);
      } else if (a && typeof a === 'object' && 'uri' in a) {
        const dirUri = (a as { uri: string }).uri;
        parts.push(dirUri.replace('file://', '').replace(/\/$/, ''));
      }
    }
    let uri = 'file://' + parts.join('/');
    return {
      get uri() {
        return uri;
      },
      get exists() {
        return mockFiles[uri]?.exists ?? false;
      },
      get size() {
        return mockFiles[uri]?.size ?? 0;
      },
      // expo-file-system's natively computed digest: resolves to lowercase
      // hex, rejects when the file is missing or cannot be read. A mock file
      // with `md5: null` stands for a digest the platform cannot produce.
      // There is deliberately no `md5` getter (deprecated in SDK 58, #315):
      // code still reading it would see undefined and skip every check.
      digest: jest.fn(async (algorithm: string) => {
        mockDigestCalls.push({ uri, algorithm });
        if (algorithm !== 'MD5') throw new Error(`digest: unexpected algorithm ${algorithm}`);
        const entry = mockFiles[uri];
        if (!entry?.exists) throw new Error('digest: file does not exist');
        if (entry.md5 == null) throw new Error('digest: cannot read file');
        return entry.md5;
      }),
      textSync: jest.fn(() => mockFileContents[uri] ?? ''),
      delete: jest.fn(() => {
        mockFiles[uri] = { exists: false, size: 0 };
        delete mockFileContents[uri];
      }),
      writeSync: jest.fn((data: string) => {
        mockFileContents[uri] = data;
        mockFiles[uri] = { exists: true, size: data.length };
      }),
      // Mirrors the native behaviour: throws when the source is missing or the
      // destination already exists, and moves both size and contents.
      rename: jest.fn((newName: string) => {
        const target = uri.slice(0, uri.lastIndexOf('/') + 1) + newName;
        if (!mockFiles[uri]?.exists) throw new Error('rename: source does not exist');
        if (mockFiles[target]?.exists) throw new Error('rename: destination already exists');
        mockFiles[target] = { ...mockFiles[uri] };
        if (mockFileContents[uri] !== undefined) mockFileContents[target] = mockFileContents[uri];
        mockFiles[uri] = { exists: false, size: 0 };
        delete mockFileContents[uri];
        uri = target;
      }),
    };
  });

  const MockDirectory = jest.fn().mockImplementation((...args: unknown[]) => {
    const parts: string[] = [];
    for (const a of args) {
      if (typeof a === 'string') {
        parts.push(a);
      } else if (a && typeof a === 'object' && 'uri' in a) {
        const dirUri = (a as { uri: string }).uri;
        parts.push(dirUri.replace('file://', '').replace(/\/$/, ''));
      }
    }
    const uri = 'file://' + parts.join('/');
    const key = uri;
    return {
      get uri() {
        return uri;
      },
      get exists() {
        return mockDirs[key]?.exists ?? false;
      },
      create: jest.fn(() => {
        mockDirs[key] = { exists: true, deleted: false };
      }),
      delete: jest.fn(() => {
        mockDirs[key] = { exists: false, deleted: true };
      }),
      // Direct children only, as the native list() returns — enough for the
      // superseded-generation sweep to have something to walk.
      list: jest.fn(() =>
        Object.keys(mockFiles)
          .filter((fileUri) => fileUri.startsWith(`${uri}/`) && mockFiles[fileUri].exists)
          .filter((fileUri) => !fileUri.slice(uri.length + 1).includes('/'))
          .map((fileUri) => ({
            get name() {
              return fileUri.slice(uri.length + 1);
            },
            get uri() {
              return fileUri;
            },
            delete: jest.fn(() => {
              mockFiles[fileUri] = { exists: false, size: 0 };
              delete mockFileContents[fileUri];
            }),
          })),
      ),
      get name() {
        return parts[parts.length - 1];
      },
    };
  });

  // Static download helper used by downloadTrailTiles
  (MockFile as unknown as { downloadFileAsync: jest.Mock }).downloadFileAsync = jest.fn();

  return {
    __esModule: true,
    DownloadTask: { fromSavable: jest.fn() },
    File: MockFile,
    Directory: MockDirectory,
    Paths: {
      document: '/mock/document',
      cache: '/mock/cache',
      availableDiskSpace: 1e12,
    },
    readAsStringAsync: jest.fn(),
    writeAsStringAsync: jest.fn(),
    documentDirectory: '/mock/document/',
    cacheDirectory: '/mock/cache/',
  };
});

jest.mock('expo-asset', () => ({
  Asset: {
    loadAsync: jest.fn(),
    fromModule: jest.fn(() => ({
      downloadAsync: jest.fn().mockResolvedValue(undefined),
      localUri: 'file:///mock/asset/font.pbf',
    })),
  },
}));

// ---------------------------------------------------------------------------
// Reset mock state between tests
// ---------------------------------------------------------------------------

beforeEach(() => {
  for (const key of Object.keys(mockFiles)) delete mockFiles[key];
  for (const key of Object.keys(mockDirs)) delete mockDirs[key];
  for (const key of Object.keys(mockFileContents)) delete mockFileContents[key];
  jest.clearAllMocks();
  clearMbtilesValidationCache();
});

// ---------------------------------------------------------------------------
// Fake expo-sqlite databases for mbtiles validation
// ---------------------------------------------------------------------------

const mockOpenDatabaseAsync = openDatabaseAsync as jest.MockedFunction<typeof openDatabaseAsync>;

type FakeDb = {
  execAsync: jest.Mock;
  getFirstAsync: jest.Mock;
  getAllAsync: jest.Mock;
  closeAsync: jest.Mock;
};

/** A structurally valid mbtiles database (has tiles + sane metadata). */
function fakeDb(overrides: Partial<FakeDb> = {}): FakeDb {
  return {
    execAsync: jest.fn().mockResolvedValue(undefined),
    getFirstAsync: jest.fn().mockResolvedValue({ zoom_level: 9 }),
    getAllAsync: jest.fn().mockResolvedValue([
      { name: 'minzoom', value: '9' },
      { name: 'maxzoom', value: '15' },
      { name: 'bounds', value: '115.8,-35.1,117.9,-31.9' },
    ]),
    closeAsync: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function useDb(db: FakeDb): void {
  mockOpenDatabaseAsync.mockResolvedValue(db as never);
}

// ---------------------------------------------------------------------------
// buildOfflineStyle
// ---------------------------------------------------------------------------

type OfflineStyle = {
  version: number;
  name: string;
  glyphs: string;
  sources: Record<string, { type: string; url: string; minzoom?: number; maxzoom?: number }>;
  layers: {
    id: string;
    type: string;
    source?: string;
    layout?: Record<string, unknown>;
    paint?: Record<string, unknown>;
  }[];
};

describe('buildOfflineStyle', () => {
  const TRAIL_ID = 'heysen-trail';
  const GLYPHS_PATH = '/mock/document/fonts';
  const build = (options?: Parameters<typeof buildOfflineStyle>[2]) =>
    buildOfflineStyle(TRAIL_ID, GLYPHS_PATH, options) as OfflineStyle;

  it("is the shared basemap over the pack's mbtiles files", () => {
    const style = build();
    expect(style.version).toBe(8);
    expect(style.name).toBe('Tracknotes canopy topo');
    expect(style.sources.base).toEqual({
      type: 'vector',
      url: `mbtiles:///mock/document/tiles/${TRAIL_ID}/base.mbtiles`,
      minzoom: 4,
      maxzoom: 15,
    });
    expect(style.sources.contour).toEqual({
      type: 'vector',
      url: `mbtiles:///mock/document/tiles/${TRAIL_ID}/contours.mbtiles`,
      minzoom: 9,
      maxzoom: 15,
    });
  });

  it('reads glyphs from the provisioned bundled fonts, and labels only in Open Sans', () => {
    const style = build();
    expect(style.glyphs).toBe('file:///mock/document/fonts/{fontstack}/{range}.pbf');
    const fonts = new Set(
      style.layers.flatMap((l) => (l.layout?.['text-font'] as string[] | undefined) ?? []),
    );
    expect([...fonts]).toEqual([OFFLINE_FONT]);
  });

  it('has no relief offline (packs carry no DEM)', () => {
    const style = build();
    expect(style.sources.dem).toBeUndefined();
    expect(style.layers.some((l) => l.type === 'hillshade')).toBe(false);
  });

  it('leaves canopy out unless asked, and draws it from canopy.mbtiles when asked', () => {
    expect(build().sources.canopy).toBeUndefined();
    expect(build().layers.some((l) => l.source === 'canopy')).toBe(false);
    const style = build({ includeCanopy: true });
    expect(style.sources.canopy).toEqual({
      type: 'vector',
      url: `mbtiles:///mock/document/tiles/${TRAIL_ID}/canopy.mbtiles`,
      minzoom: 8,
      maxzoom: 12,
    });
    expect(style.layers.map((l) => l.id)).toEqual(
      expect.arrayContaining(['canopy', 'canopy-mask']),
    );
  });

  it('is the night map in the dark theme: same layers, dark ground', () => {
    const light = build({ includeCanopy: true });
    const dark = build({ includeCanopy: true, theme: 'dark' });
    expect(dark.name).toBe('Tracknotes night');
    expect(dark.layers.map((l) => l.id)).toEqual(light.layers.map((l) => l.id));
    expect(dark.layers[0].paint?.['background-color']).not.toBe(
      light.layers[0].paint?.['background-color'],
    );
    expect(build()).toEqual(build({ theme: 'light' }));
  });

  it.each(['light', 'dark'] as const)(
    'drops the contour layers when contours are unusable (%s)',
    (theme) => {
      const style = build({ theme, includeContours: false });
      expect(style.sources.contour).toBeUndefined();
      expect(style.layers.some((l) => l.source === 'contour')).toBe(false);
    },
  );
});

// ---------------------------------------------------------------------------
// getTrailTileStatus
// ---------------------------------------------------------------------------

describe('getTrailTileStatus', () => {
  const TRAIL_ID = 'bibbulmun';

  function fileKey(name: string): string {
    return `file:///mock/document/tiles/${TRAIL_ID}/${name}`;
  }

  it('returns complete: false when no files exist', () => {
    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.trailId).toBe(TRAIL_ID);
    expect(status.complete).toBe(false);
    expect(status.totalSizeBytes).toBe(0);
    expect(status.files).toHaveLength(2);
    expect(status.files[0]).toEqual({ name: 'base.mbtiles', exists: false, sizeBytes: 0 });
    expect(status.files[1]).toEqual({ name: 'contours.mbtiles', exists: false, sizeBytes: 0 });
  });

  it('returns complete: true when both base and contours exist with size > 0', () => {
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: 2_000_000 };

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.complete).toBe(true);
    expect(status.files[0]).toEqual({ name: 'base.mbtiles', exists: true, sizeBytes: 5_000_000 });
    expect(status.files[1]).toEqual({
      name: 'contours.mbtiles',
      exists: true,
      sizeBytes: 2_000_000,
    });
  });

  it('returns complete: false when one file is missing', () => {
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.complete).toBe(false);
    expect(status.files[0].exists).toBe(true);
    expect(status.files[1].exists).toBe(false);
  });

  it('calculates correct totalSizeBytes by summing file sizes', () => {
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 3_500_000 };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: 1_500_000 };

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.totalSizeBytes).toBe(5_000_000);
  });

  // ----- state tri-state (absent / partial / complete) -----

  function writeManifest(sizes: { base: number; contours: number }, version = 'v1') {
    const manifest = {
      trailId: TRAIL_ID,
      version,
      files: [
        { name: 'base.mbtiles', size: sizes.base, sha256: 'a' },
        { name: 'contours.mbtiles', size: sizes.contours, sha256: 'b' },
      ],
      totalSize: sizes.base + sizes.contours,
      bounds: [0, 0, 0, 0],
      zoomRange: [8, 14],
    };
    const key = fileKey('manifest.json');
    mockFiles[key] = { exists: true, size: 1 };
    mockFileContents[key] = JSON.stringify(manifest);
  }

  it('reports state "absent" and complete false when nothing is on disk', () => {
    const status = getTrailTileStatus(TRAIL_ID);
    expect(status.state).toBe('absent');
    expect(status.complete).toBe(false);
  });

  it('verifies against the manifest: complete only when sizes match exactly', () => {
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: 2_000_000 };
    writeManifest({ base: 5_000_000, contours: 2_000_000 }, 'v3');

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.state).toBe('complete');
    expect(status.complete).toBe(true);
    expect(status.version).toBe('v3');
  });

  it('reports "partial" (not a false-positive complete) when a file is truncated vs the manifest', () => {
    // App killed mid-download of contours: base is whole, contours truncated.
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: 512 };
    writeManifest({ base: 5_000_000, contours: 2_000_000 });

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.state).toBe('partial');
    expect(status.complete).toBe(false);
  });

  it('reports "partial" when the manifest expects a file that is missing', () => {
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };
    writeManifest({ base: 5_000_000, contours: 2_000_000 });

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.state).toBe('partial');
    expect(status.complete).toBe(false);
  });

  it('falls back to a presence heuristic with no manifest (custom grid downloads)', () => {
    // Both files present, no manifest → treated as complete (best effort).
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: 2_000_000 };

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.state).toBe('complete');
    expect(status.complete).toBe(true);
  });

  it('reports "partial" with no manifest when only one file is present', () => {
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.state).toBe('partial');
    expect(status.complete).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// deleteTrailTiles
// ---------------------------------------------------------------------------

describe('deleteTrailTiles', () => {
  const TRAIL_ID = 'larapinta';

  function dirKey(): string {
    return `file:///mock/document/tiles/${TRAIL_ID}`;
  }

  it('calls directory.delete() when the directory exists', () => {
    mockDirs[dirKey()] = { exists: true, deleted: false };

    deleteTrailTiles(TRAIL_ID);

    expect(mockDirs[dirKey()]?.deleted).toBe(true);
    expect(mockDirs[dirKey()]?.exists).toBe(false);
  });

  it('does not call delete when the directory does not exist', () => {
    deleteTrailTiles(TRAIL_ID);

    const dirCalls = (Directory as unknown as jest.Mock).mock.results;
    const lastResult = dirCalls[dirCalls.length - 1]?.value;
    expect(lastResult.delete).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// validateMbtiles — guards against files that crash MapLibre natively
// ---------------------------------------------------------------------------

describe('validateMbtiles', () => {
  const TRAIL_ID = 'aawt';

  beforeEach(() => {
    // validateMbtiles refuses to open a database for a file that isn't there,
    // so the files under test must exist on the mock filesystem.
    for (const name of ['base.mbtiles', 'contours.mbtiles']) {
      mockFiles[`file:///mock/document/tiles/${TRAIL_ID}/${name}`] = {
        exists: true,
        size: 5_000_000,
      };
    }
  });

  it('returns ok:false without creating the file when it does not exist', async () => {
    const uri = `file:///mock/document/tiles/${TRAIL_ID}/contours.mbtiles`;
    delete mockFiles[uri];
    useDb(fakeDb());

    const result = await validateMbtiles(TRAIL_ID, 'contours.mbtiles');

    expect(result.ok).toBe(false);
    expect(result.reason).toBe('file does not exist');
    // openDatabaseAsync would CREATE an empty (crash-inducing) sqlite db here.
    expect(mockOpenDatabaseAsync).not.toHaveBeenCalled();
    expect(mockFiles[uri]).toBeUndefined();
  });

  it('accepts a healthy mbtiles file', async () => {
    useDb(fakeDb());

    const result = await validateMbtiles(TRAIL_ID, 'contours.mbtiles');

    expect(result.ok).toBe(true);
    expect(mockOpenDatabaseAsync).toHaveBeenCalledWith(
      'contours.mbtiles',
      { useNewConnection: true },
      '/mock/document/tiles/aawt',
    );
  });

  it('accepts a file with tiles but no zoom metadata (MapLibre derives zooms from tiles)', async () => {
    useDb(fakeDb({ getAllAsync: jest.fn().mockResolvedValue([]) }));

    const result = await validateMbtiles(TRAIL_ID, 'contours.mbtiles');

    expect(result.ok).toBe(true);
  });

  it('rejects an empty tiles table (the AAWT stub that SIGABRTed MapLibre)', async () => {
    // Empty metadata + empty tiles: MapLibre falls back to
    // SELECT MIN(zoom_level) FROM tiles -> NULL -> std::stoi("") -> abort.
    useDb(
      fakeDb({
        getFirstAsync: jest.fn().mockResolvedValue(null),
        getAllAsync: jest.fn().mockResolvedValue([]),
      }),
    );

    const result = await validateMbtiles(TRAIL_ID, 'contours.mbtiles');

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('no tiles');
  });

  it('rejects a corrupt database whose queries throw (the bibbulmun case)', async () => {
    useDb(
      fakeDb({
        getFirstAsync: jest.fn().mockRejectedValue(new Error('database disk image is malformed')),
      }),
    );

    const result = await validateMbtiles(TRAIL_ID, 'contours.mbtiles');

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('malformed');
  });

  it('rejects when the file cannot be opened as a database', async () => {
    mockOpenDatabaseAsync.mockRejectedValue(new Error('file is not a database'));

    const result = await validateMbtiles(TRAIL_ID, 'base.mbtiles');

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('not a database');
  });

  it.each([
    ['empty string', ''],
    ['non-numeric', 'abc'],
    ['float', '9.5'],
  ])(
    'rejects non-integer minzoom metadata (%s) that std::stoi cannot parse',
    async (_label, value) => {
      useDb(
        fakeDb({
          getAllAsync: jest.fn().mockResolvedValue([{ name: 'minzoom', value }]),
        }),
      );

      const result = await validateMbtiles(TRAIL_ID, 'contours.mbtiles');

      expect(result.ok).toBe(false);
      expect(result.reason).toContain('minzoom');
    },
  );

  it('rejects malformed bounds metadata', async () => {
    useDb(
      fakeDb({
        getAllAsync: jest.fn().mockResolvedValue([{ name: 'bounds', value: '1,2,3' }]),
      }),
    );

    const result = await validateMbtiles(TRAIL_ID, 'contours.mbtiles');

    expect(result.ok).toBe(false);
    expect(result.reason).toContain('bounds');
  });

  it('closes the database even when validation fails', async () => {
    const db = fakeDb({
      getFirstAsync: jest.fn().mockRejectedValue(new Error('boom')),
    });
    useDb(db);

    await validateMbtiles(TRAIL_ID, 'base.mbtiles');

    expect(db.closeAsync).toHaveBeenCalled();
  });
});

describe('validateMbtilesCached', () => {
  const TRAIL_ID = 'aawt';
  const fileUri = `file:///mock/document/tiles/${TRAIL_ID}/contours.mbtiles`;

  it('caches results per file size and revalidates when the size changes', async () => {
    mockFiles[fileUri] = { exists: true, size: 1000 };
    useDb(fakeDb());

    const first = await validateMbtilesCached(TRAIL_ID, 'contours.mbtiles');
    const second = await validateMbtilesCached(TRAIL_ID, 'contours.mbtiles');

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(1);

    // A re-download changes the size — the cache entry must not carry over.
    mockFiles[fileUri] = { exists: true, size: 2000 };
    await validateMbtilesCached(TRAIL_ID, 'contours.mbtiles');
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(2);
  });

  it('clearMbtilesValidationCache(trailId) drops only that trail', async () => {
    mockFiles[fileUri] = { exists: true, size: 1000 };
    mockFiles['file:///mock/document/tiles/other/contours.mbtiles'] = { exists: true, size: 500 };
    useDb(fakeDb());

    await validateMbtilesCached(TRAIL_ID, 'contours.mbtiles');
    await validateMbtilesCached('other', 'contours.mbtiles');
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(2);

    clearMbtilesValidationCache(TRAIL_ID);

    await validateMbtilesCached(TRAIL_ID, 'contours.mbtiles'); // revalidates
    await validateMbtilesCached('other', 'contours.mbtiles'); // still cached
    expect(mockOpenDatabaseAsync).toHaveBeenCalledTimes(3);
  });
});

// ---------------------------------------------------------------------------
// downloadTrailTiles — validation of downloaded files
// ---------------------------------------------------------------------------

describe('getTrailTileStatus — corridor packs', () => {
  const dir = 'file:///mock/document/tiles/u_route';

  function writeCorridorManifest(contours: boolean) {
    const files = [{ name: 'base.mbtiles', size: 5000 }];
    if (contours) files.push({ name: 'contours.mbtiles', size: 3000 });
    mockFileContents[`${dir}/manifest.json`] = JSON.stringify({
      trailId: 'u_route',
      version: 'corridor-x',
      files,
      localNames: { 'base.mbtiles': 'base-1.mbtiles', 'contours.mbtiles': 'contours-1.mbtiles' },
      corridor: { bufferKm: 5, sourceVersion: 'x', builtAt: '', contours, tileCount: 10 },
    });
    mockFiles[`${dir}/manifest.json`] = { exists: true, size: 10 };
    mockFiles[`${dir}/base-1.mbtiles`] = { exists: true, size: 5000 };
  }

  it('is complete without contours.mbtiles when the pack is base-only by design', () => {
    writeCorridorManifest(false);
    expect(getTrailTileStatus('u_route').state).toBe('complete');
  });

  it('still needs contours.mbtiles when the corridor recorded some', () => {
    writeCorridorManifest(true);
    expect(getTrailTileStatus('u_route').state).toBe('partial');
  });
});

describe('downloadTrailTiles validation', () => {
  const TRAIL_ID = 'aawt';
  const BASE_URL = 'https://tiles.example.com';

  function fileKey(name: string): string {
    return `file:///mock/document/tiles/${TRAIL_ID}/${name}`;
  }

  const mockDownloadFileAsync = (File as unknown as { downloadFileAsync: jest.Mock })
    .downloadFileAsync;

  beforeEach(() => {
    // No manifest available — files pass the size check at > 1000 bytes.
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch;
    mockDownloadFileAsync.mockImplementation(async (_url: string, dest: { uri: string }) => {
      mockFiles[dest.uri] = { exists: true, size: 5_000_000 };
    });
  });

  it('accepts valid downloads', async () => {
    useDb(fakeDb());

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).resolves.toBeUndefined();

    expect(mockDownloadFileAsync).toHaveBeenCalledTimes(2);
    expect(mockFiles[fileKey('base.mbtiles')]?.exists).toBe(true);
    expect(mockFiles[fileKey('contours.mbtiles')]?.exists).toBe(true);
  });

  it('downloads to a .part file and validates it before renaming it into place', async () => {
    useDb(fakeDb());
    /** Order of interesting events, to prove validate-then-rename. */
    const events: string[] = [];
    mockDownloadFileAsync.mockImplementation(async (_url: string, dest: { uri: string }) => {
      // Every download must target a staging path, never the live file.
      expect(dest.uri.endsWith('.part')).toBe(true);
      mockFiles[dest.uri] = { exists: true, size: 5_000_000 };
      events.push(`download:${dest.uri.split('/').pop()}`);
    });
    mockOpenDatabaseAsync.mockImplementation(async (name: string) => {
      events.push(`validate:${name}`);
      return fakeDb() as never;
    });

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(events).toEqual([
      'download:base.mbtiles.part',
      'validate:base.mbtiles.part',
      'download:contours.mbtiles.part',
      'validate:contours.mbtiles.part',
    ]);

    // Staging files are gone; the final files are in place.
    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('contours.mbtiles.part')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('base.mbtiles')]?.exists).toBe(true);
    expect(mockFiles[fileKey('contours.mbtiles')]?.exists).toBe(true);
  });

  it('honours a cancel that arrives while the last file downloads', async () => {
    useDb(fakeDb());
    const signal = { cancelled: false };
    mockDownloadFileAsync.mockImplementation(async (_url: string, dest: { uri: string }) => {
      mockFiles[dest.uri] = { exists: true, size: 5_000_000 };
      // The hiker taps Cancel while contours (the last file) is in flight.
      if (dest.uri.endsWith('contours.mbtiles.part')) signal.cancelled = true;
    });

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL, { signal })).rejects.toThrow('Cancelled');

    // Nothing promoted, nothing staged left behind.
    expect(mockFiles[fileKey('base.mbtiles')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('contours.mbtiles')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('contours.mbtiles.part')]?.exists).toBeFalsy();
  });

  it('treats a file aborted mid-flight by a cancel as cancelled, not failed', async () => {
    useDb(fakeDb());
    const signal = { cancelled: false };
    const controller = new AbortController();
    const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
    mockDownloadFileAsync.mockImplementation(
      async (_url: string, dest: { uri: string }, opts: { signal?: AbortSignal }) => {
        // Android streams into the destination, so a partial file is there.
        mockFiles[dest.uri] = { exists: true, size: 128 };
        expect(opts.signal).toBe(controller.signal);
        // The hiker taps Cancel: the store flips the flag and aborts.
        signal.cancelled = true;
        controller.abort();
        throw new Error('AbortError');
      },
    );

    await expect(
      downloadTrailTiles(TRAIL_ID, BASE_URL, { signal, abortSignal: controller.signal }),
    ).rejects.toThrow('Cancelled');

    expect(mockDownloadFileAsync).toHaveBeenCalledTimes(1);
    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBeFalsy();
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('reports progress within a file, thinned, then each file done', async () => {
    useDb(fakeDb());
    const seen: { done: boolean; bytesDownloaded: number }[] = [];
    mockDownloadFileAsync.mockImplementation(
      async (
        _url: string,
        dest: { uri: string },
        opts: { onProgress?: (p: { bytesWritten: number; totalBytes: number }) => void },
      ) => {
        // No manifest: the step is 1 MB, so 10 kB chunks are thinned out.
        for (let b = 10_000; b <= 5_000_000; b += 10_000) {
          opts.onProgress?.({ bytesWritten: b, totalBytes: 5_000_000 });
        }
        mockFiles[dest.uri] = { exists: true, size: 5_000_000 };
      },
    );

    await downloadTrailTiles(TRAIL_ID, BASE_URL, {
      onProgress: ({ done, bytesDownloaded }) => seen.push({ done, bytesDownloaded }),
    });

    const base = seen.slice(0, seen.findIndex((p) => p.done) + 1);
    expect(base.filter((p) => !p.done).map((p) => p.bytesDownloaded)).toEqual([
      1_000_000, 2_000_000, 3_000_000, 4_000_000, 5_000_000,
    ]);
    expect(base.at(-1)).toEqual({ done: true, bytesDownloaded: 5_000_000 });
    // The second file counts on from the first.
    expect(seen.filter((p) => !p.done).at(-1)?.bytesDownloaded).toBe(10_000_000);
    expect(seen.at(-1)).toEqual({ done: true, bytesDownloaded: 10_000_000 });
  });

  it('never creates the final file and cleans up .part when validation fails', async () => {
    useDb(fakeDb({ getFirstAsync: jest.fn().mockResolvedValue(null) }));

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toThrow(
      /not a usable tile database/,
    );

    expect(mockFiles[fileKey('base.mbtiles')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('contours.mbtiles.part')]?.exists).toBeFalsy();
  });

  it('cleans up .part files when the network download itself fails', async () => {
    useDb(fakeDb());
    mockDownloadFileAsync
      .mockImplementationOnce(async (_url: string, dest: { uri: string }) => {
        mockFiles[dest.uri] = { exists: true, size: 5_000_000 };
      })
      .mockImplementationOnce(async (_url: string, dest: { uri: string }) => {
        // Android streams into the destination, so a partial file can remain.
        mockFiles[dest.uri] = { exists: true, size: 128 };
        throw new Error('network died');
      });

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toThrow(/network died/);

    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('contours.mbtiles.part')]?.exists).toBeFalsy();
    // The first file was validated but never promoted — nothing half-installed.
    expect(mockFiles[fileKey('base.mbtiles')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('contours.mbtiles')]?.exists).toBeFalsy();
  });

  it('removes stray .part files left by an earlier interrupted run', async () => {
    useDb(fakeDb());
    // Both real files are already valid, so nothing is downloaded this run —
    // the strays can only disappear via the up-front sweep.
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: 5_000_000 };
    mockFiles[fileKey('base.mbtiles.part')] = { exists: true, size: 42 };
    mockFiles[fileKey('contours.mbtiles.part')] = { exists: true, size: 42 };

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(mockDownloadFileAsync).not.toHaveBeenCalled();
    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBe(false);
    expect(mockFiles[fileKey('contours.mbtiles.part')]?.exists).toBe(false);
  });

  it('ignores .part files in getTrailTileStatus size accounting', () => {
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 3_000_000 };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: 1_000_000 };
    mockFiles[fileKey('base.mbtiles.part')] = { exists: true, size: 999_999 };

    const status = getTrailTileStatus(TRAIL_ID);

    expect(status.totalSizeBytes).toBe(4_000_000);
    expect(status.state).toBe('complete');
    expect(status.files.map((f) => f.name)).toEqual(['base.mbtiles', 'contours.mbtiles']);
  });

  it('re-downloads an existing file that matches size but fails validation', async () => {
    // Simulates the pre-fix bad file already on disk: size matches, content bad.
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: 5_000_000 };

    const invalid = fakeDb({ getFirstAsync: jest.fn().mockResolvedValue(null) });
    const valid = fakeDb();
    mockOpenDatabaseAsync
      .mockResolvedValueOnce(invalid as never) // skip-branch check on existing base
      .mockResolvedValue(valid as never); // post-download checks

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).resolves.toBeUndefined();

    // base.mbtiles was re-downloaded despite its size matching
    const baseDownloads = mockDownloadFileAsync.mock.calls.filter((call: unknown[]) =>
      (call[0] as string).includes('base.mbtiles'),
    );
    expect(baseDownloads).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// downloadTrailTiles — atomic updates (manifest promotion is deferred)
// ---------------------------------------------------------------------------

describe('downloadTrailTiles atomic updates', () => {
  const TRAIL_ID = 'bibbulmun';
  const BASE_URL = 'https://tiles.example.com';

  const OLD_SIZES = { base: 5_000_000, contours: 2_000_000 };
  const NEW_SIZES = { base: 6_000_000, contours: 3_000_000 };

  function fileKey(name: string): string {
    return `file:///mock/document/tiles/${TRAIL_ID}/${name}`;
  }

  function makeManifest(sizes: { base: number; contours: number }, version: string) {
    return {
      trailId: TRAIL_ID,
      version,
      files: [
        { name: 'base.mbtiles', size: sizes.base, sha256: 'a' },
        { name: 'contours.mbtiles', size: sizes.contours, sha256: 'b' },
      ],
      totalSize: sizes.base + sizes.contours,
      bounds: [0, 0, 0, 0],
      zoomRange: [8, 14],
    };
  }

  /** Put a working v1 pack (files + manifest) on the mock filesystem. */
  function installOldPack() {
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: OLD_SIZES.base };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: OLD_SIZES.contours };
    const manifestJson = JSON.stringify(makeManifest(OLD_SIZES, 'v1'));
    mockFiles[fileKey('manifest.json')] = { exists: true, size: manifestJson.length };
    mockFileContents[fileKey('manifest.json')] = manifestJson;
  }

  /** Serve a v2 manifest with larger files from the network. */
  function serveNewManifest() {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => makeManifest(NEW_SIZES, 'v2'),
    }) as unknown as typeof fetch;
  }

  const mockDownloadFileAsync = (File as unknown as { downloadFileAsync: jest.Mock })
    .downloadFileAsync;

  beforeEach(() => {
    serveNewManifest();
    useDb(fakeDb());
  });

  it('leaves the old manifest and files intact when an update fails mid-way', async () => {
    installOldPack();
    mockDownloadFileAsync
      .mockImplementationOnce(async (_url: string, dest: { uri: string }) => {
        mockFiles[dest.uri] = { exists: true, size: NEW_SIZES.base };
      })
      .mockImplementationOnce(async () => {
        throw new Error('connection reset');
      });

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toThrow(/connection reset/);

    // Old files untouched at their old sizes.
    expect(mockFiles[fileKey('base.mbtiles')]).toEqual({
      exists: true,
      size: OLD_SIZES.base,
    });
    expect(mockFiles[fileKey('contours.mbtiles')]).toEqual({
      exists: true,
      size: OLD_SIZES.contours,
    });

    // Old manifest untouched — still v1 with the old sizes.
    const manifest = JSON.parse(mockFileContents[fileKey('manifest.json')]);
    expect(manifest.version).toBe('v1');
    expect(manifest.files[0].size).toBe(OLD_SIZES.base);

    // Staging files cleaned up.
    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('contours.mbtiles.part')]?.exists).toBeFalsy();

    // The previously working pack still reports as usable.
    const status = getTrailTileStatus(TRAIL_ID);
    expect(status.state).toBe('complete');
    expect(status.complete).toBe(true);
    expect(status.version).toBe('v1');
  });

  it('leaves the old pack intact when a downloaded update file fails validation', async () => {
    installOldPack();
    mockDownloadFileAsync.mockImplementation(async (_url: string, dest: { uri: string }) => {
      mockFiles[dest.uri] = { exists: true, size: NEW_SIZES.base };
    });
    // Existing files pass the skip-branch check; the .part files do not.
    mockOpenDatabaseAsync.mockImplementation(
      async (name: string) =>
        (name.endsWith('.part')
          ? fakeDb({ getFirstAsync: jest.fn().mockResolvedValue(null) })
          : fakeDb()) as never,
    );

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toThrow(
      /not a usable tile database/,
    );

    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
    expect(JSON.parse(mockFileContents[fileKey('manifest.json')]).version).toBe('v1');
    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBeFalsy();
  });

  it('promotes the new manifest only after every file is installed', async () => {
    installOldPack();
    /** manifest.json content observed at the start of each file download. */
    const manifestDuringDownload: string[] = [];
    mockDownloadFileAsync.mockImplementation(async (_url: string, dest: { uri: string }) => {
      manifestDuringDownload.push(JSON.parse(mockFileContents[fileKey('manifest.json')]).version);
      const size = dest.uri.includes('base') ? NEW_SIZES.base : NEW_SIZES.contours;
      mockFiles[dest.uri] = { exists: true, size };
    });

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    // The old manifest was still the one on disk throughout the download.
    expect(manifestDuringDownload).toEqual(['v1', 'v1']);

    // Only at the end is the new manifest promoted.
    const manifest = JSON.parse(mockFileContents[fileKey('manifest.json')]);
    expect(manifest.version).toBe('v2');

    // The replaced files land on new paths (see the #45 tests below), and the
    // manifest is what says which.
    const live = packFileNames(TRAIL_ID);
    expect(mockFiles[fileKey(live['base.mbtiles']!)]).toEqual({
      exists: true,
      size: NEW_SIZES.base,
    });
    expect(mockFiles[fileKey(live['contours.mbtiles']!)]).toEqual({
      exists: true,
      size: NEW_SIZES.contours,
    });

    const status = getTrailTileStatus(TRAIL_ID);
    expect(status.state).toBe('complete');
    expect(status.version).toBe('v2');
  });

  it('still writes the manifest up-front for a fresh download (interruption detectable)', async () => {
    // No pre-existing pack.
    mockDownloadFileAsync.mockImplementation(async () => {
      // Manifest must already be on disk before the first byte lands, so an
      // app kill here leaves a detectable 'partial' rather than a bare dir.
      expect(JSON.parse(mockFileContents[fileKey('manifest.json')]).version).toBe('v2');
      throw new Error('killed');
    });

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toThrow(/killed/);

    expect(mockFileContents[fileKey('manifest.json')]).toBeDefined();
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('absent');
  });
});

// ---------------------------------------------------------------------------
// downloadTrailTiles — MD5 integrity + content-addressed remote keys
// ---------------------------------------------------------------------------

describe('downloadTrailTiles integrity verification', () => {
  const TRAIL_ID = 'heysen';
  const BASE_URL = 'https://tiles.example.com';

  const SIZES = { 'base.mbtiles': 6_000_000, 'contours.mbtiles': 3_000_000 } as const;
  const MD5 = {
    'base.mbtiles': '58ce65fc42901111111111111111ffff',
    'contours.mbtiles': '9ab0f13c77b02222222222222222ffff',
  } as const;
  const KEYS = {
    'base.mbtiles': 'base.58ce65fc4290.mbtiles',
    'contours.mbtiles': 'contours.9ab0f13c77b0.mbtiles',
  } as const;

  type TileName = keyof typeof SIZES;
  const NAMES: TileName[] = ['base.mbtiles', 'contours.mbtiles'];

  function fileKey(name: string): string {
    return `file:///mock/document/tiles/${TRAIL_ID}/${name}`;
  }

  /** Manifest served by the fake network. `md5`/`key` are opt-out for legacy. */
  function makeManifest({
    md5 = true,
    key = true,
    version = 'v2',
  }: { md5?: boolean; key?: boolean; version?: string } = {}) {
    return {
      trailId: TRAIL_ID,
      version,
      files: NAMES.map((name) => ({
        name,
        size: SIZES[name],
        sha256: `sha-${name}`,
        ...(md5 ? { md5: MD5[name] } : {}),
        ...(key ? { key: KEYS[name] } : {}),
      })),
      totalSize: SIZES['base.mbtiles'] + SIZES['contours.mbtiles'],
      bounds: [0, 0, 0, 0],
      zoomRange: [8, 14],
    };
  }

  function serve(manifest: object) {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => manifest,
    }) as unknown as typeof fetch;
  }

  const mockDownloadFileAsync = (File as unknown as { downloadFileAsync: jest.Mock })
    .downloadFileAsync;

  /** Land each .part at its manifest size, with a caller-chosen digest. */
  function landDownloads(md5For: (name: TileName) => string | null) {
    mockDownloadFileAsync.mockImplementation(async (_url: string, dest: { uri: string }) => {
      const name = (dest.uri.split('/').pop() ?? '').replace('.part', '') as TileName;
      mockFiles[dest.uri] = { exists: true, size: SIZES[name], md5: md5For(name) };
    });
  }

  /** Remote object names the downloader actually requested. */
  function requestedObjects(): string[] {
    return mockDownloadFileAsync.mock.calls.map(
      (call: unknown[]) => (call[0] as string).split('/').pop() ?? '',
    );
  }

  beforeEach(() => {
    serve(makeManifest());
    useDb(fakeDb());
    landDownloads((name) => MD5[name]);
    mockDigestCalls.length = 0;
  });

  /** The file names `File.digest` was asked to hash, with the algorithm. */
  function digested(): string[] {
    return mockDigestCalls.map(({ uri, algorithm }) => `${uri.split('/').pop()}:${algorithm}`);
  }

  it('fetches the content-addressed key but stores the file under a local name', async () => {
    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(requestedObjects()).toEqual([KEYS['base.mbtiles'], KEYS['contours.mbtiles']]);
    // The remote key never reaches the disk: on-device names are the logical
    // ones plus a local generation suffix.
    const live = packFileNames(TRAIL_ID);
    expect(live['base.mbtiles']).toBe('base-1.mbtiles');
    expect(mockFiles[fileKey(live['base.mbtiles']!)]?.exists).toBe(true);
    expect(mockFiles[fileKey(live['contours.mbtiles']!)]?.exists).toBe(true);
  });

  it('accepts downloads whose MD5 matches the manifest', async () => {
    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).resolves.toBeUndefined();

    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
    expect(getTrailTileStatus(TRAIL_ID).version).toBe('v2');
    // Each staged file is hashed with File.digest('MD5') before promotion.
    expect(digested()).toEqual(['base.mbtiles.part:MD5', 'contours.mbtiles.part:MD5']);
  });

  it('compares the digest case-insensitively', async () => {
    landDownloads((name) => MD5[name].toUpperCase());

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).resolves.toBeUndefined();

    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
  });

  it('rejects a download whose MD5 does not match, leaving the old pack intact', async () => {
    // A working v1 pack is on disk; the v2 download arrives corrupted but at
    // exactly the advertised size, so only the digest can catch it.
    const OLD = { base: 5_000_000, contours: 2_000_000 };
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: OLD.base };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: OLD.contours };
    const oldManifest = JSON.stringify({
      trailId: TRAIL_ID,
      version: 'v1',
      files: [
        { name: 'base.mbtiles', size: OLD.base, sha256: 'a' },
        { name: 'contours.mbtiles', size: OLD.contours, sha256: 'b' },
      ],
      totalSize: OLD.base + OLD.contours,
      bounds: [0, 0, 0, 0],
      zoomRange: [8, 14],
    });
    mockFiles[fileKey('manifest.json')] = { exists: true, size: oldManifest.length };
    mockFileContents[fileKey('manifest.json')] = oldManifest;

    landDownloads(() => 'deadbeefdeadbeefdeadbeefdeadbeef');
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toThrow(
      'Checksum mismatch for base.mbtiles: expected MD5 58ce65fc42901111111111111111ffff, got deadbeefdeadbeefdeadbeefdeadbeef',
    );
    error.mockRestore();
    // The old file is the wrong size for v2, so it is replaced without being
    // hashed; the corrupt .part is hashed, and its mismatch stops the run
    // before contours is fetched.
    expect(digested()).toEqual(['base.mbtiles.part:MD5']);

    // Old files, old manifest, no staging leftovers.
    expect(mockFiles[fileKey('base.mbtiles')]).toEqual({ exists: true, size: OLD.base });
    expect(mockFiles[fileKey('contours.mbtiles')]).toEqual({
      exists: true,
      size: OLD.contours,
    });
    expect(JSON.parse(mockFileContents[fileKey('manifest.json')]).version).toBe('v1');
    expect(mockFiles[fileKey('base.mbtiles.part')]?.exists).toBeFalsy();
    expect(mockFiles[fileKey('contours.mbtiles.part')]?.exists).toBeFalsy();
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
    expect(getTrailTileStatus(TRAIL_ID).version).toBe('v1');
  });

  it('downloads legacy manifests (no md5, no key) from the plain file name', async () => {
    serve(makeManifest({ md5: false, key: false }));
    // Digest is irrelevant: with nothing to compare against, size + structure
    // remain the only gate, exactly as before content addressing.
    landDownloads(() => 'whatever-the-platform-says');

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).resolves.toBeUndefined();

    expect(requestedObjects()).toEqual(['base.mbtiles', 'contours.mbtiles']);
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
    // Nothing to compare against, so nothing is hashed.
    expect(digested()).toEqual([]);
  });

  it('accepts the download when the platform cannot produce an MD5', async () => {
    // The mock's digest rejects for these files, as the native one does for a
    // file it cannot read; that is a skipped check, not a failed download.
    landDownloads(() => null);
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).resolves.toBeUndefined();

    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('re-downloads an existing file whose MD5 does not match the manifest', async () => {
    // Right size, valid sqlite, wrong bytes — the case the user hits
    // "Re-download" for. Skipping it would make the repair a no-op.
    mockFiles[fileKey('base.mbtiles')] = {
      exists: true,
      size: SIZES['base.mbtiles'],
      md5: 'deadbeefdeadbeefdeadbeefdeadbeef',
    };

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(requestedObjects()).toContain(KEYS['base.mbtiles']);
    const live = packFileNames(TRAIL_ID);
    expect(mockFiles[fileKey(live['base.mbtiles']!)]?.md5).toBe(MD5['base.mbtiles']);
    // The existing file was hashed and found wrong, then its replacement hashed.
    expect(digested().slice(0, 2)).toEqual(['base.mbtiles:MD5', 'base.mbtiles.part:MD5']);
  });

  it('keeps an existing file whose digest cannot be read, on size and structure', async () => {
    // An unreadable digest is "skipped", as the old null md5 was: a right-sized,
    // valid file is kept rather than fetched again.
    for (const name of NAMES) {
      mockFiles[fileKey(name)] = { exists: true, size: SIZES[name], md5: null };
    }

    resetDigestWarningForTests();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(mockDownloadFileAsync).not.toHaveBeenCalled();
    expect(digested()).toEqual(['base.mbtiles:MD5', 'contours.mbtiles:MD5']);
    // Said once per session, not once per file, so a device that never
    // verifies shows up in its logs without flooding them.
    const skipped = warn.mock.calls.filter((c) =>
      String(c[0]).includes('no MD5 could be read for the existing'),
    );
    expect(skipped).toHaveLength(1);
    await downloadTrailTiles(TRAIL_ID, BASE_URL);
    expect(
      warn.mock.calls.filter((c) => String(c[0]).includes('no MD5 could be read for the existing')),
    ).toHaveLength(skipped.length);
    warn.mockRestore();
  });

  it('skips an existing file whose MD5 already matches the manifest', async () => {
    for (const name of NAMES) {
      mockFiles[fileKey(name)] = { exists: true, size: SIZES[name], md5: MD5[name] };
    }

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(mockDownloadFileAsync).not.toHaveBeenCalled();
    expect(getTrailTileStatus(TRAIL_ID).version).toBe('v2');
  });
});

// ---------------------------------------------------------------------------
// Pack file generations — the fix for #45 (stale native mbtiles handle)
// ---------------------------------------------------------------------------

describe('an interrupted download carries on', () => {
  const TRAIL_ID = 'cdt';
  const BASE_URL = 'https://tiles.example.com';
  const SIZES: Record<string, number> = { 'base.mbtiles': 300, 'contours.mbtiles': 1600 };
  const MD5: Record<string, string> = { 'base.mbtiles': 'aa11', 'contours.mbtiles': 'bb22' };
  const part = (name: string) => `file:///mock/document/tiles/${TRAIL_ID}/${name}.part`;
  const download = (File as unknown as { downloadFileAsync: jest.Mock }).downloadFileAsync;
  const fromSavable = (DownloadTask as unknown as { fromSavable: jest.Mock }).fromSavable;
  const paths = Paths as unknown as { availableDiskSpace: number };
  const realOS = Platform.OS;
  let errors: jest.SpyInstance;

  function serve(md5 = MD5) {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        trailId: TRAIL_ID,
        version: 'v1',
        files: Object.keys(SIZES).map((name) => ({ name, size: SIZES[name], md5: md5[name] })),
        totalSize: 1900,
        bounds: [0, 0, 0, 0],
        zoomRange: [8, 14],
      }),
    }) as unknown as typeof fetch;
  }

  const land = async (_url: string, dest: { uri: string }) => {
    const name = dest.uri.split('/').pop()!.replace('.part', '');
    mockFiles[dest.uri] = { exists: true, size: SIZES[name], md5: MD5[name] };
  };

  /** Base arrives; the connection drops 1000 bytes into the contours. */
  async function interrupt() {
    download.mockImplementationOnce(land).mockImplementationOnce(async (_u, dest) => {
      mockFiles[dest.uri] = { exists: true, size: 1000 };
      throw new Error('Unable to resolve host');
    });
    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toMatchObject({ kind: 'network' });
  }

  beforeEach(() => {
    Platform.OS = 'android';
    paths.availableDiskSpace = 1e12;
    serve();
    useDb(fakeDb());
    download.mockReset().mockImplementation(land);
    fromSavable.mockReset().mockImplementation(({ fileUri }: { fileUri: string }) => ({
      resumeAsync: async () => {
        await land('', { uri: fileUri });
        return {};
      },
    }));
    errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    Platform.OS = realOS;
    paths.availableDiskSpace = 1e12;
    errors.mockRestore();
  });

  it('keeps what arrived, and fetches only the rest next time', async () => {
    await interrupt();
    expect(keptDownloadBytes(TRAIL_ID)).toBe(1300);

    download.mockClear();
    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(download).not.toHaveBeenCalled();
    expect(fromSavable).toHaveBeenCalledTimes(1);
    expect(fromSavable.mock.calls[0][0]).toMatchObject({
      url: `${BASE_URL}/${TRAIL_ID}/contours.mbtiles`,
      resumeData: '1000',
    });
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
    expect(keptDownloadBytes(TRAIL_ID)).toBe(0);
  });

  it('on iOS keeps the whole files and starts the broken one again', async () => {
    Platform.OS = 'ios';
    await interrupt();
    download.mockClear();
    await downloadTrailTiles(TRAIL_ID, BASE_URL);
    expect(fromSavable).not.toHaveBeenCalled();
    expect(download.mock.calls.map((c) => c[0])).toEqual([
      `${BASE_URL}/${TRAIL_ID}/contours.mbtiles`,
    ]);
  });

  it('throws away what belongs to an older version of the pack', async () => {
    await interrupt();
    serve({ ...MD5, 'contours.mbtiles': 'cc33' });
    download.mockReset().mockImplementation(async (_u, dest) => {
      mockFiles[dest.uri] = { exists: true, size: 1600, md5: 'cc33' };
    });
    await downloadTrailTiles(TRAIL_ID, BASE_URL);
    expect(fromSavable).not.toHaveBeenCalled();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it('discards a resumed file that fails its checksum', async () => {
    await interrupt();
    fromSavable.mockImplementation(({ fileUri }: { fileUri: string }) => ({
      resumeAsync: async () => {
        mockFiles[fileUri] = { exists: true, size: 1600, md5: 'bad' };
      },
    }));
    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toMatchObject({ kind: 'damaged' });
    expect(mockFiles[part('contours.mbtiles')]?.exists).toBe(false);
    expect(keptDownloadBytes(TRAIL_ID)).toBe(300);
  });

  it('keeps it all when there is no signal for the manifest', async () => {
    await interrupt();
    global.fetch = jest.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch;
    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toMatchObject({ kind: 'network' });
    expect(keptDownloadBytes(TRAIL_ID)).toBe(1300);
  });

  it('refuses a pack the phone has no room for before fetching it', async () => {
    paths.availableDiskSpace = 1000;
    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toMatchObject({
      kind: 'space',
      space: { neededBytes: 1900, freeBytes: 1000 },
    });
    expect(download).not.toHaveBeenCalled();
  });

  it('gives up on a manifest request that never answers', async () => {
    await interrupt();
    global.fetch = jest.fn(() => new Promise(() => {})) as unknown as typeof fetch;
    jest.useFakeTimers();
    try {
      const outcome = expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).rejects.toMatchObject({
        kind: 'network',
      });
      await jest.advanceTimersByTimeAsync(MANIFEST_TIMEOUT_MS);
      await outcome;
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('tile file name generations', () => {
  it('appends a generation, then counts up', () => {
    expect(nextTileFileName('base.mbtiles')).toBe('base-1.mbtiles');
    expect(nextTileFileName('base-1.mbtiles')).toBe('base-2.mbtiles');
    expect(nextTileFileName('base-9.mbtiles')).toBe('base-10.mbtiles');
    expect(nextTileFileName('contours.mbtiles')).toBe('contours-1.mbtiles');
  });

  it('recognises every generation of a tile file, and nothing else', () => {
    expect(isTileFileName('base.mbtiles')).toBe(true);
    expect(isTileFileName('base-7.mbtiles')).toBe(true);
    expect(isTileFileName('contours-12.mbtiles')).toBe(true);

    // Neither the manifest nor in-flight staging files may be swept.
    expect(isTileFileName('manifest.json')).toBe(false);
    expect(isTileFileName('base.mbtiles.part')).toBe(false);
    expect(isTileFileName('base-1.mbtiles.part')).toBe(false);
    expect(isTileFileName('basemap.mbtiles')).toBe(false);
    expect(isTileFileName('base-x.mbtiles')).toBe(false);
  });
});

describe('offline pack generations (#45)', () => {
  const TRAIL_ID = 'cape-to-cape';
  const BASE_URL = 'https://tiles.example.com';
  const GLYPHS_PATH = '/mock/document/fonts';
  const SIZES: Record<TileFileName, number> = {
    'base.mbtiles': 5_000_000,
    'contours.mbtiles': 2_000_000,
    'canopy.mbtiles': 1_000_000,
  };

  function fileKey(name: string): string {
    return `file:///mock/document/tiles/${TRAIL_ID}/${name}`;
  }

  function makeManifest(localNames?: Record<string, string>) {
    return {
      trailId: TRAIL_ID,
      version: 'v1',
      files: [
        { name: 'base.mbtiles', size: SIZES['base.mbtiles'], sha256: 'a' },
        { name: 'contours.mbtiles', size: SIZES['contours.mbtiles'], sha256: 'b' },
      ],
      totalSize: SIZES['base.mbtiles'] + SIZES['contours.mbtiles'],
      bounds: [0, 0, 0, 0],
      zoomRange: [8, 14],
      ...(localNames ? { localNames } : {}),
    };
  }

  /** Put a complete pack on the mock filesystem under the given disk names. */
  function installPack(localNames?: Partial<Record<TileFileName, string>>) {
    for (const name of ['base.mbtiles', 'contours.mbtiles'] as TileFileName[]) {
      mockFiles[fileKey(localNames?.[name] ?? name)] = { exists: true, size: SIZES[name] };
    }
    const json = JSON.stringify(makeManifest(localNames));
    mockFiles[fileKey('manifest.json')] = { exists: true, size: json.length };
    mockFileContents[fileKey('manifest.json')] = json;
  }

  /** The path in the style's basemap mbtiles:// URL. */
  function basemapUrl(): string {
    const style = buildOfflineStyle(TRAIL_ID, GLYPHS_PATH) as {
      sources: Record<string, { url: string }>;
    };
    return style.sources.base.url;
  }

  function contourUrl(): string {
    const style = buildOfflineStyle(TRAIL_ID, GLYPHS_PATH) as {
      sources: Record<string, { url: string }>;
    };
    return style.sources.contour.url;
  }

  const mockDownloadFileAsync = (File as unknown as { downloadFileAsync: jest.Mock })
    .downloadFileAsync;

  beforeEach(() => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => makeManifest(),
    }) as unknown as typeof fetch;
    mockDownloadFileAsync.mockImplementation(async (_url: string, dest: { uri: string }) => {
      const logical = (dest.uri.split('/').pop() ?? '').replace('.part', '') as TileFileName;
      mockFiles[dest.uri] = { exists: true, size: SIZES[logical] };
    });
  });

  // ----- back-compat: packs already on devices -----

  it('uses the plain names for a legacy pack whose manifest names no generation', () => {
    installPack();
    useDb(fakeDb());

    expect(packFileNames(TRAIL_ID)).toEqual({
      'base.mbtiles': 'base.mbtiles',
      'contours.mbtiles': 'contours.mbtiles',
      'canopy.mbtiles': 'canopy.mbtiles',
    });
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
    expect(basemapUrl()).toBe(`mbtiles:///mock/document/tiles/${TRAIL_ID}/base.mbtiles`);
    expect(contourUrl()).toBe(`mbtiles:///mock/document/tiles/${TRAIL_ID}/contours.mbtiles`);
  });

  it('validates a legacy pack under its plain name (no re-download needed)', async () => {
    installPack();
    useDb(fakeDb());

    await expect(validateMbtilesCached(TRAIL_ID, 'base.mbtiles')).resolves.toEqual({ ok: true });
    expect(mockOpenDatabaseAsync).toHaveBeenCalledWith(
      'base.mbtiles',
      { useNewConnection: true },
      `/mock/document/tiles/${TRAIL_ID}`,
    );
  });

  it('reads a generation-named pack straight from the manifest', async () => {
    installPack({ 'base.mbtiles': 'base-3.mbtiles', 'contours.mbtiles': 'contours-3.mbtiles' });
    useDb(fakeDb());

    const status = getTrailTileStatus(TRAIL_ID);
    expect(status.state).toBe('complete');
    // The logical names stay the vocabulary of status, progress and the UI.
    expect(status.files.map((f) => f.name)).toEqual(['base.mbtiles', 'contours.mbtiles']);
    expect(status.totalSizeBytes).toBe(SIZES['base.mbtiles'] + SIZES['contours.mbtiles']);

    expect(basemapUrl()).toBe(`mbtiles:///mock/document/tiles/${TRAIL_ID}/base-3.mbtiles`);
    await validateMbtilesCached(TRAIL_ID, 'base.mbtiles');
    expect(mockOpenDatabaseAsync).toHaveBeenCalledWith(
      'base-3.mbtiles',
      { useNewConnection: true },
      `/mock/document/tiles/${TRAIL_ID}`,
    );
  });

  // ----- the bug: a repair re-download must change the native path -----

  it('gives the basemap a URL the process has never opened after a re-download', async () => {
    // The issue's repro: base.mbtiles is damaged in place, so the banner offers
    // "Re-download" and the server manifest has not changed. contours is fine.
    installPack();
    mockOpenDatabaseAsync.mockImplementation(
      async (name: string) =>
        (name === 'base.mbtiles'
          ? fakeDb({ getFirstAsync: jest.fn().mockResolvedValue(null) })
          : fakeDb()) as never,
    );

    const before = basemapUrl();
    expect(before).toContain('/base.mbtiles');

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    const after = basemapUrl();
    expect(after).not.toBe(before);
    expect(after).toBe(`mbtiles:///mock/document/tiles/${TRAIL_ID}/base-1.mbtiles`);
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');

    // contours was never replaced, so its handle is still good and its path
    // must not churn — a needless remount of a healthy source helps nobody.
    expect(contourUrl()).toBe(`mbtiles:///mock/document/tiles/${TRAIL_ID}/contours.mbtiles`);
  });

  it('sweeps the superseded generation once the new manifest is on disk', async () => {
    installPack();
    mockOpenDatabaseAsync.mockImplementation(
      async (name: string) =>
        (name === 'base.mbtiles'
          ? fakeDb({ getFirstAsync: jest.fn().mockResolvedValue(null) })
          : fakeDb()) as never,
    );

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    // The old basemap — hundreds of MB on a real device — is gone; the live
    // generation and the untouched contours file remain.
    expect(mockFiles[fileKey('base.mbtiles')]?.exists).toBe(false);
    expect(mockFiles[fileKey('base-1.mbtiles')]?.exists).toBe(true);
    expect(mockFiles[fileKey('contours.mbtiles')]?.exists).toBe(true);
    expect(mockFileContents[fileKey('manifest.json')]).toBeDefined();
  });

  it('keeps counting up across successive re-downloads', async () => {
    installPack({ 'base.mbtiles': 'base-1.mbtiles', 'contours.mbtiles': 'contours-1.mbtiles' });
    mockOpenDatabaseAsync.mockImplementation(
      async (name: string) =>
        (name === 'base-1.mbtiles'
          ? fakeDb({ getFirstAsync: jest.fn().mockResolvedValue(null) })
          : fakeDb()) as never,
    );

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(packFileNames(TRAIL_ID)['base.mbtiles']).toBe('base-2.mbtiles');
    expect(mockFiles[fileKey('base-1.mbtiles')]?.exists).toBe(false);
  });

  it('still records the new name when the manifest fetch fails', async () => {
    // Repairing a damaged pack while the manifest request 404s or times out:
    // the stored manifest is the only place the new name can be recorded, so it
    // is rewritten in place rather than the file being promoted over the path
    // MapLibre has open.
    installPack();
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch;
    mockOpenDatabaseAsync.mockImplementation(
      async (name: string) =>
        (name === 'base.mbtiles'
          ? fakeDb({ getFirstAsync: jest.fn().mockResolvedValue(null) })
          : fakeDb()) as never,
    );

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    const manifest = JSON.parse(mockFileContents[fileKey('manifest.json')]);
    expect(manifest.version).toBe('v1');
    expect(manifest.localNames['base.mbtiles']).toBe('base-1.mbtiles');
    expect(basemapUrl()).toContain('/base-1.mbtiles');
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
  });

  it('keeps a healthy file when repairing a partial versioned pack', async () => {
    // Only contours is broken. Repairing must not re-fetch the basemap just
    // because the pack is 'partial' — that is hundreds of megabytes.
    installPack({ 'base.mbtiles': 'base-1.mbtiles', 'contours.mbtiles': 'contours-1.mbtiles' });
    delete mockFiles[fileKey('contours-1.mbtiles')];
    useDb(fakeDb());

    expect(getTrailTileStatus(TRAIL_ID).state).toBe('partial');

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(mockDownloadFileAsync.mock.calls.map((call: unknown[]) => call[0] as string)).toEqual([
      `${BASE_URL}/${TRAIL_ID}/contours.mbtiles`,
    ]);
    expect(packFileNames(TRAIL_ID)).toEqual({
      'canopy.mbtiles': 'canopy.mbtiles',
      'base.mbtiles': 'base-1.mbtiles',
      'contours.mbtiles': 'contours-2.mbtiles',
    });
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
  });

  it('records the on-disk names in the manifest for a fresh download', async () => {
    useDb(fakeDb());

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    // Even a first download names its files: deleting a pack and downloading it
    // again in the same session hits the same path-keyed native cache.
    const manifest = JSON.parse(mockFileContents[fileKey('manifest.json')]);
    expect(manifest.localNames).toEqual({
      'base.mbtiles': 'base-1.mbtiles',
      'contours.mbtiles': 'contours-1.mbtiles',
    });
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
  });
});

describe('manifestUrl', () => {
  it('adds a per-minute query string, so the edge cannot keep serving an old manifest', () => {
    const t = Date.UTC(2026, 9, 18, 3, 0, 15);
    expect(manifestUrl('https://data.example.com/', 'larapinta', t)).toBe(
      `https://data.example.com/larapinta/manifest.json?m=${Math.floor(t / 60_000)}`,
    );
    // The same minute shares one cache entry; the next is a fresh one.
    expect(manifestUrl('https://data.example.com', 'larapinta', t + 30_000)).toBe(
      manifestUrl('https://data.example.com', 'larapinta', t),
    );
    expect(manifestUrl('https://data.example.com', 'larapinta', t + 60_000)).not.toBe(
      manifestUrl('https://data.example.com', 'larapinta', t),
    );
  });
});

// ---------------------------------------------------------------------------
// Raster (NZ Topo50) packs
// ---------------------------------------------------------------------------

describe('raster packs (NZ Topo50 sections)', () => {
  const PACK_ID = 'te_araroa.topo50-north';
  const BASE_URL = 'https://tiles.example.com';
  const SIZE = 450_000_000;
  const MD5 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

  function fileKey(name: string): string {
    return `file:///mock/document/tiles/${PACK_ID}/${name}`;
  }

  /** The manifest PR 2's build writes: one raster file, content-addressed. */
  function rasterManifest(overrides: Record<string, unknown> = {}) {
    return {
      trailId: PACK_ID,
      version: '2026-12-20',
      kind: 'raster',
      files: [
        {
          name: 'topo50.mbtiles',
          size: SIZE,
          sha256: 'b',
          md5: MD5,
          key: 'topo50.0123456789ab.mbtiles',
        },
      ],
      totalSize: SIZE,
      bounds: [172.6, -41.4, 176.9, -34.4],
      zoomRange: [8, 15],
      ...overrides,
    };
  }

  /** A raster mbtiles' metadata, as GDAL writes it. */
  const rasterDb = (format = 'png') =>
    fakeDb({
      getAllAsync: jest.fn().mockResolvedValue([
        { name: 'minzoom', value: '8' },
        { name: 'maxzoom', value: '15' },
        { name: 'bounds', value: '172.6,-41.4,176.9,-34.4' },
        { name: 'format', value: format },
      ]),
    });

  const mockDownloadFileAsync = (File as unknown as { downloadFileAsync: jest.Mock })
    .downloadFileAsync;

  function serve(manifest: unknown) {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => manifest,
    }) as unknown as typeof fetch;
  }

  beforeEach(() => {
    serve(rasterManifest());
    mockDownloadFileAsync.mockImplementation(async (_url: string, dest: { uri: string }) => {
      mockFiles[dest.uri] = { exists: true, size: SIZE, md5: MD5 };
    });
  });

  it('downloads the one topo50.mbtiles from its content-addressed key', async () => {
    useDb(rasterDb());
    await downloadTrailTiles(PACK_ID, BASE_URL);

    expect(mockDownloadFileAsync).toHaveBeenCalledTimes(1);
    expect(mockDownloadFileAsync.mock.calls[0][0]).toBe(
      `${BASE_URL}/${PACK_ID}/topo50.0123456789ab.mbtiles`,
    );
    const live = packFileNames(PACK_ID);
    expect(Object.keys(live)).toEqual(['topo50.mbtiles']);
    expect(mockFiles[fileKey(live['topo50.mbtiles']!)]?.exists).toBe(true);

    const status = getTrailTileStatus(PACK_ID);
    expect(status.files.map((f) => f.name)).toEqual(['topo50.mbtiles']);
    expect(status).toMatchObject({
      state: 'complete',
      totalSizeBytes: SIZE,
      version: '2026-12-20',
    });
    expect(rasterPackUrl(PACK_ID)).toBe(
      `mbtiles:///mock/document/tiles/${PACK_ID}/${live['topo50.mbtiles']}`,
    );
  });

  it('is partial when the file is short, and absent without its own file', () => {
    expect(getTrailTileStatus(PACK_ID).state).toBe('absent');
    const json = JSON.stringify(rasterManifest());
    mockFiles[fileKey('manifest.json')] = { exists: true, size: json.length };
    mockFileContents[fileKey('manifest.json')] = json;
    mockFiles[fileKey('topo50.mbtiles')] = { exists: true, size: SIZE - 1 };
    expect(getTrailTileStatus(PACK_ID).state).toBe('partial');
    // A vector pack's files are not what a raster pack is made of: ignored.
    mockFiles[fileKey('topo50.mbtiles')] = { exists: false, size: 0 };
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: SIZE };
    expect(getTrailTileStatus(PACK_ID)).toMatchObject({ state: 'absent', totalSizeBytes: 0 });
  });

  it('refuses a vector manifest under a Topo50 prefix, writing nothing', async () => {
    serve(rasterManifest({ kind: undefined }));
    await expect(downloadTrailTiles(PACK_ID, BASE_URL)).rejects.toThrow(
      /vector pack, but te_araroa.topo50-north is a raster pack/,
    );
    expect(mockDownloadFileAsync).not.toHaveBeenCalled();
    expect(mockFiles[fileKey('manifest.json')]?.exists).toBeFalsy();
  });

  it('refuses a raster manifest under a trail’s own prefix', () => {
    expect(() => parseTileManifest('te_araroa', rasterManifest())).toThrow(TileManifestError);
  });

  it('refuses to download a raster pack with no manifest', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch;
    await expect(downloadTrailTiles(PACK_ID, BASE_URL)).rejects.toThrow(/No manifest/);
    expect(mockDownloadFileAsync).not.toHaveBeenCalled();
  });

  it('refuses a raster file whose metadata says vector tiles', async () => {
    useDb(rasterDb('pbf'));
    jest.spyOn(console, 'error').mockImplementation(() => {});
    await expect(downloadTrailTiles(PACK_ID, BASE_URL)).rejects.toThrow(
      /not a raster image format/,
    );
    expect(getTrailTileStatus(PACK_ID).state).not.toBe('complete');
  });

  it('reports an update by manifest version', async () => {
    useDb(rasterDb());
    await downloadTrailTiles(PACK_ID, BASE_URL);
    serve(rasterManifest({ version: '2027-03-01' }));
    await expect(checkForTileUpdate(PACK_ID, BASE_URL)).resolves.toEqual({
      updateAvailable: true,
      localVersion: '2026-12-20',
      remoteVersion: '2027-03-01',
    });
  });

  it('deletes the whole pack directory', async () => {
    useDb(rasterDb());
    await downloadTrailTiles(PACK_ID, BASE_URL);
    mockDirs[`file:///mock/document/tiles/${PACK_ID}`] = { exists: true, deleted: false };
    deleteTrailTiles(PACK_ID);
    expect(mockDirs[`file:///mock/document/tiles/${PACK_ID}`]).toEqual({
      exists: false,
      deleted: true,
    });
  });
});

describe('parseTileManifest', () => {
  const vector = {
    trailId: 'te_araroa',
    version: 'v1',
    files: [
      { name: 'base.mbtiles', size: 1, sha256: 'a' },
      { name: 'contours.mbtiles', size: 1, sha256: 'b' },
    ],
    totalSize: 2,
    bounds: [0, 0, 0, 0],
    zoomRange: [4, 15],
  };

  it('takes a manifest with no kind as the vector pack it always was', () => {
    expect(parseTileManifest('te_araroa', vector)).toBe(vector);
    expect(parseTileManifest('te_araroa', { ...vector, kind: 'vector' }).kind).toBe('vector');
  });

  it('refuses what is not a manifest, or a raster one missing its file', () => {
    expect(() => parseTileManifest('te_araroa', null)).toThrow(TileManifestError);
    expect(() => parseTileManifest('te_araroa', { files: 'x' })).toThrow(/lists no files/);
    expect(() => parseTileManifest('te_araroa', { ...vector, kind: 'hillshade' })).toThrow(
      /unknown kind/,
    );
    expect(() =>
      parseTileManifest('te_araroa.topo50-south', { ...vector, kind: 'raster' }),
    ).toThrow(/does not list topo50.mbtiles/);
  });
});

describe('tile pack kinds', () => {
  it('takes the kind and files from the pack id', () => {
    expect(packKindOf('te_araroa')).toBe('vector');
    expect(packKindOf('u_abc123')).toBe('vector');
    expect(packKindOf('te_araroa.topo50-south')).toBe('raster');
    expect(packFilesOf('te_araroa')).toEqual([
      'base.mbtiles',
      'contours.mbtiles',
      'canopy.mbtiles',
    ]);
    expect(packFilesOf('te_araroa.topo50-south')).toEqual(['topo50.mbtiles']);
  });

  it('sweeps superseded Topo50 generations as tile files', () => {
    expect(isTileFileName('topo50.mbtiles')).toBe(true);
    expect(isTileFileName('topo50-3.mbtiles')).toBe(true);
    expect(isTileFileName('topo50.mbtiles.part')).toBe(false);
  });
});

describe('buildTopo50PackBase', () => {
  it('is the offline background with the bundled glyphs, and no sources', () => {
    const style = buildTopo50PackBase('/mock/document/fonts') as {
      glyphs: string;
      sources: object;
      layers: { type: string; paint?: Record<string, unknown> }[];
    };
    expect(style.glyphs).toBe('file:///mock/document/fonts/{fontstack}/{range}.pbf');
    expect(style.sources).toEqual({});
    expect(style.layers.map((l) => l.type)).toEqual(['background']);
  });

  it('is repainted for dark', () => {
    const light = buildTopo50PackBase('/f', 'light') as { layers: { paint?: object }[] };
    const dark = buildTopo50PackBase('/f', 'dark') as { layers: { paint?: object }[] };
    expect(dark.layers[0].paint).not.toEqual(light.layers[0].paint);
  });
});

// ---------------------------------------------------------------------------
// Optional canopy.mbtiles
// ---------------------------------------------------------------------------

describe('optional canopy.mbtiles', () => {
  const TRAIL_ID = 'overland-track';
  const BASE_URL = 'https://tiles.example.com';
  const SIZES: Record<TileFileName, number> = {
    'base.mbtiles': 5_000_000,
    'contours.mbtiles': 2_000_000,
    'canopy.mbtiles': 800_000,
  };
  const fileKey = (name: string) => `file:///mock/document/tiles/${TRAIL_ID}/${name}`;
  const mockDownloadFileAsync = (File as unknown as { downloadFileAsync: jest.Mock })
    .downloadFileAsync;

  function manifest(withCanopy: boolean) {
    const names: TileFileName[] = withCanopy
      ? ['base.mbtiles', 'contours.mbtiles', 'canopy.mbtiles']
      : ['base.mbtiles', 'contours.mbtiles'];
    return {
      trailId: TRAIL_ID,
      version: withCanopy ? 'v2' : 'v1',
      files: names.map((name) => ({ name, size: SIZES[name], sha256: 'x' })),
      totalSize: names.reduce((sum, n) => sum + SIZES[n], 0),
      bounds: [0, 0, 0, 0],
      zoomRange: [4, 15],
    };
  }

  function storeManifest(m: object) {
    const json = JSON.stringify(m);
    mockFiles[fileKey('manifest.json')] = { exists: true, size: json.length };
    mockFileContents[fileKey('manifest.json')] = json;
  }

  const downloadedUrls = () => mockDownloadFileAsync.mock.calls.map(([url]) => url as string);

  beforeEach(() => {
    useDb(fakeDb());
    mockDownloadFileAsync.mockImplementation(async (url: string, dest: { uri: string }) => {
      const logical = (dest.uri.split('/').pop() ?? '').replace('.part', '') as TileFileName;
      mockFiles[dest.uri] = { exists: true, size: SIZES[logical] };
      void url;
    });
  });

  it('is never required for complete, even when the manifest lists it', () => {
    storeManifest(manifest(true));
    mockFiles[fileKey('base.mbtiles')] = { exists: true, size: SIZES['base.mbtiles'] };
    mockFiles[fileKey('contours.mbtiles')] = { exists: true, size: SIZES['contours.mbtiles'] };
    const status = getTrailTileStatus(TRAIL_ID);
    expect(status.state).toBe('complete');
    // Not on disk, so not listed and not drawn.
    expect(status.files.map((f) => f.name)).toEqual(['base.mbtiles', 'contours.mbtiles']);
    expect(packHasCanopy(TRAIL_ID)).toBe(false);
  });

  it('is counted in the pack size, and drawn, once it is on disk at the listed size', () => {
    storeManifest(manifest(true));
    for (const name of TILE_FILE_NAMES)
      mockFiles[fileKey(name)] = { exists: true, size: SIZES[name] };
    const status = getTrailTileStatus(TRAIL_ID);
    expect(status.totalSizeBytes).toBe(5_000_000 + 2_000_000 + 800_000);
    expect(packHasCanopy(TRAIL_ID)).toBe(true);
    // A truncated canopy file is not drawn.
    mockFiles[fileKey('canopy.mbtiles')] = { exists: true, size: 10 };
    expect(packHasCanopy(TRAIL_ID)).toBe(false);
  });

  it('is not fetched when the manifest does not list it (packs built before canopy)', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => manifest(false),
    }) as unknown as typeof fetch;
    await downloadTrailTiles(TRAIL_ID, BASE_URL);
    expect(downloadedUrls()).toEqual([
      `${BASE_URL}/${TRAIL_ID}/base.mbtiles`,
      `${BASE_URL}/${TRAIL_ID}/contours.mbtiles`,
    ]);
    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
    expect(packHasCanopy(TRAIL_ID)).toBe(false);
  });

  it('is fetched, validated and promoted when the manifest lists it', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => manifest(true),
    }) as unknown as typeof fetch;
    await downloadTrailTiles(TRAIL_ID, BASE_URL);
    expect(downloadedUrls()).toContain(`${BASE_URL}/${TRAIL_ID}/canopy.mbtiles`);
    expect(mockOpenDatabaseAsync).toHaveBeenCalledWith(
      'canopy.mbtiles.part',
      expect.anything(),
      expect.anything(),
    );
    expect(packHasCanopy(TRAIL_ID)).toBe(true);
    expect(getTrailTileStatus(TRAIL_ID).files.map((f) => f.name)).toContain('canopy.mbtiles');
  });

  it('installs the pack without canopy when only the canopy download fails', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => manifest(true),
    }) as unknown as typeof fetch;
    mockDownloadFileAsync.mockImplementation(async (url: string, dest: { uri: string }) => {
      if (url.includes('canopy')) throw new Error('HTTP 404');
      const logical = (dest.uri.split('/').pop() ?? '').replace('.part', '') as TileFileName;
      mockFiles[dest.uri] = { exists: true, size: SIZES[logical] };
    });
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(downloadTrailTiles(TRAIL_ID, BASE_URL)).resolves.toBeUndefined();

    expect(getTrailTileStatus(TRAIL_ID).state).toBe('complete');
    expect(packHasCanopy(TRAIL_ID)).toBe(false);
    expect(mockFiles[fileKey('canopy.mbtiles.part')]?.exists ?? false).toBe(false);
    expect(warn).toHaveBeenCalledWith('[tile-service]', expect.stringMatching(/canopy/));
    warn.mockRestore();
  });

  it('sweeps a canopy file the new manifest no longer lists', async () => {
    storeManifest(manifest(true));
    for (const name of TILE_FILE_NAMES)
      mockFiles[fileKey(name)] = { exists: true, size: SIZES[name] };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ...manifest(false), version: 'v3' }),
    }) as unknown as typeof fetch;
    // base is damaged, so something is promoted and the sweep runs.
    mockOpenDatabaseAsync.mockImplementation(
      async (name: string) =>
        (name === 'base.mbtiles'
          ? fakeDb({ getFirstAsync: jest.fn().mockResolvedValue(null) })
          : fakeDb()) as never,
    );

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(mockFiles[fileKey('canopy.mbtiles')].exists).toBe(false);
    expect(packHasCanopy(TRAIL_ID)).toBe(false);
  });

  it('sweeps a dropped canopy file even when nothing else is re-downloaded', async () => {
    storeManifest(manifest(true));
    for (const name of TILE_FILE_NAMES)
      mockFiles[fileKey(name)] = { exists: true, size: SIZES[name] };
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ...manifest(false), version: 'v3' }),
    }) as unknown as typeof fetch;

    await downloadTrailTiles(TRAIL_ID, BASE_URL);

    expect(downloadedUrls()).toEqual([]);
    expect(mockFiles[fileKey('canopy.mbtiles')].exists).toBe(false);
    expect(mockFiles[fileKey('base.mbtiles')].exists).toBe(true);
  });

  it('deletes with the rest of the pack', () => {
    mockDirs[`file:///mock/document/tiles/${TRAIL_ID}`] = { exists: true, deleted: false };
    deleteTrailTiles(TRAIL_ID);
    expect(mockDirs[`file:///mock/document/tiles/${TRAIL_ID}`].deleted).toBe(true);
  });

  it('counts its generations as tile files, so superseded ones are swept', () => {
    expect(isTileFileName('canopy.mbtiles')).toBe(true);
    expect(isTileFileName('canopy-2.mbtiles')).toBe(true);
    expect(isTileFileName('canopy.mbtiles.part')).toBe(false);
  });
});
