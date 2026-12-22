import { downloadFailureText, useDownloadsStore } from '../downloads-store';
import { tileManager } from '../../services/tile-manager';
import { resolveStyleSource } from '../../features/map/map-style';
import { TileDownloadError, type DownloadOptions } from '../../services/tile-service';
import {
  CorridorCancelledError,
  downloadCorridorPack,
  readCorridorRecord,
  type CorridorDownloadOptions,
} from '../../services/corridor-pack';

jest.mock('../../services/corridor-pack', () => {
  class CorridorCancelledError extends Error {}
  return {
    CorridorCancelledError,
    downloadCorridorPack: jest.fn(),
    readCorridorRecord: jest.fn(() => null),
  };
});

const mockCorridorDownload = downloadCorridorPack as jest.Mock;
const mockCorridorRecord = readCorridorRecord as jest.Mock;
const ROUTE = { track: { points: [{ lat: -35, lon: 140 }] } };
const REQUEST = {
  bufferKm: 5,
  basemapTileUrl: 'https://tiles.example.app',
  contourTileUrl: 'https://tiles.example.net',
};

jest.mock('../../services/tile-manager', () => ({
  tileManager: {
    getTrailStatus: jest.fn(),
    downloadTrail: jest.fn(),
    deleteTrail: jest.fn(),
    clearValidationCache: jest.fn(),
    checkForUpdate: jest.fn(),
    getRemoteManifest: jest.fn(),
  },
}));

const mockGetStatus = tileManager.getTrailStatus as jest.Mock;
const mockDownload = tileManager.downloadTrail as jest.Mock;
const mockDelete = tileManager.deleteTrail as jest.Mock;
const mockClearCache = tileManager.clearValidationCache as jest.Mock;
const mockCheckForUpdate = tileManager.checkForUpdate as jest.Mock;

function status(state: 'absent' | 'partial' | 'complete', totalSizeBytes = 0) {
  return { trailId: 't', files: [], complete: state === 'complete', state, totalSizeBytes };
}

