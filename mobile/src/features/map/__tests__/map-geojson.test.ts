import {
  buildAccessPathCollection,
  buildOffTrackCollection,
  buildPlannedTrailLines,
  buildPoiCollection,
  buildRouteBreakCollection,
  buildTrailLine,
  buildVariantCollection,
  buildWaypointCollection,
  hasDrawableVariant,
  trailCameraBounds,
  variantFeatureId,
  waypointFeatureId,
  type MapPoi,
  type MapVariant,
  type MapWaypoint,
} from '../map-geojson';

/** A route break at `displayIndex`, with the other fields filled in. */
function routeBreak(displayIndex: number, straightLineKm = 52.7) {
  return {
    index: displayIndex,
    displayIndex,
    km: 100,
    straightLineKm,
    fromTrack: 'Stretch 1',
    toTrack: 'Stretch 2',
  };
}

describe('buildTrailLine', () => {
  it('builds a MultiLineString in [lon, lat] order', () => {
    const line = buildTrailLine([
      { lat: -35, lon: 138 },
      { lat: -34, lon: 139 },
    ]);
    expect(line).not.toBeNull();
    expect(line!.geometry.type).toBe('MultiLineString');
    // A continuous route is one stretch, which draws exactly as the single
    // LineString this replaced did.
    expect(line!.geometry.coordinates).toEqual([
      [
        [138, -35],
        [139, -34],
      ],
    ]);
  });

  it('returns null when there is no line to draw', () => {
    expect(buildTrailLine([])).toBeNull();
    expect(buildTrailLine([{ lat: 0, lon: 0 }])).toBeNull();
  });

  it('splits into one stretch per route break', () => {
    const points = [
      { lat: -41, lon: 174 },
      { lat: -41.1, lon: 174.1 },
      { lat: -41.5, lon: 174.5 },
      { lat: -41.6, lon: 174.6 },
    ];

    const line = buildTrailLine(points, [routeBreak(2)]);

    expect(line!.geometry.coordinates).toEqual([
      [
        [174, -41],
        [174.1, -41.1],
      ],
      [
        [174.5, -41.5],
        [174.6, -41.6],
      ],
    ]);
  });

  it('drops a stretch too short to be a line', () => {
    const points = [
      { lat: -41, lon: 174 },
      { lat: -41.5, lon: 174.5 },
      { lat: -41.6, lon: 174.6 },
    ];

    // The break leaves one point on its own before it.
    const line = buildTrailLine(points, [routeBreak(1)]);

    expect(line!.geometry.coordinates).toHaveLength(1);
    expect(line!.geometry.coordinates[0]).toHaveLength(2);
  });
});

describe('buildRouteBreakCollection', () => {
  const points = [
    { lat: -41, lon: 174 },
    { lat: -41.1, lon: 174.1 },
    { lat: -41.5, lon: 174.5 },
    { lat: -41.6, lon: 174.6 },
  ];

  it('spans the last point walked and the first one after the break', () => {
    const collection = buildRouteBreakCollection(points, [routeBreak(2)]);

    expect(collection.features).toHaveLength(1);
    expect(collection.features[0].geometry.coordinates).toEqual([
      [174.1, -41.1],
      [174.5, -41.5],
    ]);
    expect(collection.features[0].properties).toEqual({ straightLineKm: 52.7 });
  });

  it('is empty for a trail whose route is continuous', () => {
    expect(buildRouteBreakCollection(points).features).toEqual([]);
    expect(buildRouteBreakCollection(points, []).features).toEqual([]);
  });
});

