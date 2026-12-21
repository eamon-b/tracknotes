import {
  buildRouteOverlayGeoJSON,
  classifyTap,
  computeRouteLegs,
  computeRouteStats,
  resnapRoutePoints,
  routeHighlightRanges,
  routePointsToActive,
  routePointsToNobo,
  routeTrackKey,
  type RoutePointInput,
  type RouteTrackPoint,
} from '../route-geometry';

// A simple 5-point track. Points are ~1.11 km apart (0.01° lon at the equator)
// but carry their own cumulative `dist` (1 km steps) — spans use `dist`, only
// straight legs use haversine, so the two never need to agree.
const TRACK: RouteTrackPoint[] = [
  { lat: 0, lon: 0.0, ele: 100, dist: 0 },
  { lat: 0, lon: 0.01, ele: 150, dist: 1 }, // +50
  { lat: 0, lon: 0.02, ele: 120, dist: 2 }, // -30
  { lat: 0, lon: 0.03, ele: 200, dist: 3 }, // +80
  { lat: 0, lon: 0.04, ele: 180, dist: 4 }, // -20
];

const snap = (km: number): RoutePointInput => {
  const p = TRACK.find((t) => t.dist === km)!;
  return { kind: 'snap', lat: p.lat, lon: p.lon, km };
};
const sketch = (lat: number, lon: number): RoutePointInput => ({
  kind: 'sketch',
  lat,
  lon,
  km: null,
});

describe('classifyTap', () => {
  it('snaps a tap within the threshold to the nearest track point', () => {
    const pt = classifyTap(0, 0.02, TRACK);
    expect(pt.kind).toBe('snap');
    expect(pt.km).toBe(2);
    expect(pt.lat).toBe(0);
    expect(pt.lon).toBe(0.02);
  });

  it('treats a tap far from the track as a sketch point', () => {
    const pt = classifyTap(0.5, 0.5, TRACK);
    expect(pt.kind).toBe('sketch');
    expect(pt.km).toBeNull();
    expect(pt.lat).toBe(0.5);
    expect(pt.lon).toBe(0.5);
  });

  it('honors a custom threshold', () => {
    // A tap ~556 m beside the line (0.005° of latitude) is a sketch under
    // 200 m but a snap under 2 km. Distance is measured to the line, not to
    // the nearest vertex.
    expect(classifyTap(0.005, 0.02, TRACK, 200).kind).toBe('sketch');
    expect(classifyTap(0.005, 0.02, TRACK, 2000).kind).toBe('snap');
  });

  it('lands on the line between two track points, not on the nearer of them', () => {
    const pt = classifyTap(0.0001, 0.008, TRACK);
    expect(pt.km).toBeCloseTo(0.8, 6);
    expect(pt.lon).toBeCloseTo(0.008, 9);
    expect(pt.lat).toBeCloseTo(0, 9);
    // Past the end is the end.
    expect(classifyTap(0, 0.0405, TRACK).km).toBe(4);
  });

  it('never lands on the line across a route break', () => {
    // The step from km 1 to km 2 is a ferry.
    const pt = classifyTap(0, 0.014, TRACK, 2000, new Set([2]));
    expect(pt.km).toBe(1);
    expect(pt.lon).toBe(0.01);
  });
});

describe('computeRouteStats — on-trail spans', () => {
  it('measures distance + direction-aware ascent/descent forward', () => {
    const stats = computeRouteStats([snap(0), snap(3)], TRACK);
    expect(stats.totalKm).toBe(3);
    expect(stats.ascentM).toBe(130); // +50 +80
    expect(stats.descentM).toBe(30); // -30
  });

  it('flips ascent and descent when the span is walked backwards', () => {
    const stats = computeRouteStats([snap(3), snap(0)], TRACK);
    expect(stats.totalKm).toBe(3);
    expect(stats.ascentM).toBe(30);
    expect(stats.descentM).toBe(130);
  });
});

describe('computeRouteStats — sketch legs', () => {
  it('uses haversine distance and contributes no elevation', () => {
    const stats = computeRouteStats([snap(0), sketch(0, 0.01)], TRACK);
    expect(stats.totalKm).toBeCloseTo(1.11, 1);
    expect(stats.ascentM).toBe(0);
    expect(stats.descentM).toBe(0);
  });
});

