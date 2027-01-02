/** The phone's water carries, rendered from the shared calculator's own analysis. */
import React from 'react';
import { StyleSheet, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { WATER_CARRY_CAVEAT } from '@lib/recorded-water';
import { analyzeWaterCarry } from '@lib/water-carry-calculator';
import { WaterCarryCard } from '../WaterCarryCard';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: (_, key) => key }) }),
}));

const analyse = (endKm: number) =>
  analyzeWaterCarry(
    [
      {
        name: 'River Camp',
        type: 'campsite',
        totalDistance: 8,
        recordedWater: { supply: 'river', treatment: 'boil' },
      },
      {
        name: 'Dry Hut',
        type: 'hut',
        totalDistance: 20,
        offTrailKm: 1,
        recordedWater: { supply: 'tank', unreliable: true, note: 'can be empty' },
      },
      {
        name: 'Tap',
        type: 'water',
        totalDistance: 25,
        waterRecord: { status: 'not-drinkable', note: 'not drinkable' },
      },
    ],
    endKm,
    15,
  );

function render(endKm = 40): ReactTestRenderer {
  const water = analyse(endKm);
  const carries = [...water.gaps].sort((a, b) => b.distanceKm - a.distanceKm);
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <WaterCarryCard water={water} carries={carries} dryStretchKm={15} units="km" />,
    );
  });
  return tree;
}

/** Every `Text` with what it reads, but for the bold figures inside the two headlines. */
function texts(tree: ReactTestRenderer): { line: string; style?: TextStyle | null }[] {
  const flat = (node: unknown): string => {
    if (Array.isArray(node)) return node.map(flat).join('');
    if (React.isValidElement<{ children?: unknown }>(node)) return flat(node.props.children);
    return typeof node === 'string' || typeof node === 'number' ? String(node) : '';
  };
  return tree.root
    .findAllByType('Text' as never)
    .map((n) => ({
      line: flat(n.props.children),
      style: StyleSheet.flatten(n.props.style as StyleProp<TextStyle>),
    }))
    .filter(({ line }) => !['21.0 km', '32.0 km'].includes(line));
}
const lines = (tree: ReactTestRenderer) => texts(tree).map(({ line }) => line);

describe('WaterCarryCard', () => {
  it('shows both figures, a mark of each kind and the doubtful places folded', () => {
    expect(lines(render())).toEqual([
      'Longest between places with water recorded: 21.0 km, Dry Hut, km 20.0 → end',
      'Longest if the one place recorded as seasonal, variable or unreliable is empty: 32.0 km, River Camp, km 8.0 → end',
      WATER_CARRY_CAVEAT,
      'Dry Hut, km 20.0 → end',
      '21.0 km (incl. 1.0 km off route to water)',
      'No water recorded for 15 km or more',
      'River Camp, km 8.0 → Dry Hut, km 20.0',
      '13.0 km (incl. 1.0 km off route to water)',
      '15 km or more if Dry Hut is empty',
      'start → River Camp, km 8.0',
      '8.0 km',
      'River Camp: water recorded here (river, untreated, boiling advised)',
      '▸ Show the 1 place recorded as seasonal, variable or unreliable',
      'Not counted as water: Tap, km 25.0: “not drinkable”',
    ]);
  });

  it('gives the two marks different colours, and the two figures one style', () => {
    const tree = render();
    const styleOf = (start: string) =>
      texts(tree).find(({ line }) => line.startsWith(start))?.style;
    expect(styleOf('Longest between')?.color).toBe('textPrimary');
    expect(styleOf('Longest between')).toEqual(styleOf('Longest if'));
    const badges = tree.root
      .findAllByType('View' as never)
      .map((n) => StyleSheet.flatten(n.props.style as StyleProp<ViewStyle>))
      .filter((style) => style?.alignSelf === 'flex-start');
    expect(badges.map((style) => style?.backgroundColor)).toEqual(['danger', undefined]);
  });

  it('says what the gaps it leaves out come to, at the threshold given', () => {
    const water = analyse(40);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <WaterCarryCard water={water} carries={[water.gaps[0]]} dryStretchKm={15} units="km" />,
      );
    });
    expect(lines(tree)).toContain('1 more gap has no water recorded for 15 km or more.');
    expect(lines(tree)).toContain('1 more gap reaches 15 km if a doubtful place is empty.');
  });

  it('says so when every place recorded is doubtful', () => {
    const water = analyzeWaterCarry(
      [
        {
          name: 'Box',
          type: 'water',
          totalDistance: 9,
          waterRecord: { status: 'doubtful', note: 'self-cache' },
        },
      ],
      40,
      15,
    );
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <WaterCarryCard water={water} carries={water.gaps} dryStretchKm={15} units="km" />,
      );
    });
    expect(lines(tree).join()).toContain('Every place with water recorded here is one of those');
  });

  it('unfolds them, each with its record and the carry past it', () => {
    const tree = render();
    const toggle = tree.root.findAll((n) => n.props.accessibilityRole === 'button')[0];
    expect(toggle.props.accessibilityState).toEqual({ expanded: false });
    act(() => (toggle.props.onPress as () => void)());
    expect(lines(tree)).toContain(
      'Dry Hut, km 20.0 (tank): “can be empty”. If this one is empty: 32.0 km, River Camp, km 8.0 → end.',
    );
  });

  it('says so when nothing is recorded', () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <WaterCarryCard
          water={analyzeWaterCarry([], 40, 15)}
          carries={[]}
          dryStretchKm={15}
          units="km"
        />,
      );
    });
    expect(lines(tree)).toEqual(['No water recorded in this section.']);
  });
});
