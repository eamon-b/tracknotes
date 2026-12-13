// Variables prefixed with "mock" are accessible inside jest.mock factories
import { nzTopo50Packs } from '@lib/nz-topo50';
import { TileManager } from '../tile-manager';
import {
  getTrailTileStatus,
  deleteTrailTiles,
  checkForTileUpdate,
  clearMbtilesValidationCache,
  provisionGlyphs,
  buildOfflineStyle,
  validateMbtilesCached,
  packHasContours,
  packHasCanopy,
} from '../tile-service';

const mockDirExists = jest.fn(() => false);
const mockDirList = jest.fn((): unknown[] => []);

jest.mock('expo-file-system', () => {
  // Must define constructor inside factory; use `this` so instanceof works
  function MockDir(this: Record<string, unknown>) {
    Object.defineProperty(this, 'exists', { get: () => mockDirExists() });
    this.list = mockDirList;
    this.name = 'tiles';
    this.create = jest.fn();
    this.delete = jest.fn();
  }

  return {
    __esModule: true,
    Directory: MockDir,
    Paths: { document: '/mock/document', availableDiskSpace: 1000000000 },
    readAsStringAsync: jest.fn(),
    writeAsStringAsync: jest.fn(),
    documentDirectory: '/mock/document/',
    cacheDirectory: '/mock/cache/',
  };
});

// Mock tile-service entirely since TileManager is a thin wrapper
jest.mock('../tile-service', () => ({
  getTrailTileStatus: jest.fn(),
  downloadTrailTiles: jest.fn().mockResolvedValue(undefined),
  deleteTrailTiles: jest.fn(),
  checkForTileUpdate: jest.fn(),
  clearMbtilesValidationCache: jest.fn(),
  provisionGlyphs: jest.fn().mockResolvedValue('/mock/fonts'),
  buildOfflineStyle: jest.fn().mockReturnValue({ version: 8, layers: [] }),
  validateMbtilesCached: jest.fn().mockResolvedValue({ ok: true }),
  packHasContours: jest.fn().mockReturnValue(true),
  packHasCanopy: jest.fn().mockReturnValue(false),
  buildTopo50PackBase: jest.fn((_glyphs: string, theme: string) => ({
    version: 8,
    glyphs: 'file:///mock/fonts/{fontstack}/{range}.pbf',
    sources: {},
    layers: [{ id: 'background', type: 'background', theme }],
  })),
  rasterPackUrl: jest.fn(
    (packId: string) => `mbtiles:///mock/document/tiles/${packId}/topo50-1.mbtiles`,
  ),
  fetchRemoteManifest: jest.fn(),
}));

const mockGetStatus = getTrailTileStatus as jest.MockedFunction<typeof getTrailTileStatus>;
const mockDelete = deleteTrailTiles as jest.MockedFunction<typeof deleteTrailTiles>;
const mockClearCache = clearMbtilesValidationCache as jest.MockedFunction<
  typeof clearMbtilesValidationCache
>;
const mockProvisionGlyphs = provisionGlyphs as jest.MockedFunction<typeof provisionGlyphs>;
const mockBuildStyle = buildOfflineStyle as jest.MockedFunction<typeof buildOfflineStyle>;
const mockValidate = validateMbtilesCached as jest.MockedFunction<typeof validateMbtilesCached>;
const mockHasContours = packHasContours as jest.MockedFunction<typeof packHasContours>;
const mockHasCanopy = packHasCanopy as jest.MockedFunction<typeof packHasCanopy>;

