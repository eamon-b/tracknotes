/**
 * The list as something to move around in: the profile strip scrolls it (and
 * unfolds what the hiker has passed), a row opens in place to what comes next
 * and to the map and profile, every row can be measured from one of them, and
 * the names can be searched. Skia and the gestures are stood in for; the
 * gestures' own callbacks are fired as the native side would.
 */

import React from 'react';
import { FlatList, StyleSheet, TextInput } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer, type TestInstance } from 'react-test-renderer';
import { WaypointListPane } from '../WaypointListPane';
import { GuideFocusProvider, useGuideFocus, useGuidePaneFocus } from '../GuideFocusContext';
import type { TrailJson } from '../../../services/trail-loader';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const mockPush = jest.fn();
let mockPosition: { currentKm: number | null; status: string };
// One router for good, as expo-router's is: a new one a render would redraw every row.
const mockRouter = { push: mockPush };
jest.mock('expo-router', () => ({ useRouter: () => mockRouter }));

let mockGuideTrail: unknown;
let mockTrailId = 'heysen';
let mockDirection = 'default';
jest.mock('../GuideContext', () => ({
  useGuide: () => ({
    trailId: mockTrailId,
    direction: mockDirection,
    baseTrail: mockGuideTrail,
    trail: mockGuideTrail,
  }),
}));
jest.mock('../GuidePositionContext', () => ({ useGuidePositionContext: () => mockPosition }));
jest.mock('../../../state/favorites-store', () => ({
  useFavoritesStore: (selector: (s: unknown) => unknown) => selector({ byTrail: {} }),
}));
jest.mock('../../../state/settings-store', () => ({
  useSettingsStore: (selector: (s: unknown) => unknown) => selector({ units: 'km' }),
}));
const mockNoWater = new Map();
jest.mock('../use-water-status', () => ({ useWaterStatus: () => mockNoWater }));
const mockPois: unknown[] = [];
jest.mock('../use-visible-pois', () => ({ useVisiblePois: () => mockPois }));

/** How often each row's icon has drawn, by type: a memoised row draws once. */
const mockIconDraws: Record<string, number> = {};
jest.mock('../RowIcon', () => ({
  ROW_ICON_SIZE: 34,
  RowIcon: ({ type }: { type: string }) => {
    mockIconDraws[type] = (mockIconDraws[type] ?? 0) + 1;
    return null;
  },
}));

jest.mock('@shopify/react-native-skia', () => {
  const container = ({ children }: { children?: unknown }) => children ?? null;
  const make = () => ({
    moveTo: jest.fn(),
    lineTo: jest.fn(),
    close: jest.fn(),
    detach: () => ({ dispose: jest.fn() }),
    dispose: jest.fn(),
  });
  return {
    Canvas: container,
    Path: () => null,
    Line: () => null,
    Circle: () => null,
    vec: (x: number, y: number) => ({ x, y }),
    Skia: { PathBuilder: { Make: make } },
  };
});

type GestureCallbacks = Record<string, (e: { x: number }) => void> & { maxDistance?: number };
const mockGestures: Record<string, GestureCallbacks[]> = { pan: [], tap: [] };
jest.mock('react-native-gesture-handler', () => ({
  GestureDetector: ({ children }: { children: unknown }) => children,
  usePanGesture: (config: GestureCallbacks) => mockGestures.pan.push(config),
  useTapGesture: (config: GestureCallbacks) => mockGestures.tap.push(config),
  useCompetingGestures: () => null,
}));

const displayPoints = Array.from({ length: 31 }, (_, km) => ({
  lat: 0,
  lon: km / 100,
  dist: km,
  ele: 100 + 10 * km,
}));

/** Climbs 10 m and drops 5 m a km. */
const place = (id: string, name: string, type: string, km: number, more: object = {}) => ({
  id,
  name,
  type,
  lat: 1,
  lon: km / 100,
  totalDistance: km,
  totalAscent: 10 * km,
  totalDescent: 5 * km,
  ...more,
});