describe('computeRouteLegs — mixed route', () => {
  it('sums a span leg and a straight leg', () => {
    const legs = computeRouteLegs([snap(0), snap(2), sketch(0, 0.02)], TRACK);
    expect(legs).toHaveLength(2);

    expect(legs[0].straight).toBe(false);
    expect(legs[0].distanceKm).toBe(2);
    expect(legs[0].ascentM).toBe(50);
    expect(legs[0].descentM).toBe(30);
    expect(legs[0].startKm).toBe(0);
    expect(legs[0].endKm).toBe(2);

    expect(legs[1].straight).toBe(true);
    expect(legs[1].startKm).toBeUndefined();
    expect(legs[1].ascentM).toBe(0);
  });

  it('totals mixed legs', () => {
    const stats = computeRouteStats([snap(0), snap(2), sketch(0, 0.02)], TRACK);
    // span 0→2 (2 km) + straight (0,0.02)→(0,0.02) is 0; use a real gap instead:
    expect(stats.totalKm).toBeGreaterThanOrEqual(2);
  });
});

describe('buildRouteOverlayGeoJSON', () => {
  it('emits the track slice for a span leg', () => {
    const fc = buildRouteOverlayGeoJSON([snap(0), snap(3)], TRACK);
    expect(fc.features).toHaveLength(1);
    const f = fc.features[0];
    expect(f.geometry.type).toBe('LineString');
    expect(f.properties?.straight).toBe(false);
    // Slice indices 0..3 inclusive → 4 coordinates.
    expect((f.geometry as GeoJSON.LineString).coordinates).toHaveLength(4);
  });

  it('emits a dashed 2-point line for a straight leg', () => {
    const fc = buildRouteOverlayGeoJSON([snap(0), sketch(1, 1)], TRACK);
    expect(fc.features).toHaveLength(1);
    const f = fc.features[0];
    expect(f.properties?.straight).toBe(true);
    expect((f.geometry as GeoJSON.LineString).coordinates).toHaveLength(2);
  });

  it('adds vertex Point features when requested', () => {
    const fc = buildRouteOverlayGeoJSON([snap(0), snap(3)], TRACK, { includeVertices: true });
    const points = fc.features.filter((f) => f.geometry.type === 'Point');
    const lines = fc.features.filter((f) => f.geometry.type === 'LineString');
    expect(points).toHaveLength(2);
    expect(lines).toHaveLength(1);
    expect(points[0].properties?.kind).toBe('snap');
  });
});

describe('routeHighlightRanges', () => {
  it('returns on-trail spans only, excluding straight legs', () => {
    const ranges = routeHighlightRanges([snap(0), snap(3), sketch(1, 1)], TRACK);
    expect(ranges).toEqual([{ startKm: 0, endKm: 3 }]);
  });

  it('is empty for a route with no snap→snap legs', () => {
    expect(routeHighlightRanges([snap(0), sketch(1, 1)], TRACK)).toEqual([]);
  });
});

describe('route breaks', () => {
  // A ferry between index 2 and 3: km stays at 2 across it and the 280 m
  // between the landings is not climbed.
  const FERRY_TRACK: RouteTrackPoint[] = [
    { lat: 0, lon: 0.0, ele: 100, dist: 0 },
    { lat: 0, lon: 0.01, ele: 150, dist: 1 }, // +50
    { lat: 0, lon: 0.02, ele: 120, dist: 2 }, // -30
    { lat: 0, lon: 0.5, ele: 400, dist: 2 }, // the ferry: +280, not walked
    { lat: 0, lon: 0.51, ele: 380, dist: 3 }, // -20
    { lat: 0, lon: 0.52, ele: 420, dist: 4 }, // +40
  ];
  const FERRY = new Set([3]);
  const ends: RoutePointInput[] = [
    { kind: 'snap', lat: 0, lon: 0, km: 0 },
    { kind: 'snap', lat: 0, lon: 0.52, km: 4 },
  ];

  it('does not charge a span for the climb across a break', () => {
    expect(computeRouteStats(ends, FERRY_TRACK, FERRY)).toEqual({
      totalKm: 4,
      ascentM: 90, // +50 +40
      descentM: 50, // -30 -20
    });
  });

  it('draws a span across a break as two trail lines and a dashed crossing', () => {
    const lines = buildRouteOverlayGeoJSON(ends, FERRY_TRACK, { breakStarts: FERRY }).features.map(
      (f) => ({
        straight: f.properties?.straight,
        coordinates: (f.geometry as { coordinates: number[][] }).coordinates,
      }),
    );
    expect(lines).toEqual([
      {
        straight: false,
        coordinates: [
          [0, 0],
          [0.01, 0],
          [0.02, 0],
        ],
      },
      {
        straight: true,
        coordinates: [
          [0.02, 0],
          [0.5, 0],
        ],
      },
      {
        straight: false,
        coordinates: [
          [0.5, 0],
          [0.51, 0],
          [0.52, 0],
        ],
      },
    ]);
  });

  it('still draws one line when told nothing about breaks', () => {
    const features = buildRouteOverlayGeoJSON(ends, FERRY_TRACK).features;
    expect(features).toHaveLength(1);
    expect(features[0].properties?.straight).toBe(false);
  });
});