describe('buildOffTrackCollection', () => {
  const points = [
    { lat: 0, lon: 0, dist: 0 },
    { lat: 0, lon: 1, dist: 1 },
    { lat: 0, lon: 2, dist: 2 },
    { lat: 0, lon: 3, dist: 3 },
    { lat: 0, lon: 4, dist: 4 },
  ];

  it('draws each section over the line, ends interpolated, cut at a route break', () => {
    const collection = buildOffTrackCollection(
      points,
      [routeBreak(3)],
      [{ startKm: 1.5, endKm: 3.5, kind: 'river', note: 'In the bed' }],
    );
    expect(collection.features).toHaveLength(1);
    expect(collection.features[0].geometry.coordinates).toEqual([
      [
        [1.5, 0],
        [2, 0],
      ],
      [
        [3, 0],
        [3.5, 0],
      ],
    ]);
    expect(collection.features[0].properties).toEqual({ kind: 'river', startKm: 1.5, endKm: 3.5 });
  });

  it('is empty without sections, and for malformed ones', () => {
    expect(buildOffTrackCollection(points, undefined, undefined).features).toEqual([]);
    expect(
      buildOffTrackCollection(points, undefined, [{ startKm: 3, endKm: 2, kind: 'snow' }, 'x'])
        .features,
    ).toEqual([]);
  });
});

describe('buildPlannedTrailLines', () => {
  // A straight line north, one point per km.
  const points = [0, 1, 2, 3, 4, 5].map((km) => ({ lat: km / 100, lon: 0, dist: km }));

  it('splits the line at the bypassed range, meeting exactly at the junctions', () => {
    const { walked, bypassed } = buildPlannedTrailLines(points, undefined, [[1.5, 3.5]]);
    expect(walked!.geometry.coordinates).toEqual([
      [
        [0, 0],
        [0, 0.01],
        [0, 0.015],
      ],
      [
        [0, 0.035],
        [0, 0.04],
        [0, 0.05],
      ],
    ]);
    expect(bypassed!.geometry.coordinates).toEqual([
      [
        [0, 0.015],
        [0, 0.02],
        [0, 0.03],
        [0, 0.035],
      ],
    ]);
  });

  it('handles a range that runs to the end of the line', () => {
    const { walked, bypassed } = buildPlannedTrailLines(points, undefined, [[3, 5]]);
    expect(walked!.geometry.coordinates).toEqual([
      [
        [0, 0],
        [0, 0.01],
        [0, 0.02],
        [0, 0.03],
      ],
    ]);
    expect(bypassed!.geometry.coordinates).toEqual([
      [
        [0, 0.03],
        [0, 0.04],
        [0, 0.05],
      ],
    ]);
  });

  it('still splits at route breaks', () => {
    const { walked, bypassed } = buildPlannedTrailLines(
      points,
      [{ index: 3, displayIndex: 3 } as never],
      [[0.5, 1.5]],
    );
    expect(walked!.geometry.coordinates).toHaveLength(3);
    expect(bypassed!.geometry.coordinates).toHaveLength(1);
  });
});