const trail = {
  track: { totalDistance: 30, points: [], displayPoints },
  waypoints: [
    place('w_start', 'Trailhead', 'trailhead', 0),
    place('w_creek', 'Kennedy Creek', 'creek', 10),
    place('w_camp', 'Ridge Camp', 'campsite', 20),
    place('w_turn', 'Tank turn-off', 'water-access', 22),
    place('w_hut', 'Stone Hut', 'hut', 24, {
      offTrailPath: [
        [0, 0.24],
        [1, 0.24],
      ],
    }),
    place('w_tank', 'Far Tank', 'water-tank', 28),
  ],
} as unknown as TrailJson;

const showPoint = jest.fn();
const showKm = jest.fn();
let otherPaneHolds: boolean;
let pane: string;
let goTo: (next: 'map' | 'elevation' | 'list') => void;

function OtherPanes() {
  useGuidePaneFocus('map', { showPoint });
  useGuidePaneFocus('elevation', {
    showKm,
    capture: () => ({ startKm: 19, endKm: 29 }),
    holdsPlace: () => otherPaneHolds,
  });
  const focus = useGuideFocus();
  React.useEffect(() => {
    pane = focus.pane;
    goTo = focus.switchPane;
  });
  return null;
}

function Guide() {
  return (
    <GuideFocusProvider initialPane="list" scheduler={(fn) => fn()}>
      <OtherPanes />
      <WaypointListPane trail={mockGuideTrail as TrailJson} />
    </GuideFocusProvider>
  );
}

const flush = () => act(() => jest.runOnlyPendingTimers());

function render(): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<Guide />);
  });
  flush();
  // The strip draws, and can be scrubbed, once it knows its width: 40 px of
  // clearance each side of 300 px, so 10 px a km.
  act(() => {
    strip(tree).props.onLayout!({ nativeEvent: { layout: { width: 380, height: 68 } } });
  });
  return tree;
}

const byLabel = (tree: ReactTestRenderer, label: string | RegExp): TestInstance[] =>
  tree.root.findAll(
    (n) =>
      typeof n.props.accessibilityLabel === 'string' &&
      typeof n.props.onPress === 'function' &&
      (typeof label === 'string'
        ? n.props.accessibilityLabel === label
        : label.test(n.props.accessibilityLabel)),
  );

function press(tree: ReactTestRenderer, label: string | RegExp): void {
  const [target] = byLabel(tree, label);
  if (!target) throw new Error(`nothing to press labelled ${label}`);
  act(() => (target.props.onPress as () => void)());
  flush();
}

function pressChip(tree: ReactTestRenderer, label: string): void {
  const [chip] = tree.root.findAll(
    (n) =>
      typeof n.props.onPress === 'function' &&
      (n.props.accessibilityState as { selected?: boolean } | undefined)?.selected != null &&
      n.findAll((c) => c.props.children === label).length > 0,
  );
  act(() => (chip.props.onPress as () => void)());
  flush();
}

function strip(tree: ReactTestRenderer): TestInstance {
  return tree.root.findAll((n) => n.props.accessibilityRole === 'adjustable')[0];
}

const rows = (tree: ReactTestRenderer) =>
  byLabel(tree, /^Open /).map((n) => n.props.accessibilityLabel as string);
const rowNames = (tree: ReactTestRenderer) =>
  rows(tree).map((label) => label.split(',')[0].replace('Open ', ''));

function texts(tree: ReactTestRenderer): string {
  const out: string[] = [];
  const collect = (node: unknown): void => {
    if (typeof node === 'string') out.push(node);
    else if (Array.isArray(node)) node.forEach(collect);
  };
  tree.root.findAll(() => true).forEach((n) => collect(n.props.children));
  return out.join(' ');
}

/** Fires a gesture's callback as gesture-handler would, on its latest config. */
const gesture = (kind: 'pan' | 'tap', callback: string, x: number) =>
  act(() => mockGestures[kind][mockGestures[kind].length - 1][callback]({ x }));

