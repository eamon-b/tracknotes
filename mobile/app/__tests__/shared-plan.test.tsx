/**
 * The shared-plan screen (`tracknotes://plan/<shareId>`).
 *
 * Three outcomes have to be unmistakable: a readable plan with the owner's
 * name on it, a trail this phone does not carry, and a link that no longer
 * works. The fourth thing tested is the one with lasting consequences — "Save
 * as my plan" must make a COPY under a new id, added beside the hiker's own
 * plans for the trail (#400) and named apart from them, never over one.
 */

import React from 'react';
import { Alert, Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import type { PlanDocument } from '@lib/plan-types';
import SharedPlanScreen, {
  LOAD_FAILED_MESSAGE,
  TRAIL_DOWNLOAD_FAILED_MESSAGE,
  UNKNOWN_TRAIL_MESSAGE,
} from '../plan/[shareId]';
import { fetchSharedPlan } from '../../src/api/plans';
import { getTrailJson } from '../../src/services/trail-loader';
import { usePlansStore } from '../../src/state/plans-store';
import { ApiError, NetworkError } from '../../src/api/client';
import { NETWORK_ERROR_MESSAGE } from '../../src/api/error-message';
import { CommunityRouteTakenDownError } from '../../src/services/community-routes';
import { DaySplitList } from '../../src/features/plan/DaySplitList';
import { trailDataUpdatedAt } from '../../src/services/trail-data-updates';

jest.mock('../../src/theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  Stack: { Screen: () => null },
  useLocalSearchParams: () => ({ shareId: 'SHARE1' }),
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn() }),
}));

jest.mock('../../src/api/client', () => ({
  ...jest.requireActual('../../src/api/client'),
  getBaseUrl: () => 'https://api.test',
}));

jest.mock('../../src/api/plans', () => ({ fetchSharedPlan: jest.fn() }));

// The screen reads the trail through the async `loadTrail` (a newer download
// can supersede the bundle); here it resolves whatever `getTrailJson` is set to.
jest.mock('../../src/services/trail-loader', () => {
  const getTrailJson = jest.fn();
  return {
    getTrailJson,
    loadTrail: jest.fn(async (id: string) => getTrailJson(id)),
    getTrailIndexEntry: () => ({ id: 'heysen', name: 'Heysen Trail' }),
  };
});

jest.mock('../../src/api/uuid', () => ({ uuidv4: () => 'new-plan-id' }));

// A plan on a community route the phone has not downloaded fetches it first.
const mockEnsureCommunity = jest.fn(async (_id: string) => false);
jest.mock('../../src/services/community-routes', () => ({
  ensureCommunityRouteDownloaded: (id: string) => mockEnsureCommunity(id),
  CommunityRouteTakenDownError: class CommunityRouteTakenDownError extends Error {},
}));

// When this phone's copy of the trail was published (`PlanDocument.dataUpdatedAt`).
jest.mock('../../src/services/trail-data-updates', () => ({
  ...jest.requireActual('../../src/services/trail-data-updates'),
  trailDataUpdatedAt: jest.fn(() => '2026-10-10T00:00:00.000Z'),
}));

const mockFetchShared = fetchSharedPlan as jest.Mock;
const mockGetTrailJson = getTrailJson as jest.Mock;

/**
 * The screen reads SQLite through the store's `hydrate`; the default here does
 * nothing (no database in this suite), and the tests that care about the cold
 * path replace it with one that answers.
 */
const noopHydrate = jest.fn(async () => {});

const TRAIL = {
  config: { name: 'Heysen Trail', direction: 'NOBO' },
  track: {
    totalDistance: 30,
    points: [
      { lat: -35, lon: 138, ele: 100, dist: 0 },
      { lat: -35.1, lon: 138.1, ele: 150, dist: 10 },
      { lat: -35.2, lon: 138.2, ele: 120, dist: 20 },
      { lat: -35.3, lon: 138.3, ele: 180, dist: 30 },
    ],
    displayPoints: [],
  },
  waypoints: [{ id: 'w_1', name: 'Mount Hut', type: 'hut', totalDistance: 10 }],
};