describe('buildVariantCollection', () => {
  const variants: MapVariant[] = [
    {
      name: 'Alt A',
      type: 'alternate',
      points: [
        { lat: -35, lon: 138 },
        { lat: -35.1, lon: 138.1 },
      ],
    },
    { name: 'Degenerate', type: 'alternate', points: [{ lat: 0, lon: 0 }] },
    { name: 'No points', type: 'alternate' },
  ];

  it('drops variants that cannot form a line', () => {
    const fc = buildVariantCollection(variants, 'alternate');
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].properties).toEqual({
      id: 'alternate-0',
      kind: 'alternate',
      name: 'Alt A',
      type: 'alternate',
      taken: false,
    });
  });

  it('flags the alternates the plan takes', () => {
    const fc = buildVariantCollection(variants, 'alternate', new Set(['alternate-0']));
    expect(fc.features[0].properties!.taken).toBe(true);
  });

  it('returns an empty collection for no variants', () => {
    expect(buildVariantCollection([], 'alternate').features).toEqual([]);
  });

  it('preserves the classifier’s track type on every feature', () => {
    // `type` comes straight from track-classification via the bundled trail
    // JSON ('alternate' | 'side-trip'); the map draws each class in its own
    // source, and the property keeps the class identifiable on tap/inspection.
    const fc = buildVariantCollection(
      [
        {
          name: 'Razorback',
          type: 'alternate',
          points: [
            { lat: -36.8, lon: 147.2 },
            { lat: -36.9, lon: 147.3 },
          ],
        },
        {
          name: 'Mt Skene spur',
          type: 'side-trip',
          points: [
            { lat: -37.4, lon: 146.3 },
            { lat: -37.5, lon: 146.4 },
          ],
        },
      ],
      'alternate',
    );
    expect(fc.features.map((f) => f.properties!.type)).toEqual(['alternate', 'side-trip']);
    expect(fc.features.map((f) => f.properties!.name)).toEqual(['Razorback', 'Mt Skene spur']);
  });

  it('ids features by their index in the source list, not the drawn list', () => {
    // The id is how a tap finds its variant object again, so a dropped
    // degenerate variant must not renumber the ones behind it.
    const fc = buildVariantCollection(
      [
        { name: 'Degenerate', points: [{ lat: 0, lon: 0 }] },
        {
          name: 'Second',
          points: [
            { lat: -35, lon: 138 },
            { lat: -35.1, lon: 138.1 },
          ],
        },
      ],
      'side-trip',
    );
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].id).toBe('side-trip-1');
    expect(fc.features[0].properties!.id).toBe('side-trip-1');
    expect(fc.features[0].properties!.kind).toBe('side-trip');
  });

  it('namespaces ids by class so the two collections never collide', () => {
    expect(variantFeatureId('alternate', 0)).toBe('alternate-0');
    expect(variantFeatureId('side-trip', 0)).toBe('side-trip-0');
  });
});

describe('hasDrawableVariant', () => {
  const mixed: MapVariant[] = [
    { name: 'No points', type: 'side-trip' },
    {
      name: 'Drawable',
      type: 'side-trip',
      points: [
        { lat: -35, lon: 138 },
        { lat: -35.1, lon: 138.1 },
      ],
    },
  ];

  it('is true only when some variant has enough points to draw', () => {
    expect(hasDrawableVariant(mixed)).toBe(true);
    expect(hasDrawableVariant([{ name: 'Degenerate', points: [{ lat: 0, lon: 0 }] }])).toBe(false);
    expect(hasDrawableVariant([])).toBe(false);
    expect(hasDrawableVariant(undefined)).toBe(false);
  });

  it('agrees with buildVariantCollection (the legend never lies)', () => {
    const cases: MapVariant[][] = [mixed, [], [{ name: 'No points' }]];
    for (const list of cases) {
      expect(hasDrawableVariant(list)).toBe(
        buildVariantCollection(list, 'side-trip').features.length > 0,
      );
    }
  });
});

describe('waypointFeatureId', () => {
  it('prefers the stable bundled id', () => {
    expect(waypointFeatureId({ id: 'w_abc', name: 'Camp', lat: 0, lon: 0, type: 'camp' }, 3)).toBe(
      'w_abc',
    );
  });

  it('falls back to name+index when no id is present', () => {
    expect(waypointFeatureId({ name: 'Camp', lat: 0, lon: 0, type: 'camp' }, 3)).toBe('Camp-3');
  });
});