let scrollToIndex: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers();
  mockPush.mockClear();
  showPoint.mockClear();
  showKm.mockClear();
  mockGestures.pan.length = 0;
  mockGestures.tap.length = 0;
  mockPosition = { currentKm: null, status: 'no-permission' };
  mockTrailId = 'heysen';
  mockDirection = 'default';
  mockPois.length = 0;
  otherPaneHolds = true;
  mockGuideTrail = trail;
  scrollToIndex = jest.spyOn(FlatList.prototype, 'scrollToIndex').mockImplementation(() => {});
});

let mounted: ReactTestRenderer | null = null;
afterEach(() => {
  act(() => mounted?.unmount());
  mounted = null;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const open = () => (mounted = render());

/** The FlatList itself, to tell a new list from the same one with other rows. */
const listInstance = (tree: ReactTestRenderer) =>
  (tree.root.findAllByType(FlatList)[0] as unknown as { instance: unknown }).instance;
/** Long enough for a resting finger to scroll the list, not for the readout to go. */
const pause = () => act(() => jest.advanceTimersByTime(100));

describe('the profile strip', () => {
  it('scrolls the list where a drag pauses or lifts, once a row, and reads it off', () => {
    const tree = open();
    // Moving, only the readout follows the finger.
    gesture('pan', 'onActivate', 40 + 150);
    gesture('pan', 'onUpdate', 40 + 98);
    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(texts(tree)).toContain('9.8 km');
    pause();
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 1, viewPosition: 0, animated: false });
    expect(texts(tree)).toContain('Kennedy Creek');
    expect(texts(tree)).toContain('9.8 km');
    expect(texts(tree)).toContain('198 m');

    gesture('pan', 'onUpdate', 40 + 101);
    pause();
    expect(scrollToIndex).toHaveBeenCalledTimes(1);
    gesture('pan', 'onUpdate', 40 + 199);
    gesture('pan', 'onDeactivate', 40 + 199);
    expect(scrollToIndex).toHaveBeenCalledTimes(2);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 2, viewPosition: 0, animated: false });

    // The readout outlasts the finger, then goes.
    expect(texts(tree)).toContain('19.9 km');
    act(() => jest.advanceTimersByTime(2000));
    expect(texts(tree)).not.toContain('19.9 km');
    expect(scrollToIndex).toHaveBeenCalledTimes(2);
  });

  it('scrolls nothing once the pane has gone mid-drag', () => {
    const tree = open();
    gesture('pan', 'onActivate', 40 + 98);
    act(() => tree.unmount());
    mounted = null;
    expect(jest.getTimerCount()).toBe(0);
  });

  it('does not take a short flick for a tap', () => {
    open();
    expect(mockGestures.tap[0].maxDistance).toBe(12);
  });

  it('scrolls on a tap', () => {
    open();
    gesture('tap', 'onDeactivate', 40 + 280);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 5, viewPosition: 0, animated: false });
  });

  it('unfolds the rows already passed when scrubbed back to them', () => {
    mockPosition = { currentKm: 21, status: 'fix' };
    const tree = open();
    expect(rowNames(tree)).not.toContain('Kennedy Creek');
    gesture('pan', 'onActivate', 40 + 100);
    flush();
    expect(rowNames(tree)).toContain('Kennedy Creek');
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 1, viewPosition: 0, animated: false });
  });

  it('counts from the first unfolded row while the passed ones stay folded', () => {
    mockPosition = { currentKm: 21, status: 'fix' };
    const tree = open();
    gesture('tap', 'onDeactivate', 40 + 240);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 1, viewPosition: 0, animated: false });
    expect(rowNames(tree)).not.toContain('Kennedy Creek');
  });

  it('bands the rows on screen, without touching the list', () => {
    const tree = open();
    const list = tree.root.findAllByType(FlatList)[0];
    const before = list.props;
    const show = list.props.onViewableItemsChanged as (e: unknown) => void;
    const data = list.props.data as unknown[];
    act(() => show({ viewableItems: data.slice(1, 3).map((item) => ({ item })) }));

    const band = tree.root.findAll((n) => n.props.testID === 'list-strip-band')[0];
    expect(StyleSheet.flatten(band.props.style as object)).toMatchObject({ left: 140, width: 100 });
    expect(strip(tree).props.accessibilityValue).toEqual({
      text: 'Showing 10.0 km to 20.0 km of 30.0 km',
    });
    // The same props object: neither the pane nor the list has rendered again.
    expect(tree.root.findAllByType(FlatList)[0].props).toBe(before);
  });

  it('drops the band when the last row is passed', () => {
    mockPosition = { currentKm: 27, status: 'fix' };
    const tree = open();
    const list = tree.root.findAllByType(FlatList)[0];
    act(() =>
      (list.props.onViewableItemsChanged as (e: unknown) => void)({
        viewableItems: (list.props.data as unknown[]).map((item) => ({ item })),
      }),
    );
    expect(tree.root.findAll((n) => n.props.testID === 'list-strip-band')).not.toHaveLength(0);
    mockPosition = { currentKm: 29, status: 'fix' };
    act(() => tree.update(<Guide />));
    expect(rowNames(tree)).toEqual([]);
    expect(tree.root.findAll((n) => n.props.testID === 'list-strip-band')).toHaveLength(0);
    expect(strip(tree).props.accessibilityValue).toEqual({ text: '30.0 km in all' });
  });

  it('steps through the list for a screen reader', () => {
    const tree = open();
    const list = tree.root.findAllByType(FlatList)[0];
    const data = list.props.data as unknown[];
    act(() =>
      (list.props.onViewableItemsChanged as (e: unknown) => void)({
        viewableItems: data.slice(1, 4).map((item) => ({ item })),
      }),
    );
    const step = (actionName: string) =>
      act(() =>
        (strip(tree).props.onAccessibilityAction as (e: unknown) => void)({
          nativeEvent: { actionName },
        }),
      );
    step('increment');
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 3, viewPosition: 0, animated: false });
    step('decrement');
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 0, viewPosition: 0, animated: false });
  });

  it('keeps one gesture config, so a render cannot cancel a drag', () => {
    const tree = open();
    act(() => tree.update(<Guide />));
    expect(new Set(mockGestures.pan).size).toBe(1);
    expect(new Set(mockGestures.tap).size).toBe(1);
  });

  it('jumps to a row far past the measured ones, and puts back what is above it', () => {
    // A place every 100 m: 300 rows, of which the list has rendered a few.
    mockGuideTrail = {
      ...trail,
      waypoints: Array.from({ length: 300 }, (_, i) => place(`w${i}`, `Post ${i}`, 'gate', i / 10)),
    };
    const tree = open();
    const list = () => tree.root.findAllByType(FlatList)[0];
    const keys = () => (list().props.data as { key: string }[]).map((row) => row.key);
    scrollToIndex.mockImplementation((request: { index: number }) =>
      (list().props.onScrollToIndexFailed as (info: unknown) => void)({
        index: request.index,
        averageItemLength: 80,
        highestMeasuredFrameIndex: 9,
      }),
    );
    gesture('tap', 'onDeactivate', 40 + 250);
    flush();
    // The list starts again from Post 250, with nothing rendered on the way.
    expect(keys()[0]).toBe('w250');
    expect(rowNames(tree)[0]).toBe('Post 250');

    // No padding on top, or the position held would be the spacer's.
    expect(StyleSheet.flatten(list().props.contentContainerStyle as object)).toMatchObject({
      paddingTop: 0,
    });
    scrollToIndex.mockClear().mockImplementation(() => {});
    act(() => (list().props.onStartReached as () => void)());
    expect(keys()[0]).toBe('w210');
    // Once they are laid out, the row jumped to is put back on top.
    act(() => jest.advanceTimersByTime(1000));
    expect(scrollToIndex.mock.calls).toEqual([[{ index: 40, viewPosition: 0, animated: false }]]);
    scrollToIndex.mockImplementation((request: { index: number }) =>
      (list().props.onScrollToIndexFailed as (info: unknown) => void)({
        index: request.index,
        averageItemLength: 80,
        highestMeasuredFrameIndex: 9,
      }),
    );
    expect(list().props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });

    // Back before the rows it holds is a jump too; near ones are scrolled to.
    gesture('tap', 'onDeactivate', 40 + 50);
    flush();
    expect(keys()[0]).toBe('w50');
    scrollToIndex.mockClear().mockImplementation(() => {});
    gesture('tap', 'onDeactivate', 40 + 51);
    expect(scrollToIndex).toHaveBeenCalledWith({ index: 1, viewPosition: 0, animated: false });

    // Rows put back above while a scroll waits for layout do not misplace it.
    scrollToIndex.mockImplementationOnce((request: { index: number }) =>
      (list().props.onScrollToIndexFailed as (info: unknown) => void)({
        index: request.index,
        averageItemLength: 80,
        highestMeasuredFrameIndex: 9,
      }),
    );
    gesture('tap', 'onDeactivate', 40 + 70);
    act(() => (list().props.onStartReached as () => void)());
    expect(keys()[0]).toBe('w10');
    act(() => jest.advanceTimersByTime(200));
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 60, viewPosition: 0, animated: false });

    // Rows above have moved the indexes, so a landing is asked for once more.
    scrollToIndex.mockClear().mockImplementation(() => {});
    gesture('tap', 'onDeactivate', 40 + 80);
    act(() => jest.advanceTimersByTime(1000));
    expect(scrollToIndex.mock.calls).toEqual([
      [{ index: 70, viewPosition: 0, animated: false }],
      [{ index: 70, viewPosition: 0, animated: false }],
    ]);
    // Unless the hiker has taken hold of the list by then.
    scrollToIndex.mockClear();
    gesture('tap', 'onDeactivate', 40 + 90);
    act(() => (list().props.onScrollBeginDrag as () => void)());
    act(() => jest.advanceTimersByTime(1000));
    expect(scrollToIndex).toHaveBeenCalledTimes(1);

    // Another filter is another list, whole again.
    pressChip(tree, 'Camp');
    pressChip(tree, 'All');
    expect(keys()).toHaveLength(300);
    expect(list().props.onStartReached).toBeUndefined();
  });

  it('says nothing of climb or height for a route imported without any', () => {
    mockGuideTrail = {
      ...trail,
      track: { ...trail.track, displayPoints: displayPoints.map((p) => ({ ...p, ele: 0 })) },
      waypoints: trail.waypoints.map((wp) => ({
        ...wp,
        elevation: 0,
        totalAscent: 0,
        totalDescent: 0,
      })),
    };
    const tree = open();
    expect(texts(tree)).toContain('10.0 km from Kennedy Creek');
    gesture('tap', 'onDeactivate', 40 + 100);
    expect(texts(tree)).toContain('Kennedy Creek');
    press(tree, 'More about Ridge Camp');
    press(tree, 'Measure from Ridge Camp');
    expect(texts(tree)).toContain('8.0 km on');
    expect(texts(tree)).not.toMatch(/↑|\b0 m/);
    expect(rows(tree).join(' ')).not.toContain('elevation');
  });

  it('is left out for a trail with no display track', () => {
    mockGuideTrail = { ...trail, track: { totalDistance: 30, points: [] } };
    act(() => {
      mounted = TestRenderer.create(<Guide />);
    });
    flush();
    expect(strip(mounted!)).toBeUndefined();
    expect(rowNames(mounted!)).toHaveLength(6);
  });
});

