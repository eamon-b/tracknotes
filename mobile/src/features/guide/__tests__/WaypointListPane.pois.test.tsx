/**
 * OpenStreetMap rows in the datasheet: where they land in the order, how they
 * are badged, which chips show them, the footer credit, and the route a tap
 * opens. Theme, router, contexts, stores and the DB-backed hooks are mocked, so
 * this is a pure render assertion over `useVisiblePois`' output — the global POI
 * switches are the settings store's business, tested there.
 */

import React from 'react';
import { FlatList } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer, type TestInstance } from 'react-test-renderer';
import type { TrailPOI } from '@lib/trail-types';
import { WaypointListPane } from '../WaypointListPane';
import { useVisiblePois } from '../use-visible-pois';
import type { TrailJson } from '../../../services/trail-loader';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const mockPush = jest.fn();
let mockPosition: { currentKm: number | null; status: string } = {
  currentKm: null,
  status: 'no-permission',
};
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

/** The trail the guide context serves (the pane's own, set by `render`). */
let mockGuideTrail: unknown;

jest.mock('../GuideContext', () => ({
  useGuide: () => ({
    trailId: 'heysen',
    direction: 'default',
    baseTrail: mockGuideTrail,
    trail: mockGuideTrail,
  }),
}));

jest.mock('../GuidePositionContext', () => ({
  useGuidePositionContext: () => mockPosition,
}));

jest.mock('../../../state/favorites-store', () => ({
  useFavoritesStore: (selector: (s: unknown) => unknown) => selector({ byTrail: {} }),
}));

jest.mock('../../../state/settings-store', () => ({
  useSettingsStore: (selector: (s: unknown) => unknown) => selector({ units: 'km' }),
}));

// Drawn with Skia, and tested in ListProfileStrip.test.tsx.
jest.mock('../ListProfileStrip', () => ({ ListProfileStrip: () => null }));

jest.mock('../use-water-status', () => ({
  useWaterStatus: () => new Map(),
}));

jest.mock('../use-visible-pois', () => ({
  useVisiblePois: jest.fn(() => []),
}));

const mockVisiblePois = useVisiblePois as jest.MockedFunction<typeof useVisiblePois>;

function poi(overrides: Partial<TrailPOI> & Pick<TrailPOI, 'id' | 'category'>): TrailPOI {
  return {
    type: 'node',
    lat: -34.9,
    lon: 138.6,
    name: null,
    tags: {},
    distanceAlongTrail: 0,
    distanceFromTrail: 0.4,
    ...overrides,
  };
}

/** One POI of each family the chips reach, spread along the trail. */
const pois: TrailPOI[] = [
  poi({ id: 1, category: 'water', name: 'Kanmantoo Tank', distanceAlongTrail: 6 }),
  poi({ id: 2, category: 'camping', name: 'Mount Crawford Camp', distanceAlongTrail: 12 }),
  poi({ id: 3, category: 'restaurant', name: 'Bakery', distanceAlongTrail: 18 }),
  poi({ id: 4, category: 'water', distanceAlongTrail: 21 }),
];

const trail = {
  track: { totalDistance: 30, points: [] },
  waypoints: [
    { id: 'w_start', name: 'Trailhead', type: 'trailhead', totalDistance: 0 },
    { id: 'w_creek', name: 'Kennedy Creek', type: 'creek', totalDistance: 12 },
    { id: 'w_camp', name: 'Ridge Camp', type: 'campsite', totalDistance: 20 },
    { id: 'w_hut', name: 'Stone Hut', type: 'hut', totalDistance: 24 },
  ],
} as unknown as TrailJson;

function collectText(node: unknown, out: string[]): void {
  if (typeof node === 'string') out.push(node);
  else if (typeof node === 'number') out.push(String(node));
  else if (Array.isArray(node)) node.forEach((n) => collectText(n, out));
}

function allText(tree: ReactTestRenderer): string {
  const texts: string[] = [];
  tree.root.findAll(() => true).forEach((n) => collectText(n.props.children, texts));
  return texts.join(' ');
}

/** Every string rendered under one node, in order. */
function textOf(node: TestInstance): string {
  const out: string[] = [];
  node.findAll(() => true).forEach((n) => collectText(n.props.children, out));
  // A composite and its host node both carry the same children, so every string
  // is collected twice in a row; keep the first of each pair.
  return out.filter((text, i) => text !== out[i - 1]).join(' ');
}

