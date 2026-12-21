import React from 'react';
import TestRenderer, { act, type ReactTestRenderer, type TestInstance } from 'react-test-renderer';
import type { Route } from '../../../db/routes-repo';
import { RouteBuilderBar } from '../RouteBuilderBar';
import type { RouteBuilder } from '../use-route-builder';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }), isDark: false }),
}));
jest.mock('../../../services/path-router', () => ({}));
jest.mock('../../../navigation/KeyboardAwareScrollView', () => ({
  KeyboardAvoidingModalContent: ({ children }: { children: React.ReactNode }) => children,
}));

const POINT = { kind: 'snap' as const, lat: 0, lon: 0, km: 0 };
const builder = (over: Partial<RouteBuilder> = {}): RouteBuilder => ({
  active: true,
  mode: 'trail',
  setMode: jest.fn(),
  points: [POINT, POINT],
  totalKm: 12.34,
  lastKm: 0.45,
  ascentM: 320,
  descentM: 80,
  climbPartial: false,
  searching: false,
  problem: null,
  canGoStraight: false,
  locating: false,
  canUndo: true,
  open: jest.fn(),
  close: jest.fn(),
  tap: jest.fn(),
  undo: jest.fn(),
  startHere: jest.fn(),
  backToStart: jest.fn(),
  straightInstead: jest.fn(),
  ...over,
});

let tree: ReactTestRenderer;
const onSave = jest.fn(async () => {});
function render(b: RouteBuilder, savedRoutes?: Route[]) {
  act(() => {
    tree = TestRenderer.create(
      <RouteBuilderBar
        builder={b}
        unit="km"
        fixWarning="fix 6 min old"
        savedRoutes={savedRoutes}
        onSave={onSave}
      />,
    );
  });
}
const text = () => JSON.stringify(tree.toJSON());
function control(label: string): TestInstance {
  const found = tree.root.findAll(
    (n: TestInstance) =>
      typeof n.props.onPress === 'function' &&
      (n.props.accessibilityLabel === label ||
        n.findAll((c: TestInstance) => c.props.children === label).length > 0),
  );
  return found[found.length - 1];
}
const press = (label: string) => act(async () => (control(label).props.onPress as () => void)());
const input = (label: string) =>
  tree.root.findAll(
    (n: TestInstance) =>
      n.props.accessibilityLabel === label && typeof n.props.onChangeText === 'function',
  )[0];
const type = (label: string, value: string) =>
  act(() => (input(label).props.onChangeText as (v: string) => void)(value));

beforeEach(() => jest.clearAllMocks());
afterEach(() => act(() => tree.unmount()));

it('shows the total, what the last tap added and the climb', () => {
  render(builder());
  expect(text()).toContain('12.3 km');
  expect(text()).toContain('Last +450 m · ↑ 320 m ↓ 80 m');
  expect(text()).not.toContain('trail only');
});

it('says when the climb leaves some of the route out', () => {
  render(builder({ climbPartial: true }));
  expect(text()).toContain('(trail only)');
});

it('switches between the three modes', async () => {
  const b = builder();
  render(b);
  await press('Paths');
  await press('Straight');
  await press('Trail');
  expect(jest.mocked(b.setMode).mock.calls).toEqual([['path'], ['straight'], ['trail']]);
});

it('offers to start at the hiker’s location, warning about a poor fix', async () => {
  const b = builder({ points: [], lastKm: null, totalKm: 0, canUndo: false });
  render(b);
  expect(text()).toContain('fix 6 min old');
  await press('Start at my location');
  expect(b.startHere).toHaveBeenCalled();
  expect(control('Save').props.disabled).toBe(true);
  expect(control('Undo').props.disabled).toBe(true);
});

it('explains a tap that found no path, and offers a straight line', async () => {
  const b = builder({ problem: 'No mapped path near that tap.', canGoStraight: true });
  render(b);
  expect(text()).toContain('No mapped path near that tap.');
  await press('Straight line');
  expect(b.straightInstead).toHaveBeenCalled();
});

it('saves with a name and a type, and needs both', async () => {
  render(builder());
  await press('Save');
  expect(control('Save route').props.disabled).toBe(true);
  type('Route name', '  Lookout ');
  expect(control('Save route').props.disabled).toBe(true);
  await press('Side trip');
  await press('Save route');
  expect(onSave).toHaveBeenCalledWith({
    name: 'Lookout',
    category: 'side-trip',
    customCategory: null,
  });
  expect(input('Route name')).toBeUndefined();
});

it('takes a custom type, typed or picked from the ones already used', async () => {
  const used = { category: 'custom', customCategory: 'Bail-out' } as Route;
  render(builder(), [used, used]);
  await press('Save');
  type('Route name', 'Escape');
  await press('Custom');
  expect(control('Save route').props.disabled).toBe(true);
  await press('Bail-out');
  await press('Save route');
  expect(onSave).toHaveBeenCalledWith({
    name: 'Escape',
    category: 'custom',
    customCategory: 'Bail-out',
  });
});
