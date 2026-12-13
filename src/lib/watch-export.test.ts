/**
 * The watch export end to end: `exportForWatch` → files, read back with the
 * repo's own GPX parser and with Garmin's FIT SDK.
 *
 * Real trails come from the committed phone assets (`mobile/assets/trails/`),
 * since `public/data/generated/` is gitignored.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Decoder, Stream } from '@garmin/fitsdk';
import { describe, expect, it } from 'vitest';

import { FIT_EPOCH_OFFSET } from './fit-course';
import { parseGpx } from './gpx-parser';
import { plannableAlternates, plannedRouteFor, plannedRouteTrail } from './plan-alternates';
import { computePlanDays } from './plan-editor';
import type { PlanDocument } from './plan-types';
import { calculateElevationBetween } from './track-geometry';
import { createReversedTrail } from './trail-reverse';
import {
  WATCH_BRANDS,
  WATCH_BRAND_ORDER,
  WATCH_NOT_TESTED_NOTE,
  isWatchBrandId,
  watchBrandTestedNote,
} from './watch-brands';
import {
  WATCH_BUDGET_MAX,
  WATCH_BUDGET_MIN,
  WATCH_PACE_MAX_KMH,
  WATCH_PACE_MIN_KMH,
  usableWatchPace,
  WATCH_FORMATS,
  exportForWatch,
  usableWatchBudget,
  watchPaceModelFor,
  watchStatsText,
  type WatchExportFile,
  type WatchExportInput,
  type WatchExportTrail,
} from './watch-export';
import { watchGpx } from './watch-gpx';
import {
  DEFAULT_EXCLUDED_WAYPOINT_TYPES,
  placedWaypoints,
  SUUNTO_WAYPOINT_TYPES,
  WATCH_PRESETS,
  planStopsForExport,
  rangeOfDays,
  utf8Length,
  waypointTypesInRange,
} from './watch-route';

const TRAILS = resolve(__dirname, '../../mobile/assets/trails');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type BuiltTrail = any;
const cache = new Map<string, BuiltTrail>();
function load(id: string): BuiltTrail {
  if (!cache.has(id)) cache.set(id, JSON.parse(readFileSync(resolve(TRAILS, `${id}.json`), 'utf8')));
  return cache.get(id);
}

const START = Date.UTC(2027, 0, 1, 20, 0, 0) / 1000;

/** The export screen's fields as they stand when a brand is first picked. */
function fields(brand: keyof typeof WATCH_BRANDS, format: 'gpx' | 'fit' = 'gpx') {
  const preset = WATCH_PRESETS[WATCH_BRANDS[brand].preset];
  return {
    budget: {
      maxTrackPoints: preset.maxTrackPoints,
      maxCoursePoints: preset.maxCoursePoints,
      courseNameChars: preset.courseNameChars,
      pointNameChars: preset.pointNameChars,
    },
    format,
    excludeTypes: DEFAULT_EXCLUDED_WAYPOINT_TYPES,
    asciiNames: WATCH_FORMATS[format].asciiNames,
  } satisfies Partial<WatchExportInput>;
}

/** A 20 km fixture: points 100 m apart with a climb, a route break before point 120, and five waypoints. */
function fixture(): WatchExportTrail {
  const points = Array.from({ length: 201 }, (_, i) => ({
    lat: -41 - i * 0.0009 - (i >= 120 ? 0.03 : 0),
    lon: 175 + Math.sin(i / 9) * 0.002,
    ele: 300 + Math.sin(i / 15) * 120,
    dist: Math.round((i >= 120 ? i - 1 : i) * 100) / 1000,
  }));
  const at = (i: number, name: string, type: string, extra: object = {}) => ({
    id: `w_${i}`,
    name,
    type,
    lat: points[i].lat,
    lon: points[i].lon + 0.0001,
    totalDistance: points[i].dist,
    trackIndex: i,
    ...extra,
  });
  return {
    config: { name: 'Ōtaki Ridge Track', shortName: 'ORT' },
    track: { points, totalDistance: points[200].dist, breaks: [{ index: 120 }] },
    waypoints: [
      at(30, 'Ōtaki Forks <Campsite> & "Shelter"', 'campsite'),
      at(60, 'Creek turn-off', 'water-access', { offTrailKm: 0.8 }),
      at(90, '10 km', 'milestone'),
      at(119, 'Trail ends - Harbour', 'gap'),
      at(120, 'Trail resumes - Harbour', 'gap'),
      at(170, 'Waitewaewae Hut', 'hut'),
    ],
  };
}

function gpxOf(file: WatchExportFile): string {
  expect(typeof file.contents).toBe('string');
  return file.contents as string;
}