describe('route km across a direction flip', () => {
  // The same 4 km track walked SOBO: km 0 is the NOBO km-4 end.
  const SOBO_TRACK: RouteTrackPoint[] = [...TRACK]
    .reverse()
    .map((p) => ({ ...p, dist: 4 - p.dist }));

  it('saves a route tapped walking SOBO in NOBO-absolute km', () => {
    // Tapped at SOBO km 1 and 3 — NOBO km 3 and 1.
    const tapped = [classifyTap(0, 0.03, SOBO_TRACK), classifyTap(0, 0.01, SOBO_TRACK)];
    expect(tapped.map((p) => p.km)).toEqual([1, 3]);
    expect(routePointsToNobo(tapped, 'SOBO', 4).map((p) => p.km)).toEqual([3, 1]);
  });

  it('highlights the stretch it was drawn on, whichever way it is viewed', () => {
    const tapped = [classifyTap(0, 0.03, SOBO_TRACK), classifyTap(0, 0.01, SOBO_TRACK)];
    const saved = routePointsToNobo(tapped, 'SOBO', 4);
    // Viewed NOBO: NOBO km 1-3, the lon 0.01-0.03 stretch it was drawn on.
    expect(routeHighlightRanges(routePointsToActive(saved, 'NOBO', 4), TRACK)).toEqual([
      { startKm: 1, endKm: 3 },
    ]);
    // Viewed SOBO again: back to the km it was tapped at, not total − km.
    expect(routeHighlightRanges(routePointsToActive(saved, 'SOBO', 4), SOBO_TRACK)).toEqual([
      { startKm: 1, endKm: 3 },
    ]);
  });

  it('draws the overlay over the same ground after a flip', () => {
    const tapped = [classifyTap(0, 0.03, SOBO_TRACK), classifyTap(0, 0.01, SOBO_TRACK)];
    const saved = routePointsToNobo(tapped, 'SOBO', 4);
    const line = buildRouteOverlayGeoJSON(routePointsToActive(saved, 'NOBO', 4), TRACK).features[0]
      .geometry as GeoJSON.LineString;
    const lons = line.coordinates.map(([lon]) => lon).sort();
    expect(lons).toEqual([0.01, 0.02, 0.03]);
  });

  it('leaves sketch points and a NOBO walk untouched', () => {
    const pts = [snap(1), sketch(1, 1)];
    expect(routePointsToNobo(pts, 'NOBO', 4)).toBe(pts);
    expect(routePointsToActive(pts, 'SOBO', 4)[1]).toEqual(sketch(1, 1));
  });
});

