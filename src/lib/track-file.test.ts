import { describe, expect, it } from 'vitest';
import { planToGpx } from './plan-export';
import { calculateElevationBetween, type ElevationPoint } from './track-geometry';
import { createReversedTrail } from './trail-reverse';
import { placeUserWaypoints, type UserWaypoint } from './user-waypoints';
import {
  TRACK_FILE_FORMAT,
  buildTrackFile,
  describeTrackFidelity,
  parseTrackFile,
  trackFidelity,
  withFullTrack,
  type TrackFileSource,
} from './track-file';

/** A built trail: 11 points a km apart, a break after the sixth, an alternate and a side trip. */
function builtTrail() {
  const points = Array.from({ length: 11 }, (_, i) => ({
    lat: -41.1234567 - i * 0.01,
    lon: 174.7654321,
    ele: 100.04 + i,
    // The route does not advance across the break before point 6.
    dist: (i < 6 ? i : i - 1) * 1.00004,
  }));
  return {
    config: { id: 'test' },
    track: {
      points,
      totalDistance: 9.0004,
      breaks: [{ index: 6, displayIndex: 2, km: 5.0002, straightLineKm: 3, fromTrack: 'North', toTrack: 'South' }],
    },
    waypoints: [
      {
        id: 'w_a',
        name: 'Start',
        type: 'trailhead',
        lat: -41.1234567,
        lon: 174.7654321,
        totalDistance: 0,
        trackIndex: 0,
      },
      { id: 'w_b', name: 'Hut', type: 'hut', lat: -41.2034567, lon: 174.7654321, totalDistance: 7, trackIndex: 8 },
    ],
    alternates: [
      {
        name: 'High route',
        type: 'alternate',
        points: [
          { lat: -41.13, lon: 174.76, ele: 110 },
          { lat: -41.135, lon: 174.77, ele: 300.26 },
          { lat: -41.14, lon: 174.76, ele: 120 },
        ],
        startTrackIndex: 1,
        endTrackIndex: 2,
        waypoints: [{ id: 'w_c', name: 'Saddle', variantTrackIndex: 1 }],
      },
    ],
    sideTrips: [
      {
        name: 'Lookout',
        type: 'side-trip',
        points: [
          { lat: -41.2, lon: 174.76, ele: 108 },
          { lat: -41.2, lon: 174.78, ele: 200 },
        ],
        startTrackIndex: 8,
      },
    ],
  };
}

/** The phone's copy of it: the same trail with points 0, 5, 6 and 10 only, breaks re-anchored. */
function thinTrail() {
  const built = builtTrail();
  const keep = [0, 5, 6, 10];
  return {
    ...built,
    track: {
      ...built.track,
      points: keep.map(i => ({ ...built.track.points[i], dist: Math.round(built.track.points[i].dist * 10) / 10 })),
      totalDistance: 9,
      breaks: [{ ...built.track.breaks[0], index: 2 }],
    },
    alternates: [{ ...built.alternates[0], points: [built.alternates[0].points[0], built.alternates[0].points[2]] }],
  };
}

/** What the tests read of a reversed trail. */
interface ReversedTrail {
  track: { points: Array<{ lat: number; dist: number }>; breaks?: Array<{ index: number }> };
  waypoints: Array<{ id?: string; trackIndex?: number }>;
}

/** `createReversedTrail` on a trail the fixtures left without climb totals. */
function reversedOf(trail: { track: object }): ReversedTrail {
  const withTotals = { ...trail, track: { ...trail.track, totalAscent: 0, totalDescent: 0 } };
  return createReversedTrail(
    withTotals as unknown as Parameters<typeof createReversedTrail>[0]
  ) as unknown as ReversedTrail;
}

