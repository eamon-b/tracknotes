/**
 * Shallow smoke test for the guide map.
 *
 * MapLibre is mocked to string host components; tileManager and the online
 * style service are mocked so no native/network work runs. The goal is to prove
 * the "resolve style before mount" flow works — loading first, then a mounted
 * <Map> — and that the offline/online/fallback branches pick the right style
 * source, not to verify pixel output.
 *
 * MapLibre RN 11 collapsed the per-type layer components into one <Layer
 * type="line|circle|symbol">, so layers are matched on the host node's `type`
 * prop rather than on its element name.
 */

import { nzTopo50Packs } from '@lib/nz-topo50';
import React from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { mapInk } from '../map-style';
import { GuideMap } from '../GuideMap';
import { tileManager } from '../../../services/tile-manager';
import { getOnlineMapStyle } from '../../../services/online-style-service';
import { WAYPOINT_ICON_NAMES } from '../waypoint-icons';

// jest.mock is hoisted above the imports above, so the mocked deps are in place
// before GuideMap's module evaluates.
/** The `mapStyle` of every <Map> render, in order — including renders of a
 * Map instance that is torn down again within the same act() batch, which the
 * committed tree alone cannot show. */
const mockMapRenders: unknown[] = [];
jest.mock('@maplibre/maplibre-react-native', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const MockMap = React.forwardRef((props: Record<string, unknown>, ref) => {
    mockMapRenders.push(props.mapStyle);
    return React.createElement('Map', { ...props, ref });
  });
  MockMap.displayName = 'Map';
  // GeoJSONSource and Layer reproduce the two library behaviours that together
  // can take the map down: the source drops falsy children and re-keys the rest
  // by position (cloneReactChildrenWithProps), and a Layer freezes its first
  // `id` and throws if a later render hands it another (useFrozenId).
  const MockGeoJSONSource = ({ children, ...props }: Record<string, unknown>) => {
    const list = (Array.isArray(children) ? children : [children]).filter(Boolean);
    return React.createElement(
      'GeoJSONSource',
      props,
      React.Children.map(list as React.ReactElement<Record<string, unknown>>[], (child) =>
        React.cloneElement(child, { source: props.id }),
      ),
    );
  };
  const MockLayer = (props: Record<string, unknown>) => {
    const [frozenId] = React.useState(props.id);
    if (props.id !== frozenId) throw new Error('`id` cannot be changed');
    return React.createElement('Layer', props);
  };
  return {
    __esModule: true,
    Map: MockMap,
    Camera: 'Camera',
    GeoJSONSource: MockGeoJSONSource,
    Layer: MockLayer,
    Images: 'Images',
    LogManager: { onLog: jest.fn() },
  };
});

let mockIsDark = false;
jest.mock('../../../theme', () => ({
  useTheme: () => ({ colors: new Proxy({}, { get: () => '#123456' }), isDark: mockIsDark }),
}));

jest.mock('../../../services/tile-manager', () => ({
  tileManager: { getOfflineStyle: jest.fn() },
}));

jest.mock('../../../services/online-style-service', () => ({
  ...jest.requireActual('../../../services/online-style-service'),
  getOnlineMapStyle: jest.fn(),
}));

const getOfflineStyle = tileManager.getOfflineStyle as jest.Mock;
const getOnline = getOnlineMapStyle as jest.Mock;

/** Host-node type accessor (the ambient test-renderer types omit `.type`). */
const nodeType = (n: unknown) => (n as { type: unknown }).type;

/** Every mounted <Layer> of one MapLibre layer type ('line' / 'circle' / …). */
const layersOfType = (tree: ReactTestRenderer, layerType: string) =>
  tree.root.findAll((n) => nodeType(n) === 'Layer' && n.props.type === layerType);

/** First mounted <Layer> of `layerType` with the given id. */
const nodeById = (tree: ReactTestRenderer, layerType: string, id: string) =>
  layersOfType(tree, layerType).filter((n) => n.props.id === id)[0];

/** Every mounted <GeoJSONSource>. */
const sources = (tree: ReactTestRenderer) =>
  tree.root.findAll((n) => nodeType(n) === 'GeoJSONSource');

/** First mounted <GeoJSONSource> with the given id. */
const sourceById = (tree: ReactTestRenderer, id: string) =>
  sources(tree).filter((n) => n.props.id === id)[0];

/** A mounted node's press handler, typed so tests can invoke it. */
const pressHandler = (node: { props: Record<string, unknown> }) =>
  node.props.onPress as (event: unknown) => void;

/**
 * A MapLibre RN 11 press payload. Source and map handlers both take a
 * NativeSyntheticEvent, and source handlers call stopPropagation() to keep the
 * tap from also reaching <Map onPress>, so the stub has to carry one.
 */
const pressEvent = (nativeEvent: Record<string, unknown>) => ({
  nativeEvent,
  stopPropagation: jest.fn(),
});

const ONLINE_STYLE = { version: 8, sources: {}, layers: [] };
const OFFLINE_STYLE = { version: 8, sources: { basemap: {} }, layers: [] };
/** getOfflineStyle's structured result (see tile-manager's OfflineStyleResult). */
const offlineResult = (contoursDropped = false) => ({
  style: OFFLINE_STYLE,
  contoursDropped,
  reason: contoursDropped ? 'no tiles in tiles table' : undefined,
  topo50: null,
  topo50Key: '',
});

