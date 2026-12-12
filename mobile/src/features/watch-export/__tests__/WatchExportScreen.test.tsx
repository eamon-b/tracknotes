/**
 * The "For your watch" screen end to end over a small trail, with the native
 * modules mocked: nothing until a brand is picked, the day it was opened from,
 * the file made by the shared exporter, the brand's buttons in order, and a
 * result line that claims only what the app knows.
 */

import React from 'react';
import { Platform, Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import * as IntentLauncher from 'expo-intent-launcher';
import { newPlan, toggleStop } from '@lib/plan-editor';
import type { PlanDocument } from '@lib/plan-types';
import { WATCH_NOT_TESTED_NOTE } from '@lib/watch-brands';
import type { TrailJson } from '../../../services/trail-assets';
import { usePlanInputsStore } from '../../plan/plan-inputs-store';
import { stopCandidateOf, toggleTargetOf } from '../../plan/plan-stops';
import { WATCH_PICK_BRAND, WatchExportScreen } from '../WatchExportScreen';
import { watchExportRouteParams } from '../watch-export-model';

let mockParams: Record<string, string>;
jest.mock('expo-router', () => ({ useLocalSearchParams: () => mockParams }));

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

jest.mock('../../../state/settings-store', () => ({
  useSettingsStore: (selector: (s: unknown) => unknown) => selector({ units: 'km' }),
}));

jest.mock('../../guide/GuideContext', () => ({
  useGuide: () => ({ trailId: 'syn', direction: 'default', dataVersion: 'md5-shown' }),
}));

jest.mock('../../../state/plans-store', () => ({
  selectPlan: () => () => undefined,
  usePlansStore: (selector: (s: unknown) => unknown) => selector({}),
}));

const mockWp = (id: string, name: string, type: string, km: number) => ({
  id,
  name,
  lat: 0,
  lon: km * 0.009,
  type,
  totalDistance: km,
  trackIndex: km,
});

/** 100 km, flat, a point every km; camps at 20 and 60, a creek at 30, a marker at 40. */
const mockTrail = {
  config: { id: 'syn', name: 'Syn Track', shortName: 'Syn' },
  track: {
    totalDistance: 100,
    points: Array.from({ length: 101 }, (_, i) => ({ lat: 0, lon: i * 0.009, ele: 100, dist: i })),
  },
  waypoints: [
    mockWp('c1', 'Camp A', 'campsite', 20),
    mockWp('wa', 'Creek', 'water', 30),
    mockWp('m1', 'Km 40', 'milestone', 40),
    mockWp('c2', 'Camp B', 'campsite', 60),
  ],
} as unknown as TrailJson;

let mockPlan: PlanDocument;
// Stable across renders, as the real hook's memo is.
const mockOptions = { direction: 'NOBO', baseKmh: 4, dailyHours: 12 };
jest.mock('../../plan/use-plan-glance', () => ({
  usePlanBasis: () => ({ trail: mockTrail, plan: mockPlan, options: mockOptions }),
}));
jest.mock('../../plan/use-plan-route', () => ({
  usePlanRoute: () => ({ route: { alternates: [] }, trail: mockTrail, baseTrail: mockTrail }),
}));

let mockFullResolution = false;
const mockThinFacts = '41 points over 40.0 km, longest gap 1.0 km';
let mockThinReason = 'not-downloaded';
jest.mock('../../plan/plan-export-trail', () => ({
  planExportTrail: jest.fn(async () => ({ trail: mockTrail, fullResolution: mockFullResolution })),
  thinTrackFacts: () => mockThinFacts,
  thinTrackReason: () => mockThinReason,
  thinTrackReasonText: (reason: string) => `reason:${reason}`,
}));

let mockTrackState: { state: string; bytes?: number };
const mockDownload = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('../../../services/track-file', () => ({
  downloadTrackFile: (...args: unknown[]) => mockDownload(...args),
}));
jest.mock('../../../hooks/useTrackFileStatus', () => ({
  useTrackFileStatus: () => mockTrackState,
  useTrackFileDownloading: () => false,
}));

jest.mock('expo-sharing', () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));
jest.mock('expo-intent-launcher', () => ({
  startActivityAsync: jest.fn(async () => ({ resultCode: 0 })),
}));
jest.mock('expo-file-system/legacy', () => ({
  getContentUriAsync: jest.fn(async (uri: string) => uri.replace('file://', 'content://x')),
}));
const mockDisk = new Map<string, string | Uint8Array>();
jest.mock('expo-file-system', () => {
  class File {
    uri: string;
    constructor(dir: { uri: string }, name: string) {
      this.uri = `${dir.uri}/${name}`;
    }
    get name() {
      return this.uri.slice(this.uri.lastIndexOf('/') + 1);
    }
    writeSync(contents: string | Uint8Array) {
      mockDisk.set(this.uri, contents);
    }
  }
  class Directory {
    uri: string;
    constructor(parent: { uri: string }, name: string) {
      this.uri = `${parent.uri}/${name}`;
    }
    get exists() {
      return false;
    }
    delete() {}
    create() {
      mockDisk.clear();
    }
  }
  return { File, Directory, Paths: { cache: { uri: 'file:///cache' } } };
});