describe('re-snapping a saved route after a data update', () => {
  // The track as a route was drawn on: a 5 km detour between lon 0.03 and
  // 0.04 (km 3 → 9), then on to lon 0.06 (km 11).
  const OLD: RouteTrackPoint[] = [
    { lat: 0, lon: 0.0, ele: 100, dist: 0 },
    { lat: 0, lon: 0.01, ele: 150, dist: 1 },
    { lat: 0, lon: 0.02, ele: 120, dist: 2 },
    { lat: 0, lon: 0.03, ele: 200, dist: 3 },
    { lat: 0, lon: 0.04, ele: 180, dist: 9 },
    { lat: 0, lon: 0.05, ele: 160, dist: 10 },
    { lat: 0, lon: 0.06, ele: 140, dist: 11 },
  ];
  // The update: the detour is gone (5 km shorter past lon 0.03), and the
  // trail now ends at lon 0.05.
  const NEW: RouteTrackPoint[] = OLD.slice(0, 6).map((p, i) => ({
    ...p,
    dist: i <= 3 ? p.dist : p.dist - 5,
  }));
  const at = (track: RouteTrackPoint[], lon: number): RoutePointInput => {
    const p = track.find((t) => t.lon === lon)!;
    return { kind: 'snap', lat: p.lat, lon: p.lon, km: p.dist };
  };

  it('leaves a route on an unchanged track exactly as it was', () => {
    const saved = [at(OLD, 0.01), sketch(0.01, 0.02), at(OLD, 0.05)];
    const result = resnapRoutePoints(saved, OLD);
    expect(result.changed).toBe(false);
    expect(result.offTrail).toBe(0);
    expect(result.points).toBe(saved);
  });

  it('moves the km of every point past the change, keeping the ground', () => {
    const saved = [at(OLD, 0.01), at(OLD, 0.05)];
    const result = resnapRoutePoints(saved, NEW);
    expect(result.changed).toBe(true);
    expect(result.points.map((p) => p.km)).toEqual([1, 5]);
    expect(result.points.map((p) => p.lon)).toEqual([0.01, 0.05]);
    // The span is now 4 km, where the stale km would have claimed 9.
    expect(computeRouteStats(result.points, NEW).totalKm).toBe(4);
  });

  it('turns a point the trail no longer passes into a counted sketch point', () => {
    const saved = [at(OLD, 0.02), at(OLD, 0.06), sketch(0.01, 0.02)];
    const result = resnapRoutePoints(saved, NEW);
    expect(result.offTrail).toBe(1);
    expect(result.points[1]).toEqual({ kind: 'sketch', lat: 0, lon: 0.06, km: null });
    // The hiker's own off-trail tap is not counted, and stays as it was.
    expect(result.points[2]).toBe(saved[2]);
  });

  it('keeps a route drawn walking SOBO on the same ground', () => {
    const reversed = (track: RouteTrackPoint[]) => {
      const total = track[track.length - 1].dist;
      return [...track].reverse().map((p) => ({ ...p, dist: total - p.dist }));
    };
    // Tapped SOBO on the old track at lon 0.05 and 0.01, saved NOBO-absolute.
    const tapped = [classifyTap(0, 0.05, reversed(OLD)), classifyTap(0, 0.01, reversed(OLD))];
    const saved = routePointsToNobo(tapped, 'SOBO', 11);
    const { points } = resnapRoutePoints(saved, NEW);
    expect(points.map((p) => p.km)).toEqual([5, 1]);
    // Viewed SOBO on the new 5 km track: the same lon 0.01-0.05 stretch.
    const sobo = routePointsToActive(points, 'SOBO', 5);
    expect(routeHighlightRanges(sobo, reversed(NEW))).toEqual([{ startKm: 0, endKm: 4 }]);
  });
});

describe('re-snapping on an out-and-back', () => {
  // Out along lon 0 → 0.03 (km 0-3), then back over the same vertices
  // (km 4-6): every place on it is passed twice.
  const OUT_BACK: RouteTrackPoint[] = [0, 0.01, 0.02, 0.03, 0.02, 0.01, 0].map((lon, i) => ({
    lat: 0,
    lon,
    ele: 100,
    dist: i,
  }));
  const onReturn = (km: number): RoutePointInput => {
    const p = OUT_BACK[km];
    return { kind: 'snap', lat: p.lat, lon: p.lon, km: p.dist };
  };

  it('leaves a route on the return leg alone when the track is unchanged', () => {
    const saved = [onReturn(4), onReturn(5)];
    const result = resnapRoutePoints(saved, OUT_BACK);
    expect(result.changed).toBe(false);
    expect(result.points).toBe(saved);
  });

  it('keeps it on the return leg when the km under it shift', () => {
    // A 0.5 km lead-in added before the start shifts every km by 0.5.
    const shifted: RouteTrackPoint[] = [
      { lat: 0, lon: -0.005, ele: 100, dist: 0 },
      ...OUT_BACK.map((p) => ({ ...p, dist: p.dist + 0.5 })),
    ];
    const { points } = resnapRoutePoints([onReturn(4), onReturn(5)], shifted);
    // By position alone both would land on the way out (km 2.5 and 1.5).
    expect(points.map((p) => p.km)).toEqual([4.5, 5.5]);
  });

  it('reads the shift off a point the track passes once when the legs are as far apart as it', () => {
    // A 1 km lead-in: the return-leg point at old km 4 now has passes at
    // km 3 and 5, equally near its stored km. The turnaround (old km 3,
    // passed once) is at km 4 now, so the route moved by +1: km 5.
    const shifted: RouteTrackPoint[] = [
      { lat: 0, lon: -0.01, ele: 100, dist: 0 },
      ...OUT_BACK.map((p) => ({ ...p, dist: p.dist + 1 })),
    ];
    const { points } = resnapRoutePoints([onReturn(3), onReturn(4)], shifted);
    expect(points.map((p) => p.km)).toEqual([4, 5]);
  });
});