/** The `textFont` of a mounted symbol layer, e.g. the waypoint labels. */
const labelFontOf = (tree: ReactTestRenderer, id: string) => {
  const layer = nodeById(tree, 'symbol', id);
  return (layer.props.style as { textFont: string[] }).textFont;
};

const points = [
  { lat: -35, lon: 138, ele: 0, dist: 0 },
  { lat: -34, lon: 139, ele: 10, dist: 1 },
];
const waypoints = [{ id: 'w_1', name: 'Spring', lat: -35, lon: 138, type: 'water' }];
const pois = [
  { id: 12, type: 'node', category: 'water', name: null, lat: -35, lon: 138 },
  { id: 7, type: 'way', category: 'camping', name: 'Bunyip Hut', lat: -34.5, lon: 138.5 },
];

/** Flush the style-resolution promise chain and re-render. */
const flush = () =>
  act(async () => {
    await new Promise((r) => setImmediate(r));
  });

const mapViews = (tree: ReactTestRenderer) => tree.root.findAll((n) => nodeType(n) === 'Map');

let warnSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  mockIsDark = false;
  warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore();
});

describe('planned stops', () => {
  it('rings a waypoint that is a stop of the plan, under its badge', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          plannedStopIds={new Set(['w_1'])}
        />,
      );
    });
    await flush();

    const ring = nodeById(tree, 'circle', 'guide-waypoints-plan-rings');
    expect(ring).toBeTruthy();
    // Hollow: only the stroke is drawn, so the badge under it is untouched.
    expect((ring.props.style as { circleOpacity: number }).circleOpacity).toBe(0);
    expect((ring.props.style as { circleStrokeWidth: number }).circleStrokeWidth).toBeGreaterThan(
      0,
    );

    // Drawn BEFORE the badge circles, so the ring sits beneath the marker.
    const circleIds = layersOfType(tree, 'circle').map((n) => n.props.id as string);
    expect(circleIds.indexOf('guide-waypoints-plan-rings')).toBeLessThan(
      circleIds.indexOf('guide-waypoints-circles'),
    );

    // The feature itself carries the flag the layer filters on.
    const source = sourceById(tree, 'guide-waypoints');
    const feature = (source.props.data as { features: { properties: { plannedStop: boolean } }[] })
      .features[0];
    expect(feature.properties.plannedStop).toBe(true);
  });

  it('mounts no ring layer for a guide with no plan', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    await flush();

    expect(nodeById(tree, 'circle', 'guide-waypoints-plan-rings')).toBeUndefined();
    const source = sourceById(tree, 'guide-waypoints');
    const feature = (source.props.data as { features: { properties: { plannedStop: boolean } }[] })
      .features[0];
    expect(feature.properties.plannedStop).toBe(false);
  });
});

describe('layers that come and go', () => {
  const render = (props: Partial<React.ComponentProps<typeof GuideMap>>) => (
    <GuideMap
      trailId="heysen"
      styleSource="online"
      displayPoints={points}
      waypoints={waypoints}
      {...props}
    />
  );

  it('survives the GPS accuracy crossing the circle threshold', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const position = { lat: -35, lon: 138 };
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(render({ currentPosition: position, accuracy: 50 }));
    });
    await flush();

    // Sharp fix, then a vague one, then sharp again: each update re-renders
    // the puck, and none of them may swap a layer's id.
    for (const accuracy of [5, 50, 8]) {
      act(() => tree.update(render({ currentPosition: position, accuracy })));
    }

    const dot = nodeById(tree, 'circle', 'guide-user-dot');
    expect(dot).toBeTruthy();
    // The circle stays mounted; whether it draws is the filter's call.
    const circle = nodeById(tree, 'circle', 'guide-user-accuracy');
    expect(circle.props.filter).toEqual(['>', ['get', 'accuracy'], 20]);
    const source = sourceById(tree, 'guide-user-location');
    const feature = (source.props.data as { properties: { accuracy: number } }).properties;
    expect(feature.accuracy).toBe(8);
  });

  it('turns the puck between dot and arrow as the compass comes and goes', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const position = { lat: -35, lon: 138 };
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(render({ currentPosition: position, accuracy: 5 }));
    });
    await flush();

    for (const heading of [90, null, 200]) {
      act(() => tree.update(render({ currentPosition: position, accuracy: 5, heading })));
    }

    // Both layers stay mounted; the feature's `heading` picks which draws.
    const dot = nodeById(tree, 'circle', 'guide-user-dot');
    expect(dot.props.filter).toEqual(['!', ['has', 'heading']]);
    const arrow = nodeById(tree, 'symbol', 'guide-user-arrow');
    expect(arrow.props.filter).toEqual(['has', 'heading']);
    const style = arrow.props.style as { iconRotate: unknown; iconRotationAlignment: string };
    expect(style.iconRotate).toEqual(['get', 'heading']);
    expect(style.iconRotationAlignment).toBe('map');
    const source = sourceById(tree, 'guide-user-location');
    const feature = (source.props.data as { properties: { heading?: number } }).properties;
    expect(feature.heading).toBe(200);
  });

  it('survives a plan arriving and being cleared while the map is up', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(render({}));
    });
    await flush();

    act(() => tree.update(render({ plannedStopIds: new Set(['w_1']) })));
    expect(nodeById(tree, 'circle', 'guide-waypoints-plan-rings')).toBeTruthy();

    act(() => tree.update(render({ plannedStopIds: new Set() })));
    expect(nodeById(tree, 'circle', 'guide-waypoints-plan-rings')).toBeUndefined();
    expect(nodeById(tree, 'circle', 'guide-waypoints-circles')).toBeTruthy();
    expect(nodeById(tree, 'symbol', 'guide-waypoints-labels')).toBeTruthy();
  });
});

