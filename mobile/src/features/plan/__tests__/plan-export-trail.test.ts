/**
 * The trail a plan's GPX is written from: the planned route over the
 * full-resolution track when the phone has it, the thinned route otherwise —
 * with the numbers that say what the thinned one is made of.
 */

import { plannedRouteFor } from '@lib/plan-alternates';
import type { PlanDocument } from '@lib/plan-types';
import { buildTrackFile, withFullTrack } from '@lib/track-file';
import { placeUserWaypoints } from '@lib/user-waypoints';
import type { TrailJson } from '../../../services/trail-assets';
import { resolveFullResolutionTrail, trackFileStatus } from '../../../services/track-file';
import { resolveGuideTrail } from '../../guide/guide-trail';
import {
  planExportTrail,
  thinTrackFacts,
  thinTrackNote,
  thinTrackReason,
  thinTrackReasonText,
  TRACK_DOWNLOAD_WAIT_MS,
} from '../plan-export-trail';
import { planRouteOf, plannableTrail } from '../use-plan-route';

jest.mock('../../../services/track-file', () => ({
  resolveFullResolutionTrail: jest.fn(),
  trackFileStatus: jest.fn(),
}));

const mockResolve = resolveFullResolutionTrail as jest.Mock;
/** What the service answers: a full trail, or why there is none. */
const mockFull = {
  mockResolvedValue(full: TrailJson | null, miss = 'no-track') {
    mockResolve.mockResolvedValue(full ? { trail: full, miss: null } : { trail: null, miss });
  },
};
const mockStatus = trackFileStatus as jest.Mock;

/** Degrees of longitude per km on the equator. */
const DEG_PER_KM = 1 / 111.19492664455873;

/** 40 km due east, a point every 100 m, with an alternate from km 10 to km 20 that is 12 km long. */
function builtTrail() {
  const points = Array.from({ length: 401 }, (_, i) => ({
    lat: 0,
    lon: i * 0.1 * DEG_PER_KM,
    ele: 100,
    dist: i * 0.1,
  }));
  const alternate = Array.from({ length: 121 }, (_, i) => ({
    lat: Math.sin((i / 120) * Math.PI) * 3 * DEG_PER_KM,
    lon: (10 + (i / 120) * 10) * DEG_PER_KM,
    ele: 100,
  }));
  return {
    config: { id: 'alpha', name: 'Alpha' },
    track: { points, displayPoints: points, totalDistance: 40, totalAscent: 0, totalDescent: 0 },
    waypoints: [
      {
        id: 'w_a',
        name: 'Start',
        lat: 0,
        lon: 0,
        type: 'trailhead',
        totalDistance: 0,
        trackIndex: 0,
      },
      {
        id: 'w_b',
        name: 'Mid',
        lat: 0,
        lon: 15 * DEG_PER_KM,
        type: 'hut',
        totalDistance: 15,
        trackIndex: 150,
      },
      {
        id: 'w_c',
        name: 'End',
        lat: 0,
        lon: 40 * DEG_PER_KM,
        type: 'trailhead',
        totalDistance: 40,
        trackIndex: 400,
      },
    ],
    alternates: [
      {
        name: 'Alt',
        type: 'alternate',
        points: alternate,
        distance: 12,
        elevation: { ascent: 0, descent: 0 },
        startDistance: 10,
        startTrackIndex: 100,
        endDistance: 20,
        endTrackIndex: 200,
      },
    ],
    sideTrips: [],
  };
}

/** The phone's copy: a main-route point every 5 km, the alternate's ends and middle. */
function phoneTrail(): TrailJson {
  const built = builtTrail();
  const thin = built.track.points.filter((_, i) => i % 50 === 0);
  return {
    ...built,
    track: { ...built.track, points: thin, displayPoints: thin },
    alternates: [
      { ...built.alternates[0], points: [0, 60, 120].map((i) => built.alternates[0].points[i]) },
    ],
  } as unknown as TrailJson;
}

function fullOf(phone: TrailJson): TrailJson {
  return withFullTrack(phone, buildTrackFile('alpha', builtTrail())) as TrailJson;
}