const DOC: PlanDocument = {
  id: 'their-plan',
  trailId: 'heysen',
  name: 'Their Heysen',
  direction: 'NOBO',
  startDate: '2026-10-01',
  stops: [{ waypointId: 'w_1', km: 10, name: 'Mount Hut', nights: 1 }],
  updatedAt: '2026-09-01T00:00:00Z',
  version: 1,
};

let mounted: ReactTestRenderer | null = null;

beforeEach(() => {
  jest.clearAllMocks();
  mockGetTrailJson.mockReturnValue(TRAIL);
  mockFetchShared.mockResolvedValue({
    document: DOC,
    trailId: 'heysen',
    ownerDisplayName: 'Trail Ghost',
  });
  usePlansStore.setState({
    byTrail: {},
    plansByTrail: {},
    lastError: {},
    hydrate: noopHydrate as never,
  });
  (trailDataUpdatedAt as jest.Mock).mockReturnValue('2026-10-10T00:00:00.000Z');
});

afterEach(() => {
  const tree = mounted;
  mounted = null;
  if (tree) act(() => tree.unmount());
});

async function mount(): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(<SharedPlanScreen />);
    await new Promise((resolve) => setImmediate(resolve));
  });
  mounted = tree;
  return tree;
}

function renderedText(r: ReactTestRenderer): string {
  return r.root
    .findAllByType(Text)
    .map((n) => JSON.stringify(n.props.children))
    .join(' ');
}

async function pressSave(r: ReactTestRenderer) {
  const target = r.root.findAll(
    (n) =>
      n.props?.accessibilityLabel === 'Save as my plan' && typeof n.props?.onPress === 'function',
  )[0];
  await act(async () => {
    (target.props.onPress as () => void)();
    await new Promise((resolve) => setImmediate(resolve));
  });
}

