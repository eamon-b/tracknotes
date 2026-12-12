/**
 * The Offline maps screen and the full-resolution track.
 *
 * An export fetches the track when it is not on the phone, so it can be there
 * with no tile pack at all. The screen must then still offer to delete it —
 * megabytes the hiker cannot otherwise get back — and must not pretend there
 * are maps to delete.
 */

import React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer, type TestInstance } from 'react-test-renderer';
import DownloadsScreen from '../guide/[trailId]/downloads';
import { deleteTrackFile, downloadTrackFile, trackFileStatus } from '../../src/services/track-file';

jest.mock('../../src/theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({ trailId: 'alpha' }) }));
jest.mock('../../src/navigation/ScreenScrollView', () => {
  const { ScrollView } = jest.requireActual('react-native');
  return { ScreenScrollView: ScrollView };
});
jest.mock('../../src/features/community/CommunityUi', () => ({ ChoiceChips: () => null }));
jest.mock('../../src/features/guide/GuideContext', () => ({
  useGuide: () => ({ trail: {}, baseTrail: {} }),
}));
jest.mock('../../src/features/guide/use-trail-title', () => ({ useTrailTitle: () => 'Alpha' }));
jest.mock('../../src/services/corridor-pack', () => ({
  hasCorridorProgress: () => false,
  planCorridor: () => null,
  readCorridorProgress: () => null,
  readCorridorRecord: () => null,
  tooLargeMessage: () => '',
}));
jest.mock('../../src/services/offline-pack-resolver', () => ({
  CORRIDOR_TILE_URLS: {},
  CORRIDOR_TILES_CONFIGURED: false,
  resolveOfflinePack: () => ({ kind: 'own' }),
  offlinePackPlan: () => ({
    packTrailId: 'alpha',
    packAvailable: true,
    note: null,
    corridor: false,
  }),
}));
jest.mock('../../src/services/tile-manager', () => ({
  tileManager: { getTrailStatus: () => ({ totalSizeBytes: 5 * 1024 * 1024 }) },
}));
jest.mock('../../src/services/track-file', () => ({
  deleteTrackFile: jest.fn(),
  downloadTrackFile: jest.fn(async () => {}),
  trackFileStatus: jest.fn(),
}));

const mockDeleteTiles = jest.fn();
let mockDownload: { state: string; downloading: boolean; progress: number } | undefined;
jest.mock('../../src/state/downloads-store', () => ({
  useDownloadsStore: (selector: (state: unknown) => unknown) =>
    selector({
      byTrail: mockDownload ? { alpha: mockDownload } : {},
      startDownload: jest.fn(),
      startCorridorDownload: jest.fn(),
      cancel: jest.fn(),
      deleteTiles: mockDeleteTiles,
      refreshStatus: jest.fn(),
      checkForUpdates: jest.fn(),
    }),
}));

const mockStatus = trackFileStatus as jest.Mock;
const mockDeleteTrack = deleteTrackFile as jest.Mock;

function render(): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<DownloadsScreen />);
  });
  return tree;
}

/** The screen's buttons by label, in order (a button is several nested nodes; one entry each). */
function buttons(tree: ReactTestRenderer): Map<string, TestInstance> {
  const found = new Map<string, TestInstance>();
  const nodes = tree.root.findAll(
    (node) => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function',
  );
  for (const node of nodes) {
    const label = node.findAllByType(Text)[0]?.props.children;
    if (typeof label === 'string' && !found.has(label)) found.set(label, node);
  }
  return found;
}

function buttonLabels(tree: ReactTestRenderer): string[] {
  return [...buttons(tree).keys()];
}

function press(tree: ReactTestRenderer, label: string) {
  const onPress = buttons(tree).get(label)?.props.onPress as (() => void) | undefined;
  expect(onPress).toBeDefined();
  act(() => onPress!());
}

beforeEach(() => {
  mockDownload = undefined;
  mockDeleteTiles.mockReset();
  mockDeleteTrack.mockReset();
  mockStatus.mockReset();
  (downloadTrackFile as jest.Mock).mockClear();
});

describe('Offline maps: deleting the full-resolution track', () => {
  it('offers to delete a track an export fetched, though no maps were downloaded', () => {
    mockStatus.mockReturnValue({ state: 'cached', bytes: 3 * 1024 * 1024 });
    const tree = render();

    expect(buttonLabels(tree)).toEqual(['Download', 'Delete track']);
    press(tree, 'Delete track');

    expect(mockDeleteTrack).toHaveBeenCalledWith('alpha');
    // There is no pack: nothing of the maps is touched.
    expect(mockDeleteTiles).not.toHaveBeenCalled();
  });

  it('offers no delete when neither the maps nor the track are on the phone', () => {
    mockStatus.mockReturnValue({ state: 'available', bytes: 3 * 1024 * 1024 });
    expect(buttonLabels(render())).toEqual(['Download']);
    mockStatus.mockReturnValue({ state: 'unavailable' });
    expect(buttonLabels(render())).toEqual(['Download']);
  });

  it('deletes the track with the maps when both are there', () => {
    mockDownload = { state: 'complete', downloading: false, progress: 1 };
    mockStatus.mockReturnValue({ state: 'cached', bytes: 3 * 1024 * 1024 });
    const tree = render();

    expect(buttonLabels(tree)).toEqual(['Re-download', 'Delete']);
    press(tree, 'Delete');

    expect(mockDeleteTiles).toHaveBeenCalledWith('alpha');
    expect(mockDeleteTrack).toHaveBeenCalledWith('alpha');
  });

  it('holds the delete back while the maps are downloading', () => {
    mockDownload = { state: 'absent', downloading: true, progress: 0.4 };
    mockStatus.mockReturnValue({ state: 'cached', bytes: 3 * 1024 * 1024 });
    expect(buttonLabels(render())).toEqual(['Cancel']);
  });
});
