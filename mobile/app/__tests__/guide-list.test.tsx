/**
 * Deleting a guide from My Guides: the question names everything that goes, the
 * plan and the offline map included, and a delete that fails says so.
 */

import React from 'react';
import { Alert, View, type AlertButton } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import GuideListScreen from '../index';
import { deleteImportedTrailEverywhere } from '../../src/services/imported-trail-store';
import { removeCommunityRouteFromDevice } from '../../src/services/community-routes';
import { listAllTrails } from '../../src/services/trail-loader';

jest.mock('../../src/theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const mockNavigation = { isFocused: () => true };
const mockRouter = { push: jest.fn() };
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRouter,
    useNavigation: () => mockNavigation,
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});
jest.mock('expo-linking', () => ({ getInitialURL: async () => null }));

const mockTrails = [
  { id: 'u_1', name: 'Easter loop', lengthKm: 12, source: 'imported', downloaded: true },
  { id: 'c_1', name: 'Kiwi loop', lengthKm: 9, source: 'community', downloaded: true },
];
jest.mock('../../src/services/trail-loader', () => ({
  listTrails: () => mockTrails,
  listAllTrails: jest.fn(async () => mockTrails),
}));
jest.mock('../../src/db/database', () => ({ getDatabase: jest.fn(async () => ({})) }));
jest.mock('../../src/services/imported-trail-store', () => ({
  deleteImportedTrailEverywhere: jest.fn(),
}));
jest.mock('../../src/services/community-routes', () => ({
  refreshCommunityRoutes: jest.fn(),
  removeCommunityRouteFromDevice: jest.fn(),
}));
jest.mock('../../src/services/trail-data-updates', () => ({ checkForTrailDataUpdates: jest.fn() }));
jest.mock('../../src/state/downloads-store', () => {
  const hydrate = jest.fn();
  return { useDownloadsStore: (select: (s: object) => unknown) => select({ hydrate }) };
});
jest.mock('../../src/features/guide/borrowed-packs', () => {
  const none = {};
  return { useBorrowedPacks: () => none };
});
jest.mock('../../src/features/guide/DownloadBadge', () => ({ DownloadBadge: () => null }));
jest.mock('../../src/features/breadcrumb/RecordingBanner', () => ({ RecordingBanner: () => null }));
jest.mock('../../src/features/community/CommunityUi', () => ({ CommunityStatusPill: () => null }));
jest.mock('../../src/api/client', () => ({ isApiConfigured: () => false }));

let alert: jest.SpyInstance;
let mounted: ReactTestRenderer | null = null;

beforeEach(async () => {
  jest.clearAllMocks();
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await act(async () => {
    mounted = TestRenderer.create(
      <View>
        <GuideListScreen />
      </View>,
    );
  });
});

afterEach(() => {
  act(() => mounted?.unmount());
  mounted = null;
  alert.mockRestore();
});

function longPress(name: string): void {
  const [card] = mounted!.root.findAll(
    (n) =>
      String(n.props.accessibilityLabel).startsWith(name) &&
      typeof n.props.onLongPress === 'function',
  );
  act(() => (card.props.onLongPress as () => void)());
}

/** Press a button of the alert on screen. */
async function answer(label: RegExp): Promise<void> {
  const buttons = alert.mock.lastCall![2] as AlertButton[];
  await act(async () => buttons.find((b) => label.test(b.text!))!.onPress!());
}

it('names the plan and the offline map among what a deleted guide takes with it', () => {
  longPress('Easter loop');
  const [title, body] = alert.mock.lastCall!;
  expect(title).toBe('Delete guide');
  expect(body).toMatch(/plans, notes, favourites, routes and offline map/);
});

it('names the same for a community route', async () => {
  longPress('Kiwi loop');
  await answer(/^Remove/);
  expect(alert.mock.lastCall![1]).toMatch(/plans, notes, favourites, routes and offline map/);
});

it('says so when a guide could not be deleted, and re-reads the list', async () => {
  (deleteImportedTrailEverywhere as jest.Mock).mockRejectedValue(new Error('disk I/O error'));
  longPress('Easter loop');
  jest.mocked(listAllTrails).mockClear();
  await answer(/^Delete/);
  expect(alert).toHaveBeenLastCalledWith(
    'Couldn’t delete everything',
    expect.stringContaining('Easter loop'),
  );
  expect(listAllTrails).toHaveBeenCalled();
});

it('says so when a community route could not be removed', async () => {
  (removeCommunityRouteFromDevice as jest.Mock).mockRejectedValue(new Error('disk I/O error'));
  longPress('Kiwi loop');
  await answer(/^Remove/);
  await answer(/^Remove/);
  expect(alert).toHaveBeenLastCalledWith(
    'Couldn’t delete everything',
    expect.stringContaining('Kiwi loop'),
  );
});
