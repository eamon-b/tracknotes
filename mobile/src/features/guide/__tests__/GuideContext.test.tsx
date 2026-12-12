/**
 * Two things about GuideProvider:
 *
 * 1. Direction wiring — the DirectionToggle writes through the settings store,
 *    and the provider re-resolves (re-reverses) the trail whenever that stored
 *    direction changes.
 * 2. Async resolution — a bundled trail must never render a spinner frame, an
 *    imported one renders a spinner INSTEAD of children until its file is read
 *    (so `trail` is never null for a consumer), and an id that resolves to
 *    nothing lands on the not-found state.
 * 3. Newer data while open — the guide keeps its copy, reports a newer
 *    installed one, and reloads it on request without the spinner.
 */

import React from 'react';
import { ActivityIndicator, Text } from 'react-native';
import TestRenderer, { act, type TestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { GuideProvider, useGuide } from '../GuideContext';
import { useSettingsStore } from '../../../state/settings-store';
import { getTrailJson, loadTrail } from '../../../services/trail-loader';
import { ensureTrailDownloaded } from '../../../services/trail-data-updates';
import { useTrailDataStore } from '../../../state/trail-data-store';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

jest.mock('../../../services/trail-loader', () => {
  const trail = {
    config: {
      id: 't',
      name: 'Test Trail',
      shortName: 'TT',
      region: 'Nowhere',
      lengthKm: 10,
      direction: { default: 'Northbound', reversed: 'Southbound' },
    },
    waypoints: [
      {
        id: 'w_a',
        name: 'Start',
        lat: 0,
        lon: 0,
        type: 'trailhead',
        totalDistance: 0,
        elevation: 100,
      },
      {
        id: 'w_b',
        name: 'Middle',
        lat: 0,
        lon: 0,
        type: 'water',
        totalDistance: 4,
        elevation: 200,
      },
      {
        id: 'w_c',
        name: 'End',
        lat: 0,
        lon: 0,
        type: 'trailhead',
        totalDistance: 10,
        elevation: 150,
      },
    ],
    track: {
      points: [
        { lat: 0, lon: 0, ele: 100, dist: 0 },
        { lat: 0, lon: 0, ele: 200, dist: 4 },
        { lat: 0, lon: 0, ele: 150, dist: 10 },
      ],
      displayPoints: [
        { lat: 0, lon: 0, ele: 100, dist: 0 },
        { lat: 0, lon: 0, ele: 150, dist: 10 },
      ],
      totalDistance: 10,
      totalAscent: 100,
      totalDescent: 50,
    },
  };
  return {
    getTrailJson: jest.fn(() => trail),
    loadTrail: jest.fn(async () => null),
    __trail: trail,
  };
});

// The download is the service's business (it has its own spec); here only the
// provider's states around it matter.
jest.mock('../../../services/trail-data-updates', () => ({
  ensureTrailDownloaded: jest.fn(async () => false),
  trailDataVersion: jest.fn(() => null),
  trailDataUpdatedAt: jest.fn(() => null),
}));

jest.mock('../../../services/community-routes', () => {
  class CommunityRouteTakenDownError extends Error {}
  return {
    CommunityRouteTakenDownError,
    ensureCommunityRouteDownloaded: jest.fn(async () => false),
    refreshCommunityRoutes: jest.fn(async () => ({ checked: true })),
  };
});

const communityMock = jest.requireMock('../../../services/community-routes') as {
  CommunityRouteTakenDownError: new () => Error;
  ensureCommunityRouteDownloaded: jest.Mock;
  refreshCommunityRoutes: jest.Mock;
};
const mockEnsureCommunity = communityMock.ensureCommunityRouteDownloaded;
const mockGetTrailJson = getTrailJson as jest.Mock;
const mockEnsureDownloaded = ensureTrailDownloaded as jest.Mock;
const mockLoadTrail = loadTrail as jest.Mock;
const mockTrailDataVersion = (
  jest.requireMock('../../../services/trail-data-updates') as { trailDataVersion: jest.Mock }
).trailDataVersion;
const mockTrailDataUpdatedAt = (
  jest.requireMock('../../../services/trail-data-updates') as { trailDataUpdatedAt: jest.Mock }
).trailDataUpdatedAt;
const BUNDLED_TRAIL = (jest.requireMock('../../../services/trail-loader') as { __trail: unknown })
  .__trail;

/** Deferred promise, so a load can be observed mid-flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('GuideProvider direction re-resolution', () => {
  beforeEach(() => {
    mockGetTrailJson.mockReturnValue(BUNDLED_TRAIL);
    mockLoadTrail.mockResolvedValue(null);
    act(() => {
      useSettingsStore.setState({ perTrailDirection: {} });
    });
  });

  it('re-reverses the trail when the stored direction toggles', () => {
    let seen: { direction: string; firstName: string } = { direction: '', firstName: '' };
    function Consumer() {
      const g = useGuide();
      seen = { direction: g.direction, firstName: g.trail.waypoints[0].name };
      return null;
    }

    act(() => {
      TestRenderer.create(
        <GuideProvider trailId="t">
          <Consumer />
        </GuideProvider>,
      );
    });

    expect(seen.direction).toBe('default');
    expect(seen.firstName).toBe('Start');

    act(() => {
      useSettingsStore.getState().toggleDirection('t');
    });

    expect(seen.direction).toBe('reversed');
    // Reversing flips waypoint order: the far end becomes the first row.
    expect(seen.firstName).toBe('End');
  });
});

/** Every string rendered in a <Text>, joined — children may be arrays. */
function renderedText(tree: ReactTestRenderer): string {
  return tree.root
    .findAllByType(Text)
    .map((node) =>
      ([] as unknown[])
        .concat(node.props.children)
        .filter((child): child is string => typeof child === 'string')
        .join(''),
    )
    .join(' ');
}

function renderedTextOf(node: TestInstance): string {
  return node
    .findAllByType(Text)
    .map((t) =>
      ([] as unknown[])
        .concat(t.props.children)
        .filter((c) => typeof c === 'string')
        .join(''),
    )
    .join(' ');
}

describe('GuideProvider async resolution', () => {
  beforeEach(() => {
    mockGetTrailJson.mockReturnValue(BUNDLED_TRAIL);
    mockLoadTrail.mockReset();
    mockLoadTrail.mockResolvedValue(null);
    mockEnsureDownloaded.mockReset();
    mockEnsureDownloaded.mockResolvedValue(false);
    act(() => {
      useSettingsStore.setState({ perTrailDirection: {} });
    });
  });

  function Child() {
    useGuide();
    return null;
  }

  it('renders a bundled trail without ever showing a spinner', () => {
    let rendered = 0;
    function CountingChild() {
      rendered += 1;
      useGuide();
      return null;
    }

    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideProvider trailId="t">
          <CountingChild />
        </GuideProvider>,
      );
    });

    expect(rendered).toBe(1);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
    expect(mockLoadTrail).not.toHaveBeenCalled();
    expect(mockEnsureDownloaded).not.toHaveBeenCalled();
  });

  it('shows a spinner instead of children while an imported trail loads', async () => {
    mockGetTrailJson.mockReturnValue(null);
    const gate = deferred<unknown>();
    mockLoadTrail.mockReturnValue(gate.promise);

    let mounted = false;
    function ImportedChild() {
      mounted = true;
      useGuide();
      return null;
    }

    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideProvider trailId="u_imported">
          <ImportedChild />
        </GuideProvider>,
      );
    });

    // The whole point of the spinner-instead-of-children contract: no consumer
    // ever sees a half-loaded guide.
    expect(mounted).toBe(false);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(1);

    await act(async () => {
      gate.resolve(BUNDLED_TRAIL);
      await gate.promise;
    });

    expect(mounted).toBe(true);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('downloads a community route on first open, never through the trail catalog', async () => {
    const id = 'c_AbCdEfGhIjKlMnOp';
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockResolvedValueOnce(null).mockResolvedValueOnce(BUNDLED_TRAIL);
    mockEnsureCommunity.mockResolvedValueOnce(true);

    let mounted = false;
    function CommunityChild() {
      mounted = true;
      useGuide();
      return null;
    }
    await act(async () => {
      TestRenderer.create(
        <GuideProvider trailId={id}>
          <CommunityChild />
        </GuideProvider>,
      );
    });

    expect(mockEnsureCommunity).toHaveBeenCalledWith(id);
    expect(mockEnsureDownloaded).not.toHaveBeenCalled();
    expect(mounted).toBe(true);
  });

  it('says a community route is no longer shared, with no retry, and refreshes the list', async () => {
    const id = 'c_AbCdEfGhIjKlMnOp';
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockResolvedValue(null);
    mockEnsureCommunity.mockRejectedValueOnce(new communityMock.CommunityRouteTakenDownError());
    communityMock.refreshCommunityRoutes.mockClear();

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId={id}>
          <Child />
        </GuideProvider>,
      );
    });

    const text = renderedText(tree);
    expect(text).toContain('This route is no longer shared');
    expect(text).not.toContain('Try again');
    expect(text).not.toContain('Couldn’t download');
    expect(communityMock.refreshCommunityRoutes).toHaveBeenCalledWith({ force: true });
  });

  it('keeps the retry for a community route that failed to download for another reason', async () => {
    const id = 'c_AbCdEfGhIjKlMnOp';
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockResolvedValue(null);
    mockEnsureCommunity.mockRejectedValueOnce(new Error('Network request failed'));

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId={id}>
          <Child />
        </GuideProvider>,
      );
    });

    const text = renderedText(tree);
    expect(text).toContain('Couldn’t download this guide');
    expect(text).toContain('Try again');
    expect(text).not.toContain('no longer shared');
  });

  it('falls back to not-found when an id resolves to nothing', async () => {
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockResolvedValue(null);

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId="u_missing">
          <Child />
        </GuideProvider>,
      );
    });

    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
    const texts = tree.root
      .findAll((n: TestInstance) => typeof n.props.children === 'string')
      .map((n) => n.props.children as string);
    expect(texts.join(' ')).toContain('Guide not found');
  });

  it('treats a failed read as not-found rather than crashing', async () => {
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockRejectedValue(new Error('EACCES'));

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId="u_broken">
          <Child />
        </GuideProvider>,
      );
    });

    const texts = tree.root
      .findAll((n: TestInstance) => typeof n.props.children === 'string')
      .map((n) => n.props.children as string);
    expect(texts.join(' ')).toContain('Guide not found');
  });

  it('treats a failed read of a catalog-shaped id as not-found too', async () => {
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockRejectedValue(new Error('EACCES'));

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId="broken">
          <Child />
        </GuideProvider>,
      );
    });

    expect(renderedText(tree)).toContain('Guide not found');
    expect(renderedText(tree)).not.toContain('Couldn’t download');
  });

  it('never asks for a download of an imported (u_) id', async () => {
    mockGetTrailJson.mockReturnValue(null);
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId="u_missing">
          <Child />
        </GuideProvider>,
      );
    });

    expect(mockLoadTrail).toHaveBeenCalledWith('u_missing');
    expect(mockEnsureDownloaded).not.toHaveBeenCalled();
    expect(renderedText(tree)).toContain('Guide not found');
  });

  it('does not download a trail that is already on the device', async () => {
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockResolvedValue(BUNDLED_TRAIL); // e.g. a newer downloaded copy

    let mounted = false;
    function DownloadedChild() {
      mounted = true;
      useGuide();
      return null;
    }

    await act(async () => {
      TestRenderer.create(
        <GuideProvider trailId="heysen">
          <DownloadedChild />
        </GuideProvider>,
      );
    });

    expect(mounted).toBe(true);
    expect(mockEnsureDownloaded).not.toHaveBeenCalled();
  });

  it('downloads a catalog-only trail behind a "Downloading guide" spinner', async () => {
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockResolvedValueOnce(null).mockResolvedValueOnce(BUNDLED_TRAIL);
    const download = deferred<boolean>();
    mockEnsureDownloaded.mockReturnValue(download.promise);

    let mounted = false;
    function RemoteChild() {
      mounted = true;
      useGuide();
      return null;
    }

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId="gamma">
          <RemoteChild />
        </GuideProvider>,
      );
    });

    expect(mockEnsureDownloaded).toHaveBeenCalledWith('gamma');
    expect(mounted).toBe(false);
    const spinners = tree.root.findAllByType(ActivityIndicator);
    expect(spinners).toHaveLength(1);
    expect(spinners[0].props.accessibilityLabel).toBe('Downloading guide');
    expect(renderedText(tree)).toContain('Downloading guide…');

    await act(async () => {
      download.resolve(true);
      await download.promise;
    });

    // Read again from the device once the file is there.
    expect(mockLoadTrail).toHaveBeenCalledTimes(2);
    expect(mounted).toBe(true);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
  });

  it('is not found when the catalog does not have the trail either', async () => {
    mockGetTrailJson.mockReturnValue(null);
    mockEnsureDownloaded.mockResolvedValue(false);

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId="nowhere">
          <Child />
        </GuideProvider>,
      );
    });

    expect(mockEnsureDownloaded).toHaveBeenCalledWith('nowhere');
    expect(mockLoadTrail).toHaveBeenCalledTimes(1);
    expect(renderedText(tree)).toContain('Guide not found');
    expect(renderedText(tree)).not.toContain('Couldn’t download');
  });

  it('offers a retry when the download fails, and the retry can succeed', async () => {
    mockGetTrailJson.mockReturnValue(null);
    mockLoadTrail.mockResolvedValue(null);
    mockEnsureDownloaded.mockRejectedValueOnce(new Error('Network request failed'));

    let mounted = false;
    function RemoteChild() {
      mounted = true;
      useGuide();
      return null;
    }

    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        <GuideProvider trailId="gamma">
          <RemoteChild />
        </GuideProvider>,
      );
    });

    expect(mounted).toBe(false);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
    const text = renderedText(tree);
    expect(text).toContain('Couldn’t download this guide');
    expect(text).toContain('Network request failed');
    expect(text).not.toContain('Guide not found');

    // Second attempt: the download works and the file reads back.
    const download = deferred<boolean>();
    mockEnsureDownloaded.mockReturnValueOnce(download.promise);
    mockLoadTrail.mockResolvedValueOnce(null).mockResolvedValueOnce(BUNDLED_TRAIL);

    const retry = tree.root
      .findAll((n: TestInstance) => n.props.accessibilityRole === 'button' && !!n.props.onPress)
      .find((n) => renderedTextOf(n).includes('Try again'));
    expect(retry).toBeDefined();
    await act(async () => {
      (retry!.props.onPress as () => void)();
    });

    // Back behind the spinner while it downloads.
    expect(renderedText(tree)).toContain('Downloading guide…');
    expect(mockEnsureDownloaded).toHaveBeenCalledTimes(2);

    await act(async () => {
      download.resolve(true);
      await download.promise;
    });

    expect(mounted).toBe(true);
    expect(renderedText(tree)).not.toContain('Couldn’t download');
  });

  it('ignores a load that lands after the trail id changed', async () => {
    mockGetTrailJson.mockReturnValue(null);
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    mockLoadTrail.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    let seenId = '';
    function IdChild() {
      seenId = useGuide().trail.config.id;
      return null;
    }

    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideProvider trailId="u_first">
          <IdChild />
        </GuideProvider>,
      );
    });

    act(() => {
      tree.update(
        <GuideProvider trailId="u_second">
          <IdChild />
        </GuideProvider>,
      );
    });

    // The first read finishes late; its result belongs to a guide the user has
    // already navigated away from, so it must not paint.
    await act(async () => {
      first.resolve({ ...(BUNDLED_TRAIL as object), config: { id: 'u_first' } });
      await first.promise;
    });
    expect(seenId).toBe('');
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(1);

    await act(async () => {
      second.resolve(BUNDLED_TRAIL);
      await second.promise;
    });
    expect(seenId).toBe('t');
  });
});

