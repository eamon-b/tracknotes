import React from 'react';
import { ScrollView, Text, View, type TextStyle, type ViewStyle } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { wrapProblem } from '../room-to-wrap';

function problem(element: React.ReactElement): string | null {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(element);
  });
  const found = wrapProblem(tree.root.findAllByType('Text' as never)[0]);
  act(() => tree.unmount());
  return found;
}
const inBox = (box: ViewStyle, text: TextStyle = {}) =>
  problem(
    <View style={box}>
      <Text style={text}>words</Text>
    </View>,
  );

it('passes text stretched in a column, or with a width or flex of its own', () => {
  expect(inBox({})).toBeNull();
  expect(inBox({ flexDirection: 'row' }, { flex: 1 })).toBeNull();
  expect(
    problem(
      <ScrollView horizontal>
        <Text style={{ width: 240 }}>words</Text>
      </ScrollView>,
    ),
  ).toBeNull();
});

it('fails text sized to itself, or in a box with no room', () => {
  expect(inBox({ flexDirection: 'row' })).toBe('sized to its text in a row');
  expect(inBox({ alignItems: 'flex-start' })).toBe('alignItems flex-start');
  expect(inBox({ height: 20 })).toBe('fixed height 20');
  expect(inBox({}, { width: 240, height: 20 })).toBe('fixed height 20');
  expect(inBox({ position: 'absolute' })).toBe('placed absolutely, with no width');
  expect(
    problem(
      <ScrollView horizontal>
        <Text>words</Text>
      </ScrollView>,
    ),
  ).toBe('in a horizontal scroll, with no width');
});
