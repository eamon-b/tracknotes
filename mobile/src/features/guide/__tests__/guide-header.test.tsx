/**
 * The guide's top row, Map | Elevation | List beside the direction pill: in
 * large text "Elevation" broke into "Elev / atio / n". The tabs now measure
 * their labels and the pill drops to its own line. Jest has no layout engine,
 * so the widths here are worked out from the styles by the flexbox rules.
 */

import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer, type TestInstance } from 'react-test-renderer';
import { GuideView } from '../GuideView';
import { SegmentedControl } from '../SegmentedControl';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));
jest.mock('expo-router', () => ({ useFocusEffect: () => {} }));
jest.mock('../../../sync/connectivity', () => ({ useCommentSync: () => {} }));
jest.mock('../../../state/favorites-store', () => ({
  useFavoritesStore: { getState: () => ({ hydrate: async () => {} }) },
}));
jest.mock('../../../state/plans-store', () => ({
  selectPlan: () => () => undefined,
  usePlansStore: Object.assign(() => undefined, {
    getState: () => ({ hydrate: async () => {} }),
  }),
}));
jest.mock('../../routes/routes-store', () => ({
  useRoutesStore: { getState: () => ({ resnap: async () => {} }) },
}));
jest.mock('../GuideContext', () => {
  const trail = {
    config: { direction: { default: 'Routeburn Shelter to The Divide' } },
    track: { displayPoints: [] },
  };
  return {
    useGuide: () => ({ trailId: 't', direction: 'default', trail, baseTrail: trail }),
  };
});
jest.mock('../GuideFocusContext', () => ({
  GuideFocusProvider: ({ children }: { children: React.ReactNode }) => children,
  useGuideFocus: () => ({ pane: 'map', switchPane: () => {}, showOnMap: () => {} }),
}));
jest.mock('../../map/MapPane', () => ({ MapPane: () => null }));
jest.mock('../../elevation/ElevationPane', () => ({ ElevationPane: () => null }));
jest.mock('../WaypointListPane', () => ({ WaypointListPane: () => null }));
jest.mock('../DistanceStrip', () => ({ DistanceStrip: () => null }));
jest.mock('../../breadcrumb/RecordingBanner', () => ({ RecordingBanner: () => null }));

// Roboto Bold at 14 pt, rounded up.
const LABELS: Record<string, number> = { Map: 28, Elevation: 58, List: 24 };
const style = (node: TestInstance): ViewStyle =>
  StyleSheet.flatten(node.props.style as StyleProp<ViewStyle>) ?? {};

function render(element: React.ReactElement, fontScale?: number): TestInstance {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  if (fontScale) {
    act(() => {
      for (const ruler of tree.root.findAllByType(Text).filter((n) => n.props.onLayout)) {
        const width = LABELS[ruler.props.children as string] * fontScale;
        const onLayout = ruler.props.onLayout as (e: object) => void;
        onLayout({ nativeEvent: { layout: { width } } });
      }
    });
  }
  return tree.root;
}

const track = (root: TestInstance) =>
  root.findAllByType(View).find((n) => n.props.accessibilityRole === 'tablist')!;

/** How wide each segment comes out in a track of this width. */
function segmentWidths(root: TestInstance, width: number): number[] {
  const { padding, gap, borderWidth } = style(track(root));
  const seen = new Set<unknown>();
  const segments = root
    .findAll((n) => n.props.accessibilityRole === 'tab' && typeof n.type === 'string')
    .map(style)
    .filter((s) => !seen.has(s) && seen.add(s));
  const basis = segments.map((s) => Number(s.flexBasis));
  const spare =
    width -
    2 * (Number(padding) + Number(borderWidth)) -
    Number(gap) * (segments.length - 1) -
    basis.reduce((a, b) => a + b, 0);
  if (spare >= 0) return basis.map((b) => b + spare / basis.length);
  const pull = segments.map((s, i) => Number(s.flexShrink) * basis[i]);
  const total = pull.reduce((a, b) => a + b, 0);
  return basis.map((b, i) => b + (spare * pull[i]) / total);
}

it.each([1, 1.3, 2])('no tab is narrower than its label at the least width, text x%s', (scale) => {
  const root = render(<GuideView />, scale);
  const widths = segmentWidths(root, Number(style(track(root)).minWidth));
  Object.values(LABELS).forEach((label, i) => {
    expect(widths[i]).toBeGreaterThan(label * scale);
  });
});

it('the tabs at twice the text size fit a 320 pt screen', () => {
  const { minWidth } = style(track(render(<GuideView />, 2)));
  expect(minWidth).toBeLessThanOrEqual(320 - 32);
});

it('the tabs are equal wherever the longest label fits a third', () => {
  const widths = segmentWidths(render(<GuideView />, 1), 210);
  expect(widths[0]).toBeCloseTo(widths[1]);
  expect(widths[2]).toBeCloseTo(widths[1]);
});

it('the tabs follow the text size no further than they fit', () => {
  const texts = render(<GuideView />)
    .findAllByType(Text)
    .filter((n) => String(n.props.children) in LABELS);
  expect(texts).toHaveLength(6); // each label and its ruler
  for (const text of texts) expect(text.props.maxFontSizeMultiplier).toBe(2);
});

it('the row wraps, and the tabs are in it directly so that it sees their width', () => {
  const root = render(<GuideView />, 1);
  expect(style(root.findAllByType(SegmentedControl)[0].parent!).flexWrap).toBe('wrap');
  expect(style(track(root)).flex).toBe(1);
});

it('a direction pill wider than the screen shows its name on two lines', () => {
  const root = render(<GuideView />);
  const pill = root.findAll(
    (n) => typeof n.type === 'string' && /^Direction: /.test(String(n.props.accessibilityLabel)),
  )[0];
  expect(style(pill).maxWidth).toBe('100%');
  const name = pill.findAllByType(Text).find((n) => /^Routeburn/.test(String(n.props.children)))!;
  expect(name.props.numberOfLines).toBe(2);
});

it('the measuring copies are hidden from screen readers and touches', () => {
  const ruler = render(<GuideView />)
    .findAllByType(View)
    .find((n) => style(n).width === 2000)!;
  expect(ruler.props.importantForAccessibility).toBe('no-hide-descendants');
  expect(ruler.props.accessibilityElementsHidden).toBe(true);
  expect(ruler.props.pointerEvents).toBe('none');
  expect(style(ruler)).toMatchObject({ position: 'absolute', opacity: 0 });
});

it('every other segmented control is as it was', () => {
  const options = [
    { value: 'km', label: 'Kilometres' },
    { value: 'mi', label: 'Miles' },
  ];
  const root = render(<SegmentedControl options={options} value="km" onChange={() => {}} />);
  expect(root.findAllByType(Text)).toHaveLength(2);
  expect(style(track(root)).flex).toBeUndefined();
  for (const text of root.findAllByType(Text)) {
    expect(text.props.maxFontSizeMultiplier).toBeUndefined();
  }
});