/** Row labels in render order — "Open X" for a waypoint, "… (OpenStreetMap)" for a POI. */
function rowLabels(tree: ReactTestRenderer): string[] {
  return (
    tree.root
      .findAll((n) => typeof n.props.accessibilityLabel === 'string' && n.props.onPress != null)
      .map((n) => n.props.accessibilityLabel as string)
      // The rows themselves, not each one's "More about X" chevron or the search button.
      .filter((label) => label.startsWith('Open '))
      // Which rows, not their details: the full label has a test of its own.
      .map((label) => label.split(',')[0] + (/, [^,]* off trail/.exec(label)?.[0] ?? ''))
  );
}

/** Press a filter chip by its label (chips are the pressables carrying a selected state). */
function pressChip(tree: ReactTestRenderer, label: string): void {
  const [chip] = tree.root.findAll(
    (n) =>
      typeof n.props.onPress === 'function' &&
      n.props.accessibilityState != null &&
      textOf(n) === label,
  );
  press(chip);
}

/** Fire a pressable's onPress inside act, the way a tap would. */
function press(node: TestInstance): void {
  act(() => {
    (node.props.onPress as () => void)();
  });
}

function render(t: TrailJson = trail): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    mockGuideTrail = t;
    tree = TestRenderer.create(<WaypointListPane trail={t} />);
  });
  // FlatList schedules its cell pass on a timer; flush it here so the rows are
  // settled before the assertions (and nothing lands after the test ends).
  act(() => {
    jest.runOnlyPendingTimers();
  });
  return tree;
}

