/**
 * The location readout: every offline format shown, what3words only with a
 * key and only after a tap, and a copy that falls back to the share sheet.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { Text } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { LocationReadout } from '../LocationReadout';
import { fetchThreeWordAddress } from '../what3words';

jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }) }),
}));
jest.mock('../what3words', () => ({
  ...jest.requireActual('../what3words'),
  isW3wEnabled: jest.fn(() => mockW3wOn),
  fetchThreeWordAddress: jest.fn(),
}));
let mockW3wOn = false;

const texts = (tree: ReactTestRenderer) =>
  tree.root.findAllByType(Text).map((t) => [t.props.children].flat().join(''));

/** The one pressable with this accessibility label. */
const byLabel = (tree: ReactTestRenderer, label: string) =>
  tree.root.findAll(
    (n) => n.props.accessibilityLabel === label && typeof n.props.onPress === 'function',
  )[0];

describe('LocationReadout', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows decimal, DMS, NZTM and a Plus Code, and no what3words without a key', () => {
    mockW3wOn = false;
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
  });

  it('fetches what3words only on the tap', async () => {
    mockW3wOn = true;
    (fetchThreeWordAddress as jest.Mock).mockResolvedValue({ ok: true, words: 'a.b.c' });
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<LocationReadout lat={-41.2865} lon={174.7762} />);
    });
    expect(fetchThreeWordAddress).not.toHaveBeenCalled();
    const show = byLabel(tree, 'Show the what3words address (sends this position to what3words)');
    await act(async () => (show.props.onPress as () => Promise<void>)());
    expect(fetchThreeWordAddress).toHaveBeenCalledWith(-41.2865, 174.7762);
    expect(texts(tree)).toContain('///a.b.c');
  });

  it('copies a line to the clipboard', async () => {
    mockW3wOn = false;
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(<LocationReadout lat={-41.2865} lon={174.7762} />);
    });
    const copy = byLabel(tree, 'Copy Plus Code');
    await act(async () => (copy.props.onPress as () => Promise<void>)());
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith(expect.stringMatching(/^4VCP/));
  });
});