describe('buildTrackFile', () => {
  it('writes every point flat, rounded, with the indices into them', () => {
    const file = buildTrackFile('test', builtTrail());
    expect(file.format).toBe(TRACK_FILE_FORMAT);
    expect(file.id).toBe('test');
    expect(file.points).toHaveLength(44);
    expect(file.points.slice(4, 8)).toEqual([-41.133457, 174.765432, 101, 1]);
    expect(file.points.slice(40)).toEqual([-41.223457, 174.765432, 110, 9.0004]);
    expect(file.breaks).toEqual([6]);
    expect(file.waypointIndices).toEqual([0, 8]);
    expect(file.waypointIds).toEqual(['w_a', 'w_b']);
    expect(file.alternates).toEqual([
      {
        name: 'High route',
        points: [-41.13, 174.76, 110, -41.135, 174.77, 300.3, -41.14, 174.76, 120],
        startTrackIndex: 1,
        endTrackIndex: 2,
        waypointIndices: [1],
      },
    ]);
    expect(file.sideTrips).toEqual([
      { name: 'Lookout', points: [-41.2, 174.76, 108, -41.2, 174.78, 200], startTrackIndex: 8 },
    ]);
  });

  it('leaves breaks out for a continuous trail, and copes with no variants', () => {
    const { track, waypoints } = builtTrail();
    const file = buildTrackFile('test', { track: { points: track.points }, waypoints });
    expect('breaks' in file).toBe(false);
    expect(file.alternates).toEqual([]);
    expect(file.sideTrips).toEqual([]);
  });

  it('stops on an index that does not point into the trail', () => {
    const trail = builtTrail();
    const noIndex: TrackFileSource = { ...trail, waypoints: [{}] };
    expect(() => buildTrackFile('test', noIndex)).toThrow(/waypoint 0 trackIndex/);
    const past: TrackFileSource = { ...trail, waypoints: [{ trackIndex: 11 }] };
    expect(() => buildTrackFile('test', past)).toThrow(/not an index into 11 points/);
    const noId: TrackFileSource = { ...trail, waypoints: [{ trackIndex: 3 }] };
    expect(() => buildTrackFile('test', noId)).toThrow(/waypoint 0 has no id/);
    const variant: TrackFileSource = {
      ...trail,
      alternates: [{ ...trail.alternates[0], waypoints: [{ variantTrackIndex: 3 }] }],
    };
    expect(() => buildTrackFile('test', variant)).toThrow(/alternate 0 waypoint 0 variantTrackIndex/);
  });
});

describe('parseTrackFile', () => {
  const good = () => JSON.parse(JSON.stringify(buildTrackFile('test', builtTrail()))) as Record<string, unknown>;

  it('takes a file as built, through JSON', () => {
    expect(parseTrackFile(good(), 'test')).toEqual(buildTrackFile('test', builtTrail()));
  });

  it('refuses another trail, another format and anything that is not a track file', () => {
    expect(parseTrackFile(good(), 'other')).toBeNull();
    expect(parseTrackFile({ ...good(), format: 2 }, 'test')).toBeNull();
    expect(parseTrackFile(null, 'test')).toBeNull();
    expect(parseTrackFile([], 'test')).toBeNull();
    expect(parseTrackFile({ config: { id: 'test' }, track: { points: [] } }, 'test')).toBeNull();
  });

  it('refuses points that are not whole, finite quadruples', () => {
    expect(parseTrackFile({ ...good(), points: [1, 2, 3] }, 'test')).toBeNull();
    expect(parseTrackFile({ ...good(), points: [1, 2, 3, 4] }, 'test')).toBeNull();
    expect(parseTrackFile({ ...good(), points: [1, 2, 3, null, 1, 2, 3, 4] }, 'test')).toBeNull();
    expect(parseTrackFile({ ...good(), points: 'x' }, 'test')).toBeNull();
  });

  it('refuses an index past the array it points into', () => {
    expect(parseTrackFile({ ...good(), waypointIndices: [0, 11] }, 'test')).toBeNull();
    expect(parseTrackFile({ ...good(), waypointIndices: [0.5] }, 'test')).toBeNull();
    expect(parseTrackFile({ ...good(), breaks: [-1] }, 'test')).toBeNull();
    // One id for each waypoint index, or the two cannot be matched up.
    expect(parseTrackFile({ ...good(), waypointIds: ['w_a'] }, 'test')).toBeNull();
    expect(parseTrackFile({ ...good(), waypointIds: ['w_a', 7] }, 'test')).toBeNull();
    expect(parseTrackFile({ ...good(), waypointIds: undefined }, 'test')).toBeNull();
    const file = good() as { alternates: Array<Record<string, unknown>> };
    file.alternates[0].waypointIndices = [3];
    expect(parseTrackFile(file, 'test')).toBeNull();
    const junction = good() as { sideTrips: Array<Record<string, unknown>> };
    junction.sideTrips[0].startTrackIndex = 11;
    expect(parseTrackFile(junction, 'test')).toBeNull();
  });
});