describe('WaypointListPane POI rows', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockPush.mockClear();
    mockVisiblePois.mockImplementation(() => pois);
  });

  afterEach(() => {
    jest.useRealTimers();
    mockPosition = { currentKm: null, status: 'no-permission' };
  });

  it('says "Here" only for a POI on the trail, level with an on-trail hiker', () => {
    mockVisiblePois.mockImplementation(() => [
      poi({
        id: 9,
        category: 'water',
        name: 'Trailside Tank',
        distanceAlongTrail: 6,
        distanceFromTrail: 0.017,
      }),
      poi({
        id: 10,
        category: 'restaurant',
        name: 'Town Cafe',
        distanceAlongTrail: 6,
        distanceFromTrail: 2,
      }),
    ]);
    mockPosition = { currentKm: 6, status: 'fix' };
    const tree = render();
    const row = (name: string) =>
      textOf(
        tree.root.findAll((n) =>
          String(n.props.accessibilityLabel).startsWith(`Open ${name} (OpenStreetMap)`),
        )[0],
      );
    // The tank is on the line: here. The cafe is 2 km off it: level, not here.
    expect(row('Trailside Tank')).toContain('Here');
    expect(row('Town Cafe')).toContain('Level with you');
    expect(row('Town Cafe')).not.toContain('Here');
  });

  it('never says "Here" while the hiker is off the trail', () => {
    mockVisiblePois.mockImplementation(() => [
      poi({
        id: 9,
        category: 'water',
        name: 'Trailside Tank',
        distanceAlongTrail: 6,
        distanceFromTrail: 0.017,
      }),
    ]);
    mockPosition = { currentKm: 6, status: 'off-trail' };
    const text = allText(render());
    expect(text).not.toContain('Here');
    expect(text).toContain('Level with you');
  });

  it('badges a waypoint off the route with how far, and only that one', () => {
    mockVisiblePois.mockImplementation(() => []);
    const withTurnOff = {
      ...trail,
      waypoints: [
        ...trail.waypoints,
        {
          id: 'w_town',
          name: 'Mount Pleasant',
          type: 'town-access',
          totalDistance: 26,
          offTrailKm: 2.5,
        },
      ],
    } as unknown as TrailJson;
    const tree = render(withTurnOff);
    const row = (name: string) =>
      textOf(
        tree.root.findAll((n) => String(n.props.accessibilityLabel).startsWith(`Open ${name}`))[0],
      );
    expect(row('Mount Pleasant')).toContain('2.5 km off trail');
    // The row is one accessible element, so its label carries the badge's words.
    expect(rowLabels(tree)).toContain('Open Mount Pleasant, 2.5 km off trail');
    expect(rowLabels(tree)).toContain('Open Stone Hut');
    expect(row('Stone Hut')).not.toContain('off trail');
  });

  it('tells a screen reader what a POI is and how far away', () => {
    mockPosition = { currentKm: 5, status: 'fix' };
    const labels = render()
      .root.findAll((n) => n.props.onPress != null)
      .map((n) => n.props.accessibilityLabel);
    expect(labels).toContain(
      'Open Bakery (OpenStreetMap), Food & drink, 13.0 km ahead, 400 m off trail',
    );
  });

  it('interleaves POIs by distance, waypoint first on a tie', () => {
    expect(rowLabels(render())).toEqual([
      'Open Trailhead',
      'Open Kanmantoo Tank (OpenStreetMap), 400 m off trail',
      // Both sit at km 12: the curated waypoint leads, the OSM row reads as an
      // addendum to it.
      'Open Kennedy Creek',
      'Open Mount Crawford Camp (OpenStreetMap), 400 m off trail',
      'Open Bakery (OpenStreetMap), 400 m off trail',
      'Open Ridge Camp',
      'Open Unnamed water (OpenStreetMap), 400 m off trail',
      'Open Stone Hut',
    ]);
  });

  it('badges every POI row OSM and shows its off-trail distance', () => {
    const text = allText(render());
    expect(text).toContain('OSM');
    expect(text).toContain('Food & drink');
    expect(text).toContain('400 m off trail');
    // No fix, so the position column is the plain cumulative km.
    expect(text).toContain('18.0 km');
  });

  it('drops the off-trail line for a POI that is on the trail', () => {
    mockVisiblePois.mockImplementation(() => [
      poi({
        id: 9,
        category: 'water',
        name: 'Trailside Tank',
        distanceAlongTrail: 6,
        distanceFromTrail: 0.017,
      }),
    ]);
    const text = allText(render());
    expect(text).toContain('Trailside Tank');
    expect(text).not.toContain('off trail');
  });

  it('carries the OSM credit as a footer while POI rows are on screen', () => {
    expect(allText(render())).toContain(
      'Rows marked OSM are OpenStreetMap points of interest · © OpenStreetMap contributors',
    );
  });

  it('scopes POI rows to the active chip', () => {
    const tree = render();
    pressChip(tree, 'Water');
    expect(rowLabels(tree)).toEqual([
      'Open Kanmantoo Tank (OpenStreetMap), 400 m off trail',
      'Open Kennedy Creek',
      'Open Unnamed water (OpenStreetMap), 400 m off trail',
    ]);
  });

  it('shows no POI rows — and no footer — under a family OSM has no counterpart for', () => {
    const tree = render();
    pressChip(tree, 'Shelter');
    expect(rowLabels(tree)).toEqual(['Open Stone Hut']);
    expect(allText(tree)).not.toContain('OpenStreetMap');
  });

  it('opens the POI detail route on tap', () => {
    const tree = render();
    const [row] = tree.root.findAll(
      (n) =>
        String(n.props.accessibilityLabel).startsWith('Open Bakery (OpenStreetMap)') &&
        n.props.onPress != null,
    );
    press(row);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/guide/[trailId]/poi/[poiKey]',
      params: { trailId: 'heysen', poiKey: 'node-3' },
    });
  });

  it('renders a trail without POIs exactly as before — waypoints only, no footer', () => {
    mockVisiblePois.mockImplementation(() => []);
    const tree = render();
    expect(rowLabels(tree)).toEqual([
      'Open Trailhead',
      'Open Kennedy Creek',
      'Open Ridge Camp',
      'Open Stone Hut',
    ]);
    expect(allText(tree)).not.toContain('OpenStreetMap');
    expect(allText(tree)).not.toContain('OSM');
  });
});

describe('WaypointListPane re-renders', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('keeps one separator component type, so separators are not remounted', () => {
    // An inline `ItemSeparatorComponent={() => …}` is a new component type per
    // render, and React remounts every separator when the type changes — on
    // every GPS fix, with the position context re-rendering the pane.
    mockVisiblePois.mockReturnValue([]);
    const tree = render();
    const before = tree.root.findAllByType(FlatList)[0].props.ItemSeparatorComponent;
    act(() => tree.update(<WaypointListPane trail={trail} />));
    expect(tree.root.findAllByType(FlatList)[0].props.ItemSeparatorComponent).toBe(before);
    act(() => tree.unmount());
  });
});