describe('TileManager', () => {
  let manager: TileManager;

  beforeEach(() => {
    jest.clearAllMocks();
    mockDirExists.mockReturnValue(false);
    mockDirList.mockReturnValue([]);
    mockValidate.mockResolvedValue({ ok: true });
    mockHasCanopy.mockReturnValue(false);
    manager = new TileManager();
  });

  it('isTrailDownloaded delegates to getTrailTileStatus().complete', () => {
    mockGetStatus.mockReturnValue({
      trailId: 'heysen',
      files: [],
      complete: true,
      state: 'complete' as const,
      totalSizeBytes: 5000,
    });

    expect(manager.isTrailDownloaded('heysen')).toBe(true);
    expect(mockGetStatus).toHaveBeenCalledWith('heysen');

    mockGetStatus.mockReturnValue({
      trailId: 'heysen',
      files: [],
      complete: false,
      state: 'absent' as const,
      totalSizeBytes: 0,
    });

    expect(manager.isTrailDownloaded('heysen')).toBe(false);
  });

  it('getTrailStatus delegates to getTrailTileStatus', () => {
    const status = {
      trailId: 'bibbulmun',
      files: [{ name: 'base.mbtiles' as const, exists: true, sizeBytes: 3000 }],
      complete: false,
      state: 'absent' as const,
      totalSizeBytes: 3000,
    };
    mockGetStatus.mockReturnValue(status);

    expect(manager.getTrailStatus('bibbulmun')).toBe(status);
    expect(mockGetStatus).toHaveBeenCalledWith('bibbulmun');
  });

  it('getOfflineStyle returns null when trail is not downloaded', async () => {
    mockGetStatus.mockReturnValue({
      trailId: 'heysen',
      files: [],
      complete: false,
      state: 'absent' as const,
      totalSizeBytes: 0,
    });

    const result = await manager.getOfflineStyle('heysen');
    expect(result).toBeNull();
    expect(mockProvisionGlyphs).not.toHaveBeenCalled();
    expect(mockBuildStyle).not.toHaveBeenCalled();
  });

  it('getOfflineStyle provisions glyphs and reports an undegraded style when downloaded', async () => {
    mockGetStatus.mockReturnValue({
      trailId: 'heysen',
      files: [],
      complete: true,
      state: 'complete' as const,
      totalSizeBytes: 10000,
    });

    const expectedStyle = { version: 8, layers: [], sources: {} };
    mockBuildStyle.mockReturnValue(expectedStyle);
    mockProvisionGlyphs.mockResolvedValue('/mock/fonts');

    const result = await manager.getOfflineStyle('heysen');

    expect(mockProvisionGlyphs).toHaveBeenCalled();
    expect(mockBuildStyle).toHaveBeenCalledWith('heysen', '/mock/fonts', {
      includeContours: true,
      includeCanopy: false,
      theme: 'light',
    });
    expect(result).toEqual({
      style: expectedStyle,
      contoursDropped: false,
      reason: undefined,
      topo50: null,
      topo50Key: '',
    });
    expect(result?.style).toBe(expectedStyle);
  });

  it('getOfflineStyle draws NZ Topo50 over the pack when the hiker picked it', async () => {
    mockGetStatus.mockReturnValue({
      trailId: 'te_araroa',
      files: [],
      complete: true,
      state: 'complete' as const,
      totalSizeBytes: 10000,
    });
    mockBuildStyle.mockReturnValue({
      version: 8,
      sources: { basemap: {}, contour: {} },
      layers: [{ id: 'background' }, { id: 'contour-index' }],
    });

    const result = await manager.getOfflineStyle('te_araroa', 'dark', {
      basemap: 'nz-topo50',
      online: true,
    });
    const style = result?.style as {
      sources: Record<string, unknown>;
      layers: { id: string; paint?: Record<string, unknown> }[];
    };

    // The pack, contours included, stays under it for wherever a Topo50 tile fails.
    expect(style.layers.map((l) => l.id)).toEqual(['background', 'contour-index', 'nz-topo50']);
    expect(Object.keys(style.sources)).toEqual(['basemap', 'contour', 'nz-topo50']);
    expect(style.layers[2].paint).toEqual({ 'raster-brightness-max': 0.8 });
    expect(result?.contoursDropped).toBe(false);
    expect(result).toMatchObject({ topo50: 'online', topo50Key: 'online' });
  });

  describe('NZ Topo50 section packs', () => {
    const sections = nzTopo50Packs('te_araroa');
    const vectorStyle = () => ({
      version: 8,
      sources: { basemap: {}, contour: {} },
      layers: [{ id: 'background' }, { id: 'contour-index' }],
    });
    type Style = {
      sources: Record<string, Record<string, unknown>>;
      layers: { id: string; paint?: Record<string, unknown> }[];
    };
    /** Complete: the vector pack when `vector`, and each Topo50 pack listed. */
    const onDisk = (vector: boolean, packs: string[]) =>
      mockGetStatus.mockImplementation((id: string) => {
        const complete = id === 'te_araroa' ? vector : packs.includes(id);
        return {
          trailId: id,
          files: [],
          complete,
          state: complete ? ('complete' as const) : ('absent' as const),
          totalSizeBytes: complete ? 1 : 0,
        };
      });

    beforeEach(() => {
      mockBuildStyle.mockImplementation(vectorStyle as never);
    });

    it('draws a downloaded section over the vector pack offline, with no LINZ layer', async () => {
      onDisk(true, ['te_araroa.topo50-north']);
      const result = await manager.getOfflineStyle('te_araroa', 'light', {
        basemap: 'nz-topo50',
        online: false,
        topo50Sections: sections,
        topo50PackIds: ['te_araroa.topo50-north'],
      });
      const style = result?.style as Style;
      expect(style.layers.map((l) => l.id)).toEqual([
        'background',
        'contour-index',
        ...[8, 9, 10, 11, 12, 13, 14, 15].map((z) => `nz-topo50-pack-north-z${z}`),
      ]);
      expect(style.sources['nz-topo50-pack-north-z15']).toMatchObject({
        type: 'raster',
        tiles: [
          'mbtiles:///mock/document/tiles/te_araroa.topo50-north/topo50-1.mbtiles?file={x}/{y}/{z}.png',
        ],
        tileSize: 256,
      });
      expect(result).toMatchObject({ topo50: 'pack', topo50Key: 'pack:north' });
      expect(mockValidate).toHaveBeenCalledWith('te_araroa.topo50-north', 'topo50.mbtiles');
    });

    it('online, keeps the pack on top of LINZ over all of New Zealand', async () => {
      onDisk(true, ['te_araroa.topo50-north']);
      const result = await manager.getOfflineStyle('te_araroa', 'dark', {
        basemap: 'nz-topo50',
        online: true,
        topo50Sections: sections,
        topo50PackIds: ['te_araroa.topo50-north'],
      });
      const style = result?.style as Style;
      expect(style.layers.map((l) => l.id)).toEqual([
        'background',
        'contour-index',
        'nz-topo50',
        ...[8, 9, 10, 11, 12, 13, 14, 15].map((z) => `nz-topo50-pack-north-z${z}`),
      ]);
      // Not bounded to the island not downloaded: off the north pack's corridor
      // the map is still Topo50 from LINZ.
      expect(style.sources['nz-topo50'].bounds).toEqual([166, -48, 179, -34]);
      expect(style.layers[2].paint).toEqual({ 'raster-brightness-max': 0.8 });
      expect(style.layers.at(-1)?.paint).toEqual({ 'raster-brightness-max': 0.8 });
      expect(result).toMatchObject({ topo50: 'pack', topo50Key: 'online+pack:north' });
    });

    it('online with every island downloaded, still draws LINZ off the corridors', async () => {
      onDisk(
        true,
        sections.map((s) => s.packId),
      );
      const result = await manager.getOfflineStyle('te_araroa', 'light', {
        basemap: 'nz-topo50',
        online: true,
        topo50Sections: sections,
        topo50PackIds: sections.map((s) => s.packId),
      });
      const style = result?.style as Style;
      const ids = style.layers.map((l) => l.id);
      expect(ids.indexOf('nz-topo50')).toBeLessThan(ids.indexOf('nz-topo50-pack-north-z8'));
      expect(result?.topo50Key).toBe('online+pack:north+pack:south');
    });

    it('offline with every island downloaded, asks LINZ for nothing', async () => {
      onDisk(
        true,
        sections.map((s) => s.packId),
      );
      const result = await manager.getOfflineStyle('te_araroa', 'light', {
        basemap: 'nz-topo50',
        online: false,
        topo50Sections: sections,
        topo50PackIds: sections.map((s) => s.packId),
      });
      const style = result?.style as Style;
      const urls = Object.values(style.sources).flatMap((src) =>
        'tiles' in src ? (src.tiles as string[]) : [],
      );
      expect(urls.length).toBeGreaterThan(0);
      expect(urls.every((u) => u.startsWith('mbtiles://'))).toBe(true);
      expect(result?.topo50Key).toBe('pack:north+pack:south');
    });

    it('online without the vector pack, draws LINZ on the offline background under the pack', async () => {
      onDisk(false, ['te_araroa.topo50-south']);
      const result = await manager.getOfflineStyle(null, 'light', {
        basemap: 'nz-topo50',
        online: true,
        topo50Sections: sections,
        topo50PackIds: ['te_araroa.topo50-south'],
      });
      expect((result?.style as Style).layers.map((l) => l.id)).toEqual([
        'background',
        'nz-topo50',
        ...[8, 9, 10, 11, 12, 13, 14, 15].map((z) => `nz-topo50-pack-south-z${z}`),
      ]);
      expect(result).toMatchObject({ topo50: 'pack-only', topo50Key: 'online+pack:south' });
    });

    it('without the vector pack, draws the section on the offline background', async () => {
      onDisk(false, ['te_araroa.topo50-south']);
      const result = await manager.getOfflineStyle(null, 'dark', {
        basemap: 'nz-topo50',
        online: false,
        topo50Sections: sections,
        topo50PackIds: ['te_araroa.topo50-south'],
      });
      const style = result?.style as Style & { glyphs: string };
      expect(style.layers.map((l) => l.id)).toEqual([
        'background',
        ...[8, 9, 10, 11, 12, 13, 14, 15].map((z) => `nz-topo50-pack-south-z${z}`),
      ]);
      expect(style.glyphs).toMatch(/^file:\/\//);
      expect(mockBuildStyle).not.toHaveBeenCalled();
      expect(result).toMatchObject({ topo50: 'pack-only', contoursDropped: false });
    });

    it('offline with no section downloaded, is the vector pack alone', async () => {
      onDisk(true, []);
      const result = await manager.getOfflineStyle('te_araroa', 'light', {
        basemap: 'nz-topo50',
        online: false,
        topo50Sections: sections,
        topo50PackIds: [],
      });
      expect((result?.style as Style).layers.map((l) => l.id)).toEqual([
        'background',
        'contour-index',
      ]);
      expect(result).toMatchObject({ topo50: null, topo50Key: '' });
    });

    it('leaves a section that fails validation off the map', async () => {
      onDisk(true, ['te_araroa.topo50-north']);
      mockValidate.mockImplementation(async (id) =>
        id === 'te_araroa.topo50-north' ? { ok: false, reason: 'no tiles' } : { ok: true },
      );
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await manager.getOfflineStyle('te_araroa', 'light', {
        basemap: 'nz-topo50',
        online: false,
        topo50Sections: sections,
        topo50PackIds: ['te_araroa.topo50-north'],
      });
      expect(result).toMatchObject({ topo50: null });
      expect(warn).toHaveBeenCalled();
      warn.mockRestore();
    });

    it('is null when neither the vector pack nor any section is usable', async () => {
      onDisk(false, []);
      await expect(
        manager.getOfflineStyle(null, 'light', {
          basemap: 'nz-topo50',
          online: true,
          topo50Sections: sections,
          topo50PackIds: ['te_araroa.topo50-north'],
        }),
      ).resolves.toBeNull();
    });

    it('ignores the sections when the hiker has not picked Topo50', async () => {
      onDisk(true, ['te_araroa.topo50-north']);
      const result = await manager.getOfflineStyle('te_araroa', 'light', {
        basemap: 'default',
        online: true,
        topo50Sections: sections,
        topo50PackIds: ['te_araroa.topo50-north'],
      });
      expect(result).toMatchObject({ topo50: null });
      expect(mockValidate).not.toHaveBeenCalledWith('te_araroa.topo50-north', 'topo50.mbtiles');
    });
  });

  it('getOfflineStyle builds the dark basemap when the app theme is dark', async () => {
    mockGetStatus.mockReturnValue({
      trailId: 'heysen',
      files: [],
      complete: true,
      state: 'complete' as const,
      totalSizeBytes: 10000,
    });
    mockProvisionGlyphs.mockResolvedValue('/mock/fonts');

    await manager.getOfflineStyle('heysen', 'dark');

    expect(mockBuildStyle).toHaveBeenCalledWith('heysen', '/mock/fonts', {
      includeContours: true,
      includeCanopy: false,
      theme: 'dark',
    });
  });

  it('getOfflineStyle returns null (online fallback) when base.mbtiles fails validation', async () => {
    mockGetStatus.mockReturnValue({
      trailId: 'heysen',
      files: [],
      complete: true,
      state: 'complete' as const,
      totalSizeBytes: 10000,
    });
    mockValidate.mockImplementation(async (_trailId, fileName) =>
      fileName === 'base.mbtiles'
        ? { ok: false, reason: 'database disk image is malformed' }
        : { ok: true },
    );

    const result = await manager.getOfflineStyle('heysen');

    expect(result).toBeNull();
    expect(mockBuildStyle).not.toHaveBeenCalled();
  });

  it('getOfflineStyle renders a base-only corridor pack without contours, reporting nothing dropped', async () => {
    mockGetStatus.mockReturnValue({
      trailId: 'u_route',
      files: [],
      complete: true,
      state: 'complete' as const,
      totalSizeBytes: 10000,
    });
    mockValidate.mockResolvedValue({ ok: true });
    mockHasContours.mockReturnValueOnce(false);

    const result = await manager.getOfflineStyle('u_route');

    expect(mockBuildStyle).toHaveBeenCalledWith('u_route', '/mock/fonts', {
      includeContours: false,
      includeCanopy: false,
      theme: 'light',
    });
    expect(result).toMatchObject({ contoursDropped: false });
    expect(result?.reason).toBeUndefined();
    // The absent contours file is never opened.
    expect(mockValidate).not.toHaveBeenCalledWith('u_route', 'contours.mbtiles');
  });

  it('getOfflineStyle reports dropped contours instead of degrading silently', async () => {
    mockGetStatus.mockReturnValue({
      trailId: 'aawt',
      files: [],
      complete: true,
      state: 'complete' as const,
      totalSizeBytes: 10000,
    });
    mockValidate.mockImplementation(async (_trailId, fileName) =>
      fileName === 'contours.mbtiles'
        ? { ok: false, reason: 'no tiles in tiles table' }
        : { ok: true },
    );
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await manager.getOfflineStyle('aawt');

    expect(mockBuildStyle).toHaveBeenCalledWith('aawt', '/mock/fonts', {
      includeContours: false,
      includeCanopy: false,
      theme: 'light',
    });
    // The degradation is machine-readable (for the map's banner), not just a warn.
    expect(result).toMatchObject({
      contoursDropped: true,
      reason: 'no tiles in tiles table',
    });
    expect(result?.style).toBeDefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  describe('tree canopy', () => {
    beforeEach(() => {
      mockGetStatus.mockReturnValue({
        trailId: 'overland',
        files: [],
        complete: true,
        state: 'complete' as const,
        totalSizeBytes: 10000,
      });
    });

    it("draws a pack's validated canopy", async () => {
      mockHasCanopy.mockReturnValue(true);
      const result = await manager.getOfflineStyle('overland');
      expect(mockValidate).toHaveBeenCalledWith('overland', 'canopy.mbtiles');
      expect(mockBuildStyle).toHaveBeenCalledWith('overland', '/mock/fonts', {
        includeContours: true,
        includeCanopy: true,
        theme: 'light',
      });
      expect(result).toMatchObject({ contoursDropped: false });
    });

    it('never opens canopy.mbtiles for a pack without one (an older pack)', async () => {
      await manager.getOfflineStyle('overland');
      expect(mockValidate).not.toHaveBeenCalledWith('overland', 'canopy.mbtiles');
    });

    it('drops a bad canopy without reporting a degradation', async () => {
      mockHasCanopy.mockReturnValue(true);
      mockValidate.mockImplementation(async (_trailId, fileName) =>
        fileName === 'canopy.mbtiles' ? { ok: false, reason: 'no tiles' } : { ok: true },
      );
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await manager.getOfflineStyle('overland');
      expect(mockBuildStyle).toHaveBeenCalledWith('overland', '/mock/fonts', {
        includeContours: true,
        includeCanopy: false,
        theme: 'light',
      });
      expect(result).toEqual({
        style: expect.anything(),
        contoursDropped: false,
        reason: undefined,
        topo50: null,
        topo50Key: '',
      });
      warn.mockRestore();
    });
  });

  it('clearValidationCache delegates to the tile service', () => {
    manager.clearValidationCache('heysen');
    expect(mockClearCache).toHaveBeenCalledWith('heysen');

    manager.clearValidationCache();
    expect(mockClearCache).toHaveBeenCalledWith(undefined);
  });

  it('checkForUpdate delegates to checkForTileUpdate', async () => {
    const verdict = { updateAvailable: true, localVersion: 'v1', remoteVersion: 'v2' };
    (checkForTileUpdate as jest.MockedFunction<typeof checkForTileUpdate>).mockResolvedValue(
      verdict,
    );

    await expect(manager.checkForUpdate('heysen', 'https://tiles.example')).resolves.toBe(verdict);
    expect(checkForTileUpdate).toHaveBeenCalledWith('heysen', 'https://tiles.example');
  });

  it('deleteTrail delegates to deleteTrailTiles', () => {
    manager.deleteTrail('bibbulmun');

    expect(mockDelete).toHaveBeenCalledWith('bibbulmun');
  });
});
