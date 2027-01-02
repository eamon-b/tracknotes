/** The phone's water carries, rendered from the shared calculator's own stretches. */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { WATER_CARRY_CAVEAT } from '@lib/recorded-water';
import { analyzeWaterCarry } from '@lib/water-carry-calculator';
import { WaterCarryCard } from '../WaterCarryCard';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const { stretches } = analyzeWaterCarry(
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
  ],
  30,
  15,
);

function lines(props: Partial<React.ComponentProps<typeof WaterCarryCard>> = {}): string[] {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <WaterCarryCard carries={stretches} hasData dryStretchKm={15} units="km" {...props} />,
    );
  });
  return tree.root.findAllByType('Text' as never).map((n) =>
    [n.props.children]
      .flat(Infinity)
      .filter((c) => typeof c === 'string')
      .join(''),
  );
}

describe('WaterCarryCard', () => {
  it('flags the stretch past an unreliable hut, with both figures and what is recorded', () => {
    expect(lines()).toEqual([
      WATER_CARRY_CAVEAT,
      'Trail Start → River Camp',
      '8.0 km carry',
      'River Camp: water recorded here (river, untreated, boiling advised)',
      'River Camp → Trail End',
      'Only unreliable water recorded, ≥ 15 km',
      '22.0 km with only water recorded as seasonal or unreliable in between',
      'River Camp: water recorded here (river, untreated, boiling advised)',
      'River Camp → Dry Hut: 13.0 km (incl. 1.0 km off route to water)',
      'Dry Hut: water recorded here (tank, seasonal or unreliable: “can be empty”)',
      'Dry Hut → Trail End: 11.0 km (incl. 1.0 km off route to water)',
    ]);
  });

  it('says so when nothing is recorded', () => {
    expect(lines({ carries: [], hasData: false })).toEqual(['No water recorded in this section.']);
  });
});
