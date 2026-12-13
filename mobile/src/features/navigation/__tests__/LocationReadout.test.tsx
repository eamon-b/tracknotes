/**
 * The location readout: every offline format shown, no what3words, the
 * Emergency+ pointer only in Australia, and copying a line.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Linking, Platform, Text } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { EMERGENCY_PLUS_URL, LocationReadout } from '../LocationReadout';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));

const texts = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Text).map((t) => [t.props.children].flat().join(''));

/** The one pressable with this accessibility label. */
const byLabel = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];

describe('LocationReadout', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows decimal, DMS, NZTM and a Plus Code, with no what3words and no Emergency+ in NZ', () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<LocationReadout lat={-41.2865} lon={174.7762} />);
    });
    const all = texts(tree).join('\n');
    expect(all).toContain('-41.28650, 174.77620');
    expect(all).toContain('41°17′11.4″S 174°46′34.3″E');
    expect(all).toContain('NZTM2000 grid');
    expect(all).toContain('Plus Code');
    expect(all).not.toContain('what3words');
    expect(all).not.toContain('Emergency+');
  });

  it('in Australia points to Emergency+ and opens its store page', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<LocationReadout lat={-33.87} lon={151.21} />);
    });
    const all = texts(tree).join('\n');
    expect(all).toContain('MGA2020 grid');
    expect(all).toContain('call 000');
    const get = byLabel(tree, 'Get Emergency+ from the app store');
    await act(async () => (get.props.onPress as () => void)());
    expect(open).toHaveBeenCalledWith(
      Platform.OS === 'ios' ? EMERGENCY_PLUS_URL.ios : EMERGENCY_PLUS_URL.android,
    );
  });

  it('copies a line to the clipboard', async () => {
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<LocationReadout lat={-41.2865} lon={174.7762} />);
    });
    const copy = byLabel(tree, 'Copy Plus Code');
    await act(async () => (copy.props.onPress as () => Promise<void>)());
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(expect.stringMatching(/^4VCP/));
  });
});