describe('buildWaypointCollection', () => {
  const waypoints: MapWaypoint[] = [
    { id: 'w_water', name: 'Spring', lat: -35, lon: 138, type: 'water' },
    { id: 'w_camp', name: 'Camp', lat: -35.1, lon: 138.1, type: 'campsite' },
    { name: 'Legacy', lat: -35.2, lon: 138.2, type: 'town' },
  ];

  // Fake theme resolver: one distinct color per category so mapping is checkable.
  const colorForType = (type: string) =>
    ({ water: 'WATER', campsite: 'CAMP', town: 'TOWN' })[type] ?? 'OTHER';

  it('colors each feature from the resolver (per-category color)', () => {
    const fc = buildWaypointCollection(waypoints, colorForType);
    expect(fc.features.map((f) => f.properties!.color)).toEqual(['WATER', 'CAMP', 'TOWN']);
  });

  it('uses the stable waypoint id as the GeoJSON feature id', () => {
    const fc = buildWaypointCollection(waypoints, colorForType);
    expect(fc.features[0].id).toBe('w_water');
    expect(fc.features[0].properties!.id).toBe('w_water');
    // Legacy waypoint with no id falls back to name+index, kept in sync.
    expect(fc.features[2].id).toBe('Legacy-2');
    expect(fc.features[2].properties!.id).toBe('Legacy-2');
  });

  it('places markers in [lon, lat] order and carries the name', () => {
    const fc = buildWaypointCollection(waypoints, colorForType);
    expect(fc.features[0].geometry.coordinates).toEqual([138, -35]);
    expect(fc.features[0].properties!.name).toBe('Spring');
  });

  it('returns an empty collection for no waypoints', () => {
    expect(buildWaypointCollection([], colorForType).features).toEqual([]);
  });

  it('carries the per-type glyph name so one SymbolLayer draws every marker', () => {
    const fc = buildWaypointCollection(waypoints, colorForType);
    expect(fc.features.map((f) => f.properties!.icon)).toEqual(['water', 'campsite', 'town']);
  });

  it('defaults every feature to favorite:false when no set is given', () => {
    const fc = buildWaypointCollection(waypoints, colorForType);
    expect(fc.features.map((f) => f.properties!.favorite)).toEqual([false, false, false]);
  });

  it('flags features whose id is in the favorite set', () => {
    const favoriteIds = new Set(['w_camp', 'Legacy-2']);
    const fc = buildWaypointCollection(waypoints, colorForType, favoriteIds);
    // Keyed by the same stable feature id (bundled id, or name+index fallback).
    expect(fc.features.map((f) => f.properties!.favorite)).toEqual([false, true, true]);
  });

  it('defaults every feature to plannedResupply:false when no set is given', () => {
    const fc = buildWaypointCollection(waypoints, colorForType);
    expect(fc.features.map((f) => f.properties!.plannedResupply)).toEqual([false, false, false]);
  });

  it('flags features whose id is in the planned-resupply set', () => {
    const fc = buildWaypointCollection(
      waypoints,
      colorForType,
      undefined,
      undefined,
      new Set(['w_camp']),
    );
    expect(fc.features.map((f) => f.properties!.plannedResupply)).toEqual([false, true, false]);
  });

  it('flags nothing planned when no plan has been made (a null set is not passed)', () => {
    // The pane passes `undefined` for a null selection — "no plan" must never
    // read as "everything is planned".
    const fc = buildWaypointCollection(waypoints, colorForType, new Set(['w_camp']), undefined);
    expect(fc.features.some((f) => f.properties!.plannedResupply)).toBe(false);
  });

  it("defaults waterStatus to '' when no lookup is given", () => {
    const fc = buildWaypointCollection(waypoints, colorForType);
    expect(fc.features.map((f) => f.properties!.waterStatus)).toEqual(['', '', '']);
  });

  it('carries the aggregated water status, keyed by the bundled waypoint id', () => {
    const waterStatusById = new Map([
      ['w_water', { status: 'dry' }],
      // A camp with a (nonsense) entry still gets it — the pane decides which
      // waypoints are water; the builder only copies the lookup through.
      ['w_camp', { status: 'flowing' }],
    ]);
    const fc = buildWaypointCollection(waypoints, colorForType, undefined, waterStatusById);
    expect(fc.features.map((f) => f.properties!.waterStatus)).toEqual(['dry', 'flowing', '']);
  });

  it("leaves an id-less waypoint's waterStatus empty (reports need a bundled id)", () => {
    // The legacy waypoint's feature id is "Legacy-2", but reports are filed
    // against bundled ids only, so that fallback must never match a report.
    const waterStatusById = new Map([['Legacy-2', { status: 'dry' }]]);
    const fc = buildWaypointCollection(waypoints, colorForType, undefined, waterStatusById);
    expect(fc.features[2].properties!.waterStatus).toBe('');
  });
});