describe('routeTrackKey', () => {
  it('is the same for the same track and changes when a km does', () => {
    expect(routeTrackKey(TRACK)).toBe(routeTrackKey(TRACK.map((p) => ({ ...p }))));
    const moved = TRACK.map((p, i) => (i === 3 ? { ...p, dist: 3.5 } : p));
    expect(routeTrackKey(moved)).not.toBe(routeTrackKey(TRACK));
    // Heights too: the stored ascent and descent come from them.
    const raised = TRACK.map((p, i) => (i === 3 ? { ...p, ele: p.ele + 10 } : p));
    expect(routeTrackKey(raised)).not.toBe(routeTrackKey(TRACK));
  });
});

describe('leg modes', () => {
  const PATH: [number, number][] = [
    [0.01, 0.001],
    [0.02, 0.002],
  ];
  const byPath = (p: RoutePointInput): RoutePointInput => ({
    ...p,
    leg: { mode: 'path', km: 2.5, path: PATH },
  });

  it('measures a path leg by the length found for it, with no climb', () => {
    const [leg] = computeRouteLegs([snap(0), byPath(snap(3))], TRACK);
    expect(leg).toMatchObject({ mode: 'path', straight: false, distanceKm: 2.5, ascentM: 0 });
  });

  it('draws a path leg along its line, from point to point', () => {
    const { features } = buildRouteOverlayGeoJSON([snap(0), byPath(sketch(0.003, 0.03))], TRACK);
    expect(features).toHaveLength(1);
    expect(features[0].properties).toEqual({ straight: false });
    expect(features[0].geometry).toEqual({
      type: 'LineString',
      coordinates: [[0, 0], ...PATH, [0.03, 0.003]],
    });
  });

  it('keeps a leg drawn straight between two points on the trail straight', () => {
    const [leg] = computeRouteLegs([snap(0), { ...snap(3), leg: { mode: 'straight' } }], TRACK);
    expect(leg).toMatchObject({ mode: 'straight', straight: true, ascentM: 0 });
    expect(
      routeHighlightRanges([snap(0), { ...snap(3), leg: { mode: 'straight' } }], TRACK),
    ).toEqual([]);
  });

  it('draws a trail leg between its own two points, not the track points around them', () => {
    const from = classifyTap(0, 0.005, TRACK);
    const to = { ...classifyTap(0, 0.025, TRACK), leg: { mode: 'trail' as const } };
    const { features } = buildRouteOverlayGeoJSON([from, to], TRACK);
    const line = features[0].geometry as { coordinates: number[][] };
    expect(line.coordinates.map((c) => Number(c[0].toFixed(6)))).toEqual([
      0.005, 0.01, 0.02, 0.025,
    ]);
  });

  it('measures a short trail leg along its line where the track km are too coarse', () => {
    // Three points ~33 m apart that all round to km 1.0.
    const coarse: RouteTrackPoint[] = [
      { lat: 0, lon: 0, ele: 0, dist: 1 },
      { lat: 0, lon: 0.0003, ele: 0, dist: 1 },
      { lat: 0, lon: 0.0006, ele: 0, dist: 1 },
      { lat: 0, lon: 0.01, ele: 0, dist: 2 },
    ];
    const from = classifyTap(0, 0, coarse);
    const to = classifyTap(0, 0.0006, coarse);
    expect(computeRouteLegs([from, to], coarse)[0].distanceKm).toBeCloseTo(0.0667, 3);
  });

  it('labels each vertex after the first with the distance to it', () => {
    const { features } = buildRouteOverlayGeoJSON([snap(0), snap(1), snap(3)], TRACK, {
      includeVertices: true,
      distanceLabel: (km) => `${km} km`,
    });
    const labels = features
      .filter((f) => f.geometry.type === 'Point')
      .map((f) => f.properties?.label);
    expect(labels).toEqual(['', '1 km', '3 km']);
  });

  it('keeps how each point is reached through a re-snap and a direction flip', () => {
    const points = [snap(0), byPath(snap(3))];
    expect(resnapRoutePoints(points, TRACK).points[1].leg).toEqual(points[1].leg);
    expect(routePointsToNobo(points, 'SOBO', 4)[1]).toMatchObject({ km: 1, leg: points[1].leg });
  });
});