describe('GuideProvider newer data while open', () => {
  const NEWER_TRAIL = {
    ...(BUNDLED_TRAIL as { waypoints: { name: string }[] }),
    waypoints: [
      {
        id: 'w_a',
        name: 'New start',
        lat: 0,
        lon: 0,
        type: 'trailhead',
        totalDistance: 0,
        elevation: 100,
      },
    ],
  };

  let version: string | null;
  let seen: {
    firstName: string;
    available: boolean;
    reloading: boolean;
    reload: () => void;
    dataUpdatedAt: string | null;
    dataVersion: string | null;
  };
  let mounts: number;

  function Probe() {
    const g = useGuide();
    React.useEffect(() => {
      mounts += 1;
    }, []);
    seen = {
      firstName: g.trail.waypoints[0].name,
      available: g.dataUpdate.available,
      reloading: g.dataUpdate.reloading,
      reload: g.dataUpdate.reload,
      dataUpdatedAt: g.dataUpdatedAt,
      dataVersion: g.dataVersion,
    };
    return null;
  }

  /** A download lands: the installed version moves and the store bumps. */
  function installNewer(next: string) {
    act(() => {
      version = next;
      useTrailDataStore.getState().bump();
    });
  }

  beforeEach(() => {
    version = 'bundle-md5';
    mounts = 0;
    mockTrailDataVersion.mockReset();
    mockTrailDataVersion.mockImplementation(() => version);
    // The installed copy's publish time, named after its md5.
    mockTrailDataUpdatedAt.mockReset();
    mockTrailDataUpdatedAt.mockImplementation(() => (version ? `time-of-${version}` : null));
    mockGetTrailJson.mockReturnValue(BUNDLED_TRAIL);
    mockLoadTrail.mockReset();
    mockLoadTrail.mockResolvedValue(null);
    act(() => {
      useSettingsStore.setState({ perTrailDirection: {} });
    });
  });

  it('keeps the copy it opened with and reports the newer one', () => {
    act(() => {
      TestRenderer.create(
        <GuideProvider trailId="shikoku">
          <Probe />
        </GuideProvider>,
      );
    });
    expect(seen.available).toBe(false);

    installNewer('download-md5');

    expect(seen.available).toBe(true);
    expect(seen.firstName).toBe('Start');
    expect(mockLoadTrail).not.toHaveBeenCalled();
    // A plan is measured against the copy shown, not the one installed —
    // which the guide still knows while it waits on Reload.
    expect(seen.dataUpdatedAt).toBe('time-of-bundle-md5');
    // And so is anything paired with a copy by md5 (its full-resolution track).
    expect(seen.dataVersion).toBe('bundle-md5');
  });

  it('does not report a bump that leaves the installed copy unchanged', () => {
    act(() => {
      TestRenderer.create(
        <GuideProvider trailId="shikoku">
          <Probe />
        </GuideProvider>,
      );
    });
    installNewer('bundle-md5');
    expect(seen.available).toBe(false);
  });

  it('reloads the new copy without the spinner or remounting the screens', async () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideProvider trailId="shikoku">
          <Probe />
        </GuideProvider>,
      );
    });
    installNewer('download-md5');

    const gate = deferred<unknown>();
    mockLoadTrail.mockReturnValueOnce(gate.promise);
    act(() => seen.reload());

    expect(seen.reloading).toBe(true);
    expect(tree.root.findAllByType(ActivityIndicator)).toHaveLength(0);
    expect(seen.firstName).toBe('Start');

    await act(async () => {
      gate.resolve(NEWER_TRAIL);
      await gate.promise;
    });

    expect(mockLoadTrail).toHaveBeenCalledWith('shikoku');
    expect(seen.firstName).toBe('New start');
    expect(seen.available).toBe(false);
    expect(seen.reloading).toBe(false);
    expect(seen.dataUpdatedAt).toBe('time-of-download-md5');
    expect(mounts).toBe(1);

    // A second update after the reload is offered again.
    installNewer('newer-md5');
    expect(seen.available).toBe(true);
  });

  it('keeps showing the open copy when the reload reads nothing', async () => {
    act(() => {
      TestRenderer.create(
        <GuideProvider trailId="shikoku">
          <Probe />
        </GuideProvider>,
      );
    });
    installNewer('download-md5');
    mockLoadTrail.mockRejectedValueOnce(new Error('EACCES'));

    await act(async () => {
      seen.reload();
    });

    expect(seen.firstName).toBe('Start');
    expect(seen.reloading).toBe(false);
    expect(seen.available).toBe(true);
  });

  it('records the version of a copy read from disk', async () => {
    mockGetTrailJson.mockReturnValue(null);
    version = 'download-md5';
    mockLoadTrail.mockResolvedValue(BUNDLED_TRAIL);

    await act(async () => {
      TestRenderer.create(
        <GuideProvider trailId="shikoku">
          <Probe />
        </GuideProvider>,
      );
    });
    expect(seen.available).toBe(false);
    expect(seen.dataUpdatedAt).toBe('time-of-download-md5');

    expect(seen.dataVersion).toBe('download-md5');

    installNewer('newer-md5');
    expect(seen.available).toBe(true);
    expect(seen.dataUpdatedAt).toBe('time-of-download-md5');
    expect(seen.dataVersion).toBe('download-md5');
  });

  it('never offers a reload for a trail with no catalog version', async () => {
    mockGetTrailJson.mockReturnValue(null);
    version = null;
    mockLoadTrail.mockResolvedValue(BUNDLED_TRAIL);

    await act(async () => {
      TestRenderer.create(
        <GuideProvider trailId="u_imported">
          <Probe />
        </GuideProvider>,
      );
    });
    installNewer('something');
    // Opened with no version: nothing to compare against.
    expect(seen.available).toBe(false);
  });
});