const startActivity = IntentLauncher.startActivityAsync as jest.Mock;

function planWith(ids: string[]): PlanDocument {
  let doc = newPlan('syn', 'Syn', 'NOBO', { idFactory: () => 'plan-1' });
  for (const id of ids) {
    const waypoint = mockTrail.waypoints.find((w) => w.id === id)!;
    doc = toggleStop(doc, toggleTargetOf(stopCandidateOf(waypoint, 'NOBO', 100)), {
      totalKm: 100,
    });
  }
  return doc;
}

const mounted: ReactTestRenderer[] = [];
function render(): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<WatchExportScreen />);
  });
  mounted.push(tree);
  return tree;
}

const texts = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Text).map((t) => [t.props.children].flat().join(''));
const labelled = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll(
    (n) => n.props?.accessibilityLabel === label && typeof n.props?.onPress === 'function',
  )[0];
/** Button labels in screen order (a Pressable is found once per layer of its tree). */
const buttons = (tree: ReactTestRenderer) => [
  ...new Set(
    tree.root
      .findAll(
        (n) =>
          n.props?.accessibilityRole === 'button' &&
          typeof n.props?.onPress === 'function' &&
          typeof n.props?.accessibilityLabel === 'string',
      )
      .map((n) => n.props.accessibilityLabel as string),
  ),
];

