/**
 * The "For your watch" screen end to end over a small trail, with the native
 * modules mocked: nothing until a brand is picked, the day it was opened from,
 * the file made by the shared exporter, the brand's buttons in order, and a
 * result line that claims only what the app knows.
 */

import React from 'react';
import { Platform, Text } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { newPlan, toggleStop } from '@lib/plan-editor';
import type { PlanDocument } from '@lib/plan-types';
import { WATCH_NOT_TESTED_NOTE } from '@lib/watch-brands';
import type { TrailJson } from '../../../services/trail-assets';
import { usePlanInputsStore } from '../../plan/plan-inputs-store';
import { stopCandidateOf, toggleTargetOf } from '../../plan/plan-stops';
import * as WatchHandoff from '../../../../modules/watch-handoff';
import { planExportTrail } from '../../plan/plan-export-trail';
import {
  WATCH_FILE_STALE,
  WATCH_MAKING,
  WATCH_PICK_BRAND,
  WATCH_TRACK_ARRIVED,
  WatchExportScreen,
} from '../WatchExportScreen';
import { SAVE_FOLDER_HINT } from '../handoff';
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
  planExportTrail: jest.fn(),
  thinTrackFacts: () => mockThinFacts,
  thinTrackReason: () => mockThinReason,
  thinTrackReasonText: (reason: string) => `reason:${reason}`,
}));