describe('SharedPlanScreen', () => {
  it('shows the days and who shared them', async () => {
    const r = await mount();

    expect(mockFetchShared).toHaveBeenCalledWith({ baseUrl: 'https://api.test' }, 'SHARE1');
    const text = renderedText(r);
    expect(text).toContain('Their Heysen');
    expect(text).toContain('Shared by');
    expect(text).toContain('Trail Ghost');
    // One stop at km 10 splits the 30 km trail into two days.
    expect(text).toContain('2');
  });

  it('says so when the plan is for a trail this app does not have', async () => {
    mockGetTrailJson.mockReturnValue(null);
    const r = await mount();
    expect(renderedText(r)).toContain(UNKNOWN_TRAIL_MESSAGE);
    expect(mockEnsureCommunity).not.toHaveBeenCalled();
  });

  it('downloads the community route a plan is for, then shows its days', async () => {
    const routeId = 'c_AbCdEfGhIjKlMnOp';
    mockFetchShared.mockResolvedValue({
      document: { ...DOC, trailId: routeId },
      trailId: routeId,
      ownerDisplayName: 'Trail Ghost',
    });
    let downloaded = false;
    mockGetTrailJson.mockImplementation(() => (downloaded ? TRAIL : null));
    mockEnsureCommunity.mockImplementationOnce(async () => {
      downloaded = true;
      return true;
    });
    const r = await mount();
    expect(mockEnsureCommunity).toHaveBeenCalledWith(routeId);
    expect(renderedText(r)).not.toContain(UNKNOWN_TRAIL_MESSAGE);
    expect(renderedText(r)).toContain('Mount Hut');
  });

  it('reports a revoked or unknown link rather than an empty screen', async () => {
    mockFetchShared.mockRejectedValue(new ApiError(404, 'not_found', 'No such shared plan'));
    const r = await mount();
    expect(renderedText(r)).toContain('No such shared plan');
  });

  const retryButtons = (r: ReactTestRenderer) =>
    r.root.findAll(
      (n) => n.props?.accessibilityLabel === 'Try again' && typeof n.props?.onPress === 'function',
    );
  const retry = async (r: ReactTestRenderer) =>
    act(async () => {
      (retryButtons(r)[0].props.onPress as () => void)();
      await new Promise((resolve) => setImmediate(resolve));
    });

  it('can be asked again when the phone was offline, and not for a revoked link', async () => {
    mockFetchShared.mockRejectedValueOnce(new NetworkError('offline'));
    const r = await mount();
    expect(renderedText(r)).toContain(NETWORK_ERROR_MESSAGE);
    await retry(r);
    expect(renderedText(r)).toContain('Mount Hut');
    act(() => r.unmount());

    mockFetchShared.mockRejectedValue(new ApiError(404, 'not_found', 'No such shared plan'));
    expect(retryButtons(await mount())).toHaveLength(0);
  });

  it('says a trail failed to download, rather than that the app does not have it', async () => {
    const routeId = 'c_AbCdEfGhIjKlMnOp';
    mockFetchShared.mockResolvedValue({
      document: { ...DOC, trailId: routeId },
      trailId: routeId,
      ownerDisplayName: 'Trail Ghost',
    });
    let downloaded = false;
    mockGetTrailJson.mockImplementation(() => (downloaded ? TRAIL : null));
    mockEnsureCommunity.mockRejectedValueOnce(new NetworkError('offline'));
    const r = await mount();
    expect(renderedText(r)).toContain(TRAIL_DOWNLOAD_FAILED_MESSAGE);
    expect(renderedText(r)).not.toContain(UNKNOWN_TRAIL_MESSAGE);

    mockEnsureCommunity.mockImplementationOnce(async () => (downloaded = true));
    await retry(r);
    expect(renderedText(r)).toContain('Mount Hut');
    expect(mockFetchShared).toHaveBeenCalledTimes(1);
  });

  it('still says a route no longer shared is not one this app has', async () => {
    const routeId = 'c_AbCdEfGhIjKlMnOp';
    mockFetchShared.mockResolvedValue({
      document: { ...DOC, trailId: routeId },
      trailId: routeId,
      ownerDisplayName: 'Trail Ghost',
    });
    mockGetTrailJson.mockReturnValue(null);
    mockEnsureCommunity.mockRejectedValueOnce(new CommunityRouteTakenDownError());
    const r = await mount();
    expect(renderedText(r)).toContain(UNKNOWN_TRAIL_MESSAGE);
    expect(retryButtons(r)).toHaveLength(0);
  });

  it('falls back to its own copy when the failure says nothing useful', async () => {
    mockFetchShared.mockRejectedValue(new Error('boom'));
    const r = await mount();
    expect(renderedText(r)).toContain(LOAD_FAILED_MESSAGE);
  });

  /** A store whose `addPlan` stores nothing and hands back what it was given. */
  function captureAdd() {
    const addPlan = jest.fn(async (_trailId: string, doc: PlanDocument) => doc);
    usePlansStore.setState({ addPlan: addPlan as never });
    return addPlan;
  }

  it('saves a COPY under a new id, not the shared document’s', async () => {
    const addPlan = captureAdd();

    const r = await mount();
    await pressSave(r);

    expect(addPlan).toHaveBeenCalledTimes(1);
    expect(addPlan.mock.calls[0][0]).toBe('heysen');
    expect(addPlan.mock.calls[0][1]).toMatchObject({
      id: 'new-plan-id',
      trailId: 'heysen',
      name: 'Their Heysen',
      stops: DOC.stops,
    });
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/guide/[trailId]/plan',
      params: { trailId: 'heysen' },
    });
  });

  it('adds the copy beside a plan the hiker already has, without asking, named apart (#400)', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const addPlan = captureAdd();
    usePlansStore.setState({
      byTrail: { heysen: { ...DOC, id: 'mine' } },
      plansByTrail: { heysen: [{ ...DOC, id: 'mine' }] },
    });

    const r = await mount();
    await pressSave(r);

    expect(alert).not.toHaveBeenCalled();
    expect(addPlan.mock.calls[0][1]).toMatchObject({ id: 'new-plan-id', name: 'Their Heysen 2' });
    alert.mockRestore();
  });

  it('reads the trail’s plans on a cold start, to name the copy apart from them', async () => {
    // Nothing has opened this guide, so the cache is empty: the names on disk
    // are read before the copy is named.
    const addPlan = captureAdd();
    const hydrate = jest.fn(async (trailId: string) => {
      usePlansStore.setState({
        plansByTrail: {
          ...usePlansStore.getState().plansByTrail,
          [trailId]: [{ ...DOC, id: 'on-disk' }],
        },
      });
    });
    usePlansStore.setState({ hydrate: hydrate as never, byTrail: {}, plansByTrail: {} });

    const r = await mount();
    await pressSave(r);

    expect(hydrate).toHaveBeenCalledWith('heysen');
    expect(addPlan.mock.calls[0][1]).toMatchObject({ name: 'Their Heysen 2' });
  });

  it('says why when the copy is refused, and stays on the screen', async () => {
    const addPlan = jest.fn(async () => {
      usePlansStore.setState({
        lastError: { heysen: 'A trail holds at most 20 plans: delete one to make another.' },
      });
      return null;
    });
    usePlansStore.setState({ addPlan: addPlan as never });

    const r = await mount();
    await pressSave(r);

    expect(renderedText(r)).toContain('at most 20 plans');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('marks a day that ends at a hut with the camp glyph', async () => {
    const r = await mount();
    const days = r.root.findAllByType(DaySplitList)[0].props.days as { endKind: string }[];
    expect(days.map((d) => d.endKind)).toEqual(['camp', 'finish']);
  });

  describe('a stop saved before a data update moved its place', () => {
    // Mount Hut is at km 10 on this phone's data; the plan has its stop at km 12.
    const STALE: PlanDocument = { ...DOC, stops: [{ ...DOC.stops[0], km: 12 }] };
    const saveCopy = async (shared: PlanDocument): Promise<PlanDocument> => {
      mockFetchShared.mockResolvedValue({
        document: shared,
        trailId: 'heysen',
        ownerDisplayName: 'T',
      });
      const addPlan = captureAdd();
      const r = await mount();
      await pressSave(r);
      return addPlan.mock.calls[0][1];
    };

    it('reads it at the place', async () => {
      mockFetchShared.mockResolvedValue({
        document: STALE,
        trailId: 'heysen',
        ownerDisplayName: 'T',
      });
      const r = await mount();
      const days = r.root.findAllByType(DaySplitList)[0].props.days as { endKm: number }[];
      expect(days[0].endKm).toBe(10);
    });

    it('saves the copy at the place, stamped with this phone’s data', async () => {
      const saved = await saveCopy(STALE);
      expect(saved.stops.map((s) => s.km)).toEqual([10]);
      expect(saved.dataUpdatedAt).toBe('2026-10-10T00:00:00.000Z');
    });

    it('shows and saves it as it came when the plan was saved against newer data', async () => {
      const newer = { ...STALE, dataUpdatedAt: '2026-10-15T00:00:00.000Z' };
      mockFetchShared.mockResolvedValue({
        document: newer,
        trailId: 'heysen',
        ownerDisplayName: 'T',
      });
      const r = await mount();
      const days = r.root.findAllByType(DaySplitList)[0].props.days as { endKm: number }[];
      expect(days[0].endKm).toBe(12);
      act(() => r.unmount());
      mounted = null;

      const saved = await saveCopy(newer);
      expect(saved.stops.map((s) => s.km)).toEqual([12]);
      expect(saved.dataUpdatedAt).toBe('2026-10-15T00:00:00.000Z');
    });
  });
});
