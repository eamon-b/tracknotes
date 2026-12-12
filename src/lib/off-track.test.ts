import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  MAX_ANCHOR_SNAP_M,
  mirrorOffTrackSections,
  offTrackAhead,
  offTrackBetween,
  offTrackKindLabel,
  offTrackSectionPaths,
  offTrackSummaryText,
  parseOffTrackFile,
  readOffTrackSections,
  resolveOffTrackSections,
  type OffTrackRoute,
  type OffTrackSection,
} from './off-track';
import { parseGpx } from './gpx-parser';
import { buildTrail, flattenGpx } from './trail-ingest';
import { createReversedTrail } from './trail-reverse';
import { buildPlannedRoute, plannedRouteTrail, type PlannableTrail } from './plan-alternates';

/** A straight line north along lon 0: one point per km (0.008993° of latitude ≈ 1 km). */
const DEG_PER_KM = 1 / 111.195;
function line(km: number) {
  return Array.from({ length: km + 1 }, (_, i) => ({ lat: i * DEG_PER_KM, lon: 0, ele: 0, dist: i }));
}

const route: OffTrackRoute = {
  points: line(10),
  totalDistance: 10,
  waypoints: [
    { id: 'w_a', totalDistance: 2 },
    { id: 'w_b', totalDistance: 5 },
    { id: 'w_a_2', totalDistance: 8 },
  ],
};

describe('parseOffTrackFile', () => {
  it('reads the three anchor forms', () => {
    const specs = parseOffTrackFile({
      note: 'why',
      sections: [
        { from: { waypoint: 'w_a', offsetKm: -0.5 }, to: { lat: 1, lon: 2 }, kind: 'glacier', note: 'n', source: 's' },
        { from: { km: 1 }, to: { waypoint: 'w_b' }, kind: 'beach' },
      ],
    });
    expect(specs).toEqual([
      { from: { waypoint: 'w_a', offsetKm: -0.5 }, to: { lat: 1, lon: 2 }, kind: 'glacier', note: 'n', source: 's' },
      { from: { km: 1 }, to: { waypoint: 'w_b' }, kind: 'beach' },
    ]);
  });

  it.each([
    [{ sections: [{ from: { km: 1 }, to: { km: 2 }, kind: 'lava' }] }, /"kind" must be one of/],
    [{ sections: [{ from: { km: 1 }, to: { km: 2 }, kind: 'snow', extra: 1 }] }, /unknown key "extra"/],
    [{ sections: [{ from: { km: 1, lat: 2 }, to: { km: 2 }, kind: 'snow' }] }, /coordinate anchor/],
    [{ sections: [{ from: {}, to: { km: 2 }, kind: 'snow' }] }, /needs "waypoint"/],
    [{ sections: [{ from: { waypoint: 'w', offsetKm: 'x' }, to: { km: 2 }, kind: 'snow' }] }, /offsetKm/],
    [{ sections: [{ from: { km: 1 }, to: { km: 2 }, kind: 'snow', note: ' ' }] }, /non-empty/],
    [{ sections: {} }, /must be an array/],
    [{ sections: [], other: 1 }, /unknown key "other"/],
  ])('refuses %j', (doc, message) => {
    expect(() => parseOffTrackFile(doc)).toThrow(message);
  });
});

describe('resolveOffTrackSections', () => {
  it('places waypoint, offset, coordinate and km anchors, sorted by start', () => {
    const sections = resolveOffTrackSections(
      [
        { from: { waypoint: 'w_b' }, to: { lat: 7.5 * DEG_PER_KM, lon: 0.0001 }, kind: 'river' },
        { from: { waypoint: 'w_a', offsetKm: -1 }, to: { km: 3.25 }, kind: 'scree', note: 'boulders', source: 'desc' },
      ],
      route
    );
    expect(sections).toEqual([
      { startKm: 1, endKm: 3.25, kind: 'scree', note: 'boulders', source: 'desc' },
      { startKm: 5, endKm: 7.5, kind: 'river' },
    ]);
  });

  it('picks a later pass by its id, and snaps an end anchor only after its start', () => {
    // The coordinate at km 2 is also passed at... only once on a straight line,
    // so put the end before the start: it must snap at or after the start.
    const [section] = resolveOffTrackSections(
      [{ from: { waypoint: 'w_a_2' }, to: { lat: 9 * DEG_PER_KM, lon: 0 }, kind: 'snow' }],
      route
    );
    expect(section.startKm).toBe(8);
    expect(section.endKm).toBe(9);
  });

  it('fails on a stale waypoint, a far coordinate, a backwards section or a km off the route', () => {
    expect(() =>
      resolveOffTrackSections([{ from: { waypoint: 'w_gone' }, to: { km: 3 }, kind: 'snow' }], route)
    ).toThrow(/no main-route waypoint has id w_gone/);
    expect(() =>
      resolveOffTrackSections([{ from: { km: 1 }, to: { lat: 5 * DEG_PER_KM, lon: 0.01 }, kind: 'snow' }], route)
    ).toThrow(new RegExp(`limit ${MAX_ANCHOR_SNAP_M} m`));
    expect(() => resolveOffTrackSections([{ from: { km: 4 }, to: { waypoint: 'w_a' }, kind: 'snow' }], route)).toThrow(
      /not after its start/
    );
    expect(() => resolveOffTrackSections([{ from: { km: 4 }, to: { km: 12 }, kind: 'snow' }], route)).toThrow(
      /outside the route/
    );
  });
});