async function press(tree: ReactTestRenderer, label: string) {
  await act(async () => {
    (labelled(tree, label).props.onPress as () => void)();
    // The spinner's frame, the file, and the native call's promise.
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

beforeEach(() => {
  (Platform as { OS: string }).OS = 'android';
  usePlanInputsStore.setState({ byTrail: {}, watch: undefined });
  mockPlan = planWith(['c1', 'c2']);
  mockParams = { trailId: 'syn' };
  mockFullResolution = false;
  mockTrackState = { state: 'available', bytes: 2 * 1024 * 1024 };
  mockThinReason = 'not-downloaded';
  mockDisk.clear();
  mockDownload.mockClear();
  startActivity.mockReset();
  startActivity.mockImplementation(async () => ({ resultCode: 0 }));
});

afterEach(() => {
  act(() => mounted.splice(0).forEach((tree) => tree.unmount()));
});

it('asks for the watch first and guesses nothing', () => {
  const tree = render();
  expect(texts(tree)).toContain(WATCH_PICK_BRAND);
  expect(labelled(tree, 'Make the file')).toBeUndefined();
  expect(usePlanInputsStore.getState().watch).toBeUndefined();
});

it('opens on the day it was opened from and makes that day as a GPX', async () => {
  mockParams = { trailId: 'syn', ...watchExportRouteParams(undefined, { startKm: 20 }) };
  const tree = render();
  await press(tree, 'Garmin');
  expect(texts(tree)).toContain('Day 2: Camp A → Camp B · 40.0 km of route');
  // The brand's preset fills the fields, and can be changed.
  expect(labelled(tree, 'Make the file')).toBeDefined();
  const points = tree.root.findAll(
    (n) => n.props?.accessibilityLabel === 'Track points' && 'value' in n.props,
  )[0];
  expect(points.props.value).toBe('10000');
  act(() => (points.props.onChangeText as (text: string) => void)('500'));
  expect(usePlanInputsStore.getState().watch?.budget.maxTrackPoints).toBe(500);

  await press(tree, 'Make the file');
  const [name] = [...mockDisk.keys()];
  expect(name).toMatch(/^file:\/\/\/cache\/watch-export\/.*-watch\.gpx$/);
  const gpx = mockDisk.get(name) as string;
  // The night's stop is in the file whatever the checklist says; the marker is not.
  expect(gpx).toContain('Camp B');
  expect(gpx).not.toContain('Km 40');
  const shown = texts(tree);
  // Made from the thinned track: the facts, and the way to the full one.
  expect(shown).toContain(`This file is made from the app’s reduced track: ${mockThinFacts}.`);
  expect(shown.some((line) => line.startsWith('All 41 points'))).toBe(true);
  expect(shown).toContain(WATCH_NOT_TESTED_NOTE);
  const fileName = name.slice(name.lastIndexOf('/') + 1);
  expect(buttons(tree).filter((label) => label.endsWith(fileName))).toEqual([
    `Open with… ${fileName}`,
    `Share ${fileName}`,
    `Save to device ${fileName}`,
  ]);

  await press(tree, `Open with… ${fileName}`);
  expect(startActivity).toHaveBeenCalledWith(
    'android.intent.action.VIEW',
    expect.objectContaining({ type: 'application/gpx+xml', flags: 1 }),
  );
  expect(texts(tree).some((line) => line.startsWith('Passed to Android'))).toBe(true);
  expect(texts(tree).join(' ')).not.toMatch(/sent to your watch/i);

  startActivity.mockRejectedValue(new Error('No Activity found'));
  await press(tree, `Open with… ${fileName}`);
  expect(texts(tree)).toContain('No app on this phone opens GPX files.');
});

it('drops a made file when a setting changes, and includes a type once ticked', async () => {
  mockParams = { trailId: 'syn', ...watchExportRouteParams(undefined, { startKm: 20 }) };
  const tree = render();
  await press(tree, 'COROS');
  await press(tree, 'Make the file');
  expect(mockDisk.size).toBe(1);
  expect(buttons(tree).some((label) => label.startsWith('Share '))).toBe(true);
  await press(tree, 'Include Mile marker');
  expect(usePlanInputsStore.getState().watch?.excludeTypes).not.toContain('milestone');
  expect(buttons(tree).some((label) => label.startsWith('Share '))).toBe(false);
});

it('puts Save first for a brand that imports from its own picker, and Share alone on iOS', async () => {
  const tree = render();
  await press(tree, 'Samsung Galaxy Watch');
  await press(tree, 'Make the file');
  const actions = () =>
    buttons(tree)
      .filter((label) => label.endsWith('.gpx'))
      .map((label) => label.replace(/ \S+$/, ''));
  expect(actions()).toEqual(['Save to device', 'Open with…', 'Share']);
  (Platform as { OS: string }).OS = 'ios';
  await press(tree, 'Huawei');
  await press(tree, 'Make the file');
  expect(actions()).toEqual(['Share']);
});

it('needs a pace and a start for a FIT, the pace starting from the plan’s', async () => {
  const tree = render();
  await press(tree, 'Garmin');
  const fit = tree.root.findAll(
    (n) => n.props?.accessibilityRole === 'tab' && typeof n.props?.onPress === 'function',
  );
  const fitTab = fit.find((n) =>
    n.findAllByType(Text).some((t) => String(t.props.children).includes('FIT')),
  )!;
  await act(async () => {
    (fitTab.props.onPress as () => void)();
  });
  expect(usePlanInputsStore.getState().watch?.format).toBe('fit');
  const pace = tree.root.findAll(
    (n) => n.props?.accessibilityLabel === 'Pace in km/h' && 'value' in n.props,
  )[0];
  // The plan's pace input ('average'), not a figure of the screen's own.
  expect(pace.props.value).toBe('4');
  act(() => (pace.props.onChangeText as (text: string) => void)(''));
  expect(texts(tree).some((line) => line.startsWith('Enter your pace'))).toBe(true);
  expect(labelled(tree, 'Make the file').props.disabled).toBe(true);
  act(() => (pace.props.onChangeText as (text: string) => void)('3.5'));
  await press(tree, 'Make the file');
  const [name] = [...mockDisk.keys()];
  expect(name).toMatch(/\.fit$/);
  expect(mockDisk.get(name)).toBeInstanceOf(Uint8Array);
});

it('offers the full track only while it is not on the phone', async () => {
  const tree = render();
  await press(tree, 'Garmin');
  await press(tree, 'Download full track');
  // The track of the copy of the trail on screen, not of one installed since.
  expect(mockDownload).toHaveBeenCalledWith('syn', 'md5-shown');
  act(() => mounted.splice(0).forEach((t) => t.unmount()));
  mockTrackState = { state: 'cached', bytes: 1 };
  const cached = render();
  expect(labelled(cached, 'Download full track')).toBeUndefined();
  expect(texts(cached)).toContain('The full track for this trail is on this phone.');
  // An import has no fuller track: the reason, and nothing to download.
  act(() => mounted.splice(0).forEach((t) => t.unmount()));
  mockTrackState = { state: 'unavailable' };
  mockThinReason = 'import';
  const imported = render();
  expect(labelled(imported, 'Download full track')).toBeUndefined();
  expect(texts(imported)).toContain('reason:import');
});