describe('the list itself', () => {
  it('starts afresh for other rows: a filter, a search, a fold, the other direction', () => {
    mockPosition = { currentKm: 21, status: 'fix' };
    const tree = open();
    const seen = [listInstance(tree)];
    const expectNew = () => {
      expect(seen).not.toContain(listInstance(tree));
      seen.push(listInstance(tree));
    };
    pressChip(tree, 'Shelter');
    expectNew();
    pressChip(tree, 'All');
    expectNew();
    const [header] = tree.root.findAll(
      (n) =>
        typeof n.props.onPress === 'function' &&
        n.props.children !== undefined &&
        n.findAll((c) => c.props.children === 'Show 3 previous').length > 0,
    );
    act(() => (header.props.onPress as () => void)());
    expectNew();
    mockDirection = 'reversed';
    act(() => tree.update(<Guide />));
    expectNew();
    press(tree, 'Search by name');
    act(() =>
      (tree.root.findAllByType(TextInput)[0].props.onChangeText as (text: string) => void)('hut'),
    );
    expectNew();
    // The new one still reports its rows, and scrolls.
    gesture('tap', 'onDeactivate', 40 + 240);
    expect(scrollToIndex.mock.contexts.at(-1)).toBe(listInstance(tree));
  });

  it('stays the same one through a GPS fix, an opened row and measuring', () => {
    mockPosition = { currentKm: 1, status: 'fix' };
    const tree = open();
    const list = listInstance(tree);
    mockPosition = { currentKm: 11, status: 'fix' };
    act(() => tree.update(<Guide />));
    expect(rowNames(tree)).not.toContain('Kennedy Creek');
    press(tree, 'More about Ridge Camp');
    press(tree, 'Measure from Ridge Camp');
    expect(listInstance(tree)).toBe(list);
  });
});

