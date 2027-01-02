/** The go-to list prints all of what is recorded against a place, however large the text. */
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { wrapProblem } from '../../../test-helpers/room-to-wrap';
import { NavToolsSheet } from '../NavToolsSheet';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

it('gives "recorded as not drinkable" room to wrap', () => {
  const tap = {
    id: 'w_foul',
    name: 'Drinking water',
    type: 'water',
    lat: 0,
    lon: 0,
    totalDistance: 18,
    waterRecord: { status: 'not-drinkable', note: 'Tagged as not drinkable.' },
  };
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <NavToolsSheet
        {...({
          visible: true,
          onClose: jest.fn(),
          position: null,
          units: 'km',
          waypoints: [tap],
          pois: [],
          onGoTo: jest.fn(),
          onMeasure: jest.fn(),
          onLandmark: jest.fn(),
        } as unknown as React.ComponentProps<typeof NavToolsSheet>)}
      />,
    );
  });
  const open = tree.root.findAll((n) => n.props.accessibilityLabel === 'Go to a place')[0];
  act(() => (open.props.onPress as () => void)());
  const detail = tree.root
    .findAllByType('Text' as never)
    .filter((n) => n.props.children === 'Water source, recorded as not drinkable · 18.0 km');
  expect(detail.map(wrapProblem)).toEqual([null]);
});
