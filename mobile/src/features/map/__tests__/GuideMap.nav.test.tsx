/**
 * The guide map's navigation hooks: the `guide-nav` overlay source, the dimmed
 * puck for a stale fix, and follow / heading-up — the camera eases to each fix,
 * and a pan by the hiker is reported so the pane can drop out of follow.
 */

import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { CENTER_ON_ME_ZOOM, GuideMap, type GuideMapHandle, type GuideMapProps } from '../GuideMap';
import { getOnlineMapStyle } from '../../../services/online-style-service';
import { buildNavOverlay } from '../../navigation/nav-overlay';

const mockEaseTo = jest.fn();
jest.mock('@maplibre/maplibre-react-native', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const MockMap = (props: Record<string, unknown>) => React.createElement('Map', props);
  const MockCamera = React.forwardRef((_props: Record<string, unknown>, ref) => {
    React.useImperativeHandle(ref, () => ({ easeTo: mockEaseTo, fitBounds: jest.fn() }));
    return null;
  });
  MockCamera.displayName = 'Camera';
  return {
    __esModule: true,
    Map: MockMap,
    Camera: MockCamera,
    GeoJSONSource: 'GeoJSONSource',
    Layer: 'Layer',
    Images: 'Images',
    LogManager: { onLog: jest.fn() },
  };
});

jest.mock('../../../theme', () => ({
  useTheme: () => ({
    colors: new Proxy({}, { get: (_t, key) => `#${String(key)}` }),
    isDark: false,
  }),
}));
jest.mock('../../../services/tile-manager', () => ({
  tileManager: { getOfflineStyle: jest.fn() },
}));
jest.mock('../../../services/online-style-service', () => ({
  ...jest.requireActual('../../../services/online-style-service'),
  getOnlineMapStyle: jest.fn(),
}));

const nodeType = (n: unknown) => (n as { type: unknown }).type;
const flush = () =>
  act(async () => {
    await new Promise((r) => setImmediate(r));
  });

const points = [
  { lat: -35, lon: 138, ele: 0, dist: 0 },
  { lat: -34, lon: 139, ele: 10, dist: 1 },
];

function render(props: Partial<GuideMapProps> = {}) {
  return <GuideMap trailId="heysen" styleSource="online" displayPoints={points} {...props} />;
}

async function mount(props: Partial<GuideMapProps> = {}): Promise<ReactTestRenderer> {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(render(props));
  });
  await flush();
  return tree;
}

beforeEach(() => {
  jest.clearAllMocks();
  (getOnlineMapStyle as jest.Mock).mockResolvedValue({ version: 8, sources: {}, layers: [] });
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('GuideMap navigation', () => {
  it('keeps the nav source mounted, under the puck, and feeds it the overlay', async () => {
    const tree = await mount();
    const ids = () =>
      tree.root.findAll((n) => nodeType(n) === 'GeoJSONSource').map((n) => n.props.id as string);
    expect(ids()).toContain('guide-nav');
    expect(ids().indexOf('guide-nav')).toBeLessThan(ids().indexOf('guide-user-location'));

    const overlay = buildNavOverlay({
      position: { lat: -35, lon: 138 },
      target: { lat: -34.9, lon: 138.1 },
    });
    act(() => tree.update(render({ navOverlay: overlay })));
    const source = tree.root.findAll(
      (n) => nodeType(n) === 'GeoJSONSource' && n.props.id === 'guide-nav',
    )[0];
    expect(source.props.data).toBe(overlay);
  });

  it('dims the puck while the fix is stale', async () => {
    const tree = await mount({ currentPosition: { lat: -35, lon: 138 } });
    const dot = () =>
      tree.root.findAll((n) => nodeType(n) === 'Layer' && n.props.id === 'guide-user-dot')[0];
    expect((dot().props.style as { circleOpacity: number }).circleOpacity).toBe(1);
    act(() => tree.update(render({ currentPosition: { lat: -35, lon: 138 }, puckStale: true })));
    const style = dot().props.style as { circleOpacity: number; circleColor: string };
    expect(style.circleOpacity).toBeLessThan(1);
    expect(style.circleColor).toBe('#textSecondary');
  });

  it('follows the fix, and turns to the heading when heading-up', async () => {
    const tree = await mount({ currentPosition: { lat: -35, lon: 138 } });
    expect(mockEaseTo).not.toHaveBeenCalled();

    act(() =>
      tree.update(render({ currentPosition: { lat: -35, lon: 138 }, followMode: 'follow' })),
    );
    expect(mockEaseTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [138, -35], bearing: 0, zoom: 15 }),
    );

    act(() =>
      tree.update(
        render({
          currentPosition: { lat: -35.001, lon: 138 },
          followMode: 'heading-up',
          heading: 120,
        }),
      ),
    );
    expect(mockEaseTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ center: [138, -35.001], bearing: 120 }),
    );
    // Already following: the hiker's zoom is kept.
    expect(mockEaseTo.mock.calls.at(-1)?.[0]).not.toHaveProperty('zoom');
  });

  it('reports a pan by the hiker, but not a camera move of its own', async () => {
    const onUserPan = jest.fn();
    const tree = await mount({ onUserPan });
    const map = tree.root.findAll((n) => nodeType(n) === 'Map')[0];
    const willChange = map.props.onRegionWillChange as (e: unknown) => void;
    act(() => willChange({ nativeEvent: { userInteraction: false } }));
    expect(onUserPan).not.toHaveBeenCalled();
    act(() => willChange({ nativeEvent: { userInteraction: true } }));
    expect(onUserPan).toHaveBeenCalledTimes(1);
  });

  it('centres on the fix once, zoomed in, without touching follow', async () => {
    const ref = React.createRef<GuideMapHandle>();
    const onUserPan = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          ref={ref}
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          currentPosition={{ lat: -35, lon: 138 }}
          onUserPan={onUserPan}
        />,
      );
    });
    await flush();
    expect(CENTER_ON_ME_ZOOM).toBe(16);
    act(() => ref.current?.centerOnMe());
    expect(mockEaseTo).toHaveBeenCalledTimes(1);
    expect(mockEaseTo).toHaveBeenCalledWith(
      expect.objectContaining({ center: [138, -35], zoom: 16 }),
    );
    expect(onUserPan).not.toHaveBeenCalled();
    expect(tree).toBeTruthy();
  });
});