describe('withFullTrack', () => {
  const file = buildTrackFile('test', builtTrail());

  it('lays the full points and every index over the thinned trail', () => {
    const thin = thinTrail();
    const full = withFullTrack(thin, file)!;
    expect(full.track.points).toHaveLength(11);
    expect(full.track.points[1]).toEqual({ lat: -41.133457, lon: 174.765432, ele: 101, dist: 1 });
    expect(full.track.breaks).toEqual([{ ...thin.track.breaks[0], index: 6 }]);
    expect(full.waypoints.map(wp => wp.trackIndex)).toEqual([0, 8]);
    expect(full.alternates[0].points).toHaveLength(3);
    expect(full.alternates[0].points[1]).toEqual({ lat: -41.135, lon: 174.77, ele: 300.3 });
    expect(full.alternates[0].waypoints[0]).toEqual({ id: 'w_c', name: 'Saddle', variantTrackIndex: 1 });
    expect(full.sideTrips[0].startTrackIndex).toBe(8);
  });

  it("keeps the phone's own km ladder, names and totals, and does not touch the trail it was given", () => {
    const thin = thinTrail();
    const before = JSON.stringify(thin);
    const full = withFullTrack(thin, file)!;
    expect(JSON.stringify(thin)).toBe(before);
    expect(full.track.totalDistance).toBe(9);
    expect(full.waypoints[1]).toMatchObject({ id: 'w_b', name: 'Hut', totalDistance: 7 });
    expect(full.config).toBe(thin.config);
    // No point's km passes the phone's rounded total, so a reversed copy starts at 0.
    expect(Math.max(...full.track.points.map(p => p.dist))).toBe(9);
    expect(reversedOf(full).track.points[0].dist).toBe(0);
  });

  it('reverses with its waypoints and break on the right vertices', () => {
    const full = withFullTrack(thinTrail(), file)!;
    const reversed = reversedOf(full);
    expect(reversed.waypoints.map(wp => [wp.id, wp.trackIndex])).toEqual([
      ['w_b', 2],
      ['w_a', 10],
    ]);
    expect(reversed.track.breaks![0].index).toBe(5);
    expect(reversed.track.points[2].lat).toBe(full.track.points[8].lat);
  });

  it("climbs what the phone's trail climbs, not the steps of the full track", () => {
    const thin = thinTrail();
    const last = thin.track.points.length - 1;
    const counted = {
      ...thin,
      track: {
        ...thin.track,
        points: thin.track.points.map((p, i) => ({ ...p, cumAscent: (i * 60) / last, cumDescent: (i * 30) / last })),
      },
    };
    const points = withFullTrack(counted, file)!.track.points as ElevationPoint[];
    expect(calculateElevationBetween(0, 9, points)).toEqual({ gain: 60, loss: 30 });
    // Never falls, and the two landings of the break carry the same climb.
    points.slice(1).forEach((p, i) => expect(p.cumAscent!).toBeGreaterThanOrEqual(points[i].cumAscent!));
    expect(points[6].cumAscent).toBe(points[5].cumAscent);
  });

  it('is null for a file built from another copy of the trail', () => {
    const thin = thinTrail();
    expect(withFullTrack({ ...thin, config: { id: 'other' } }, file)).toBeNull();
    expect(withFullTrack({ ...thin, waypoints: thin.waypoints.slice(1) }, file)).toBeNull();
    expect(withFullTrack({ ...thin, track: { ...thin.track, breaks: undefined } }, file)).toBeNull();
    expect(withFullTrack({ ...thin, track: { ...thin.track, totalDistance: 12 } }, file)).toBeNull();
    expect(withFullTrack({ ...thin, alternates: [] }, file)).toBeNull();
    expect(withFullTrack({ ...thin, sideTrips: [{ ...thin.sideTrips[0], name: 'Other lookout' }] }, file)).toBeNull();
    expect(withFullTrack({ ...thin, alternates: [{ ...thin.alternates[0], waypoints: [] }] }, file)).toBeNull();
  });

  describe("with the hiker's own waypoints placed in the trail", () => {
    const own = (id: string, lat: number): UserWaypoint => ({
      id,
      trailId: 'test',
      name: id,
      type: 'water',
      lat,
      lon: 174.7654321,
      description: '',
      visibility: 'private',
      mine: true,
      authorName: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    // The guide's trail: the hiker's waypoints merged among the curated ones.
    // One near built point 3 (km 3), one near point 9 (km 8), past the break.
    const placed = () => placeUserWaypoints(thinTrail(), [own('uw_late', -41.2134567), own('uw_early', -41.1534567)]);

    it('still lays the full track, matching the curated waypoints by id', () => {
      const trail = placed();
      expect(trail.waypoints.map(wp => wp.id)).toEqual(['w_a', 'uw_early', 'w_b', 'uw_late']);
      const full = withFullTrack(trail, file)!;
      expect(full).not.toBeNull();
      expect(full.track.points).toHaveLength(11);
      expect(full.waypoints.map(wp => [wp.id, wp.trackIndex])).toEqual([
        ['w_a', 0],
        ['uw_early', 3],
        ['w_b', 8],
        ['uw_late', 9],
      ]);
    });

    it("keeps everything else about the hiker's waypoints", () => {
      const trail = placed();
      const full = withFullTrack(trail, file)!;
      const { trackIndex: thinIndex, ...before } = trail.waypoints[1];
      const { trackIndex: fullIndex, ...after } = full.waypoints[1];
      expect(after).toEqual(before);
      // On the thinned track it could only sit on one of four vertices.
      expect(thinIndex).not.toBe(fullIndex);
      expect(after).toMatchObject({ id: 'uw_early', userWaypoint: { mine: true } });
    });

    it('reverses with them on the right vertices', () => {
      const reversed = reversedOf(withFullTrack(placed(), file)!);
      expect(reversed.waypoints.map(wp => [wp.id, wp.trackIndex])).toEqual([
        ['uw_late', 1],
        ['w_b', 2],
        ['uw_early', 7],
        ['w_a', 10],
      ]);
    });

    it('puts a waypoint at a break landing on its own side of the break', () => {
      // Built points 5 and 6 are the two landings: one km, three km of water apart.
      const landing = (i: number) => builtTrail().track.points[i].lat;
      const trail = placeUserWaypoints(thinTrail(), [own('uw_north', landing(5)), own('uw_south', landing(6))]);
      const at = (id: string) => trail.waypoints.find(wp => wp.id === id)!;
      expect(at('uw_north').totalDistance).toBe(at('uw_south').totalDistance);

      const full = withFullTrack(trail, file)!;
      const index = (id: string) => full.waypoints.find(wp => wp.id === id)!.trackIndex;
      expect(index('uw_north')).toBe(5);
      expect(index('uw_south')).toBe(6);
      // Each on the vertex it stands on, not the far shore's.
      expect(full.track.points[index('uw_north')!].lat).toBeCloseTo(landing(5), 5);
      expect(full.track.points[index('uw_south')!].lat).toBeCloseTo(landing(6), 5);
    });

    it('takes the vertex nearest its position of those either side of its km, and its km alone without one', () => {
      const trail = placed();
      // Km 3.4 lies between built points 3 and 4; the waypoint stands at point 4.
      const moved = trail.waypoints.map(wp =>
        wp.id === 'uw_early' ? { ...wp, totalDistance: 3.4, lat: builtTrail().track.points[4].lat } : wp
      );
      const index = (waypoints: typeof moved) =>
        withFullTrack({ ...trail, waypoints }, file)!.waypoints.find(wp => wp.id === 'uw_early')!.trackIndex;
      expect(index(moved)).toBe(4);
      expect(index(moved.map(wp => (wp.id === 'uw_early' ? { ...wp, lat: undefined as unknown as number } : wp)))).toBe(
        3
      );
    });

    it("is still null when one of the file's own waypoints is missing or out of order", () => {
      const trail = placed();
      expect(withFullTrack({ ...trail, waypoints: trail.waypoints.filter(wp => wp.id !== 'w_b') }, file)).toBeNull();
      expect(withFullTrack({ ...trail, waypoints: [...trail.waypoints].reverse() }, file)).toBeNull();
    });
  });

  it('gives a plan GPX every point of the stretch, not the thinned few', () => {
    const input = (trail: ReturnType<typeof thinTrail>) => ({
      plan: { id: 'p', trailId: 'test', name: 'Plan', direction: 'NOBO' as const, startDate: null, stops: [] },
      trail: { ...trail, config: { name: 'Test' } },
      days: [],
    });
    const count = (gpx: string) => (gpx.match(/<trkpt /g) ?? []).length;
    const thin = thinTrail();
    expect(count(planToGpx(input(thin)))).toBe(4);
    expect(count(planToGpx(input(withFullTrack(thin, file)!)))).toBe(11);
  });
});

describe('trackFidelity', () => {
  const trail = { track: { points: [0, 2, 3, 15, 15, 20].map(dist => ({ dist })), totalDistance: 20 } };

  it('counts the points in the stretch and finds the longest run without one', () => {
    expect(trackFidelity(trail, 0, 20)).toEqual({ points: 6, km: 20, longestGapKm: 12 });
    expect(trackFidelity(trail, 1, 4)).toEqual({ points: 2, km: 3, longestGapKm: 1 });
  });

  it('counts the run from each end of the stretch to its nearest point', () => {
    expect(trackFidelity(trail, 4, 14)).toEqual({ points: 0, km: 10, longestGapKm: 10 });
    expect(trackFidelity(trail, 5, 16)).toEqual({ points: 2, km: 11, longestGapKm: 10 });
  });

  it('takes the ends in either order and clamps them to the trail', () => {
    expect(trackFidelity(trail, 20, 0)).toEqual(trackFidelity(trail, 0, 20));
    expect(trackFidelity(trail, -5, 50)).toEqual(trackFidelity(trail, 0, 20));
  });

  it('reads a thinned copy as coarser than the track it came from', () => {
    const full = withFullTrack(thinTrail(), buildTrackFile('test', builtTrail()))!;
    expect(trackFidelity(thinTrail(), 0, 9)).toEqual({ points: 4, km: 9, longestGapKm: 5 });
    const fine = trackFidelity(full, 0, 9);
    expect(fine.points).toBe(11);
    expect(fine.longestGapKm).toBeCloseTo(1, 3);
  });
});

describe('describeTrackFidelity', () => {
  it('says it in one line, in the units it is given', () => {
    expect(describeTrackFidelity({ points: 28, km: 25, longestGapKm: 11.8 })).toBe(
      '28 points over 25.0 km, longest gap 11.8 km'
    );
    expect(
      describeTrackFidelity({ points: 1, km: 16.09, longestGapKm: 8 }, km => `${(km / 1.609).toFixed(0)} mi`)
    ).toBe('1 point over 10 mi, longest gap 5 mi');
  });
});