describe('readOffTrackSections', () => {
  it('keeps well-formed entries, unknown kinds included, sorted', () => {
    expect(
      readOffTrackSections([
        { startKm: 5, endKm: 6, kind: 'lava-field', note: 'new kind' },
        { startKm: 1, endKm: 2, kind: 'beach', source: '' },
        { startKm: 3, endKm: 3, kind: 'beach' },
        { startKm: 'x', endKm: 4, kind: 'beach' },
        { startKm: 1, endKm: 4 },
        null,
      ])
    ).toEqual([
      { startKm: 1, endKm: 2, kind: 'beach' },
      { startKm: 5, endKm: 6, kind: 'lava-field', note: 'new kind' },
    ]);
    expect(readOffTrackSections(undefined)).toEqual([]);
    expect(offTrackKindLabel('lava-field')).toBe('Off-track');
    expect(offTrackKindLabel('rock-hop')).toBe('Rock-hopping');
  });
});

const sections: OffTrackSection[] = [
  { startKm: 2, endKm: 4, kind: 'glacier' },
  { startKm: 3, endKm: 5, kind: 'snow' },
  { startKm: 8, endKm: 9, kind: 'beach', note: 'tidal' },
];

describe('offTrackBetween', () => {
  it('counts overlaps once in the total and once per kind', () => {
    const summary = offTrackBetween(sections, 0, 10);
    expect(summary.totalKm).toBe(4);
    expect(summary.byKind).toEqual([
      { kind: 'glacier', km: 2 },
      { kind: 'snow', km: 2 },
      { kind: 'beach', km: 1 },
    ]);
    expect(offTrackSummaryText(summary, km => `${km.toFixed(1)} km`)).toBe(
      '4.0 km off-track: glacier, snow travel, beach'
    );
  });

  it('clips to the stretch, either way round, and says nothing for none', () => {
    expect(offTrackBetween(sections, 4.5, 3.5).totalKm).toBeCloseTo(1);
    const none = offTrackBetween(sections, 5, 8);
    expect(none.totalKm).toBe(0);
    expect(offTrackSummaryText(none, String)).toBeNull();
  });
});

describe('offTrackAhead', () => {
  it('reports the section the hiker is in, the longest-running of overlaps', () => {
    expect(offTrackAhead(sections, 3.5)).toEqual({ state: 'inside', section: sections[1], remainingKm: 1.5 });
  });

  it('reports the next one ahead however far, and none past the last', () => {
    expect(offTrackAhead(sections, 6)).toEqual({ state: 'ahead', section: sections[2], distanceKm: 2 });
    expect(offTrackAhead(sections, 0)).toEqual({ state: 'ahead', section: sections[0], distanceKm: 2 });
    expect(offTrackAhead(sections, 9)).toBeNull();
    expect(offTrackAhead([], 1)).toBeNull();
  });
});

describe('mirrorOffTrackSections', () => {
  it('mirrors about the end and keeps the order ascending', () => {
    expect(mirrorOffTrackSections(sections, 10)).toEqual([
      { startKm: 1, endKm: 2, kind: 'beach', note: 'tidal' },
      { startKm: 5, endKm: 7, kind: 'snow' },
      { startKm: 6, endKm: 8, kind: 'glacier' },
    ]);
  });
});