let mockTrackState: { state: string; bytes?: number; reason?: string };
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
jest.mock('../../../../modules/watch-handoff', () => ({
  VIEW_NO_HANDLER: 'ERR_NO_HANDLER',
  VIEW_UNAVAILABLE: 'ERR_UNAVAILABLE',
  viewFile: jest.fn(async () => ({ chooser: true })),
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

const viewFile = WatchHandoff.viewFile as jest.Mock;
const exportTrail = planExportTrail as jest.Mock;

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
  viewFile.mockReset();
  viewFile.mockImplementation(async () => ({ chooser: true }));
  exportTrail.mockClear();
  // As the real one answers: the reason is why this export fell back, null when it did not.
  exportTrail.mockImplementation(async () => ({
    trail: mockTrail,
    fullResolution: mockFullResolution,
    reason: mockFullResolution ? null : mockThinReason,
  }));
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
  expect(viewFile).toHaveBeenCalledWith(expect.stringMatching(/^content:/), 'application/gpx+xml', {
    title: `Open ${fileName} with`,
  });
  expect(texts(tree).some((line) => line.startsWith('Passed to Android'))).toBe(true);
  expect(texts(tree).join(' ')).not.toMatch(/sent to your watch/i);

  viewFile.mockRejectedValue(Object.assign(new Error('none'), { code: 'ERR_NO_HANDLER' }));
  await press(tree, `Open with… ${fileName}`);
  expect(texts(tree)).toContain(
    'No other app on this phone opens GPX files this way. Try Share or Save to device.',
  );
  // Any other refusal is shown as what Android said, not as "no app".
  viewFile.mockRejectedValue(Object.assign(new Error('Denied'), { code: 'ERR_NOT_ALLOWED' }));
  await press(tree, `Open with… ${fileName}`);
  expect(texts(tree)).toContain('Android did not open the file (ERR_NOT_ALLOWED): Denied');
});

it('keeps the file on screen when making it downloads the full track', async () => {
  // The normal first use with signal: the export fetches the track itself,
  // and the track's status changes under the press.
  exportTrail.mockImplementation(async () => {
    mockTrackState = { state: 'cached', bytes: 2 * 1024 * 1024 };
    return { trail: mockTrail, fullResolution: true, reason: null };
  });
  const tree = render();
  await press(tree, 'Garmin');
  await press(tree, 'Make the file');
  expect(mockDisk.size).toBe(1);
  expect(buttons(tree).some((label) => label.startsWith('Share '))).toBe(true);
  expect(texts(tree)).toContain('The full track for this trail is on this phone.');
  expect(texts(tree)).not.toContain(WATCH_FILE_STALE);
});

it('keeps a file made from the reduced track when the full one lands later, and says so', async () => {
  // The export waited for the download and gave up; the phone still lacks the track.
  exportTrail.mockImplementation(async () => ({
    trail: mockTrail,
    fullResolution: false,
    reason: 'not-in-time',
  }));
  const tree = render();
  await press(tree, 'Garmin');
  await press(tree, 'Make the file');
  const shared = () => buttons(tree).filter((label) => label.startsWith('Share '));
  expect(shared()).toHaveLength(1);
  await press(tree, shared()[0]);
  // What the export said, not what the phone's state says since.
  expect(texts(tree)).toContain('reason:not-in-time');
  expect(labelled(tree, 'Download full track')).toBeDefined();
  // The download the export gave up waiting for finishes. Asked now, the
  // phone's state could only answer "mismatch"; the file's own reason stands.
  mockTrackState = { state: 'cached', bytes: 2 * 1024 * 1024 };
  mockThinReason = 'mismatch';
  act(() => tree.update(<WatchExportScreen />));
  expect(texts(tree)).not.toContain('reason:mismatch');
  expect(texts(tree)).not.toContain('reason:not-in-time');
  expect(shared()).toHaveLength(1);
  const shown = texts(tree);
  expect(shown).toContain(`This file is made from the app’s reduced track: ${mockThinFacts}.`);
  expect(shown).toContain(WATCH_TRACK_ARRIVED);
  // The result of the hand-off already made stays with it.
  expect(shown.some((line) => line.startsWith('The share sheet closed'))).toBe(true);
  expect(labelled(tree, 'Download full track')).toBeUndefined();
});

it('says why when a track that was on the phone was not used', async () => {
  mockTrackState = { state: 'cached', bytes: 1 };
  mockThinReason = 'mismatch';
  const tree = render();
  await press(tree, 'Garmin');
  await press(tree, 'Make the file');
  expect(texts(tree)).toContain('reason:mismatch');
  expect(texts(tree)).not.toContain(WATCH_TRACK_ARRIVED);
});

it('shows the spinner and its line before the track is read and the file encoded', async () => {
  const tree = render();
  await press(tree, 'Garmin');
  const make = () => labelled(tree, 'Make the file').props as { accessibilityState: unknown };
  const shared = () => buttons(tree).filter((label) => label.startsWith('Share '));
  // A first file, so there are cards on screen when the second is asked for.
  await press(tree, 'Make the file');
  expect(shared()).toHaveLength(1);
  exportTrail.mockClear();
  // The press alone: the screen has drawn busy, and nothing that blocks has started.
  act(() => (labelled(tree, 'Make the file').props.onPress as () => void)());
  expect(make().accessibilityState).toMatchObject({ busy: true, disabled: true });
  expect(texts(tree)).toContain(WATCH_MAKING);
  expect(exportTrail).not.toHaveBeenCalled();
  // The last file's cards are not left under the spinner as if they were this one's.
  expect(shared()).toHaveLength(0);
  expect(texts(tree)).not.toContain(WATCH_FILE_STALE);
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(exportTrail).toHaveBeenCalledTimes(1);
  expect(mockDisk.size).toBe(1);
  expect(shared()).toHaveLength(1);
  expect(make().accessibilityState).toMatchObject({ busy: false });
  expect(texts(tree)).not.toContain(WATCH_MAKING);
});

it('refills the limit fields when the brand changes, and on reset', async () => {
  const tree = render();
  await press(tree, 'Garmin');
  const field = () =>
    tree.root.findAll(
      (n) => n.props?.accessibilityLabel === 'Track points' && 'value' in n.props,
    )[0];
  const type = (text: string) =>
    act(() => (field().props.onChangeText as (text: string) => void)(text));
  expect(labelled(tree, 'Reset limits')).toBeUndefined();
  type('500');
  await press(tree, 'Polar');
  // The field shows the figure the file will be cut to, not the one typed for the last watch.
  const polar = usePlanInputsStore.getState().watch!.budget.maxTrackPoints;
  expect(polar).not.toBe(500);
  expect(field().props.value).toBe(String(polar));

  type('700');
  expect(usePlanInputsStore.getState().watch?.budget.maxTrackPoints).toBe(700);
  // Something that is not a figure stays in the field, uncommitted, until reset.
  type('7x');
  expect(labelled(tree, 'Make the file').props.disabled).toBe(true);
  // A figure past the field's shared maximum is refused, with the range.
  type('100001');
  expect(texts(tree)).toContain('Track points: enter a whole number from 2 to 100000.');
  expect(usePlanInputsStore.getState().watch?.budget.maxTrackPoints).toBe(700);
  await press(tree, 'Reset limits');
  expect(field().props.value).toBe(String(polar));
  expect(usePlanInputsStore.getState().watch?.budget.maxTrackPoints).toBe(polar);
  expect(labelled(tree, 'Make the file').props.disabled).toBe(false);
  expect(labelled(tree, 'Reset limits')).toBeUndefined();
});

it('announces the brand as one choice of several, the types as a checklist', async () => {
  mockParams = { trailId: 'syn', ...watchExportRouteParams(undefined, { startKm: 20 }) };
  const tree = render();
  await press(tree, 'Garmin');
  const role = (label: string) => labelled(tree, label).props;
  expect(role('Garmin')).toMatchObject({
    accessibilityRole: 'radio',
    accessibilityState: { checked: true },
  });
  expect(role('Polar')).toMatchObject({
    accessibilityRole: 'radio',
    accessibilityState: { checked: false },
  });
  expect(role('Include Mile marker').accessibilityRole).toBe('checkbox');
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
  // Not dropped without a word.
  expect(texts(tree)).toContain(WATCH_FILE_STALE);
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
  // Said before the picker opens, where Android's refusal of Download would read as a dead end.
  expect(texts(tree)).toContain(SAVE_FOLDER_HINT);
  (Platform as { OS: string }).OS = 'ios';
  await press(tree, 'Huawei');
  await press(tree, 'Make the file');
  expect(actions()).toEqual(['Share']);
  expect(texts(tree)).not.toContain(SAVE_FOLDER_HINT);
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
  // No "Open with" for a FIT: Android has no way to find an app that reads one.
  expect(
    buttons(tree)
      .filter((label) => label.endsWith('.fit'))
      .map((label) => label.replace(/ \S+$/, '')),
  ).toEqual(['Share', 'Save to device']);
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
  mockTrackState = { state: 'unavailable', reason: 'import' };
  mockThinReason = 'import';
  const imported = render();
  expect(labelled(imported, 'Download full track')).toBeUndefined();
  expect(texts(imported)).toContain('reason:import');
});