describe('downloads-store', () => {
  beforeEach(() => {
    useDownloadsStore.setState({ byTrail: {} });
    jest.clearAllMocks();
  });

  it('defaults to an idle status for unknown trails', () => {
    expect(useDownloadsStore.getState().get('nope')).toEqual({
      state: 'absent',
      downloading: false,
      progress: 0,
    });
  });

  it('hydrates statuses from the tile manager', () => {
    mockGetStatus.mockImplementation((id: string) =>
      id === 'aawt' ? status('complete') : status('absent'),
    );
    useDownloadsStore.getState().hydrate(['aawt', 'heysen']);
    expect(useDownloadsStore.getState().get('aawt').state).toBe('complete');
    expect(useDownloadsStore.getState().get('heysen').state).toBe('absent');
  });

  it('refreshStatus re-reads a single trail', () => {
    mockGetStatus.mockReturnValue(status('partial'));
    useDownloadsStore.getState().refreshStatus('aawt');
    expect(useDownloadsStore.getState().get('aawt').state).toBe('partial');
  });

  it('runs a download to completion with progress', async () => {
    mockDownload.mockImplementation(async (_id: string, _url: string, opts: DownloadOptions) => {
      opts.onProgress?.({
        fileName: 'base.mbtiles',
        done: true,
        bytesDownloaded: 50,
        bytesTotal: 100,
      });
    });
    mockGetStatus.mockReturnValue(status('complete'));

    await useDownloadsStore.getState().startDownload('aawt', 'https://tiles.example');

    const s = useDownloadsStore.getState().get('aawt');
    expect(s.downloading).toBe(false);
    expect(s.state).toBe('complete');
    expect(s.progress).toBe(1);
    expect(mockDownload).toHaveBeenCalledWith(
      'aawt',
      'https://tiles.example',
      expect.objectContaining({ signal: expect.any(Object) }),
    );
  });

  it('records an error when the download fails', async () => {
    mockDownload.mockRejectedValue(new Error('network down'));
    mockGetStatus.mockReturnValue(status('absent'));

    await useDownloadsStore.getState().startDownload('aawt', 'https://tiles.example');

    const s = useDownloadsStore.getState().get('aawt');
    expect(s.downloading).toBe(false);
    expect(s.error).toBe('network down');
  });

  it('cancelling clears the error and stops the download', async () => {
    let capturedOpts: DownloadOptions | undefined;
    let rejectDownload: ((e: Error) => void) | undefined;
    mockDownload.mockImplementation(
      (_id: string, _url: string, opts: DownloadOptions) =>
        new Promise<void>((_resolve, reject) => {
          capturedOpts = opts;
          rejectDownload = reject;
        }),
    );
    mockGetStatus.mockReturnValue(status('partial'));

    const promise = useDownloadsStore.getState().startDownload('aawt', 'https://tiles.example');
    expect(useDownloadsStore.getState().get('aawt').downloading).toBe(true);

    // User cancels — flips the shared signal the download loop checks, and
    // aborts the file in flight rather than waiting for it to finish.
    expect(capturedOpts?.abortSignal?.aborted).toBe(false);
    useDownloadsStore.getState().cancel('aawt');
    expect(capturedOpts?.signal?.cancelled).toBe(true);
    expect(capturedOpts?.abortSignal?.aborted).toBe(true);

    rejectDownload?.(new Error('Cancelled'));
    await promise;

    const s = useDownloadsStore.getState().get('aawt');
    expect(s.downloading).toBe(false);
    expect(s.error).toBeUndefined();
  });

  it('takes the map off the offline tiles while an update re-download runs', async () => {
    // The regression: during an *update* the pack on disk stays 'complete', so
    // the guide map kept the mbtiles mounted in MapLibre while
    // downloadTrailTiles overwrote them in place (native crash risk).
    let finishDownload: (() => void) | undefined;
    mockDownload.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishDownload = resolve;
        }),
    );
    mockGetStatus.mockReturnValue(status('complete'));

    // A fully downloaded trail: the map is on the offline style.
    useDownloadsStore.getState().refreshStatus('aawt');
    let entry = useDownloadsStore.getState().get('aawt');
    expect(resolveStyleSource(entry.state, { downloading: entry.downloading })).toBe('offline');

    const promise = useDownloadsStore.getState().startDownload('aawt', 'https://tiles.example');

    // In flight: state is still 'complete', but the map must go online.
    entry = useDownloadsStore.getState().get('aawt');
    expect(entry.state).toBe('complete');
    expect(entry.downloading).toBe(true);
    expect(resolveStyleSource(entry.state, { downloading: entry.downloading })).toBe('online');
    // Stale validation verdicts for the files being rewritten are dropped.
    expect(mockClearCache).toHaveBeenCalledWith('aawt');

    finishDownload?.();
    await promise;

    // Done: back to offline automatically, with a fresh validation pass.
    entry = useDownloadsStore.getState().get('aawt');
    expect(entry.downloading).toBe(false);
    expect(resolveStyleSource(entry.state, { downloading: entry.downloading })).toBe('offline');
    expect(mockClearCache).toHaveBeenCalledTimes(2);
  });

  it('clears the validation cache even when a download fails', async () => {
    mockDownload.mockRejectedValue(new Error('network down'));
    mockGetStatus.mockReturnValue(status('partial'));

    await useDownloadsStore.getState().startDownload('aawt', 'https://tiles.example');

    expect(mockClearCache).toHaveBeenCalledTimes(2);
  });

  describe('checkForUpdates', () => {
    it('flags a complete trail whose remote pack is newer', async () => {
      mockGetStatus.mockReturnValue(status('complete'));
      mockCheckForUpdate.mockResolvedValue({
        updateAvailable: true,
        localVersion: 'v1',
        remoteVersion: 'v2',
      });

      await useDownloadsStore.getState().checkForUpdates(['aawt'], 'https://tiles.example');

      const s = useDownloadsStore.getState().get('aawt');
      expect(s.updateAvailable).toBe(true);
      expect(s.remoteVersion).toBe('v2');
      expect(mockCheckForUpdate).toHaveBeenCalledWith('aawt', 'https://tiles.example');
    });

    it('clears the flag when the local pack is already current', async () => {
      mockGetStatus.mockReturnValue(status('complete'));
      useDownloadsStore.setState({
        byTrail: {
          aawt: { state: 'complete', downloading: false, progress: 1, updateAvailable: true },
        },
      });
      mockCheckForUpdate.mockResolvedValue({
        updateAvailable: false,
        localVersion: 'v2',
        remoteVersion: 'v2',
      });

      await useDownloadsStore.getState().checkForUpdates(['aawt'], 'https://tiles.example');

      const s = useDownloadsStore.getState().get('aawt');
      expect(s.updateAvailable).toBe(false);
      expect(s.remoteVersion).toBeUndefined();
    });

    it.each(['absent', 'partial'] as const)(
      'never asks (or flags) for a %s pack — that needs a download, not an update',
      async (state) => {
        mockGetStatus.mockReturnValue(status(state));

        await useDownloadsStore.getState().checkForUpdates(['aawt'], 'https://tiles.example');

        // checkForTileUpdate reports updateAvailable:true for an incomplete
        // pack, which would read as "your maps are out of date" to a user who
        // never downloaded them.
        expect(mockCheckForUpdate).not.toHaveBeenCalled();
        expect(useDownloadsStore.getState().get('aawt').updateAvailable).toBe(false);
      },
    );

    it('skips a trail that is mid-download', async () => {
      mockGetStatus.mockReturnValue(status('complete'));
      useDownloadsStore.setState({
        byTrail: { aawt: { state: 'complete', downloading: true, progress: 0.4 } },
      });

      await useDownloadsStore.getState().checkForUpdates(['aawt'], 'https://tiles.example');

      expect(mockCheckForUpdate).not.toHaveBeenCalled();
    });

    it('does nothing without a base URL', async () => {
      await useDownloadsStore.getState().checkForUpdates(['aawt'], '');

      expect(mockCheckForUpdate).not.toHaveBeenCalled();
      expect(mockGetStatus).not.toHaveBeenCalled();
    });

    it('fails silently when the check throws (offline): no badge, no error', async () => {
      mockGetStatus.mockReturnValue(status('complete'));
      mockCheckForUpdate.mockRejectedValue(new Error('Network request failed'));

      await expect(
        useDownloadsStore.getState().checkForUpdates(['aawt'], 'https://tiles.example'),
      ).resolves.toBeUndefined();

      const s = useDownloadsStore.getState().get('aawt');
      expect(s.updateAvailable).toBeFalsy();
      expect(s.error).toBeUndefined();
    });

    it('checks several trails independently', async () => {
      mockGetStatus.mockImplementation((id: string) =>
        id === 'heysen' ? status('absent') : status('complete'),
      );
      mockCheckForUpdate.mockResolvedValue({ updateAvailable: true, remoteVersion: 'v9' });

      await useDownloadsStore
        .getState()
        .checkForUpdates(['aawt', 'heysen', 'bibbulmun'], 'https://tiles.example');

      expect(useDownloadsStore.getState().get('aawt').updateAvailable).toBe(true);
      expect(useDownloadsStore.getState().get('heysen').updateAvailable).toBe(false);
      expect(useDownloadsStore.getState().get('bibbulmun').updateAvailable).toBe(true);
    });

    it('a successful (re-)download clears the update badge', async () => {
      mockGetStatus.mockReturnValue(status('complete'));
      mockCheckForUpdate.mockResolvedValue({ updateAvailable: true, remoteVersion: 'v2' });
      mockDownload.mockResolvedValue(undefined);

      await useDownloadsStore.getState().checkForUpdates(['aawt'], 'https://tiles.example');
      expect(useDownloadsStore.getState().get('aawt').updateAvailable).toBe(true);

      await useDownloadsStore.getState().startDownload('aawt', 'https://tiles.example');

      const s = useDownloadsStore.getState().get('aawt');
      expect(s.updateAvailable).toBe(false);
      expect(s.remoteVersion).toBeUndefined();
    });
  });

  describe('corridor packs', () => {
    it("builds with tile-count progress under the guide's own id", async () => {
      const seen: number[] = [];
      mockCorridorDownload.mockImplementation(
        async (_id: string, _trail: unknown, opts: CorridorDownloadOptions) => {
          opts.onProgress?.({ tilesDone: 25, tilesTotal: 100, bytes: 1000 });
          seen.push(useDownloadsStore.getState().get('u_x').progress);
        },
      );
      mockGetStatus.mockReturnValue(status('complete'));

      await useDownloadsStore.getState().startCorridorDownload('u_x', ROUTE, REQUEST);

      expect(mockCorridorDownload).toHaveBeenCalledWith(
        'u_x',
        ROUTE,
        expect.objectContaining(REQUEST),
      );
      expect(seen).toEqual([0.25]);
      const s = useDownloadsStore.getState().get('u_x');
      expect(s).toMatchObject({ downloading: false, state: 'complete', tilesTotal: 100 });
      expect(s.error).toBeUndefined();
    });

    it('cancel aborts the in-flight requests and shows no error', async () => {
      let signal: AbortSignal | undefined;
      mockCorridorDownload.mockImplementation(
        (_id: string, _trail: unknown, opts: CorridorDownloadOptions) =>
          new Promise((_resolve, reject) => {
            signal = opts.signal;
            opts.signal?.addEventListener('abort', () => reject(new CorridorCancelledError()));
          }),
      );
      mockGetStatus.mockReturnValue(status('absent'));

      const run = useDownloadsStore.getState().startCorridorDownload('u_x', ROUTE, REQUEST);
      expect(useDownloadsStore.getState().get('u_x').downloading).toBe(true);
      useDownloadsStore.getState().cancel('u_x');
      await run;

      expect(signal?.aborted).toBe(true);
      const s = useDownloadsStore.getState().get('u_x');
      expect(s.downloading).toBe(false);
      expect(s.error).toBeUndefined();
    });

    it('cancel resolves only once the build has stopped and patched its state', async () => {
      let finish: (() => void) | undefined;
      mockCorridorDownload.mockImplementation(
        (_id: string, _trail: unknown, opts: CorridorDownloadOptions) =>
          new Promise((_resolve, reject) => {
            // The build winds down (closing its staging files) some time after the abort.
            opts.signal?.addEventListener('abort', () => {
              finish = () => reject(new CorridorCancelledError());
            });
          }),
      );
      mockGetStatus.mockReturnValue(status('absent'));

      void useDownloadsStore.getState().startCorridorDownload('u_x', ROUTE, REQUEST);
      let cancelled = false;
      const cancel = useDownloadsStore
        .getState()
        .cancel('u_x')
        .then(() => {
          cancelled = true;
        });
      await Promise.resolve();
      expect(cancelled).toBe(false);
      expect(useDownloadsStore.getState().get('u_x').downloading).toBe(true);

      finish?.();
      await cancel;
      expect(useDownloadsStore.getState().get('u_x').downloading).toBe(false);
      // Nothing left to patch after it: forgetting the entry now sticks.
      useDownloadsStore.getState().forget('u_x');
      await Promise.resolve();
      expect('u_x' in useDownloadsStore.getState().byTrail).toBe(false);
    });

    it('cancel with nothing running resolves at once', async () => {
      await expect(useDownloadsStore.getState().cancel('u_none')).resolves.toBeUndefined();
    });

    it("records a failed build's message", async () => {
      mockCorridorDownload.mockRejectedValue(new Error('Choose a narrower corridor.'));
      mockGetStatus.mockReturnValue(status('absent'));
      await useDownloadsStore
        .getState()
        .startCorridorDownload('u_x', ROUTE, { ...REQUEST, bufferKm: 20 });
      expect(useDownloadsStore.getState().get('u_x').error).toBe('Choose a narrower corridor.');
    });

    it('never asks the pack bucket about a corridor pack', async () => {
      mockGetStatus.mockReturnValue(status('complete'));
      mockCorridorRecord.mockReturnValueOnce({ bufferKm: 5 });
      await useDownloadsStore.getState().checkForUpdates(['u_x'], 'https://tiles.example');
      expect(mockCheckForUpdate).not.toHaveBeenCalled();
      expect(useDownloadsStore.getState().get('u_x').updateAvailable).toBe(false);
    });

    it("forget drops a pack's entry", () => {
      useDownloadsStore.setState({
        byTrail: { u_x: { state: 'complete', downloading: false, progress: 1 } },
      });
      useDownloadsStore.getState().forget('u_x');
      expect(useDownloadsStore.getState().byTrail).toEqual({});
    });
  });

  it('deleteTiles removes tiles and refreshes status', () => {
    mockGetStatus.mockReturnValue(status('absent'));
    useDownloadsStore.getState().deleteTiles('aawt');
    expect(mockDelete).toHaveBeenCalledWith('aawt');
    expect(useDownloadsStore.getState().get('aawt').state).toBe('absent');
  });

  describe('NZ Topo50 section packs', () => {
    const PACK = 'te_araroa.topo50-north';

    it('reads a pack’s size from its served manifest', async () => {
      (tileManager.getRemoteManifest as jest.Mock).mockResolvedValue({
        files: [{ name: 'topo50.mbtiles', size: 451_000_000 }],
        totalSize: 451_000_000,
      });
      await useDownloadsStore.getState().loadRemoteSizes([PACK], 'https://data.example');
      expect(tileManager.getRemoteManifest).toHaveBeenCalledWith(PACK, 'https://data.example');
      expect(useDownloadsStore.getState().get(PACK).remoteSizeBytes).toBe(451_000_000);
    });

    it('quotes nothing when the manifest cannot be read, and asks nothing with no host', async () => {
      (tileManager.getRemoteManifest as jest.Mock).mockRejectedValue(new Error('offline'));
      await useDownloadsStore.getState().loadRemoteSizes([PACK], 'https://data.example');
      expect(useDownloadsStore.getState().get(PACK).remoteSizeBytes).toBeUndefined();
      (tileManager.getRemoteManifest as jest.Mock).mockClear();
      await useDownloadsStore.getState().loadRemoteSizes([PACK], '');
      expect(tileManager.getRemoteManifest).not.toHaveBeenCalled();
    });

    it('downloads and deletes a section under its own pack id', async () => {
      mockGetStatus.mockReturnValue(status('complete', 451_000_000));
      mockDownload.mockResolvedValue(undefined);
      await useDownloadsStore.getState().startDownload(PACK, 'https://data.example');
      expect(mockDownload).toHaveBeenCalledWith(PACK, 'https://data.example', expect.anything());
      expect(useDownloadsStore.getState().get(PACK).state).toBe('complete');

      mockGetStatus.mockReturnValue(status('absent'));
      useDownloadsStore.getState().deleteTiles(PACK);
      expect(mockDelete).toHaveBeenCalledWith(PACK);
      expect(useDownloadsStore.getState().get(PACK).state).toBe('absent');
    });
  });
});

describe('downloadFailureText', () => {
  it('says what happened and what to do, never a URL', () => {
    const detail = 'Failed to download base.mbtiles from https://tiles.example.com/x: reset';
    for (const kind of ['network', 'server', 'damaged', 'space'] as const) {
      const text = downloadFailureText(new TileDownloadError(kind, detail));
      expect(text).not.toMatch(/https?:|mbtiles/);
      expect(text).toMatch(/[Tt]ry again/);
    }
  });

  it('says how much room is missing', () => {
    const MB = 1024 * 1024;
    const err = new TileDownloadError('space', '', { neededBytes: 900 * MB, freeBytes: 200 * MB });
    expect(downloadFailureText(err)).toMatch(/needs 900.* has 200.* free/);
  });

  it('knows a full phone from what SQLite says of it, and passes on other messages', () => {
    expect(downloadFailureText(new Error('database or disk is full'))).toMatch(/ran out of space/);
    expect(downloadFailureText(new Error('This route is too long.'))).toBe(
      'This route is too long.',
    );
  });
});