describe('trailCameraBounds', () => {
  it('wires calculateTrailBounds into MapLibre [west, south, east, north]', () => {
    const bounds = trailCameraBounds([
      { lat: -35, lon: 138 },
      { lat: -34, lon: 139 },
    ]);
    expect(bounds).not.toBeNull();
    // MapLibre RN 11 takes bounds as one flat GeoJSON-RFC tuple; feeding it the
    // v10 {ne, sw} corner object silently fits the camera to nothing.
    expect(bounds).toEqual([138, -35, 139, -34]);
  });

  it('returns null when there is no geometry to fit', () => {
    expect(trailCameraBounds([])).toBeNull();
  });
});

describe('buildPoiCollection', () => {
  const colorForCategory = (category: string) => `color:${category}`;

  const pois: MapPoi[] = [
    { id: 12, type: 'node', category: 'water', name: null, lat: -35, lon: 138 },
    { id: 7, type: 'way', category: 'camping', name: 'Bunyip Hut', lat: -34.5, lon: 138.5 },
  ];

  it('keys every feature by the route key the POI screen takes as a param', () => {
    // `poiKey` proper is "node/12", and a slash in a route param is a path
    // separator — the map has to carry the "-" form so a tap can push the
    // route with exactly the value it read off the feature.
    const fc = buildPoiCollection(pois, colorForCategory);
    expect(fc.features.map((f) => f.id)).toEqual(['node-12', 'way-7']);
    expect(fc.features.map((f) => f.properties!.id)).toEqual(['node-12', 'way-7']);
  });

  it('carries the colour, glyph and display name each layer draws', () => {
    const fc = buildPoiCollection(pois, colorForCategory);
    expect(fc.features[1].geometry.coordinates).toEqual([138.5, -34.5]);
    expect(fc.features[1].properties).toEqual({
      id: 'way-7',
      name: 'Bunyip Hut',
      category: 'camping',
      color: 'color:camping',
      icon: 'campsite',
    });
  });

  it('labels an unnamed POI by its category', () => {
    // Most OSM water points carry no name at all; an unlabelled marker is one
    // nobody can talk about, so the shared display name fills in.
    const fc = buildPoiCollection(pois, colorForCategory);
    expect(fc.features[0].properties!.name).toBe('Unnamed water');
  });

  it('falls back to the generic glyph for a category this build does not know', () => {
    const fc = buildPoiCollection(
      [{ id: 1, type: 'node', category: 'wormhole', name: 'Elsewhere', lat: 0, lon: 0 }],
      colorForCategory,
    );
    expect(fc.features[0].properties!.icon).toBe('poi');
    expect(fc.features[0].properties!.name).toBe('Elsewhere');
  });

  it('returns an empty collection for no POIs', () => {
    expect(buildPoiCollection([], colorForCategory)).toEqual({
      type: 'FeatureCollection',
      features: [],
    });
  });
});

describe('buildAccessPathCollection', () => {
  it('draws the walk in as one line, swapping [lat, lon] to GeoJSON order', () => {
    const fc = buildAccessPathCollection([
      [-36.0897, 148.4658],
      [-36.0889, 148.4644],
    ]);
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0].geometry.coordinates).toEqual([
      [148.4658, -36.0897],
      [148.4644, -36.0889],
    ]);
  });

  it('draws nothing without a path of at least two points', () => {
    expect(buildAccessPathCollection(null).features).toEqual([]);
    expect(buildAccessPathCollection(undefined).features).toEqual([]);
    expect(buildAccessPathCollection([[-36, 148]]).features).toEqual([]);
  });
});