describe('legs', () => {
  it('say how far and how much climb from the row above, on screen and aloud', () => {
    const tree = open();
    expect(texts(tree)).toContain('10.0 km from Kennedy Creek · ↑ 100 m ↓ 50 m');
    expect(rows(tree)).toContain(
      'Open Ridge Camp, Campsite, at 20.0 km, 10.0 km from Kennedy Creek, 100 m up, 50 m down',
    );
  });

  it('follow the filter, and do not change when passed rows fold', () => {
    mockPosition = { currentKm: 21, status: 'fix' };
    const tree = open();
    // Ridge Camp is folded away, and still the row above.
    expect(texts(tree)).toContain('2.0 km from Ridge Camp');
    pressChip(tree, 'Shelter');
    expect(texts(tree)).not.toContain('from Ridge Camp');
  });
});

describe('an open row', () => {
  it('opens in place, one at a time, and a tap on the row still opens the waypoint', () => {
    const tree = open();
    const isOpen = (name: string) =>
      (byLabel(tree, `More about ${name}`)[0].props.accessibilityState as { expanded: boolean })
        .expanded;
    press(tree, 'More about Trailhead');
    expect(isOpen('Trailhead')).toBe(true);
    press(tree, 'More about Ridge Camp');
    expect(isOpen('Trailhead')).toBe(false);
    expect(isOpen('Ridge Camp')).toBe(true);
    expect(mockPush).not.toHaveBeenCalled();
    press(tree, /^Open Ridge Camp/);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/guide/[trailId]/waypoint/[waypointId]',
      params: { trailId: 'heysen', waypointId: 'w_camp' },
    });
  });

  it('says what comes next, whatever the filter, and never calls a turn-off water', () => {
    const tree = open();
    pressChip(tree, 'Camp');
    press(tree, 'More about Ridge Camp');
    expect(byLabel(tree, 'Next water: Far Tank, 8.0 km')).not.toHaveLength(0);
    expect(byLabel(tree, 'Next camp, hut or town: Stone Hut, 4.0 km')).not.toHaveLength(0);
    expect(byLabel(tree, /^Next food/)).toHaveLength(0);
    expect(texts(tree)).toContain('no trail waypoint further on');
  });

  it('names water level with the place, and water nearer behind it', () => {
    mockGuideTrail = {
      ...trail,
      waypoints: [
        place('w_tank1', 'Dam Tank', 'water-tank', 10),
        place('w_camp1', 'Dam Camp', 'campsite', 10),
        place('w_tank2', 'Gap Tank', 'water-tank', 19.98),
        place('w_camp2', 'Gap Camp', 'campsite', 20),
      ],
    };
    const tree = open();
    press(tree, 'More about Dam Camp');
    expect(byLabel(tree, 'Water at the same km: Dam Tank')).not.toHaveLength(0);
    expect(byLabel(tree, 'Next water: Gap Tank, 10.0 km')).not.toHaveLength(0);
    expect(byLabel(tree, /^Water behind/)).toHaveLength(0);
    press(tree, 'More about Gap Camp');
    expect(texts(tree)).toContain('no trail waypoint further on');
    press(tree, 'Water behind: Gap Tank, 20 m back');
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 2, viewPosition: 0.3, animated: true });
  });

  it('scrolls to the next place when it is listed', () => {
    const tree = open();
    press(tree, 'More about Ridge Camp');
    press(tree, /^Next water/);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 5, viewPosition: 0.3, animated: true });
  });

  it('goes back to All for a next place the filter hides', () => {
    const tree = open();
    pressChip(tree, 'Camp');
    expect(rowNames(tree)).toEqual(['Ridge Camp']);
    press(tree, 'More about Ridge Camp');
    press(tree, /^Next water/);
    expect(rowNames(tree)).toHaveLength(6);
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 5, viewPosition: 0, animated: false });
  });

  it('shows the place on the map, with the walk in to it', () => {
    const tree = open();
    press(tree, 'More about Stone Hut');
    press(tree, 'Show Stone Hut on map');
    expect(pane).toBe('map');
    expect(showPoint).toHaveBeenCalledWith({
      lat: 1,
      lon: 0.24,
      accessPath: [
        [0, 0.24],
        [1, 0.24],
      ],
    });
  });

  it('shows the place on the elevation profile', () => {
    const tree = open();
    press(tree, 'More about Stone Hut');
    press(tree, 'Show Stone Hut on elevation profile');
    expect(pane).toBe('elevation');
    expect(showKm).toHaveBeenCalledWith(24);
  });

  it('is still there on the way back, unless the other pane was moved', () => {
    mockPosition = { currentKm: 21, status: 'fix' };
    const tree = open();
    press(tree, 'More about Stone Hut');
    press(tree, 'Show Stone Hut on elevation profile');
    act(() => goTo('list'));
    flush();
    expect(pane).toBe('list');
    expect(scrollToIndex).not.toHaveBeenCalled();
    expect(rowNames(tree)).not.toContain('Ridge Camp');

    press(tree, 'Show Stone Hut on elevation profile');
    otherPaneHolds = false;
    act(() => goTo('list'));
    flush();
    // From km 19, which is behind the hiker, so unfolded.
    expect(rowNames(tree)).toContain('Ridge Camp');
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 2, viewPosition: 0, animated: false });
  });

  it('redraws only the rows whose words change', () => {
    mockPosition = { currentKm: 1, status: 'fix' };
    mockPois.push({
      id: 1,
      type: 'node',
      category: 'restaurant',
      name: 'Bakery',
      lat: 0,
      lon: 0.15,
      tags: {},
      distanceAlongTrail: 15,
      distanceFromTrail: 0,
    });
    const tree = open();
    const before = { ...mockIconDraws };
    press(tree, 'More about Ridge Camp');
    expect(mockIconDraws.creek).toBe(before.creek);
    expect(mockIconDraws.campsite).toBe(before.campsite + 1);
    expect(before.restaurant).toBeGreaterThan(0);
    expect(mockIconDraws.restaurant).toBe(before.restaurant);

    // A fix 10 m on: no figure moves, so no row draws.
    const settled = { ...mockIconDraws };
    mockPosition = { currentKm: 1.01, status: 'fix' };
    act(() => tree.update(<Guide />));
    expect(mockIconDraws).toEqual(settled);
  });
});