describe('GuideMap', () => {
  it('shows a loading state before the style resolves, then mounts the map (online)', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    // Style not resolved yet: no map mounted.
    expect(mapViews(tree)).toHaveLength(0);

    await flush();
    expect(mapViews(tree)).toHaveLength(1);
    expect(getOnline).toHaveBeenCalled();
    expect(getOfflineStyle).not.toHaveBeenCalled();
  });

  it('resolves the offline style when the source is offline', async () => {
    getOfflineStyle.mockResolvedValue(offlineResult());
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="offline"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    await flush();
    expect(getOfflineStyle).toHaveBeenCalledWith(
      'heysen',
      'light',
      expect.objectContaining({ basemap: 'default' }),
    );
    expect(getOnline).not.toHaveBeenCalled();
    expect(mapViews(tree)).toHaveLength(1);
    expect(mapViews(tree)[0].props.mapStyle).toBe(OFFLINE_STYLE);
    // Offline topo tiles ship Open Sans glyphs.
    expect(labelFontOf(tree, 'guide-waypoints-labels')).toEqual(['Open Sans Regular']);
  });

  it('resolves the dark basemap when the app theme is dark', async () => {
    mockIsDark = true;
    getOfflineStyle.mockResolvedValue(offlineResult());
    getOnline.mockResolvedValue(ONLINE_STYLE);
    act(() => {
      TestRenderer.create(
        <GuideMap trailId="heysen" styleSource="offline" displayPoints={points} />,
      );
    });
    await flush();
    expect(getOfflineStyle).toHaveBeenCalledWith(
      'heysen',
      'dark',
      expect.objectContaining({ basemap: 'default' }),
    );
  });

  it('re-resolves the style when the app flips to dark, rather than repainting a live map', async () => {
    // Handing a mounted MapLibre map a new style object is the mid-flight style
    // reload that can take down the native renderer, so a theme flip has to go
    // back through resolution (and, via the remount key, a fresh <Map>).
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap trailId="heysen" styleSource="online" displayPoints={points} />,
      );
    });
    await flush();
    expect(getOnline).toHaveBeenCalledTimes(1);
    expect(getOnline).toHaveBeenLastCalledWith('light', 'default', 'heysen');

    // Control: a prop change on its own must not re-resolve the style.
    // (GuideMap is memo'd, and this suite stubs useTheme as a plain function
    // rather than a context, so a prop change is also what lets the re-render
    // through — in the app a context update re-renders a memo'd consumer.)
    act(() => {
      tree.update(
        <GuideMap trailId="heysen" styleSource="online" displayPoints={points} waypoints={[]} />,
      );
    });
    await flush();
    expect(getOnline).toHaveBeenCalledTimes(1);

    mockIsDark = true;
    const DARK_STYLE = { version: 8, sources: {}, layers: [], name: 'dark' };
    let resolveDark!: (style: object) => void;
    getOnline.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveDark = r;
        }),
    );
    const rendersBeforeFlip = mockMapRenders.length;
    act(() => {
      tree.update(<GuideMap trailId="heysen" styleSource="online" displayPoints={points} />);
    });
    // Between the flip and the dark style resolving, the only style on hand is
    // the light one. Mounting it under the new remount key would flash the
    // light basemap and init a native map that is torn down a frame later, so
    // nothing may be mounted until the dark style is in.
    expect(getOnline).toHaveBeenCalledTimes(2);
    expect(getOnline).toHaveBeenLastCalledWith('dark', 'default', 'heysen');
    expect(mapViews(tree)).toHaveLength(0);
    // …and not even transiently: a Map mounted-then-unmounted inside the same
    // batch never shows in the committed tree, but it does render.
    expect(mockMapRenders.slice(rendersBeforeFlip)).toEqual([]);

    await act(async () => {
      resolveDark(DARK_STYLE);
    });
    await flush();
    expect(mapViews(tree)).toHaveLength(1);
    expect(mapViews(tree)[0].props.mapStyle).toBe(DARK_STYLE);
    expect(mockMapRenders.slice(rendersBeforeFlip)).not.toContain(ONLINE_STYLE);
  });

  it('re-resolves and remounts when the hiker switches to NZ Topo50', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap trailId="te_araroa" styleSource="online" displayPoints={points} />,
      );
    });
    await flush();
    const before = mapViews(tree)[0];

    const TOPO_STYLE = { version: 8, sources: {}, layers: [], name: 'topo50' };
    getOnline.mockResolvedValueOnce(TOPO_STYLE);
    act(() => {
      tree.update(
        <GuideMap
          trailId="te_araroa"
          styleSource="online"
          basemap="nz-topo50"
          displayPoints={points}
        />,
      );
    });
    await flush();

    expect(getOnline).toHaveBeenLastCalledWith('light', 'nz-topo50', 'te_araroa');
    const after = mapViews(tree)[0];
    expect(after.props.mapStyle).toBe(TOPO_STYLE);
    // A fresh native map, not a style swapped into the live one.
    expect(after).not.toBe(before);
  });

  it('asks the offline pack for NZ Topo50 over it when the hiker picked it', async () => {
    getOfflineStyle.mockResolvedValue(offlineResult());
    act(() => {
      TestRenderer.create(
        <GuideMap
          trailId="te_araroa"
          styleSource="offline"
          basemap="nz-topo50"
          displayPoints={points}
        />,
      );
    });
    await flush();
    expect(getOfflineStyle).toHaveBeenCalledWith(
      'te_araroa',
      'light',
      expect.objectContaining({ basemap: 'nz-topo50' }),
    );
  });

  it('mounts downloaded Topo50 sections without the vector pack, and remounts when one is added', async () => {
    const sections = nzTopo50Packs('te_araroa');
    getOfflineStyle.mockResolvedValue({
      ...offlineResult(),
      topo50: 'pack-only',
      topo50Key: 'pack:north',
    });
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="te_araroa"
          styleSource="offline"
          vectorPack={false}
          basemap="nz-topo50"
          topo50={{ sections, packIds: ['te_araroa.topo50-north'] }}
          online={false}
          displayPoints={points}
        />,
      );
    });
    await flush();
    // No vector pack: null, so the tile manager does not open one.
    expect(getOfflineStyle).toHaveBeenLastCalledWith(null, 'light', {
      basemap: 'nz-topo50',
      online: false,
      topo50Sections: sections,
      topo50PackIds: ['te_araroa.topo50-north'],
    });
    const before = mapViews(tree)[0];

    getOfflineStyle.mockResolvedValue({
      ...offlineResult(),
      topo50: 'pack-only',
      topo50Key: 'pack:north+pack:south',
    });
    act(() => {
      tree.update(
        <GuideMap
          trailId="te_araroa"
          styleSource="offline"
          vectorPack={false}
          basemap="nz-topo50"
          topo50={{ sections, packIds: ['te_araroa.topo50-north', 'te_araroa.topo50-south'] }}
          online={false}
          displayPoints={points}
        />,
      );
    });
    await flush();
    expect(getOfflineStyle).toHaveBeenLastCalledWith(
      null,
      'light',
      expect.objectContaining({
        topo50PackIds: ['te_araroa.topo50-north', 'te_araroa.topo50-south'],
      }),
    );
    expect(mapViews(tree)[0]).not.toBe(before);
  });

  it('does not re-resolve the default map when the signal comes and goes', async () => {
    getOfflineStyle.mockResolvedValue(offlineResult());
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap trailId="heysen" styleSource="offline" online displayPoints={points} />,
      );
    });
    await flush();
    act(() => {
      tree.update(
        <GuideMap trailId="heysen" styleSource="offline" online={false} displayPoints={points} />,
      );
    });
    await flush();
    expect(getOfflineStyle).toHaveBeenCalledTimes(1);
  });

  it('falls back online when an offline pack is missing at mount time', async () => {
    getOfflineStyle.mockResolvedValue(null);
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap trailId="heysen" styleSource="offline" displayPoints={points} />,
      );
    });
    await flush();
    expect(getOfflineStyle).toHaveBeenCalledWith(
      'heysen',
      'light',
      expect.objectContaining({ basemap: 'default' }),
    );
    expect(getOnline).toHaveBeenCalled();
    expect(mapViews(tree)).toHaveLength(1);
  });

  it('labels and keys off the source that resolved, not the one requested', async () => {
    // The regression: styleSource='offline' + a damaged pack mounted the online
    // Liberty style but still asked it for Open Sans glyphs it does not serve,
    // so every label rendered as an empty box.
    getOfflineStyle.mockResolvedValue(null);
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="offline"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    await flush();

    const map = mapViews(tree)[0];
    expect(map.props.mapStyle).toBe(ONLINE_STYLE);
    expect(labelFontOf(tree, 'guide-waypoints-labels')).toEqual(['Noto Sans Regular']);
    expect(labelFontOf(tree, 'guide-waypoints-cluster-counts')).toEqual(['Noto Sans Regular']);
  });

  it('reports what actually mounted so the pane can surface a degraded map', async () => {
    const onStyleResolved = jest.fn();
    getOfflineStyle.mockResolvedValue(offlineResult(true));
    getOnline.mockResolvedValue(ONLINE_STYLE);
    act(() => {
      TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="offline"
          displayPoints={points}
          onStyleResolved={onStyleResolved}
        />,
      );
    });
    await flush();
    expect(onStyleResolved).toHaveBeenCalledWith({
      requested: 'offline',
      resolved: 'offline',
      contoursDropped: true,
      fallback: false,
      reason: 'no tiles in tiles table',
      basemap: 'default',
      topo50: null,
    });
  });

  it('reports the online fallback when the offline pack is unusable', async () => {
    const onStyleResolved = jest.fn();
    getOfflineStyle.mockResolvedValue(null);
    getOnline.mockResolvedValue(ONLINE_STYLE);
    act(() => {
      TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="offline"
          displayPoints={points}
          onStyleResolved={onStyleResolved}
        />,
      );
    });
    await flush();
    expect(onStyleResolved).toHaveBeenCalledWith(
      expect.objectContaining({ requested: 'offline', resolved: 'online', fallback: false }),
    );
  });

  it('reports the bare fallback when no style resolves at all', async () => {
    const onStyleResolved = jest.fn();
    getOfflineStyle.mockResolvedValue(null);
    getOnline.mockRejectedValue(new Error('network down'));
    act(() => {
      TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="offline"
          displayPoints={points}
          onStyleResolved={onStyleResolved}
        />,
      );
    });
    await flush();
    expect(onStyleResolved).toHaveBeenCalledWith(
      expect.objectContaining({ fallback: true, reason: 'network down' }),
    );
  });

  it('still mounts on a valid fallback style when resolution throws', async () => {
    getOfflineStyle.mockResolvedValue(null);
    getOnline.mockRejectedValue(new Error('network down'));
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap trailId="heysen" styleSource="offline" displayPoints={points} />,
      );
    });
    await flush();
    expect(mapViews(tree)).toHaveLength(1);
    expect(warnSpy).toHaveBeenCalled();
  });

  it('renders trail-line and waypoint sources once mounted', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    await flush();
    const sourceIds = sources(tree).map((n) => n.props.id);
    expect(sourceIds).toContain('guide-trail-line');
    expect(sourceIds).toContain('guide-waypoints');
  });

  it('draws main / alternate / side-trip tracks as three distinct classes', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          alternates={[{ name: 'Alt', type: 'alternate', points }]}
          sideTrips={[{ name: 'Spur', type: 'side-trip', points }]}
        />,
      );
    });
    await flush();

    const layers = new Map<string, Record<string, unknown>>(
      layersOfType(tree, 'line').map((n) => [
        n.props.id as string,
        n.props.style as Record<string, unknown>,
      ]),
    );

    // All three classes are on the map, plus the main track's casing.
    expect([...layers.keys()]).toEqual(
      expect.arrayContaining([
        'guide-alternates-layer',
        'guide-side-trips-layer',
        'guide-trail-line-casing',
        'guide-trail-line-layer',
      ]),
    );

    const main = layers.get('guide-trail-line-layer')!;
    const alt = layers.get('guide-alternates-layer')!;
    const side = layers.get('guide-side-trips-layer')!;

    // Distinct colours: the bug was alternates sharing the main track's green.
    const colorsUsed = [main.lineColor, alt.lineColor, side.lineColor];
    expect(new Set(colorsUsed).size).toBe(3);
    // ...and the paint is theme-independent, so a dark-theme user sees the same
    // cartography (the mocked theme returns one colour for every token).
    expect(colorsUsed).not.toContain('#123456');

    // Distinct strokes: main solid, both variants dashed but not identically.
    expect(main.lineDasharray).toBeUndefined();
    expect(alt.lineDasharray).toBeDefined();
    expect(side.lineDasharray).toBeDefined();
    expect(alt.lineDasharray).not.toEqual(side.lineDasharray);
  });

  it('registers a bundled image for every marker glyph', async () => {
    // A marker whose `icon` names an unregistered image draws nothing at all,
    // and the registry has to be inside the map so a style flip re-applies it.
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    await flush();

    const [images] = tree.root.findAll((n) => nodeType(n) === 'Images');
    const registered = Object.keys(images.props.images as Record<string, unknown>);
    expect(registered.sort()).toEqual([...WAYPOINT_ICON_NAMES].sort());
    // ...and the glyph layer reads the name straight off the feature.
    const icons = nodeById(tree, 'symbol', 'guide-waypoints-icons');
    expect((icons.props.style as { iconImage: unknown }).iconImage).toEqual(['get', 'icon']);
  });

  it('draws markers as a white badge ringed in the category color, glyph on top', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    await flush();

    const circles = nodeById(tree, 'circle', 'guide-waypoints-circles');
    const style = circles.props.style as Record<string, unknown>;
    // The ring carries the (theme-resolved) category color unless the feature
    // has an aggregated water status; the disc is white so the ink glyph on top
    // reads in either app theme.
    expect(style.circleStrokeColor).toEqual([
      'case',
      ['get', 'plannedResupply'],
      '#123456',
      ['get', 'favorite'],
      '#123456',
      [
        'match',
        ['get', 'waterStatus'],
        'flowing',
        '#123456',
        'low',
        '#123456',
        'dry',
        '#123456',
        ['get', 'color'],
      ],
    ]);
    expect(style.circleColor).toBe(mapInk('light').badge);
    // Bigger than the 5 px dot it replaces, and favorites/planned stops are
    // bigger still.
    expect(style.circleRadius).toEqual([
      'case',
      ['any', ['get', 'plannedResupply'], ['get', 'favorite']],
      11,
      9,
    ]);
  });

  it('rings a planned resupply stop ahead of a favorite, at the favorite size', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          favoriteIds={new Set(['w_1'])}
          plannedResupplyIds={new Set(['w_1'])}
        />,
      );
    });
    await flush();

    const shape = sourceById(tree, 'guide-waypoints').props.data as GeoJSON.FeatureCollection;
    expect(shape.features[0].properties!.plannedResupply).toBe(true);
    expect(shape.features[0].properties!.favorite).toBe(true);

    // The paint expression resolves planned BEFORE favorite, so a waypoint that
    // is both draws the planned ring.
    const circles = nodeById(tree, 'circle', 'guide-waypoints-circles');
    const strokeColor = (circles.props.style as { circleStrokeColor: unknown[] }).circleStrokeColor;
    expect(strokeColor[1]).toEqual(['get', 'plannedResupply']);
    expect(strokeColor[3]).toEqual(['get', 'favorite']);
  });

  it('feeds the aggregated water status into the marker source', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          waterStatusById={new Map([['w_1', { status: 'dry' as const }]])}
        />,
      );
    });
    await flush();

    const source = sourceById(tree, 'guide-waypoints');
    const shape = source.props.data as GeoJSON.FeatureCollection;
    expect(shape.features[0].properties!.waterStatus).toBe('dry');
  });

  it('makes variant lines tappable with a fat invisible hit target', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const onVariantTap = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          alternates={[{ name: 'Alt', type: 'alternate', points }]}
          sideTrips={[{ name: 'Spur', type: 'side-trip', points }]}
          onVariantTap={onVariantTap}
        />,
      );
    });
    await flush();

    for (const sourceId of ['guide-alternates', 'guide-side-trips']) {
      const source = sourceById(tree, sourceId);
      expect(source.props.onPress).toBeInstanceOf(Function);
      // Generous slop around the touch point — a 3 px dotted spur is otherwise
      // unhittable with a thumb. v11 takes the hitbox as edge insets, so this
      // is the same 44 x 44 target expressed as half-extents.
      expect(source.props.hitbox).toEqual({ top: 22, right: 22, bottom: 22, left: 22 });

      const hit = nodeById(tree, 'line', `${sourceId}-hit`);
      const hitStyle = hit.props.style as Record<string, unknown>;
      expect(hitStyle.lineWidth).toBeGreaterThanOrEqual(20);
      expect(hitStyle.lineOpacity).toBe(0);
    }

    // A tap reports the feature's stable id, which is how the pane finds the
    // variant object again.
    const alternates = sourceById(tree, 'guide-alternates');
    const event = pressEvent({
      features: [{ type: 'Feature', properties: { id: 'alternate-0' } }],
    });
    act(() => {
      pressHandler(alternates)(event);
    });
    expect(onVariantTap).toHaveBeenCalledWith('alternate-0');
    // ...and the tap does not also reach <Map onPress>, which would clear the
    // selection the same tap just made.
    expect(event.stopPropagation).toHaveBeenCalled();
  });

  it('highlights only the selected variant', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          alternates={[{ name: 'Alt', type: 'alternate', points }]}
          sideTrips={[{ name: 'Spur', type: 'side-trip', points }]}
          selectedVariantId="side-trip-0"
        />,
      );
    });
    await flush();

    const filterOf = (id: string) => nodeById(tree, 'line', id).props.filter;
    expect(filterOf('guide-side-trips-highlight')).toEqual(['==', ['get', 'id'], 'side-trip-0']);
    // The other class's highlight filter matches nothing. (The alternates'
    // one also skips a taken alternate, which highlights over its own line.)
    expect(filterOf('guide-alternates-highlight')).toEqual([
      'all',
      ['==', ['get', 'id'], 'side-trip-0'],
      ['!=', ['get', 'taken'], true],
    ]);
  });

  it('draws a taken alternate as the trail, above the bypassed line, side trips and termini', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          alternates={[
            { name: 'Taken', type: 'alternate', points },
            { name: 'Other', type: 'alternate', points },
          ]}
          sideTrips={[{ name: 'Spur', type: 'side-trip', points }]}
          takenAlternateIds={new Set(['alternate-0'])}
          bypassedKm={[[0.5, 1.5]]}
          selectedVariantId="alternate-0"
        />,
      );
    });
    await flush();

    const taken = sourceById(tree, 'guide-alternates-taken');
    const takenShape = taken.props.data as GeoJSON.FeatureCollection;
    expect(takenShape.features.map((f) => f.id)).toEqual(['alternate-0']);
    // The dashed layer still has both features, filtered to the untaken one.
    expect(nodeById(tree, 'line', 'guide-alternates-layer').props.filter).toEqual([
      '!=',
      ['get', 'taken'],
      true,
    ]);
    expect(nodeById(tree, 'line', 'guide-alternates-taken-highlight').props.filter).toEqual([
      '==',
      ['get', 'id'],
      'alternate-0',
    ]);

    const order = sources(tree).map((n) => n.props.id);
    const at = (id: string) => order.indexOf(id);
    expect(at('guide-alternates-taken')).toBeGreaterThan(at('guide-trail-bypassed'));
    expect(at('guide-alternates-taken')).toBeGreaterThan(at('guide-side-trips'));
    expect(at('guide-alternates-taken')).toBeGreaterThan(at('guide-termini'));
    expect(at('guide-alternates-taken')).toBeLessThan(at('guide-trail-line'));
  });

  it('matches no variant when nothing is selected', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          alternates={[{ name: 'Alt', type: 'alternate', points }]}
        />,
      );
    });
    await flush();
    const layer = nodeById(tree, 'line', 'guide-alternates-highlight');
    // '' can never equal a variant id (which is always "<kind>-<index>").
    expect(layer.props.filter).toEqual([
      'all',
      ['==', ['get', 'id'], ''],
      ['!=', ['get', 'taken'], true],
    ]);
  });

  it('reports a tap that hit no overlay so the pane can clear its selection', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const onBackgroundPress = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          onBackgroundPress={onBackgroundPress}
        />,
      );
    });
    await flush();
    act(() => {
      pressHandler(mapViews(tree)[0])(pressEvent({ lngLat: [138, -35], point: [0, 0] }));
    });
    expect(onBackgroundPress).toHaveBeenCalled();
  });

  it('gates overlay taps off while the route builder owns the map', async () => {
    // Every tap in builder mode is a route point, including one that lands on a
    // marker or a variant line.
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const onMapPress = jest.fn();
    const onBackgroundPress = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          pois={pois}
          alternates={[{ name: 'Alt', type: 'alternate', points }]}
          sideTrips={[{ name: 'Spur', type: 'side-trip', points }]}
          onVariantTap={jest.fn()}
          onPoiTap={jest.fn()}
          onBackgroundPress={onBackgroundPress}
          builderMode
          onMapPress={onMapPress}
        />,
      );
    });
    await flush();

    for (const sourceId of [
      'guide-alternates',
      'guide-side-trips',
      'guide-pois',
      'guide-waypoints',
    ]) {
      expect(sourceById(tree, sourceId).props.onPress).toBeUndefined();
    }

    act(() => {
      pressHandler(mapViews(tree)[0])(pressEvent({ lngLat: [138.5, -34.5], point: [0, 0] }));
    });
    expect(onMapPress).toHaveBeenCalledWith(-34.5, 138.5);
    expect(onBackgroundPress).not.toHaveBeenCalled();
  });

  it('reports the settled viewport so the pane can turn it into a focus window', async () => {
    // Only the idle event is wired (onRegionDidChange, not onRegionIsChanging),
    // so the report is already debounced to "the user stopped moving the map".
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const onVisibleBoundsChange = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          onVisibleBoundsChange={onVisibleBoundsChange}
        />,
      );
    });
    await flush();

    const map = mapViews(tree)[0];
    const onRegionDidChange = map.props.onRegionDidChange as (event: unknown) => void;
    expect(map.props.onRegionIsChanging).toBeUndefined();

    act(() => {
      // v11 idle event: the viewport rides on nativeEvent as
      // bounds = [west, south, east, north].
      onRegionDidChange({
        nativeEvent: {
          center: [138.5, -34.5],
          zoom: 10,
          bearing: 0,
          pitch: 0,
          bounds: [138, -35, 139, -34],
          animated: false,
          userInteraction: true,
        },
      });
    });
    expect(onVisibleBoundsChange).toHaveBeenCalledWith({ ne: [139, -34], sw: [138, -35] });

    // A payload without bounds is ignored rather than reported as garbage.
    act(() => {
      onRegionDidChange({ nativeEvent: {} });
    });
    expect(onVisibleBoundsChange).toHaveBeenCalledTimes(1);
  });

  it('reports the camera on every frame and when it settles, for the scale bar', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const onCameraChange = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          onCameraChange={onCameraChange}
        />,
      );
    });
    await flush();

    const map = mapViews(tree)[0];
    const event = (zoom: number) => ({
      nativeEvent: { center: [138.5, -34.5], zoom, bounds: [138, -35, 139, -34] },
    });
    act(() => {
      (map.props.onRegionIsChanging as (e: unknown) => void)(event(9));
      (map.props.onRegionDidChange as (e: unknown) => void)(event(10));
      (map.props.onRegionIsChanging as (e: unknown) => void)({ nativeEvent: {} });
    });
    expect(onCameraChange.mock.calls).toEqual([
      [9, -34.5],
      [10, -34.5],
    ]);
  });

  it('leaves the per-frame camera handler off when nobody is listening', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap trailId="heysen" styleSource="online" displayPoints={points} />,
      );
    });
    await flush();
    expect(mapViews(tree)[0].props.onRegionIsChanging).toBeUndefined();
  });

  it('mounts the next map where the hiker left the camera, not back at the whole route', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap trailId="te_araroa" styleSource="online" displayPoints={points} />,
      );
    });
    await flush();
    const camera = () => tree.root.findAll((n) => nodeType(n) === 'Camera')[0];
    expect(camera().props.initialViewState).toHaveProperty('bounds');

    act(() => {
      (mapViews(tree)[0].props.onRegionDidChange as (e: unknown) => void)({
        nativeEvent: {
          center: [172.1, -42.3],
          zoom: 13.5,
          bearing: 10,
          pitch: 0,
          bounds: [172, -42.4, 172.2, -42.2],
        },
      });
    });
    act(() => {
      tree.update(
        <GuideMap
          trailId="te_araroa"
          styleSource="online"
          basemap="nz-topo50"
          displayPoints={points}
        />,
      );
    });
    await flush();
    expect(camera().props.initialViewState).toEqual({
      center: [172.1, -42.3],
      zoom: 13.5,
      bearing: 10,
      pitch: 0,
    });

    // Another route: the old view means nothing there.
    act(() => {
      tree.update(<GuideMap trailId="heysen" styleSource="online" displayPoints={[...points]} />);
    });
    await flush();
    expect(camera().props.initialViewState).toHaveProperty('bounds');
  });

  it('renders the route overlay source when a routeOverlay is supplied', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const routeOverlay: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [138, -35],
              [139, -34],
            ],
          },
          properties: { straight: false },
        },
      ],
    };
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          routeOverlay={routeOverlay}
        />,
      );
    });
    await flush();
    expect(sources(tree).map((n) => n.props.id)).toContain('guide-route');
  });

  it('taps a waypoint without letting the tap fall through to the map', async () => {
    // v11 bubbles a source press up to <Map onPress> unless the source handler
    // stops it — unstopped, selecting a marker would immediately clear the
    // selection via onBackgroundPress.
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const onWaypointTap = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          onWaypointTap={onWaypointTap}
        />,
      );
    });
    await flush();

    const event = pressEvent({
      features: [{ type: 'Feature', properties: { id: 'w_1' } }],
    });
    act(() => {
      pressHandler(sourceById(tree, 'guide-waypoints'))(event);
    });
    expect(onWaypointTap).toHaveBeenCalledWith('w_1');
    expect(event.stopPropagation).toHaveBeenCalled();
  });
  it('declares the POI source before the waypoints so a marker still wins the tap', async () => {
    // Native tap resolution picks the touched source whose layers sit highest,
    // and the duplicate flag only removes the *known* POI/waypoint pairs — for
    // the rest, style order is what keeps a curated marker tappable.
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          pois={pois}
        />,
      );
    });
    await flush();

    const ids = sources(tree).map((n) => n.props.id as string);
    expect(ids).toContain('guide-pois');
    expect(ids.indexOf('guide-pois')).toBeLessThan(ids.indexOf('guide-waypoints'));
  });

  it('draws POIs unclustered, from z11, with labels from z13', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap trailId="heysen" styleSource="online" displayPoints={points} pois={pois} />,
      );
    });
    await flush();

    const source = sourceById(tree, 'guide-pois');
    // Clustering would put a POI bubble next to a waypoint bubble at exactly
    // the zooms where the two are hardest to tell apart.
    expect(source.props.cluster).toBeUndefined();
    expect(source.props.hitbox).toEqual({ top: 22, right: 22, bottom: 22, left: 22 });

    expect(nodeById(tree, 'circle', 'guide-pois-circles').props.minzoom).toBe(11);
    expect(nodeById(tree, 'symbol', 'guide-pois-icons').props.minzoom).toBe(11);
    expect(nodeById(tree, 'symbol', 'guide-pois-labels').props.minzoom).toBe(13);
  });

  it('badges a POI smaller and thinner than a curated waypoint', async () => {
    // The whole "this is an uncurated lead" signal is weight: same glyph, less
    // of everything else.
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          pois={pois}
        />,
      );
    });
    await flush();

    const poi = nodeById(tree, 'circle', 'guide-pois-circles').props.style as Record<
      string,
      unknown
    >;
    expect(poi.circleRadius).toBe(7);
    expect(poi.circleStrokeWidth).toBe(1.5);
    expect(poi.circleStrokeColor).toEqual(['get', 'color']);
    expect(poi.circleColor).toBe(mapInk('light').badge);

    const icon = nodeById(tree, 'symbol', 'guide-pois-icons').props.style as Record<
      string,
      unknown
    >;
    expect(icon.iconImage).toEqual(['get', 'icon']);
    const waypointIcon = nodeById(tree, 'symbol', 'guide-waypoints-icons').props.style as Record<
      string,
      unknown
    >;
    expect(icon.iconSize as number).toBeLessThan(waypointIcon.iconSize as number);

    // Labels give way rather than compete: droppable, and placed last.
    const label = nodeById(tree, 'symbol', 'guide-pois-labels').props.style as Record<
      string,
      unknown
    >;
    expect(label.textOptional).toBe(true);
    expect(label.symbolSortKey as number).toBeGreaterThan(0);
  });

  it('taps a POI and reports its route key without falling through to the map', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const onPoiTap = jest.fn();
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          pois={pois}
          onPoiTap={onPoiTap}
        />,
      );
    });
    await flush();

    const event = pressEvent({
      features: [{ type: 'Feature', properties: { id: 'node-12' } }],
    });
    act(() => {
      pressHandler(sourceById(tree, 'guide-pois'))(event);
    });
    expect(onPoiTap).toHaveBeenCalledWith('node-12');
    expect(event.stopPropagation).toHaveBeenCalled();
  });

  it('keeps an empty POI source mounted when the trail has none or they are all filtered out', async () => {
    // An absent `pois` means "never fetched" and an empty one means "the filter
    // hid them all" — either way nothing draws, but the source stays: one
    // mounted later would be appended above the waypoints and the puck.
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const poiFeatures = (t: ReactTestRenderer) =>
      (sourceById(t, 'guide-pois').props.data as GeoJSON.FeatureCollection).features;
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    await flush();
    expect(poiFeatures(tree)).toEqual([]);

    act(() => {
      tree.update(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          pois={[]}
        />,
      );
    });
    await flush();
    expect(poiFeatures(tree)).toEqual([]);
  });

  it('mounts the same sources in the same order whatever the overlays hold', async () => {
    // MapLibre appends a source added to a live map at the top of the style,
    // and taps resolve by style order. So toggling POIs or a route on must not
    // add a source — it would land over the waypoint markers and steal taps.
    getOnline.mockResolvedValue(ONLINE_STYLE);
    const ids = (t: ReactTestRenderer) => sources(t).map((n) => n.props.id as string);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
        />,
      );
    });
    await flush();
    const bare = ids(tree);

    const routeOverlay: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [138, -35],
              [139, -34],
            ],
          },
          properties: { straight: false },
        },
      ],
    };
    act(() => {
      tree.update(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          pois={pois}
          routeOverlay={routeOverlay}
          currentPosition={{ lat: -35, lon: 138 }}
        />,
      );
    });
    await flush();
    expect(ids(tree)).toEqual(bare);
    // ...and the order is the one tap resolution relies on.
    expect(bare.indexOf('guide-route')).toBeLessThan(bare.indexOf('guide-pois'));
    expect(bare.indexOf('guide-pois')).toBeLessThan(bare.indexOf('guide-waypoints'));
    expect(bare.indexOf('guide-waypoints')).toBeLessThan(bare.indexOf('guide-user-location'));
  });

  it('pins the plan rings under the badges, since they mount after the map is up', async () => {
    getOnline.mockResolvedValue(ONLINE_STYLE);
    let tree!: ReactTestRenderer;
    act(() => {
      tree = TestRenderer.create(
        <GuideMap
          trailId="heysen"
          styleSource="online"
          displayPoints={points}
          waypoints={waypoints}
          plannedStopIds={new Set(['w_1'])}
        />,
      );
    });
    await flush();
    expect(nodeById(tree, 'circle', 'guide-waypoints-plan-rings').props.beforeId).toBe(
      'guide-waypoints-circles',
    );
  });
});
