/**
 * The Today screen: the day's rows, the way into a waypoint, the OSM points of
 * interest among them and their filter, and the empty states (no plan for
 * today, a rest day).
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Text } from 'react-native';
import type { ComputedDay } from '@lib/plan-types';
import { defaultPoiFilterState, type PoiFilterState } from '@lib/poi-display';
import type { TrailPOI } from '@lib/trail-types';
import { todayEntries, type HereOnDay, type TodayRow } from '../today-plan';
import type { TodayPlanState } from '../use-today-plan';
import TodayScreen from '../../../../app/guide/[trailId]/today';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({ trailId: 'syn' }),
  useRouter: () => ({ push: mockPush }),
}));

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

let mockFilter: PoiFilterState;
const mockSetPoiEnabled = jest.fn();
const mockSetPoiCategory = jest.fn();
jest.mock('../../../state/settings-store', () => ({
  useSettingsStore: (selector: (s: unknown) => unknown) =>
    selector({
      units: 'km',
      poiFilter: mockFilter,
      setPoiEnabled: mockSetPoiEnabled,
      setPoiCategory: mockSetPoiCategory,
    }),
  selectPoiFilter: (s: { poiFilter: PoiFilterState }) => s.poiFilter,
}));

let mockState: TodayPlanState;
jest.mock('../use-today-plan', () => ({ useTodayPlan: () => mockState }));
let mockHere: HereOnDay | null = null;
jest.mock('../use-here-today', () => ({ useHereToday: () => mockHere }));

const day: ComputedDay = {
  dayNumber: 2,
  date: '2026-10-11',
  startName: 'Camp A',
  endName: 'Camp B',
  startKm: 20,
  endKm: 60,
  distanceKm: 40,
  ascentM: 300,
  descentM: 100,
  estimatedHours: 11,
  waterSources: 1,
  restDays: 0,
};

const base = {
  date: '2026-10-11',
  trail: {} as never,
  hasStartDate: true,
  hasStops: true,
  entries: [],
  pois: [],
  stop: undefined,
};

const ROWS: TodayRow[] = [
  {
    key: 's',
    waypoint: { id: 'c1', name: 'Camp A', lat: 0, lon: 0, type: 'campsite' },
    name: 'Camp A',
    type: 'campsite',
    role: 'start',
    km: 20,
    fromStartKm: 0,
    legKm: 0,
    legAscentM: 0,
    legDescentM: 0,
    totalAscentM: 0,
    totalDescentM: 0,
  },
  {
    key: 'v',
    waypoint: { id: 'wa', name: 'Creek', lat: 0, lon: 0, type: 'water' },
    name: 'Creek',
    type: 'water',
    role: 'via',
    km: 30,
    fromStartKm: 10,
    legKm: 10,
    legAscentM: 100,
    legDescentM: 0,
    totalAscentM: 100,
    totalDescentM: 0,
  },
  {
    key: 'e',
    waypoint: { id: 'c2', name: 'Camp B', lat: 0, lon: 0, type: 'campsite' },
    name: 'Camp B',
    type: 'campsite',
    role: 'end',
    km: 60,
    fromStartKm: 40,
    legKm: 30,
    legAscentM: 200,
    legDescentM: 100,
    totalAscentM: 300,
    totalDescentM: 100,
  },
];

const KONBINI: TrailPOI = {
  id: 42,
  type: 'node',
  category: 'resupply',
  lat: 0,
  lon: 0,
  name: 'Lawson',
  tags: { shop: 'convenience', opening_hours: '24/7' },
  distanceAlongTrail: 35,
  distanceFromTrail: 0.3,
};

function render(): ReactTestRenderer {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<TodayScreen />);
    jest.runOnlyPendingTimers();
  });
  return tree;
}

const texts = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Text).map((t) => [t.props.children].flat().join(''));

beforeEach(() => {
  mockHere = null;
  jest.useFakeTimers();
  mockPush.mockClear();
  mockSetPoiEnabled.mockClear();
  mockSetPoiCategory.mockClear();
  mockFilter = defaultPoiFilterState();
});

afterEach(() => jest.useRealTimers());

it('lists the day camp to camp and opens a waypoint', () => {
  mockState = {
    ...base,
    today: { kind: 'walk', day },
    rows: ROWS,
    entries: todayEntries(ROWS, [], day),
  };
  const tree = render();
  const shown = texts(tree);
  expect(shown).toContain('Day 2 · Sun 11 Oct 2026');
  expect(shown).toContain('Camp A → Camp B');
  expect(shown).toContain('Tonight');
  expect(shown.some((s) => s.startsWith('10') && s.includes('↑ 100'))).toBe(true);

  const [creek] = tree.root.findAll(
    (n) =>
      typeof n.props.onPress === 'function' &&
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Creek'),
  );
  act(() => (creek.props.onPress as () => void)());
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/guide/[trailId]/waypoint/[waypointId]',
    params: { trailId: 'syn', waypointId: 'wa' },
  });
});

it('says why there is nothing for today', () => {
  mockState = { ...base, today: null, rows: [], hasStartDate: false };
  const shown = texts(render());
  expect(shown).toContain('Nothing planned for today');
  expect(shown.some((s) => s.includes('no start date'))).toBe(true);
});

it('shows a rest day', () => {
  mockState = { ...base, today: { kind: 'rest', day, restDay: 1, restDays: 1 }, rows: [] };
  const shown = texts(render());
  expect(shown).toContain('Rest day');
  expect(shown).toContain('A rest day at Camp B.');
});

it('lists the OSM places on the way, opens one, and filters them', () => {
  mockState = {
    ...base,
    today: { kind: 'walk', day },
    rows: ROWS,
    entries: todayEntries(ROWS, [KONBINI], day),
    pois: [KONBINI],
  };
  const tree = render();
  const shown = texts(tree);
  // Between the creek (10 km) and tonight (40 km), at 15 km from the start.
  const names = shown.filter((s) => ['Creek', 'Lawson', 'Camp B'].includes(s));
  expect(names).toEqual(['Creek', 'Lawson', 'Camp B']);
  expect(shown).toContain('OSM');
  expect(shown).toContain('24/7');
  expect(shown).toContain('15.0 km');
  expect(shown.some((s) => s.endsWith('off trail'))).toBe(true);
  expect(shown.some((s) => s.includes('OpenStreetMap contributors'))).toBe(true);

  const [row] = tree.root.findAll(
    (n) =>
      typeof n.props.onPress === 'function' &&
      typeof n.props.accessibilityLabel === 'string' &&
      n.props.accessibilityLabel.startsWith('Lawson'),
  );
  act(() => (row.props.onPress as () => void)());
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/guide/[trailId]/poi/[poiKey]',
    params: { trailId: 'syn', poiKey: 'node-42' },
  });

  // A chip per category on today's way, editing the guide's one filter.
  expect(shown).toContain('Resupply 1');
  const [chip] = tree.root.findAll(
    (n) => n.props.accessibilityRole === 'switch' && n.props.accessibilityLabel === 'Resupply, 1',
  );
  act(() => (chip.props.onPress as () => void)());
  expect(mockSetPoiCategory).toHaveBeenCalledWith('resupply', false);
  const [master] = tree.root.findAll(
    (n) =>
      n.props.accessibilityRole === 'switch' &&
      n.props.accessibilityLabel === 'Show OpenStreetMap places',
  );
  act(() => (master.props.onPress as () => void)());
  expect(mockSetPoiEnabled).toHaveBeenCalledWith(false);
});

it('shows no filter or credit on a day OSM has nothing for', () => {
  mockState = {
    ...base,
    today: { kind: 'walk', day },
    rows: ROWS,
    entries: todayEntries(ROWS, [], day),
  };
  const shown = texts(render());
  expect(shown.some((s) => s.includes('OpenStreetMap'))).toBe(false);
});

it('says what is left to tonight’s stop, with the hiker among the rows', () => {
  mockState = {
    ...base,
    today: { kind: 'walk', day },
    rows: ROWS,
    entries: todayEntries(ROWS, [], day),
  };
  mockHere = { kind: 'on', km: 32, leftKm: 28, leftAscentM: 190, leftDescentM: 100 };
  const shown = texts(render());
  expect(shown).toContain('From here to Camp B: 28.0 km · ↑ 190 m · ↓ 100 m');
  expect(shown.indexOf('You are here')).toBeGreaterThan(shown.indexOf('Creek'));
  expect(shown.indexOf('You are here')).toBeLessThan(shown.indexOf('Tonight'));
});

it('says how far past today’s end the hiker is, and draws no divider', () => {
  mockState = {
    ...base,
    today: { kind: 'walk', day },
    rows: ROWS,
    entries: todayEntries(ROWS, [], day),
  };
  mockHere = { kind: 'past', km: 64.2, byKm: 4.2 };
  const shown = texts(render());
  expect(shown).toContain("You are 4.2 km past today's end, Camp B.");
  expect(shown).not.toContain('You are here');
});

it('shows tonight’s booking and note, and a rest day’s', () => {
  const stop = { km: 60, name: 'Camp B', nights: 2, booked: true, note: 'Key code 4412' };
  mockState = {
    ...base,
    today: { kind: 'walk', day },
    rows: ROWS,
    entries: todayEntries(ROWS, [], day),
    stop,
  };
  let shown = texts(render());
  expect(shown).toContain('Tonight at Camp B');
  expect(shown).toContain('✓ Booked');
  expect(shown).toContain('Key code 4412');

  mockState = {
    ...base,
    today: { kind: 'rest', day, restDay: 1, restDays: 1 },
    rows: [],
    stop,
  };
  shown = texts(render());
  expect(shown).toContain('Key code 4412');
});

it('speaks the figures it shows: a row’s kind and climb, a POI’s hours, the day’s climb and time', () => {
  mockState = {
    ...base,
    today: { kind: 'walk', day },
    rows: ROWS,
    entries: todayEntries(ROWS, [KONBINI], day),
  };
  const tree = render();
  const labels = tree.root
    .findAll((n) => typeof n.props.accessibilityLabel === 'string')
    .map((n) => n.props.accessibilityLabel as string);
  const starting = (name: string) => labels.find((l) => l.startsWith(name));
  expect(starting('Creek')).toBe(
    'Creek, Water source, 10.0 km from start, leg 10.0 km, 100 m up, 0 m down',
  );
  expect(starting('Camp B')).toContain('Camp B, Tonight, 40.0 km from start');
  expect(starting('Lawson')).toContain('24/7');
  expect(starting('Day 2')).toContain('40.0 km, 300 m up, 100 m down, 11.0 h');
});