describe('measuring from a place', () => {
  function measureFromCamp(): ReactTestRenderer {
    const tree = open();
    press(tree, 'More about Ridge Camp');
    press(tree, 'Measure from Ridge Camp');
    return tree;
  }

  it('gives every row its distance and climb from there', () => {
    mockPosition = { currentKm: 1, status: 'fix' };
    const tree = measureFromCamp();
    expect(texts(tree)).toContain('8.0 km on');
    expect(texts(tree)).toContain('From Ridge Camp: ↑ 80 m ↓ 40 m');
    expect(texts(tree)).toContain('10.0 km back');
    expect(texts(tree)).toContain('To Ridge Camp: ↑ 100 m ↓ 50 m');
    // Neither the distance from the hiker nor the legs are mixed in with them.
    expect(texts(tree)).not.toContain(' ahead');
    expect(texts(tree)).not.toContain('km from Kennedy Creek');
    expect(rows(tree)).toContain(
      'Open Far Tank, Water tank, 8.0 km on from Ridge Camp, 80 m up, 40 m down walking from Ridge Camp',
    );
  });

  it('survives a filter change that hides the place, and clears from the bar', () => {
    const tree = measureFromCamp();
    pressChip(tree, 'Shelter');
    expect(rowNames(tree)).toEqual(['Stone Hut']);
    expect(texts(tree)).toContain('4.0 km on');
    press(tree, 'Stop measuring from Ridge Camp');
    expect(texts(tree)).not.toContain('4.0 km on');
    expect(byLabel(tree, 'Stop measuring from Ridge Camp')).toHaveLength(0);
  });

  it('stays on the place through a direction flip, and not onto another trail', () => {
    const tree = measureFromCamp();
    mockGuideTrail = {
      ...trail,
      waypoints: trail.waypoints.map((wp) => ({ ...wp, totalDistance: 30 - wp.totalDistance! })),
    };
    act(() => tree.update(<Guide />));
    flush();
    expect(texts(tree)).toContain('8.0 km back');

    mockTrailId = 'aawt';
    act(() => tree.update(<Guide />));
    flush();
    // The open row has an "8.0 km back" of its own, so look at the bar and a row.
    expect(byLabel(tree, 'Stop measuring from Ridge Camp')).toHaveLength(0);
    expect(rows(tree).join(' ')).not.toMatch(/(on|back) from Ridge Camp/);
  });
});