describe('offTrackSectionPaths', () => {
  const points = line(10);

  it('interpolates both ends', () => {
    const [run, ...rest] = offTrackSectionPaths(points, { startKm: 2.5, endKm: 4.25 });
    expect(rest).toEqual([]);
    expect(run).toHaveLength(4);
    expect(run[0].lat).toBeCloseTo(2.5 * DEG_PER_KM, 9);
    expect(run[1].lat).toBeCloseTo(3 * DEG_PER_KM, 9);
    expect(run[3].lat).toBeCloseTo(4.25 * DEG_PER_KM, 9);
  });

  it('cuts at a route break inside the section', () => {
    // A break before point 4: the step from km 3 to km 4 is not walked.
    const runs = offTrackSectionPaths(points, { startKm: 2, endKm: 6 }, new Set([4]));
    expect(runs.map(r => r.map(p => Math.round(p.lat / DEG_PER_KM)))).toEqual([
      [2, 3],
      [4, 5, 6],
    ]);
  });

  it('draws nothing outside the line', () => {
    expect(offTrackSectionPaths(points, { startKm: 11, endKm: 12 })).toEqual([]);
    expect(offTrackSectionPaths([], { startKm: 1, endKm: 2 })).toEqual([]);
  });
});

describe('through the pipeline', () => {
  const gpx = () =>
    flattenGpx(parseGpx(readFileSync(resolve(__dirname, '../../tests/fixtures/gpx/simple-trail.gpx'), 'utf-8')));
  const config = {
    id: 'test-trail',
    name: 'Test Trail',
    shortName: 'TEST',
    region: 'Test',
    lengthKm: 0,
    gpxFile: 'test.gpx',
  };

  it('adds no key without sections, and resolved sections with them', () => {
    const plain = buildTrail(gpx(), { config: { ...config } });
    expect('offTrackSections' in plain).toBe(false);
    expect('offTrackSections' in buildTrail(gpx(), { config: { ...config }, offTrackSections: [] })).toBe(false);

    const built = buildTrail(gpx(), {
      config: { ...config },
      mintWaypointIds: wps => wps.map((_, i) => `w_${i}`),
      offTrackSections: [{ from: { waypoint: 'w_0' }, to: { km: 1.5 }, kind: 'river', note: 'in the creek' }],
    });
    const startKm = built.waypoints.find(wp => wp.id === 'w_0')!.totalDistance;
    expect(startKm).toBeLessThan(1.5);
    expect(built.offTrackSections).toEqual([
      { startKm: Math.round(startKm * 1000) / 1000, endKm: 1.5, kind: 'river', note: 'in the creek' },
    ]);
    const [section] = built.offTrackSections!;

    // Reversed, the section reads from the other end.
    const reversed = createReversedTrail(built);
    const total = built.track.totalDistance;
    expect(reversed.offTrackSections).toEqual([
      { startKm: total - 1.5, endKm: total - section.startKm, kind: 'river', note: 'in the creek' },
    ]);
  });
});

describe('plannedRouteTrail', () => {
  it('moves sections to route km and drops the part an alternate bypasses', () => {
    // Main route 0-10 km; an alternate from km 4 to km 6 that is 3 km long.
    const trail: PlannableTrail = {
      track: { points: line(10), totalDistance: 10 },
      waypoints: [],
      alternates: [
        {
          name: 'Alt',
          type: 'alternate',
          startDistance: 4,
          endDistance: 6,
          distance: 3,
          points: [
            { lat: 4 * DEG_PER_KM, lon: 0, ele: 0 },
            { lat: 5 * DEG_PER_KM, lon: 0.01, ele: 0 },
            { lat: 6 * DEG_PER_KM, lon: 0, ele: 0 },
          ],
          waypoints: [],
        },
      ],
      offTrackSections: [
        { startKm: 1, endKm: 2 },
        { startKm: 3, endKm: 7 },
        { startKm: 8, endKm: 9 },
      ],
    };
    const route = buildPlannedRoute(trail, ['Alt']);
    expect(route.alternates).toHaveLength(1);
    const walked = plannedRouteTrail(trail, route);
    expect(walked.offTrackSections).toEqual([
      { startKm: 1, endKm: 2 },
      { startKm: 3, endKm: 4 },
      { startKm: 7, endKm: 8 },
      { startKm: 9, endKm: 10 },
    ]);
    // A plan taking no alternate leaves them alone.
    expect(plannedRouteTrail(trail, buildPlannedRoute(trail, [])).offTrackSections).toBe(trail.offTrackSections);
  });
});