/** What every watch GPX must be, checked on the parsed document and through the repo's parser. */
function expectWatchGpx(file: WatchExportFile): { trkpts: string[]; wpts: Element[] } {
  const xml = gpxOf(file);
  expect(file.fileName).toMatch(/^[a-z0-9-]+-watch\.gpx$/);
  expect(file.mimeType).toBe('application/gpx+xml');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  expect(doc.querySelector('parsererror')).toBeNull();
  expect(doc.querySelectorAll('trk')).toHaveLength(1);
  expect(doc.querySelectorAll('trkseg')).toHaveLength(1);
  expect(doc.querySelectorAll('rte')).toHaveLength(0);
  expect(doc.querySelectorAll('time')).toHaveLength(0); // a time is a pace claim
  const key = (el: Element): string => `${el.getAttribute('lat')},${el.getAttribute('lon')}`;
  const trkpts = [...doc.querySelectorAll('trkpt')].map(key);
  const onTrack = new Set(trkpts);
  const wpts = [...doc.querySelectorAll('wpt')];
  for (const wpt of wpts) {
    // Suunto's rule, as written: the same coordinate text as a track point.
    expect(onTrack.has(key(wpt)), wpt.querySelector('name')?.textContent ?? '').toBe(true);
    expect(SUUNTO_WAYPOINT_TYPES).toContain(wpt.querySelector('type')?.textContent);
    expect(wpt.querySelector('sym')?.textContent).toBeTruthy();
  }

  const parsed = parseGpx(xml);
  expect(parsed.tracks).toHaveLength(1);
  expect(parsed.tracks[0].segments).toHaveLength(1);
  expect(parsed.tracks[0].segments[0].points).toHaveLength(file.stats.trackPoints);
  expect(parsed.tracks[0].name).toBe(file.courseName);
  expect(parsed.metadataName).toBe(file.courseName);
  expect(parsed.waypoints).toHaveLength(file.stats.waypointsWritten);
  const parsedPoints = new Set(parsed.tracks[0].segments[0].points.map(p => `${p.lat},${p.lon}`));
  for (const wpt of parsed.waypoints) expect(parsedPoints.has(`${wpt.lat},${wpt.lon}`)).toBe(true);
  return { trkpts, wpts };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Mesg = Record<string, any>;
function decodeFit(file: WatchExportFile): Record<string, Mesg[]> {
  expect(file.contents).toBeInstanceOf(Uint8Array);
  expect(file.fileName).toMatch(/^[a-z0-9-]+-watch\.fit$/);
  const bytes = Array.from(file.contents as Uint8Array);
  expect(Decoder.isFIT(Stream.fromByteArray(bytes))).toBe(true);
  const decoder = new Decoder(Stream.fromByteArray(bytes));
  expect(decoder.checkIntegrity()).toBe(true);
  const { messages, errors } = decoder.read({ convertDateTimesToDates: false });
  expect(errors).toEqual([]);
  return messages as Record<string, Mesg[]>;
}

describe('exportForWatch: GPX', () => {
  it('writes one file per stretch of a range cut by a route break, lettered', () => {
    const trail = fixture();
    const files = exportForWatch({
      trail,
      range: { fromKm: 2.05, toKm: 18, day: { number: 3, of: 12 }, fromName: 'Ōtaki Forks', toName: 'Waitewaewae Hut' },
      ...fields('coros'),
      link: 'https://tracknotes.info/trails/otaki-ridge.html',
    });
    expect(files).toHaveLength(2);
    expect(files.map(f => f.courseName)).toEqual(['ORT D03a Harbour', 'ORT D03b Waitewaewae Hut']);
    expect(files.map(f => f.fileName)).toEqual([
      'ort-d03a-otaki-forks-harbour-watch.gpx',
      'ort-d03b-harbour-waitewaewae-hut-watch.gpx',
    ]);
    expect(files.map(f => f.stats.part)).toEqual([
      { index: 0, count: 2 },
      { index: 1, count: 2 },
    ]);

    const [a, b] = files.map(expectWatchGpx);
    // Neither file holds a point of the other side: the ferry is never a line.
    const south = (key: string): boolean => Number(key.split(',')[0]) < -41.13;
    expect(a.trkpts.some(south)).toBe(false);
    expect(b.trkpts.every(south)).toBe(true);
    // The range's exact ends are interpolated; the break's own points end and start the files.
    expect(files[0].stats.fromKm).toBeCloseTo(2.05, 9);
    expect(files[0].stats.toKm).toBe(trail.track.points[119].dist);
    expect(files[1].stats.fromKm).toBe(trail.track.points[120].dist);
    expect(files[1].stats.toKm).toBeCloseTo(18, 9);
    expect(files[0].stats.distanceKm + files[1].stats.distanceKm).toBeCloseTo(18 - 2.05, 6);

    // Waypoints: each landing in its own file, the mile marker left out by the checklist.
    const names = (wpts: Element[]): (string | null | undefined)[] =>
      wpts.map(w => w.querySelector('name')?.textContent);
    expect(names(a.wpts)).toEqual(['Ōtaki Forks <Cam', 'Creek turn-off', 'Trail ends']);
    expect(names(b.wpts)).toEqual(['Trail resumes', 'Waitewaewae Hut']);
    expect(files[0].stats).toMatchObject({
      waypointsInRange: 4,
      waypointsWritten: 3,
      excludedByType: { milestone: 1 },
    });
    expect(files[0].stats.cappedByType).toEqual({});
    // The checklist's rows: every type in the stretch, the unticked one included.
    expect(files[0].stats.waypointsInRangeByType).toMatchObject({ milestone: 1 });
    expect(Object.values(files[0].stats.waypointsInRangeByType).reduce((a, b) => a + b, 0)).toBe(4);

    // Text is escaped, the cut name's full form is in <desc>, and the link is on the trail's page.
    const xml = gpxOf(files[0]);
    expect(xml).toContain('<name>Ōtaki Forks &lt;Cam</name>');
    expect(xml).toContain('<desc>Ōtaki Forks &lt;Campsite&gt; &amp; &quot;Shelter&quot;</desc>');
    expect(xml).toContain('<link href="https://tracknotes.info/trails/otaki-ridge.html"/>');
    // A turn-off is a crossroads on the route, never the water it leads to; the walk off is said, not drawn.
    const turnOff = a.wpts[1];
    expect(turnOff.querySelector('type')?.textContent).toBe('Crossroads');
    expect(turnOff.querySelector('sym')?.textContent).not.toMatch(/water/i);
    expect(turnOff.querySelector('desc')?.textContent).toBe('800 m off route');
    expect(a.wpts[0].querySelector('type')?.textContent).toBe('Camping');
    expect(b.wpts[1].querySelector('type')?.textContent).toBe('Lodging');
  });

  it('a day that ends or starts at the ferry landing is one file, not a pair with a stub', () => {
    const trail = fixture();
    const landing = trail.track.points[119].dist;
    // A stop's km a few metres either side of the landing, as rounding leaves it.
    for (const toKm of [landing - 0.004, landing, landing + 0.004]) {
      const files = exportForWatch({ trail, range: { fromKm: 2, toKm, day: { number: 3 } }, ...fields('garmin') });
      expect(
        files.map(f => f.courseName),
        String(toKm)
      ).toEqual(['ORT D3']);
      expect(files[0].stats.part).toBeUndefined();
      expect(files[0].stats.toKm).toBe(landing);
      expect(gpxOf(files[0])).toContain('<name>Trail ends</name>');
      expect(gpxOf(files[0])).not.toContain('Trail resumes');
    }
    for (const fromKm of [landing - 0.004, landing, landing + 0.004]) {
      const files = exportForWatch({ trail, range: { fromKm, toKm: 18, day: { number: 4 } }, ...fields('garmin') });
      expect(
        files.map(f => f.courseName),
        String(fromKm)
      ).toEqual(['ORT D4']);
      expect(files[0].stats.fromKm).toBe(landing);
      expect(gpxOf(files[0])).toContain('<name>Trail resumes</name>');
      expect(gpxOf(files[0])).not.toContain('<name>Trail ends</name>');
    }
  });

  it('holds each file to the track budget and reports what that cost', () => {
    const trail = fixture();
    const [file] = exportForWatch({
      trail,
      range: { fromKm: 0, toKm: 11.9 },
      ...fields('other'),
      budget: { maxTrackPoints: 25, maxCoursePoints: 2, courseNameChars: 15, pointNameChars: 10 },
      excludeTypes: [],
    });
    expectWatchGpx(file);
    expect(file.courseName).toBe('ORT');
    expect(file.stats.sourcePoints).toBe(120);
    expect(file.stats.trackPoints).toBeLessThanOrEqual(25);
    expect(file.stats.maxErrorM).toBeGreaterThan(0);
    expect(file.stats.longestSourceSegmentM).toBeGreaterThan(95);
    expect(file.stats.longestSourceSegmentM).toBeLessThan(110);
    expect(file.stats.waypointsMoved).toBe(0);
    // Climb is the trail's own figure for the stretch, not the thinned line's.
    const own = calculateElevationBetween(0, 11.9, trail.track.points as never);
    expect([file.stats.ascentM, file.stats.descentM]).toEqual([own.gain, own.loss]);
    // Four in range, two kept: water's rank and the trail break's survive the cap.
    expect(file.stats).toMatchObject({ waypointsInRange: 4, waypointsWritten: 2 });
    expect(file.stats.cappedByType).toEqual({ campsite: 1, milestone: 1 });

    const text = watchStatsText(file.stats);
    expect(text.accuracy).toMatch(/^\d+ of 120 points, within \d+ m of the Tracknotes track$/);
    expect(text.longestGap).toMatch(/^Longest gap between points in the trail data: 1\d\d m$/);
    expect(text.waypoints).toBe('2 of 4 waypoints. Left out: Campsite × 1, Mile marker × 1 (over the waypoint limit)');
    expect(text.moved).toBeUndefined();

    const whole = exportForWatch({ trail, range: { fromKm: 0, toKm: 5 }, ...fields('garmin') })[0];
    expect(whole.stats.maxErrorM).toBe(0);
    expect(watchStatsText(whole.stats, m => `${Math.round(m * 3.28084)} ft`)).toMatchObject({
      accuracy: 'All 51 points of the Tracknotes track',
      waypoints: '1 of 1 waypoints',
    });
  });

  it('takes the hiker’s figures as given, and refuses unusable ones', () => {
    const trail = fixture();
    const base = { trail, range: { fromKm: 0, toKm: 5 }, ...fields('garmin') };
    // The checklist is the caller's: with nothing excluded the mile marker is written.
    const all = exportForWatch({ ...base, range: { fromKm: 8, toKm: 10 }, excludeTypes: [] });
    expect(all[0].stats.waypointsWritten).toBe(1);
    expect(exportForWatch({ ...base, range: { fromKm: 8, toKm: 10 } })[0].stats.waypointsWritten).toBe(0);
    // No waypoints at all is a valid choice.
    const none = exportForWatch({ ...base, budget: { ...base.budget, maxCoursePoints: 0 } });
    expect(none[0].stats.waypointsWritten).toBe(0);
    expect(gpxOf(none[0])).not.toContain('<wpt');
    expect(() => exportForWatch({ ...base, budget: { ...base.budget, maxTrackPoints: 1 } })).toThrow(RangeError);
    expect(() => exportForWatch({ ...base, budget: { ...base.budget, maxTrackPoints: NaN } })).toThrow(RangeError);
    expect(() => exportForWatch({ ...base, budget: { ...base.budget, courseNameChars: 0 } })).toThrow(RangeError);
    // A range with no route in it gives no files.
    expect(exportForWatch({ ...base, range: { fromKm: 50, toKm: 60 } })).toEqual([]);
    // Elevation is optional: no <ele>, and no climb claimed.
    const flat = { ...trail, track: { ...trail.track, points: trail.track.points.map(({ ele: _ele, ...p }) => p) } };
    const [bare] = exportForWatch({ ...base, trail: flat });
    expect(gpxOf(bare)).not.toContain('<ele>');
    expect([bare.stats.ascentM, bare.stats.descentM]).toEqual([null, null]);
  });

  it('names a day from the plan, with the night stop kept whatever its type', () => {
    const trail = fixture();
    const plan = {
      direction: 'NOBO' as const,
      stops: [{ km: 9, name: '10 km', waypointId: 'w_90' }],
    };
    const days = [{ startKm: 0, endKm: 9 }];
    const planStops = planStopsForExport({ plan, trail, days });
    const [file] = exportForWatch({
      trail,
      range: { ...rangeOfDays(days)!, day: { number: 1, of: 2 }, fromName: 'Start', toName: '10 km' },
      ...fields('suunto'),
      planStops,
    });
    expect(file.courseName).toBe('ORT D1 Start→10 km');
    expect(file.fileName).toBe('ort-d1-start-10-km-watch.gpx');
    const { wpts } = expectWatchGpx(file);
    const last = wpts[wpts.length - 1];
    // The mile marker is unticked, but the plan names it: it is written, with the plan's role.
    expect(last.querySelector('name')?.textContent).toBe('10 km');
    expect(last.querySelector('desc')?.textContent).toBe('Night stop');
    expect(file.stats.excludedByType).toEqual({});
  });

  it('SOBO: the reversed Overland Track, a plan day in walking order', () => {
    const stored = load('overland');
    const trail = createReversedTrail(stored) as WatchExportTrail;
    const hut = (stored.waypoints as { id: string; name: string; type: string; totalDistance: number }[]).find(
      wp => wp.type === 'hut' && wp.totalDistance > 30
    )!;
    // Stored km is NOBO-absolute; the day comes back in active (reversed) km.
    const plan = {
      id: 'plan-1',
      trailId: 'overland',
      name: 'Test plan',
      direction: 'SOBO',
      startDate: null,
      stops: [{ waypointId: hut.id, km: hut.totalDistance, name: hut.name, nights: 1 }],
      updatedAt: '2026-12-13T00:00:00.000Z',
      version: 1,
    } as PlanDocument;
    const days = computePlanDays(trail as never, plan, { baseKmh: 4 });
    expect(days).toHaveLength(2);
    const [file] = exportForWatch({
      trail,
      range: { ...rangeOfDays([days[0]])!, day: { number: 1, of: days.length }, toName: days[0].endName },
      ...fields('garmin'),
      planStops: planStopsForExport({ plan, trail, days: [days[0]] }),
    });
    const { trkpts, wpts } = expectWatchGpx(file);
    // The first point walked is the stored trail's last, and the file ends at the hut.
    const lastStored = stored.track.points[stored.track.points.length - 1];
    expect(trkpts[0]).toBe(`${lastStored.lat.toFixed(6)},${lastStored.lon.toFixed(6)}`);
    expect(file.stats.fromKm).toBe(0);
    expect(file.stats.toKm).toBeCloseTo(trail.track.totalDistance - hut.totalDistance, 1);
    const night = wpts[wpts.length - 1];
    expect(night.querySelector('desc')?.textContent).toContain('Night stop');
    expect(night.querySelector('type')?.textContent).toBe('Lodging');
    // It sits where the hut is, not at its mirror image.
    expect(Math.abs(Number(night.getAttribute('lat')) - (hut as unknown as { lat: number }).lat)).toBeLessThan(0.005);
    expect(file.courseName.length).toBeLessThanOrEqual(WATCH_PRESETS.garmin.courseNameChars);
    expect(file.courseName).toMatch(/^OT D1 /);
  });

  it('a spliced alternate: the file follows the alternate the plan takes', () => {
    const stored = load('te_araroa');
    const alternate = plannableAlternates(stored).find(a => a.distanceKm > 15)!;
    const plan = { alternates: [alternate.name], stops: [] } as unknown as PlanDocument;
    const trail = plannedRouteTrail(stored, plannedRouteFor(stored, plan)) as WatchExportTrail;
    const files = exportForWatch({
      trail,
      range: { fromKm: alternate.startKm - 2, toKm: alternate.startKm + alternate.distanceKm + 2 },
      ...fields('garmin'),
      excludeTypes: [],
    });
    expect(files).toHaveLength(1);
    const { trkpts } = expectWatchGpx(files[0]);
    const key = (p: { lat: number; lon: number }): string => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
    // Points of the alternate's own line are in the file…
    const altPoints: { lat: number; lon: number }[] = stored.alternates[alternate.index].points;
    expect(trkpts).toContain(key(altPoints[Math.floor(altPoints.length / 2)]));
    // …and the main route it bypasses is not.
    const bypassed = stored.track.points.find(
      (p: { dist: number }) => p.dist > (alternate.startKm + alternate.endKm) / 2
    );
    expect(trkpts).not.toContain(key(bypassed));
  });

  it('Te Araroa across its first route break: two files from the phone’s thinned copy', () => {
    const trail = load('te_araroa') as WatchExportTrail;
    const brk = trail.track.breaks![0];
    const before = trail.track.points[brk.index - 1];
    const files = exportForWatch({
      trail,
      range: { fromKm: before.dist - 6.2, toKm: before.dist + 5.3 },
      ...fields('garmin'),
      excludeTypes: [],
    });
    expect(files).toHaveLength(2);
    expect(files.map(f => f.courseName)).toEqual(['TA a →Whangārei', 'TA b Whangārei→']);
    const [a, b] = files.map(expectWatchGpx);
    const name = (wpt: Element): string => wpt.querySelector('name')?.textContent ?? '';
    expect(a.wpts.map(name).filter(n => /^Trail (ends|resumes)/.test(n))).toEqual(['Trail ends']);
    expect(b.wpts.map(name).filter(n => /^Trail (ends|resumes)/.test(n))).toEqual(['Trail resumes']);
    // The source is coarse here, and the stats say so as a fact.
    expect(files[0].stats.longestSourceSegmentM).toBeGreaterThan(300);
  });

  it('never reads POIs or off-trail waypoints', () => {
    const stored = load('overland');
    expect(stored.pois.length).toBeGreaterThan(0);
    expect(stored.offTrailWaypoints.length).toBeGreaterThan(0);
    const [file] = exportForWatch({
      trail: stored,
      range: { fromKm: 0, toKm: 1e9 },
      ...fields('coros'),
      excludeTypes: [],
    });
    const { wpts } = expectWatchGpx(file);
    expect(wpts).toHaveLength(stored.waypoints.length);
    expect(file.stats.waypointsInRange).toBe(stored.waypoints.length);
  });
});

describe('a trail as the platforms hold it: waypoint fields optional', () => {
  /** The fixture with three waypoints a platform type allows: no name, no type, and no position or km. */
  function loose(): WatchExportTrail {
    const trail = fixture();
    const p = trail.track.points;
    return {
      ...trail,
      waypoints: [
        ...(trail.waypoints ?? []),
        { id: 'w_tank', type: 'water-tank', lat: p[40].lat, lon: p[40].lon, totalDistance: p[40].dist, trackIndex: 40 },
        { id: 'w_blank', name: '   ', type: 'hut', lat: p[45].lat, lon: p[45].lon, totalDistance: p[45].dist },
        { id: 'w_untyped', name: 'Old cairn', lat: p[50].lat, lon: p[50].lon, totalDistance: p[50].dist },
        { id: 'w_nowhere', name: 'No position', type: 'hut', totalDistance: p[55].dist },
        { id: 'w_nokm', name: 'No km', type: 'hut', lat: p[56].lat, lon: p[56].lon, totalDistance: null },
        { id: 'w_nan', name: 'Bad km', type: 'hut', lat: p[57].lat, lon: p[57].lon, totalDistance: NaN },
      ],
    };
  }

  it('tidies them once, in the library', () => {
    const placed = placedWaypoints(loose());
    const byId = new Map(placed.map(wp => [wp.id, wp]));
    expect(byId.get('w_tank')?.name).toBe('Water tank');
    expect(byId.get('w_blank')?.name).toBe('Hut / shelter');
    expect(byId.get('w_untyped')?.type).toBe('waypoint');
    expect(placed.some(wp => ['w_nowhere', 'w_nokm', 'w_nan'].includes(wp.id ?? ''))).toBe(false);
  });

  it('GPX: a nameless waypoint is named by its type, an untyped one is unclassified, an unplaced one left out', () => {
    const range = { fromKm: 0, toKm: 11 };
    const [file] = exportForWatch({ trail: loose(), range, ...fields('coros') });
    const { wpts } = expectWatchGpx(file);
    const names = wpts.map(w => w.querySelector('name')?.textContent);
    expect(names).toEqual(['Ōtaki Forks <Cam', 'Water tank', 'Hut / shelter', 'Creek turn-off']);
    // No type counts as `waypoint`, which the initial exclusion covers; nothing is counted under ''.
    expect(file.stats.waypointsInRangeByType).toEqual({
      campsite: 1,
      'water-tank': 1,
      hut: 1,
      waypoint: 1,
      'water-access': 1,
      milestone: 1,
    });
    expect(file.stats.excludedByType).toEqual({ waypoint: 1, milestone: 1 });
    // Ticked, the untyped one is written under its own name.
    const [all] = exportForWatch({ trail: loose(), range, ...fields('coros'), excludeTypes: [] });
    expect(gpxOf(all)).toContain('<name>Old cairn</name>');
    expect(gpxOf(all)).not.toMatch(/No position|No km|Bad km/);
  });

  it('FIT: never throws on a missing or empty name', () => {
    const [file] = exportForWatch({
      trail: loose(),
      range: { fromKm: 0, toKm: 11 },
      ...fields('garmin', 'fit'),
      excludeTypes: [],
      pace: { baseKmh: 4, model: 'flat' },
      startTime: START,
    });
    const messages = decodeFit(file);
    const names = messages.coursePointMesgs.map(cp => cp.name);
    expect(names).toContain('Water tank');
    expect(names).toContain('Hut / shelter');
    expect(names).toContain('Old cairn');
    expect(names.every(n => typeof n === 'string' && n.length > 0)).toBe(true);
  });

  it('FIT: a plan stop with no name is named by its role', () => {
    const [file] = exportForWatch({
      trail: fixture(),
      range: { fromKm: 0, toKm: 8 },
      ...fields('garmin', 'fit'),
      planStops: [{ km: 8, name: '', role: 'night-stop' }],
      pace: { baseKmh: 4, model: 'flat' },
      startTime: START,
    });
    expect(decodeFit(file).coursePointMesgs.map(cp => cp.name)).toContain('Night stop');
  });
});

describe('the parts of a range cut by route breaks', () => {
  it('each part is named by its own ends, the range’s names on its first and last', () => {
    const files = exportForWatch({
      trail: fixture(),
      range: { fromKm: 2.05, toKm: 18, fromName: 'Ōtaki Forks', toName: 'Waitewaewae Hut' },
      ...fields('coros'),
    });
    expect(files.map(f => f.courseName)).toEqual(['ORT a Ōtaki Fo→Harbour', 'ORT b Harbour→Waitewaewa']);
    expect(files.map(f => f.fileName)).toEqual([
      'ort-a-otaki-forks-harbour-watch.gpx',
      'ort-b-harbour-waitewaewae-hut-watch.gpx',
    ]);
  });

  it('with no names given, the landings and the waypoints at the ends name them', () => {
    const trail = fixture();
    const p = trail.track.points;
    trail.waypoints = [
      { id: 'w_start', name: 'Road end', type: 'trailhead', lat: p[2].lat, lon: p[2].lon, totalDistance: p[2].dist },
      ...(trail.waypoints ?? []),
    ];
    const files = exportForWatch({ trail, range: { fromKm: 0, toKm: 19.9 }, ...fields('coros') });
    // The far end has no waypoint within reach, so the arrow says which end "Harbour" is.
    expect(files.map(f => f.courseName)).toEqual(['ORT a Road end→Harbour', 'ORT b Harbour→']);
  });

  it('the whole Te Araroa: seven files, no two with the same ends', () => {
    const trail = load('te_araroa') as WatchExportTrail;
    const files = exportForWatch({
      trail,
      range: { fromKm: 0, toKm: trail.track.totalDistance, fromName: '0 km', toName: 'Bluff' },
      ...fields('garmin'),
      budget: { ...fields('garmin').budget, courseNameChars: 40 },
    });
    expect(files).toHaveLength((trail.track.breaks?.length ?? 0) + 1);
    const names = files.map(f => f.courseName);
    expect(new Set(names).size).toBe(names.length);
    expect(names[0]).toMatch(/^TA a 0 km→/);
    expect(names[names.length - 1]).toMatch(/→Bluff$/);
    // Every inner end is a landing's own place, and a part starts where the one before it stopped being walkable.
    for (const name of names.slice(1, -1)) expect(name).toMatch(/^TA [b-z] .+→.+$/);
    expect(names.some(name => /0 km→Bluff/.test(name))).toBe(false);
    expect(new Set(files.map(f => f.fileName)).size).toBe(files.length);
  });
});

describe('the checklist before an export, and a plan on a range that is no set of days', () => {
  it('waypointTypesInRange counts what the files will hold, by the same placement', () => {
    for (const [id, fromKm, toKm] of [
      ['te_araroa', 0, 900],
      ['overland', 3.3, 41.7],
      ['cdt', 1200, 1900],
    ] as const) {
      const trail = load(id) as WatchExportTrail;
      const range = { fromKm, toKm };
      const rows = waypointTypesInRange(trail, range);
      const files = exportForWatch({ trail, range, ...fields('garmin') });
      const fromFiles: Record<string, number> = {};
      for (const file of files)
        for (const [type, n] of Object.entries(file.stats.waypointsInRangeByType))
          fromFiles[type] = (fromFiles[type] ?? 0) + n;
      expect(Object.fromEntries(rows.map(row => [row.type, row.count]))).toEqual(fromFiles);
      expect(rows.length).toBeGreaterThan(2);
      // Most frequent first, each with its label.
      expect(rows.map(row => row.count)).toEqual([...rows.map(row => row.count)].sort((a, b) => b - a));
      expect(rows.every(row => row.label.length > 0)).toBe(true);
    }
  });

  it('waypointTypesInRange: the far landing of a break at the range’s end is not counted', () => {
    const trail = fixture();
    const rows = waypointTypesInRange(trail, { fromKm: 0, toKm: trail.track.points[119].dist });
    expect(rows.map(row => row.type).sort()).toEqual(['campsite', 'gap', 'milestone', 'water-access']);
    expect(rows.find(row => row.type === 'gap')?.count).toBe(1);
    expect(rows.reduce((total, row) => total + row.count, 0)).toBe(4);
  });

  it('planStopsForExport takes every day of the plan: only the stops inside the range are written', () => {
    const trail = fixture();
    const plan = {
      direction: 'NOBO' as const,
      stops: [
        { km: 3, name: 'Ōtaki Forks', waypointId: 'w_30' },
        { km: 9, name: '10 km', waypointId: 'w_90' },
        { km: 16.9, name: 'Waitewaewae Hut', waypointId: 'w_170' },
      ],
    };
    const days = [
      { startKm: 0, endKm: 3 },
      { startKm: 3, endKm: 9 },
      { startKm: 9, endKm: 16.9 },
      { startKm: 16.9, endKm: 19.9 },
    ];
    const resupplyStops = [
      { km: 6, name: 'Creek store', optionIds: [] },
      { km: 18, name: 'Far store', optionIds: [] },
    ];
    const planStops = planStopsForExport({ plan, trail, days, resupplyStops });
    expect(planStops.map(stop => `${stop.role} ${stop.km}`)).toEqual([
      'night-stop 3',
      'night-stop 9',
      'night-stop 16.9',
      'resupply 6',
      'resupply 18',
    ]);
    const roles = (file: WatchExportFile): string[] =>
      expectWatchGpx(file)
        .wpts.filter(w => /stop/.test(w.querySelector('desc')?.textContent ?? ''))
        .map(w => `${w.querySelector('name')?.textContent}: ${w.querySelector('desc')?.textContent}`);

    // Two waypoints (the campsite to the mile marker): both ends are stops, the hut and the far store are not in it.
    const [between] = exportForWatch({ trail, range: { fromKm: 3, toKm: 9 }, ...fields('coros'), planStops });
    expect(roles(between)).toEqual([
      expect.stringMatching(/^Ōtaki Forks.*Night stop/),
      'Creek store: Resupply stop',
      '10 km: Night stop',
    ]);
    // The same files whether the days are cut to the range or not.
    const cut = planStopsForExport({ plan, trail, days: days.slice(0, 2), resupplyStops });
    const [again] = exportForWatch({ trail, range: { fromKm: 3, toKm: 9 }, ...fields('coros'), planStops: cut });
    expect(gpxOf(again)).toBe(gpxOf(between));

    // The whole trail: every stop, each on its own side of the break.
    const whole = exportForWatch({ trail, range: { fromKm: 0, toKm: 19.9 }, ...fields('coros'), planStops });
    expect(whole.map(file => roles(file).length)).toEqual([3, 2]);
  });

  it('watchPaceModelFor: plan days are timed over the climb, any other range flat', () => {
    expect(watchPaceModelFor({ day: { number: 3, of: 12 } })).toBe('climb');
    expect(watchPaceModelFor({ day: { number: 3, through: 5 } })).toBe('climb');
    expect(watchPaceModelFor({})).toBe('flat');
  });

  it('the budget minimums are the ones exportForWatch enforces', () => {
    expect(WATCH_BUDGET_MIN).toEqual({ maxTrackPoints: 2, maxCoursePoints: 0, courseNameChars: 1, pointNameChars: 1 });
    const base = fields('coros');
    for (const key of Object.keys(WATCH_BUDGET_MIN) as (keyof typeof WATCH_BUDGET_MIN)[]) {
      const range = { fromKm: 0, toKm: 5 };
      const at = { ...base.budget, [key]: WATCH_BUDGET_MIN[key] };
      const under = { ...base.budget, [key]: WATCH_BUDGET_MIN[key] - 1 };
      expect(usableWatchBudget(key, at[key])).toBe(true);
      expect(usableWatchBudget(key, under[key])).toBe(false);
      expect(() => exportForWatch({ trail: fixture(), range, ...base, budget: at })).not.toThrow();
      expect(() => exportForWatch({ trail: fixture(), range, ...base, budget: under })).toThrow(RangeError);
    }
    expect(usableWatchBudget('maxTrackPoints', 12.5)).toBe(false);
    expect(usableWatchBudget('maxTrackPoints', '500')).toBe(false);
  });

  it('a FIT travels as octet-stream, the type a phone’s apps answer', () => {
    expect(WATCH_FORMATS.fit.mimeType).toBe('application/octet-stream');
    // No app answers a FIT type, and octet-stream lists apps that cannot read one: no "Open with" for FIT.
    expect(WATCH_FORMATS.fit.openWith).toBe(false);
    expect(WATCH_FORMATS.fit.viewMimeTypes).toEqual([]);
    expect(WATCH_FORMATS.gpx.openWith).toBe(true);
    expect(WATCH_FORMATS.gpx.viewMimeTypes).toEqual(['application/gpx+xml', 'application/octet-stream']);
    expect(WATCH_FORMATS.fit.uti).toBeNull();
    expect(WATCH_FORMATS.gpx.viewMimeTypes[0]).toBe(WATCH_FORMATS.gpx.mimeType);
    expect(WATCH_FORMATS.gpx.uti).toBe('com.topografix.gpx');
  });
});

describe('waypoint types that are properties of every object', () => {
  function hostile(): WatchExportTrail {
    const trail = fixture();
    const p = trail.track.points;
    const at = (i: number, type: string) => ({
      id: `h_${i}`,
      name: `Place ${i}`,
      type,
      lat: p[i].lat,
      lon: p[i].lon,
      totalDistance: p[i].dist,
      trackIndex: i,
    });
    trail.waypoints = [
      ...(trail.waypoints ?? []),
      at(10, 'constructor'),
      at(12, 'constructor'),
      at(14, '__proto__'),
      at(16, 'toString'),
      at(18, 'hasOwnProperty'),
    ];
    return trail;
  }
  const range = { fromKm: 0, toKm: 5 };
  const number = (counts: Record<string, number>, type: string): unknown =>
    Object.prototype.hasOwnProperty.call(counts, type) ? counts[type] : undefined;

  it('are counted like any other type', () => {
    const [file] = exportForWatch({ trail: hostile(), range, ...fields('coros'), excludeTypes: [] });
    const counts = file.stats.waypointsInRangeByType;
    expect(number(counts, 'constructor')).toBe(2);
    expect(number(counts, '__proto__')).toBe(1);
    // Types are lower-cased, as everywhere.
    expect(number(counts, 'tostring')).toBe(1);
    expect(number(counts, 'hasownproperty')).toBe(1);
    expect(file.stats.waypointsInRange).toBe(6);
    expect(file.stats.waypointsWritten).toBe(6);
    expect(Object.values(counts).every(n => typeof n === 'number')).toBe(true);
    expect(JSON.parse(JSON.stringify(counts)).constructor).toBe(2);
  });

  it('can be unticked, capped and listed', () => {
    const trail = hostile();
    const [unticked] = exportForWatch({
      trail,
      range,
      ...fields('coros'),
      excludeTypes: ['constructor', '__proto__'],
    });
    expect(number(unticked.stats.excludedByType, 'constructor')).toBe(2);
    expect(number(unticked.stats.excludedByType, '__proto__')).toBe(1);
    expect(unticked.stats.waypointsWritten).toBe(3);

    const [capped] = exportForWatch({
      trail,
      range,
      ...fields('coros'),
      budget: { ...fields('coros').budget, maxCoursePoints: 1 },
      excludeTypes: [],
    });
    expect(Object.values(capped.stats.cappedByType).reduce((a, b) => a + b, 0)).toBe(5);
    expect(typeof watchStatsText(capped.stats).waypoints).toBe('string');

    const rows = waypointTypesInRange(trail, range);
    expect(rows.find(row => row.type === 'constructor')).toEqual({
      type: 'constructor',
      label: 'Constructor',
      count: 2,
    });
    expect(rows.find(row => row.type === '__proto__')?.count).toBe(1);
    expect(rows.reduce((total, row) => total + row.count, 0)).toBe(6);
  });

  it('FIT writes them too', () => {
    const [file] = exportForWatch({
      trail: hostile(),
      range,
      ...fields('garmin', 'fit'),
      excludeTypes: [],
      pace: { baseKmh: 4, model: 'flat' },
      startTime: START,
    });
    expect(decodeFit(file).coursePointMesgs).toHaveLength(6);
  });
});

describe('what names the end of a part', () => {
  /** The fixture with its break landings unmarked (as Great North Walk's are) and the places given. */
  function unmarked(
    extra: (p: WatchExportTrail['track']['points']) => WatchExportTrail['waypoints']
  ): WatchExportTrail {
    const trail = fixture();
    trail.waypoints = [
      ...(trail.waypoints ?? []).filter(wp => wp.type !== 'gap'),
      ...(extra(trail.track.points) ?? []),
    ];
    return trail;
  }
  const wp = (
    p: WatchExportTrail['track']['points'],
    i: number,
    name: string | undefined,
    type: string
  ): NonNullable<WatchExportTrail['waypoints']>[number] => ({
    id: `e_${i}_${type}`,
    ...(name === undefined ? {} : { name }),
    type,
    lat: p[i].lat,
    lon: p[i].lon,
    totalDistance: p[i].dist,
    trackIndex: i,
  });
  const names = (trail: WatchExportTrail): string[] =>
    exportForWatch({
      trail,
      range: { fromKm: 0, toKm: trail.track.totalDistance },
      ...fields('coros'),
      budget: { ...fields('coros').budget, courseNameChars: 40 },
    }).map(file => file.courseName);

  it('a town, not the tap beside it, and the nearest place rather than the first by km', () => {
    const trail = unmarked(p => [
      wp(p, 0, 'Road end', 'trailhead'),
      wp(p, 116, 'Far Hut', 'hut'), // 300 m short of the landing
      wp(p, 118, 'Drinking water', 'water'), // nearer than either
      wp(p, 118, 'Wharf Town', 'town'), // 100 m short: the nearest place
      wp(p, 119, 'Toilets', 'toilet'),
      wp(p, 119, '12 km', 'milestone'),
      wp(p, 119, 'Mark', 'waypoint'),
      wp(p, 199, 'Drinking water', 'water'),
      wp(p, 198, 'Northtown', 'town'),
    ]);
    // The far wharf has nothing of its own, so the crossing's one place names both parts that meet there.
    expect(names(trail)).toEqual(['ORT a Road end→Wharf Town', 'ORT b Wharf Town→Northtown']);
  });

  it('an end with only taps, markers or a nameless place in reach goes unnamed', () => {
    const trail = unmarked(p => [
      wp(p, 1, 'Water tank', 'water-tank'),
      wp(p, 119, 'Drinking water', 'water'),
      wp(p, 119, undefined, 'hut'),
      wp(p, 121, 'Shop turn-off', 'resupply-access'),
      wp(p, 199, 'constructor', 'constructor'),
    ]);
    expect(names(trail)).toEqual(['ORT a', 'ORT b']);
  });

  it('a marked landing still comes before a town beside it', () => {
    const trail = fixture();
    const p = trail.track.points;
    trail.waypoints = [...(trail.waypoints ?? []), wp(p, 119, 'Wharf Town', 'town')];
    expect(names(trail)).toEqual(['ORT a →Harbour', 'ORT b Harbour→']);
  });

  it('Great North Walk reads Sydney, Brooklyn and Newcastle', () => {
    const trail = load('great_north_walk') as WatchExportTrail;
    expect(names(trail)).toEqual(['GNW a Sydney→', 'GNW b Sydney→Brooklyn', 'GNW c Brooklyn→Newcastle']);
    // A range across the Brooklyn ferry.
    const brk = trail.track.breaks![1];
    const km = trail.track.points[brk.index].dist;
    const across = exportForWatch({ trail, range: { fromKm: km - 20, toKm: km + 20 }, ...fields('coros') });
    expect(across.map(file => file.courseName)).toEqual(['GNW a →Brooklyn', 'GNW b Brooklyn→']);
  });

  it('a whole trail with no names given: one file by the trail, parts by their landings', () => {
    for (const id of ['grampians_peaks', 'bibbulmun', 'south_coast_track', 'kep_track', 'great_ocean_walk']) {
      const trail = load(id) as WatchExportTrail;
      const files = exportForWatch({
        trail,
        range: { fromKm: 0, toKm: trail.track.totalDistance },
        ...fields('garmin'),
      });
      expect(files).toHaveLength(1);
      expect(files[0].courseName).not.toMatch(/water|tank|drink|→|>/i);
      expect(files[0].fileName).not.toMatch(/water|tank|drink/);
    }
    const ta = load('te_araroa') as WatchExportTrail;
    const parts = exportForWatch({
      trail: ta,
      range: { fromKm: 0, toKm: ta.track.totalDistance },
      ...fields('garmin'),
      budget: { ...fields('garmin').budget, courseNameChars: 40 },
    }).map(file => file.courseName);
    expect(parts[0]).toBe('TA a →Whangārei Heads');
    expect(parts[1]).toBe('TA b Whangārei Heads→Devonport');
    expect(parts[6]).toBe('TA g Lake Wakatipu→');
  });
});

describe('the bounds of the fields', () => {
  it('a budget figure over its maximum is refused, by the field check and by the export', () => {
    expect(WATCH_BUDGET_MAX).toEqual({
      maxTrackPoints: 100_000,
      maxCoursePoints: 1_000,
      courseNameChars: 64,
      pointNameChars: 64,
    });
    const base = fields('coros');
    const range = { fromKm: 0, toKm: 5 };
    for (const key of Object.keys(WATCH_BUDGET_MAX) as (keyof typeof WATCH_BUDGET_MAX)[]) {
      const at = { ...base.budget, [key]: WATCH_BUDGET_MAX[key] };
      const over = { ...base.budget, [key]: WATCH_BUDGET_MAX[key] + 1 };
      expect(usableWatchBudget(key, at[key])).toBe(true);
      expect(usableWatchBudget(key, over[key])).toBe(false);
      expect(usableWatchBudget(key, 1e308)).toBe(false);
      expect(() => exportForWatch({ trail: fixture(), range, ...base, budget: at })).not.toThrow();
      expect(() => exportForWatch({ trail: fixture(), range, ...base, budget: over })).toThrow(RangeError);
      expect(() =>
        exportForWatch({ trail: fixture(), range, ...base, budget: { ...base.budget, [key]: 1e9 } })
      ).toThrow(RangeError);
    }
  });

  it('a FIT at the largest name lengths is quick and inside the fields’ bytes', () => {
    const trail = load('shikoku') as WatchExportTrail;
    const started = Date.now();
    const files = exportForWatch({
      trail,
      range: { fromKm: 0, toKm: trail.track.totalDistance },
      ...fields('garmin', 'fit'),
      budget: { maxTrackPoints: 10000, maxCoursePoints: 1000, courseNameChars: 64, pointNameChars: 64 },
      excludeTypes: [],
      asciiNames: false,
      pace: { baseKmh: 4, model: 'flat' },
      startTime: START,
    });
    expect(Date.now() - started).toBeLessThan(5000);
    for (const file of files) {
      const messages = decodeFit(file);
      expect(messages.courseMesgs[0].name).toBe(file.courseName);
      for (const cp of messages.coursePointMesgs) expect(utf8Length(String(cp.name))).toBeLessThanOrEqual(31);
    }
  });

  it('usableWatchPace: a finite speed inside what the encoder can time', () => {
    expect(usableWatchPace(4)).toBe(true);
    expect(usableWatchPace(WATCH_PACE_MIN_KMH)).toBe(true);
    expect(usableWatchPace(WATCH_PACE_MAX_KMH)).toBe(true);
    for (const bad of [0, -3, 1e-9, 0.09, 200.5, 1e9, NaN, Infinity, '4', null, undefined])
      expect(usableWatchPace(bad)).toBe(false);
    const input = {
      trail: fixture(),
      range: { fromKm: 0, toKm: 5 },
      ...fields('garmin', 'fit'),
      startTime: START,
    };
    for (const baseKmh of [1e-9, 0, 1e9, NaN])
      expect(() => exportForWatch({ ...input, pace: { baseKmh, model: 'flat' } })).toThrow(/pace/);
    for (const baseKmh of [WATCH_PACE_MIN_KMH, WATCH_PACE_MAX_KMH]) {
      const [file] = exportForWatch({ ...input, pace: { baseKmh, model: 'flat' } });
      expect(decodeFit(file).recordMesgs.length).toBeGreaterThan(2);
      expect(file.stats.estimatedHours).toBeCloseTo(5 / baseKmh, 1);
    }
  });
});

describe('the file of the COROS device test: Six Foot Track day 1 to Old Ford Reserve', () => {
  const trail = (): WatchExportTrail => load('six_foot_track') as WatchExportTrail;
  const input = (format: 'gpx' | 'fit' = 'gpx') => {
    const stop = placedWaypoints(trail()).find(wp => wp.name === 'Old Ford Reserve')!;
    return {
      trail: trail(),
      range: { fromKm: 0, toKm: stop.totalDistance, day: { number: 1, of: 3 }, toName: stop.name },
      ...fields(format === 'fit' ? 'garmin' : 'coros', format),
      excludeTypes: [],
      planStops: [{ km: stop.totalDistance, name: stop.name, role: 'night-stop' as const, waypointId: stop.id }],
    };
  };

  it('GPX: no <wpt> on the first <trkpt>, the night stop on the last, and the count is what a watch shows', () => {
    const [file] = exportForWatch(input());
    const { trkpts, wpts } = expectWatchGpx(file);
    const coords = wpts.map(w => `${w.getAttribute('lat')},${w.getAttribute('lon')}`);
    expect(wpts.map(w => w.querySelector('name')?.textContent)).toEqual([
      'Pulpit Hill',
      'Katoomba',
      'Six Foot Tk Info',
      'Norths Lookout',
      'Therabulat Looko',
      'Old Ford Reserve',
    ]);
    // COROS showed four checkpoints of this file's six: the two on the first track point were dropped.
    expect(coords).not.toContain(trkpts[0]);
    expect(coords[0]).toBe(trkpts[1]);
    // At the re-test both were on that point and COROS kept one checkpoint for the two.
    expect(coords[1]).toBe(trkpts[3]);
    expect(new Set(coords).size).toBe(6);
    expect(file.stats.waypointsSharingAPosition).toBe(0);
    // And it drew a 0.06 km leg from the night stop to "End": the stop is the end.
    expect(coords[5]).toBe(trkpts[trkpts.length - 1]);
    expect(file.stats.waypointsWritten).toBe(6);
    expect(file.stats.waypointsOnFirstPoint).toBe(0);
    expect(file.stats.waypointsMoved).toBe(2);
    expect(file.stats.sourcePoints).toBe(264);
    // One point added, to carry the second of the two.
    expect(file.stats.trackPoints).toBe(265);
    const text = watchStatsText(file.stats);
    expect(text.waypoints).toBe('6 of 6 waypoints');
    expect(text.moved).toBe('2 waypoints were moved a short way along the route, to a point the file keeps');
    expect(text.atStart).toBeUndefined();
    expect(text.shared).toBeUndefined();
    expect(text.accuracy).toBe('All 264 points of the Tracknotes track');
  });

  it('FIT: the first course point is on the second record, the last on the final one', () => {
    const [file] = exportForWatch({ ...input('fit'), pace: { baseKmh: 4, model: 'flat' }, startTime: START });
    const messages = decodeFit(file);
    const records = messages.recordMesgs;
    const points = messages.coursePointMesgs;
    expect(points).toHaveLength(6);
    const where = (m: Mesg): string => `${String(m.positionLat)},${String(m.positionLong)}`;
    expect(where(points[0])).toBe(where(records[1]));
    expect(where(points[1])).toBe(where(records[3]));
    expect(where(points[5])).toBe(where(records[records.length - 1]));
    expect(points[0].distance).toBe(records[1].distance);
    expect(Number(points[0].distance)).toBeGreaterThan(0);
    expect(Number(points[1].distance)).toBeGreaterThan(Number(points[0].distance));
    expect(points[5].distance).toBe(records[records.length - 1].distance);
    expect(points[5].timestamp).toEqual(records[records.length - 1].timestamp);
  });

  it('FIT from the phone’s reduced track: every record moves on, though its km are rounded to 0.1', () => {
    // As written before, 75 of this file's 264 records had a distance of their own: the rest
    // repeated one, with its timestamp, at speed 0.
    const source = trail().track.points;
    expect(new Set(source.slice(0, 264).map(p => p.dist)).size).toBeLessThan(100);
    for (const model of ['flat', 'climb'] as const) {
      const [file] = exportForWatch({ ...input('fit'), pace: { baseKmh: 4, model }, startTime: START });
      const messages = decodeFit(file);
      const records = messages.recordMesgs;
      expect(records).toHaveLength(265);
      const distances = records.map(r => Number(r.distance));
      const times = records.map(r => Number(r.timestamp));
      expect(distances[0]).toBe(0);
      for (let i = 1; i < records.length; i++) {
        expect(distances[i]).toBeGreaterThan(distances[i - 1]);
        expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
      }
      // The course is as long as the route says, not as the positions add up to.
      expect(distances[distances.length - 1]).toBeCloseTo(file.stats.distanceKm * 1000, 1);
      expect(Number(messages.lapMesgs[0].totalDistance)).toBeCloseTo(file.stats.distanceKm * 1000, 1);
      // Whole seconds: two points a few metres apart can share one, but no run of records stands still.
      expect(new Set(times).size).toBeGreaterThan(records.length * 0.95);
      if (model === 'flat') {
        expect(records.slice(1).every(r => Number(r.speed) > 0)).toBe(true);
        expect((times[times.length - 1] - times[0]) / 3600).toBeCloseTo(file.stats.distanceKm / 4, 2);
      }
      expect(file.stats.estimatedHours).toBeGreaterThan(1.9);
      // Each course point is at its record's distance and time.
      for (const cp of messages.coursePointMesgs) {
        const record = records.find(r => r.positionLat === cp.positionLat && r.positionLong === cp.positionLong)!;
        expect(cp.distance).toBe(record.distance);
        expect(cp.timestamp).toEqual(record.timestamp);
      }
    }
  });

  it('FIT from a track with exact km is written from those km, as before', () => {
    const [file] = exportForWatch({
      trail: fixture(),
      range: { fromKm: 0, toKm: 11.9 },
      ...fields('garmin', 'fit'),
      pace: { baseKmh: 4, model: 'flat' },
      startTime: START,
    });
    const records = decodeFit(file).recordMesgs;
    // The fixture's points are 100 m apart by km, and about 100 m by position.
    expect(Number(records[5].distance) - Number(records[4].distance)).toBe(100);
    expect(Number(records[records.length - 1].distance)).toBe(11900);
  });

  it('a budget too small to move a start waypoint in says so instead of counting it as shown', () => {
    const [file] = exportForWatch({ ...input(), budget: { ...input().budget, maxTrackPoints: 2 } });
    expect(file.stats.trackPoints).toBe(2);
    expect(file.stats.waypointsOnFirstPoint).toBeGreaterThan(0);
    expect(watchStatsText(file.stats).atStart).toMatch(
      /^\d+ waypoints? (is|are) on the first point of the route, where some watch apps do not show one$/
    );
    expect(file.stats.waypointsSharingAPosition).toBeGreaterThan(0);
    expect(watchStatsText(file.stats).shared).toMatch(
      /^\d+ waypoints? shares? a point of the route with another, where some watch apps show only one$/
    );
  });
});

describe('watchGpx', () => {
  const points = [
    { lat: -41, lon: 175, ele: 10.04 },
    { lat: -41.001, lon: 175.0000004 },
    { lat: -41.002, lon: 175, ele: null },
  ];

  it('writes elevation where there is one, strips what XML cannot carry, and can leave <sym> out', () => {
    const cp = {
      name: 'Tank\u0000 & shed',
      shortName: 'Tank\u0000 & shed',
      index: 1,
      roles: [],
      symbols: { fit: 'water', fitLegacy: 'water', suunto: 'Water_point', gpxSym: 'Drinking Water' },
      offRouteM: 120,
    } as const;
    const xml = watchGpx({ name: 'A <b>', points, coursePoints: [cp], link: 'javascript:alert(1)', sym: false });
    expect(xml).toContain('<name>A &lt;b&gt;</name>');
    expect(xml).not.toContain('<link');
    expect(xml).toContain('<trkpt lat="-41.000000" lon="175.000000"><ele>10</ele></trkpt>');
    expect(xml).toContain('<trkpt lat="-41.001000" lon="175.000000"/>');
    expect(xml).toContain('<wpt lat="-41.001000" lon="175.000000">');
    expect(xml).toContain('<name>Tank &amp; shed</name>');
    expect(xml).toContain('<desc>120 m off route</desc>');
    expect(xml).not.toContain('<sym>');
    expect(xml).toContain('<type>Water_point</type>');
    expect(watchGpx({ name: 'A', points, coursePoints: [cp], formatDistance: km => `${km * 1000} metres` })).toContain(
      '<desc>120 metres off route</desc>'
    );
  });

  it('refuses a stretch it cannot write', () => {
    expect(() => watchGpx({ name: 'A', points: points.slice(0, 1) })).toThrow(/two points/);
    expect(() => watchGpx({ name: 'A', points: [points[0], { lat: NaN, lon: 1 }] })).toThrow(/non-finite/);
    const stray = { name: 'X', shortName: 'X', index: 9, roles: [], offRouteM: 0, symbols: {} as never };
    expect(() => watchGpx({ name: 'A', points, coursePoints: [stray] })).toThrow(/not on a point/);
  });
});

describe('exportForWatch: FIT', () => {
  it('needs the hiker’s pace and a start time, and has no default for either', () => {
    const base = { trail: fixture(), range: { fromKm: 0, toKm: 5 }, ...fields('garmin', 'fit') };
    expect(() => exportForWatch(base)).toThrow(/pace/);
    expect(() => exportForWatch({ ...base, startTime: START })).toThrow(/pace/);
    expect(() => exportForWatch({ ...base, startTime: START, pace: { baseKmh: 0, model: 'flat' } })).toThrow(/pace/);
    expect(() => exportForWatch({ ...base, pace: { baseKmh: 4, model: 'flat' } })).toThrow(/startTime/);
  });

  it('round-trips a stretch through Garmin’s decoder, timed from a flat pace', () => {
    const trail = fixture();
    const input = {
      trail,
      range: { fromKm: 2, toKm: 8, day: { number: 2, of: 5 }, toName: 'Creek turn-off' },
      ...fields('garmin', 'fit'),
      pace: { baseKmh: 4, model: 'flat' as const },
      startTime: START,
    };
    const [file] = exportForWatch(input);
    expect(exportForWatch(input)[0].contents).toEqual(file.contents); // reproducible: no clock is read
    expect(file.mimeType).toBe('application/octet-stream');
    expect(file.courseName).toBe('ORT D2 Ck turn');
    const messages = decodeFit(file);
    const fitStart = START - FIT_EPOCH_OFFSET;
    expect(messages.fileIdMesgs[0]).toMatchObject({ type: 'course', timeCreated: fitStart });
    expect(messages.courseMesgs).toEqual([{ name: 'ORT D2 Ck turn', sport: 'hiking' }]);
    expect(messages.recordMesgs).toHaveLength(file.stats.trackPoints);
    expect(messages.recordMesgs[0].distance).toBe(0);
    expect(messages.lapMesgs[0].totalDistance).toBeCloseTo(6000, 1);
    expect(messages.lapMesgs[0].totalTimerTime).toBeCloseTo(5400, 1); // 6 km at 4 km/h
    expect(file.stats.estimatedHours).toBeCloseTo(1.5, 9);
    expect(messages.lapMesgs[0].totalAscent).toBe(file.stats.ascentM);
    // Course points: on the route, typed from the one table, the turn-off generic. Names folded for FIT.
    expect(messages.coursePointMesgs.map(cp => [cp.name, cp.type, Math.round(cp.distance)])).toEqual([
      ['Otaki Forks <Ca', 'campsite', 1000],
      ['Creek turn-off', 'generic', 4000],
    ]);
    expect(messages.coursePointMesgs[1].timestamp).toBe(fitStart + 3600);

    const legacy = decodeFit(exportForWatch({ ...input, fitLegacyTypes: true })[0]);
    expect(legacy.coursePointMesgs.map(cp => cp.type)).toEqual(['generic', 'generic']);
  });

  it('times a course with the day calculator’s climb, to the hours the day card gives', () => {
    const stored = load('overland') as WatchExportTrail;
    const hut = placedWaypoints(stored).find(wp => wp.type === 'hut' && wp.totalDistance > 15)!;
    const plan = {
      id: 'plan-1',
      trailId: 'overland',
      name: 'Test plan',
      direction: 'NOBO',
      startDate: null,
      stops: [{ waypointId: hut.id, km: hut.totalDistance, name: hut.name, nights: 1 }],
      updatedAt: '2026-12-13T00:00:00.000Z',
      version: 1,
    } as PlanDocument;
    const [day] = computePlanDays(stored as never, plan, { baseKmh: 3.5 });
    const input = {
      trail: stored,
      range: { ...rangeOfDays([day])!, day: { number: 1 }, toName: day.endName },
      ...fields('garmin', 'fit'),
      startTime: START,
    };
    const [climb] = exportForWatch({ ...input, pace: { baseKmh: 3.5, model: 'climb' } });
    const [flat] = exportForWatch({ ...input, pace: { baseKmh: 3.5, model: 'flat' } });
    expect(flat.stats.estimatedHours).toBeCloseTo(day.endKm / 3.5, 6);
    expect(climb.stats.estimatedHours!).toBeGreaterThan(flat.stats.estimatedHours!);
    // The day card's figure is rounded to 0.1 h and includes any walk off the route; this day has none.
    expect(day.offTrailKm ?? 0).toBe(0);
    expect(Math.abs(climb.stats.estimatedHours! - day.estimatedHours)).toBeLessThanOrEqual(0.051);
    const messages = decodeFit(climb);
    expect(messages.lapMesgs[0].totalTimerTime).toBeCloseTo(climb.stats.estimatedHours! * 3600, 0);
    const times = messages.recordMesgs.map(r => r.timestamp as number);
    expect(times.every((t, i) => i === 0 || t >= times[i - 1])).toBe(true);
    expect(messages.coursePointMesgs.length).toBe(climb.stats.waypointsWritten);
    expect(messages.coursePointMesgs.length).toBeGreaterThan(0);
  });

  it('the whole CDT: a course longer than the lap field holds says so, and the records keep time', () => {
    const cdt = load('cdt') as WatchExportTrail;
    const [file] = exportForWatch({
      trail: cdt,
      range: { fromKm: 0, toKm: cdt.track.totalDistance },
      ...fields('garmin', 'fit'),
      pace: { baseKmh: 4, model: 'climb' },
      startTime: START,
    });
    expect(file.stats.estimatedHours!).toBeGreaterThan(49.8 * 24);
    const messages = decodeFit(file);
    expect(messages.lapMesgs[0].totalElapsedTime).toBeUndefined();
    expect(messages.lapMesgs[0].totalTimerTime).toBeUndefined();
    expect(messages.lapMesgs[0].totalDistance).toBeCloseTo(cdt.track.totalDistance * 1000, 0);
    const records = messages.recordMesgs;
    const seconds = records[records.length - 1].timestamp - records[0].timestamp;
    expect(seconds).toBeCloseTo(file.stats.estimatedHours! * 3600, -1);
    expect(messages.coursePointMesgs).toHaveLength(50);
  });

  it('keeps FIT names distinct and within the field, and returns the course name the file holds', () => {
    const points = Array.from({ length: 41 }, (_, i) => ({
      lat: 34.1 + i * 0.0009,
      lon: 134.5,
      ele: 20,
      dist: i * 0.1,
    }));
    const temple = (i: number, name: string) => ({
      id: `w_${i}`,
      name,
      type: 'accommodation',
      lat: points[i].lat,
      lon: 134.5,
      totalDistance: points[i].dist,
    });
    const trail: WatchExportTrail = {
      config: { name: '四国遍路徳島県の道' },
      track: { points, totalDistance: 4 },
      waypoints: [
        temple(5, '霊山寺第一番札所徳島県鳴門市大麻町'),
        temple(15, '霊山寺第一番札所徳島県板野郡板野町'),
        temple(25, '霊山寺第一番札所徳島県阿波市土成町'),
      ],
    };
    const [file] = exportForWatch({
      trail,
      range: { fromKm: 0, toKm: 4, fromName: '霊山寺第一番札所徳島県鳴門市', toName: '極楽寺第二番札所徳島県板野郡' },
      ...fields('coros', 'fit'), // 24 and 16 characters, names kept unfolded: they have no Latin letters
      pace: { baseKmh: 4, model: 'flat' },
      startTime: START,
    });
    const messages = decodeFit(file);
    const names = messages.coursePointMesgs.map(cp => cp.name as string);
    expect(new Set(names).size).toBe(3);
    expect(names).toEqual(['霊山寺第一番札所徳島', '霊山寺第一番札所徳島2', '霊山寺第一番札所徳島3']);
    for (const name of names) expect(new TextEncoder().encode(name).length).toBeLessThanOrEqual(31);
    expect(messages.courseMesgs[0].name).toBe(file.courseName);
    expect(new TextEncoder().encode(file.courseName).length).toBeLessThanOrEqual(47);
    // GPX has no byte limit: the same export keeps the full 16 characters.
    const [gpx] = exportForWatch({ trail, range: { fromKm: 0, toKm: 4 }, ...fields('coros') });
    expect(gpxOf(gpx)).toContain('<name>霊山寺第一番札所徳島県鳴門市大麻</name>');
  });

  it('writes a file per stretch, each starting its own clock and distance at zero', () => {
    const files = exportForWatch({
      trail: fixture(),
      range: { fromKm: 0, toKm: 19.9 },
      ...fields('garmin', 'fit'),
      pace: { baseKmh: 5, model: 'flat' },
      startTime: START,
    });
    expect(files.map(f => f.courseName)).toEqual(['ORT a >Harbour', 'ORT b Harbour>']);
    expect(files.map(f => f.fileName)).toEqual(['ort-a-harbour-watch.fit', 'ort-b-harbour-watch.fit']);
    for (const file of files) {
      const messages = decodeFit(file);
      expect(messages.eventMesgs).toHaveLength(2); // start and stop: no break is ever inside a file
      expect(messages.recordMesgs[0].distance).toBe(0);
      expect(messages.recordMesgs[0].timestamp).toBe(START - FIT_EPOCH_OFFSET);
      expect(messages.lapMesgs[0].totalDistance).toBeCloseTo(file.stats.distanceKm * 1000, 1);
    }
  });
});

describe('watch brands', () => {
  it('lists every brand once, each with a preset, GPX first, and steps', () => {
    expect([...WATCH_BRAND_ORDER].sort()).toEqual(Object.keys(WATCH_BRANDS).sort());
    expect(WATCH_BRAND_ORDER.slice(0, 4)).toEqual(['garmin', 'coros', 'suunto', 'polar']);
    for (const id of WATCH_BRAND_ORDER) {
      const brand = WATCH_BRANDS[id];
      expect(brand.id).toBe(id);
      expect(WATCH_PRESETS[brand.preset], id).toBeDefined();
      expect(brand.formats[0], id).toBe('gpx');
      expect(brand.steps.length, id).toBeGreaterThan(0);
      // FIT is Garmin's alone, and comes with its own steps.
      expect(brand.formats.includes('fit'), id).toBe(id === 'garmin');
      expect(brand.fitSteps !== undefined, id).toBe(id === 'garmin');
    }
    expect(isWatchBrandId('coros')).toBe(true);
    expect(isWatchBrandId('toString')).toBe(false);
    expect(isWatchBrandId(undefined)).toBe(false);
  });

  it('says a brand is not yet tested by us until it has been', () => {
    for (const id of WATCH_BRAND_ORDER) {
      expect(WATCH_BRANDS[id].testedByUs, id).toBe(false);
      expect(watchBrandTestedNote(WATCH_BRANDS[id])).toBe(WATCH_NOT_TESTED_NOTE);
    }
    expect(WATCH_NOT_TESTED_NOTE).toMatch(/^Not yet tested by us/);
    expect(watchBrandTestedNote({ testedByUs: true })).toBeNull();
  });

  it('keeps the presets to the plan’s table', () => {
    const row = (id: keyof typeof WATCH_PRESETS): number[] => {
      const p = WATCH_PRESETS[id];
      return [p.maxTrackPoints, p.maxCoursePoints, p.courseNameChars, p.pointNameChars];
    };
    expect(row('garmin')).toEqual([10000, 50, 15, 15]);
    expect(row('coros')).toEqual([5000, 199, 24, 16]);
    expect(row('suunto')).toEqual([2000, 100, 24, 16]);
    expect(row('polar')).toEqual([1500, 50, 15, 10]);
    expect(row('other')).toEqual([1000, 50, 15, 10]);
    expect(WATCH_PRESETS.polar.olderModels!.maxTrackPoints).toBe(500);
  });
});