describe('searching by name', () => {
  function search(tree: ReactTestRenderer, query: string): void {
    const [input] = tree.root.findAllByType(TextInput);
    act(() => (input.props.onChangeText as (text: string) => void)(query));
    flush();
  }

  it('narrows the rows within the chip, with no legs, and closes back to normal', () => {
    const tree = open();
    press(tree, 'Search by name');
    search(tree, 'tank');
    expect(rowNames(tree)).toEqual(['Tank turn-off', 'Far Tank']);
    expect(texts(tree)).not.toContain('km from ');

    search(tree, 'hut');
    pressChip(tree, 'Camp');
    expect(rowNames(tree)).toEqual([]);
    expect(texts(tree)).toContain('No places match "hut" under Camp.');
    pressChip(tree, 'All');

    press(tree, 'Close search');
    expect(tree.root.findAllByType(TextInput)).toHaveLength(0);
    expect(rowNames(tree)).toHaveLength(6);
    expect(texts(tree)).toContain('km from ');
  });

  it('goes back to where the list was when it ends, closed or cleared', () => {
    const tree = open();
    const show = (from: number, to: number) => {
      const list = tree.root.findAllByType(FlatList)[0];
      const items = (list.props.data as unknown[]).slice(from, to).map((item) => ({ item }));
      act(() =>
        (list.props.onViewableItemsChanged as (e: unknown) => void)({ viewableItems: items }),
      );
    };
    show(2, 4);
    press(tree, 'Search by name');
    search(tree, 'tank');
    show(0, 2);
    search(tree, 'tank t');
    press(tree, 'Close search');
    expect(scrollToIndex).toHaveBeenLastCalledWith({ index: 2, viewPosition: 0, animated: false });

    // From the top there is nothing to go back to.
    scrollToIndex.mockClear();
    show(0, 3);
    press(tree, 'Search by name');
    search(tree, 'hut');
    search(tree, '');
    expect(scrollToIndex).not.toHaveBeenCalled();
  });

  it('finds a place already passed without unfolding the rest', () => {
    mockPosition = { currentKm: 21, status: 'fix' };
    const tree = open();
    press(tree, 'Search by name');
    search(tree, 'kennedy');
    expect(rowNames(tree)).toEqual(['Kennedy Creek']);
    press(tree, 'Close search');
    expect(rowNames(tree)).not.toContain('Kennedy Creek');
  });
});
