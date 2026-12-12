/**
 * "Centre on my location": live with a fix, greyed and inert without one.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { CentreOnMeButton } from '../CentreOnMeButton';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: (_t, key) => `#${String(key)}` }) }),
}));

const button = (tree: ReactTestRenderer) =>
  tree.root.findAll(
    (n) =>
      n.props.accessibilityLabel === 'Centre on my location' &&
      typeof n.props.onPress === 'function',
  )[0];
const icon = (tree: ReactTestRenderer) =>
  tree.root.findAll(
    (n) => (n as unknown as { type: unknown }).type === 'MaterialCommunityIcons',
  )[0];

describe('CentreOnMeButton', () => {
  it('centres when there is a fix, drawn as the location arrow', () => {
    const onPress = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<CentreOnMeButton hasFix onPress={onPress} bottom={10} />);
    });
    expect(button(tree).props.disabled).toBe(false);
    act(() => (button(tree).props.onPress as () => void)());
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(icon(tree).props).toMatchObject({ name: 'navigation', color: '#gps' });
  });

  it('is greyed and disabled without a fix', () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <CentreOnMeButton hasFix={false} onPress={jest.fn()} bottom={10} />,
      );
    });
    expect(button(tree).props.disabled).toBe(true);
    expect(button(tree).props.accessibilityState).toEqual({ disabled: true });
    expect(icon(tree).props.color).toBe('#textSecondary');
  });
});