const takingAlt = { alternates: ['Alt'] } as unknown as PlanDocument;

beforeEach(() => {
  mockResolve.mockReset();
  mockStatus.mockReset();
});

describe('planExportTrail', () => {
  it('falls back to the route the screen already has, and says so', async () => {
    mockFull.mockResolvedValue(null);
    const phone = phoneTrail();
    const result = await planExportTrail('alpha', phone, phone, 'default', undefined);
    expect(result).toEqual({ trail: phone, fullResolution: false, reason: 'no-track' });
    expect(result.trail).toBe(phone);
    // It asks for the track, and waits a bounded time for a download.
    expect(mockResolve).toHaveBeenCalledWith('alpha', phone, {
      downloadWithinMs: TRACK_DOWNLOAD_WAIT_MS,
    });
  });

  it('says why it fell back, as the service found things when it asked', async () => {
    const phone = phoneTrail();
    for (const miss of [
      'import',
      'no-data-url',
      'not-downloaded',
      'not-in-time',
      'download-failed',
      'mismatch',
    ] as const) {
      mockFull.mockResolvedValue(null, miss);
      const result = await planExportTrail('alpha', phone, phone, 'default', undefined);
      expect(result.reason).toBe(miss);
    }
    mockFull.mockResolvedValue(fullOf(phone));
    expect((await planExportTrail('alpha', phone, phone, 'default', undefined)).reason).toBeNull();
  });

  it('says to reload when the copy on screen has no track and the one installed since has', async () => {
    const phone = phoneTrail();
    mockFull.mockResolvedValue(null, 'no-track');
    mockStatus.mockReturnValue({ state: 'available', bytes: 1000 });
    const shown = await planExportTrail('alpha', phone, phone, 'default', undefined, 'shown-md5');
    expect(shown.reason).toBe('reload');
    expect(mockStatus).toHaveBeenCalledWith('alpha');
    // Not when the guide shows the installed copy, or that copy has none either.
    expect((await planExportTrail('alpha', phone, phone, 'default', undefined)).reason).toBe(
      'no-track',
    );
    mockStatus.mockReturnValue({ state: 'unavailable', reason: 'no-track' });
    expect(
      (await planExportTrail('alpha', phone, phone, 'default', undefined, 'shown-md5')).reason,
    ).toBe('no-track');
  });

  it('asks for the track of the copy the guide shows', async () => {
    mockFull.mockResolvedValue(null);
    mockStatus.mockReturnValue({ state: 'unavailable', reason: 'no-track' });
    const phone = phoneTrail();
    await planExportTrail('alpha', phone, phone, 'default', undefined, 'shown-md5');
    expect(mockResolve).toHaveBeenCalledWith('alpha', phone, {
      downloadWithinMs: TRACK_DOWNLOAD_WAIT_MS,
      trailMd5: 'shown-md5',
    });
  });

  it("exports the full track of a trail with the hiker's own waypoints placed in it", async () => {
    // The guide's `baseTrail`: one more waypoint than the build ever saw.
    const placed = placeUserWaypoints(phoneTrail(), [
      {
        id: 'uw_spring',
        trailId: 'alpha',
        name: 'Spring',
        type: 'water',
        lat: 0,
        lon: 7.3 * DEG_PER_KM,
        description: '',
        visibility: 'private',
        mine: true,
        authorName: null,
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    ]);
    const full = withFullTrack(placed, buildTrackFile('alpha', builtTrail())) as TrailJson;
    expect(full).not.toBeNull();
    mockFull.mockResolvedValue(full);

    const { trail, fullResolution } = await planExportTrail(
      'alpha',
      placed,
      placed,
      'default',
      undefined,
    );

    expect(fullResolution).toBe(true);
    expect(trail.track.points).toHaveLength(401);
    expect(trail.waypoints.map((wp) => wp.name)).toEqual(['Start', 'Spring', 'Mid', 'End']);
    // On the full-resolution vertex at its km, not one of the nine thinned ones.
    expect((trail.waypoints[1] as { trackIndex?: number }).trackIndex).toBe(73);
  });

  it('exports the full track when there is one', async () => {
    const phone = phoneTrail();
    const full = fullOf(phone);
    mockFull.mockResolvedValue(full);
    const result = await planExportTrail('alpha', phone, phone, 'default', undefined);
    expect(result.fullResolution).toBe(true);
    expect(result.trail).toBe(full);
    expect(result.trail.track.points).toHaveLength(401);
  });

  it('applies the guide direction to it', async () => {
    const phone = phoneTrail();
    mockFull.mockResolvedValue(fullOf(phone));
    const { trail } = await planExportTrail(
      'alpha',
      phone,
      resolveGuideTrail(phone, 'reversed'),
      'reversed',
      undefined,
    );
    expect(trail.track.points).toHaveLength(401);
    expect(trail.track.points[0]).toMatchObject({
      dist: 0,
      lon: expect.closeTo(40 * DEG_PER_KM, 5),
    });
    expect(trail.waypoints.map((wp) => wp.name)).toEqual(['End', 'Mid', 'Start']);
  });

  it("splices the plan's alternates in at full resolution, on the same km as the screen's route", async () => {
    const phone = phoneTrail();
    const full = fullOf(phone);
    mockFull.mockResolvedValue(full);
    const thinRoute = plannedRouteFor(plannableTrail(phone), takingAlt);
    const screenTrail = planRouteOf(phone, phone, 'default', thinRoute);

    const { trail, fullResolution } = await planExportTrail(
      'alpha',
      phone,
      screenTrail,
      'default',
      takingAlt,
    );

    expect(fullResolution).toBe(true);
    // The thinned route has a handful of points; the export has the main route
    // either side of the alternate and all 121 of the alternate's own.
    expect(screenTrail.track.points.length).toBeLessThan(15);
    expect(trail.track.points.length).toBeGreaterThan(400);
    expect(trail.track.totalDistance).toBe(screenTrail.track.totalDistance);
    expect(trail.track.totalDistance).toBe(42);
    // The bypassed hut is gone from both, and the end is at the same km.
    expect(trail.waypoints.map((wp) => wp.name)).toEqual(['Start', 'End']);
    expect(trail.waypoints[1].totalDistance).toBe(screenTrail.waypoints[1].totalDistance);
    // On the alternate, off the main line.
    const middle = trail.track.points.find((p) => Math.abs(p.dist - 16) < 0.06);
    expect(middle?.lat).toBeGreaterThan(2 * DEG_PER_KM);
  });
});

describe('thinTrackNote', () => {
  const km = (value: number) => `${value.toFixed(1)} km`;
  const FACTS = "Shared from the app's reduced track: 9 points over 40.0 km, longest gap 5.0 km.";

  it('gives the points and the longest gap over the exported km', () => {
    mockStatus.mockReturnValue({ state: 'unavailable', reason: 'no-track' });
    expect(thinTrackNote('alpha', phoneTrail(), 2, 27, km)).toBe(
      "Shared from the app's reduced track: 5 points over 25.0 km, longest gap 5.0 km. " +
        'No full track is published for this copy of the trail yet.',
    );
  });

  it('says where the full track comes from when there is one to fetch', () => {
    mockStatus.mockReturnValue({ state: 'available', bytes: 1000 });
    expect(thinTrackNote('alpha', phoneTrail(), 0, 40, km)).toBe(
      `${FACTS} The full track downloads with this trail's offline maps.`,
    );
  });

  it('says the track on the phone did not fit, rather than sending the hiker to download it', () => {
    mockStatus.mockReturnValue({ state: 'cached', bytes: 1000 });
    expect(thinTrackNote('alpha', phoneTrail(), 0, 40, km)).toBe(
      `${FACTS} The full track on this phone does not match this copy of the trail, so it was not used.`,
    );
  });

  it('says to reload when only the copy installed since has a track', () => {
    // Asked about the shown copy: none. About the installed one: there is.
    mockStatus.mockImplementation((_id: string, trailMd5?: string) =>
      trailMd5 ? { state: 'unavailable', reason: 'no-track' } : { state: 'cached', bytes: 1000 },
    );
    expect(thinTrackNote('alpha', phoneTrail(), 0, 40, km, 'shown-md5')).toBe(
      `${FACTS} Updated guide data has downloaded: reload the guide to export its full track.`,
    );
    expect(mockStatus).toHaveBeenCalledWith('alpha', 'shown-md5');
  });

  it("is written from the export's own reason, not the phone's state afterwards", () => {
    // The download was too slow for the export and landed behind the share sheet.
    mockStatus.mockReturnValue({ state: 'cached', bytes: 1000 });
    expect(thinTrackNote('alpha', phoneTrail(), 0, 40, km, null, 'not-in-time')).toBe(
      `${FACTS} The full track was still downloading. The next export uses it once it is on the phone.`,
    );
    expect(mockStatus).not.toHaveBeenCalled();
    expect(thinTrackNote('alpha', phoneTrail(), 0, 40, km, null, 'download-failed')).toBe(
      `${FACTS} The full track could not be downloaded. The next export tries again.`,
    );
  });

  it('says an import has no fuller track, without asking', () => {
    expect(thinTrackNote('u_abc', phoneTrail(), 0, 40, km)).toBe(
      `${FACTS} An imported or community route has no fuller track.`,
    );
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it("uses the hiker's units", () => {
    mockStatus.mockReturnValue({ state: 'unavailable', reason: 'no-track' });
    expect(
      thinTrackNote('alpha', phoneTrail(), 0, 40, (v) => `${Math.round(v / 1.609)} mi`),
    ).toContain('9 points over 25 mi, longest gap 3 mi.');
  });
});

describe('thinTrackFacts', () => {
  it('is the numbers alone, with nothing about sharing or where a track comes from', () => {
    expect(thinTrackFacts(phoneTrail(), 0, 40, (v) => `${v.toFixed(1)} km`)).toBe(
      '9 points over 40.0 km, longest gap 5.0 km',
    );
    // It reads the trail it is given and asks nothing of the phone.
    expect(mockStatus).not.toHaveBeenCalled();
  });
});

describe('thinTrackReason', () => {
  it('names each reason the phone can give before an export, for a screen to word itself', () => {
    expect(thinTrackReason('u_abc')).toBe('import');
    expect(thinTrackReason('c_AbCdEfGhIjKlMnOp')).toBe('import');

    mockStatus.mockReturnValue({ state: 'available', bytes: 1000 });
    expect(thinTrackReason('alpha')).toBe('not-downloaded');

    // Published, but this build has nowhere to fetch it from: the status says so.
    mockStatus.mockReturnValue({ state: 'unavailable', reason: 'no-data-url' });
    expect(thinTrackReason('alpha')).toBe('no-data-url');
    expect(thinTrackReason('alpha', 'shown-md5')).toBe('no-data-url');

    mockStatus.mockReturnValue({ state: 'cached', bytes: 1000 });
    expect(thinTrackReason('alpha')).toBe('mismatch');

    mockStatus.mockReturnValue({ state: 'unavailable', reason: 'no-track' });
    expect(thinTrackReason('alpha')).toBe('no-track');
    expect(thinTrackReason('alpha', 'shown-md5')).toBe('no-track');

    mockStatus.mockImplementation((_id: string, trailMd5?: string) =>
      trailMd5 ? { state: 'unavailable', reason: 'no-track' } : { state: 'available', bytes: 1000 },
    );
    expect(thinTrackReason('alpha', 'shown-md5')).toBe('reload');
  });

  it('has a sentence for every reason, and the note ends with it', () => {
    mockStatus.mockReturnValue({ state: 'unavailable', reason: 'no-data-url' });
    expect(thinTrackNote('alpha', phoneTrail(), 0, 40, (v) => `${v.toFixed(1)} km`)).toBe(
      "Shared from the app's reduced track: 9 points over 40.0 km, longest gap 5.0 km. " +
        'This build of the app cannot download the full track.',
    );
    for (const reason of [
      'import',
      'no-data-url',
      'not-downloaded',
      'not-in-time',
      'download-failed',
      'mismatch',
      'reload',
      'no-track',
    ] as const) {
      expect(thinTrackReasonText(reason)).toMatch(/\.$/);
    }
  });
});
