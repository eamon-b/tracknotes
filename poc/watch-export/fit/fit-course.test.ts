import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CrcCalculator, Decoder, Profile, Stream } from '@garmin/fitsdk';
// @ts-expect-error -- fit-file-parser ships no types; it is only a second opinion here.
import FitParser from 'fit-file-parser';
import { describe, expect, it } from 'vitest';
import { WAYPOINT_TYPES } from '../../../src/lib/waypoint-taxonomy';
import {
  COURSE_POINT_TYPE,
  FIT_EPOCH_OFFSET,
  encodeFitCourse,
  fitCrc16,
  legacyCoursePointType,
  toSemicircles,
  utf8Truncated,
} from './fit-course';
import type { CoursePointType, FitCourseInput, FitCoursePoint, FitTrackPoint } from './fit-course';
import { COURSE_POINT_FOR_WAYPOINT, courseFromTrail } from './tracknotes-course';

const here = dirname(fileURLToPath(import.meta.url));
const START = Date.UTC(2027, 0, 1, 20, 0, 0) / 1000;

type Mesg = Record<string, any>;
interface Decoded {
  messages: Record<string, Mesg[]>;
  /** Every message in file order, as [global message number, message]. */
  order: Array<[number, Mesg]>;
}

/** Decode with Garmin's own SDK, insisting the file is sound first. */
function decode(bytes: Uint8Array, raw = false): Decoded {
  expect(Decoder.isFIT(Stream.fromByteArray(Array.from(bytes)))).toBe(true);
  const decoder = new Decoder(Stream.fromByteArray(Array.from(bytes)));
  expect(decoder.checkIntegrity()).toBe(true);
  const order: Array<[number, Mesg]> = [];
  const { messages, errors } = decoder.read({
    mesgListener: (mesgNum: number, mesg: Mesg) => order.push([mesgNum, mesg]),
    convertTypesToStrings: !raw,
    convertDateTimesToDates: false,
    applyScaleAndOffset: true,
    expandSubFields: true,
    expandComponents: false,
    mergeHeartRates: false,
  });
  expect(errors).toEqual([]);
  return { messages: messages as Record<string, Mesg[]>, order };
}

/** A wiggly synthetic route: `count` points, ~50 m apart, with elevation. */
function route(count: number, fromKm = 0): FitTrackPoint[] {
  const points: FitTrackPoint[] = [];
  for (let i = 0; i < count; i++) {
    points.push({
      lat: -40.75 - i * 0.00045,
      lon: 175.15 + Math.sin(i / 7) * 0.001,
      ele: 120 + Math.sin(i / 11) * 80 + i * 0.3,
      dist: fromKm + i * 0.05,
    });
  }
  return points;
}

const semicircle = (degrees: number): number => (degrees * 2147483648) / 180;

function baseInput(overrides: Partial<FitCourseInput> = {}): FitCourseInput {
  const points = route(200);
  const coursePoints: FitCoursePoint[] = [
    { ...points[40], name: 'Ōtaki Forks', type: 'campsite' },
    { ...points[120], name: 'Waitewaewae Hut', type: 'shelter' },
    { ...points[199], name: 'Summit', type: 'summit' },
    { ...points[0], name: 'Start', type: 'generic' },
  ];
  return {
    name: 'Te Araroa – Ōtaki',
    points,
    coursePoints,
    startTime: START,
    timing: { speedKmh: 4 },
    totalAscent: 612,
    totalDescent: 540,
    ...overrides,
  };
}

describe('FIT primitives', () => {
  it('computes the same CRC as the Garmin SDK', () => {
    const bytes = Uint8Array.from({ length: 1000 }, (_, i) => (i * 131 + 7) & 0xff);
    expect(fitCrc16(bytes)).toBe(CrcCalculator.calculateCRC(bytes, 0, bytes.length));
    expect(fitCrc16(new Uint8Array(0))).toBe(0);
  });

  it('encodes UTF-8 exactly as TextEncoder does', () => {
    for (const text of ['plain', 'Te Araroa – Ōtaki', 'Whangārei', '四国遍路', 'tent ⛺ 🏕️ camp', 'a\ud800b']) {
      expect(Array.from(utf8Truncated(text, 1000))).toEqual(Array.from(new TextEncoder().encode(text)));
    }
  });

  it('cuts a name at a code point boundary, never inside one', () => {
    const decodeUtf8 = (b: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(b);
    for (let max = 0; max <= 24; max++) {
      const bytes = utf8Truncated('Ōtaki–四国 🏕 hut', max);
      expect(bytes.length).toBeLessThanOrEqual(max);
      expect('Ōtaki–四国 🏕 hut'.startsWith(decodeUtf8(bytes))).toBe(true);
    }
    expect(decodeUtf8(utf8Truncated('ab\u0000c\nd', 10))).toBe('ab c d');
  });

  it('converts degrees to semicircles and keeps clear of the invalid value', () => {
    expect(toSemicircles(0)).toBe(0);
    expect(toSemicircles(90)).toBe(1073741824);
    expect(toSemicircles(-180)).toBe(-2147483648);
    expect(toSemicircles(180)).toBe(0x7ffffffe);
  });

  it('lists the profile’s whole course_point enum', () => {
    const profile = Object.fromEntries(
      Object.entries(Profile.types.coursePoint as Record<string, string>).map(([n, name]) => [name, Number(n)])
    );
    expect(COURSE_POINT_TYPE).toEqual(profile);
  });
});

describe('encodeFitCourse', () => {
  it('writes a valid header and CRCs', () => {
    const bytes = encodeFitCourse(baseInput());
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(bytes[0]).toBe(14);
    expect(bytes[1]).toBe(0x10);
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe('.FIT');
    expect(view.getUint32(4, true)).toBe(bytes.length - 14 - 2);
    expect(view.getUint16(12, true)).toBe(fitCrc16(bytes, 0, 12));
    expect(view.getUint16(bytes.length - 2, true)).toBe(fitCrc16(bytes, 0, bytes.length - 2));
  });

  it('is a pure function of its input', () => {
    expect(encodeFitCourse(baseInput())).toEqual(encodeFitCourse(baseInput()));
  });

  it('round-trips every field through the Garmin SDK decoder', () => {
    const input = baseInput();
    const { messages } = decode(encodeFitCourse(input));
    const fitStart = START - FIT_EPOCH_OFFSET;
    const totalSeconds = (199 * 50) / (4 / 3.6);

    expect(messages.fileIdMesgs).toEqual([
      { type: 'course', manufacturer: 'development', product: 0, serialNumber: fitStart, timeCreated: fitStart },
    ]);
    expect(messages.courseMesgs).toEqual([{ name: 'Te Araroa – Ōtaki', sport: 'hiking' }]);

    expect(messages.lapMesgs).toHaveLength(1);
    const lap = messages.lapMesgs[0];
    expect(lap.timestamp).toBe(fitStart);
    expect(lap.startTime).toBe(fitStart);
    expect(lap.startPositionLat).toBe(toSemicircles(input.points[0].lat));
    expect(lap.startPositionLong).toBe(toSemicircles(input.points[0].lon));
    expect(lap.endPositionLat).toBe(toSemicircles(input.points[199].lat));
    expect(lap.endPositionLong).toBe(toSemicircles(input.points[199].lon));
    expect(lap.totalDistance).toBeCloseTo(9950, 2);
    expect(lap.totalElapsedTime).toBeCloseTo(totalSeconds, 3);
    expect(lap.totalTimerTime).toBeCloseTo(totalSeconds, 3);
    expect(lap.totalAscent).toBe(612);
    expect(lap.totalDescent).toBe(540);

    expect(messages.recordMesgs).toHaveLength(200);
    messages.recordMesgs.forEach((record, i) => {
      const p = input.points[i];
      expect(Math.abs(record.positionLat - semicircle(p.lat))).toBeLessThanOrEqual(0.5);
      expect(Math.abs(record.positionLong - semicircle(p.lon))).toBeLessThanOrEqual(0.5);
      expect(Math.abs(record.distance - i * 50)).toBeLessThanOrEqual(0.005 + 1e-9);
      expect(Math.abs(record.altitude - p.ele!)).toBeLessThanOrEqual(0.1 + 1e-9);
      expect(record.timestamp).toBe(Math.round(fitStart + (i * 50) / (4 / 3.6)));
      expect(record.speed).toBeCloseTo(i === 0 ? 0 : 4 / 3.6, 3);
    });

    // Sorted into route order, whatever order the caller gave.
    expect(messages.coursePointMesgs.map(cp => [cp.messageIndex, cp.name, cp.type])).toEqual([
      [0, 'Start', 'generic'],
      [1, 'Ōtaki Forks', 'campsite'],
      [2, 'Waitewaewae Hut', 'shelter'],
      [3, 'Summit', 'summit'],
    ]);
    const forks = messages.coursePointMesgs[1];
    expect(forks.positionLat).toBe(toSemicircles(input.points[40].lat));
    expect(forks.positionLong).toBe(toSemicircles(input.points[40].lon));
    expect(forks.distance).toBeCloseTo(2000, 2);
    expect(forks.timestamp).toBe(fitStart + 1800);

    expect(messages.eventMesgs.map(e => [e.event, e.eventType, e.timestamp])).toEqual([
      ['timer', 'start', fitStart],
      ['timer', 'stopDisableAll', Math.round(fitStart + totalSeconds)],
    ]);
  });

  it('follows Garmin’s message order, course points where the route reaches them', () => {
    const { order } = decode(encodeFitCourse(baseInput()), true);
    const nums = order.map(([num]) => num);
    expect(nums.slice(0, 4)).toEqual([0, 31, 19, 21]); // file_id, course, lap, event(start)
    expect(nums[nums.length - 1]).toBe(21); // event(stop)
    expect(nums.slice(4, 6)).toEqual([20, 32]); // first record, then the course point at km 0
    // Each course point follows the first record at or past its distance.
    let lastRecordDistance = -1;
    let previousCoursePoint = -1;
    for (const [num, mesg] of order) {
      if (num === 20) lastRecordDistance = mesg.distance;
      if (num === 32) {
        expect(mesg.distance).toBeLessThanOrEqual(lastRecordDistance);
        expect(mesg.distance).toBeGreaterThanOrEqual(previousCoursePoint);
        previousCoursePoint = mesg.distance;
      }
    }
    // Timestamps never run backwards through the file.
    const times = order.map(([, m]) => m.timestamp).filter((t): t is number => typeof t === 'number');
    expect(times.every((t, i) => i === 0 || t >= times[i - 1])).toBe(true);
  });

  it('round-trips every course point type', () => {
    const points = route(120);
    const types = Object.keys(COURSE_POINT_TYPE) as CoursePointType[];
    const coursePoints = types.map((type, i) => ({ ...points[i * 2], name: type, type }));
    const { messages } = decode(
      encodeFitCourse(baseInput({ points, coursePoints, options: { maxCoursePointNameBytes: 20 } }))
    );
    expect(messages.coursePointMesgs.map(cp => cp.type)).toEqual(types);
    expect(messages.coursePointMesgs.map(cp => cp.name)).toEqual(types);
  });

  it('can restrict course points to the original types', () => {
    expect(legacyCoursePointType('water')).toBe('water');
    expect(legacyCoursePointType('campsite')).toBe('generic');
    expect(legacyCoursePointType('store')).toBe('food');
    const { messages } = decode(encodeFitCourse(baseInput({ options: { legacyCoursePointTypes: true } })));
    expect(messages.coursePointMesgs.map(cp => cp.type)).toEqual(['generic', 'generic', 'generic', 'summit']);
  });

  it('keeps non-ASCII names intact and truncates long ones to the byte limit', () => {
    const points = route(10);
    const coursePoints: FitCoursePoint[] = [
      { ...points[1], name: 'Whangārei Heads turn-off', type: 'generic' },
      { ...points[2], name: '四国遍路の宿', type: 'shelter' },
      { ...points[3], name: 'Ōtaki', type: 'water' },
    ];
    const short = decode(encodeFitCourse(baseInput({ points, coursePoints }))).messages.coursePointMesgs;
    expect(short.map(cp => cp.name)).toEqual(['Whangārei Head', '四国遍路の', 'Ōtaki']); // 15, 15 and 6 bytes
    const long = decode(encodeFitCourse(baseInput({ points, coursePoints, options: { maxCoursePointNameBytes: 40 } })))
      .messages.coursePointMesgs;
    expect(long.map(cp => cp.name)).toEqual(coursePoints.map(cp => cp.name));

    const name = 'Te Araroa – Ōtaki Forks to Waitewaewae Hut via the Tararua Range main track';
    const course = decode(encodeFitCourse(baseInput({ name }))).messages.courseMesgs[0];
    expect(name.startsWith(course.name)).toBe(true);
    expect(new TextEncoder().encode(course.name).length).toBeLessThanOrEqual(47);
  });

  it('re-bases a slice: distances and times start at zero', () => {
    const points = route(60, 395);
    const coursePoints: FitCoursePoint[] = [{ ...points[30], name: 'Mid', type: 'generic' }];
    const { messages } = decode(encodeFitCourse(baseInput({ points, coursePoints })));
    expect(messages.recordMesgs[0].distance).toBe(0);
    expect(messages.recordMesgs[59].distance).toBeCloseTo(2950, 2);
    expect(messages.lapMesgs[0].totalDistance).toBeCloseTo(2950, 2);
    expect(messages.coursePointMesgs[0].distance).toBeCloseTo(1500, 2);
  });

  it('writes unknown elevation as invalid, and no altitude field when there is none at all', () => {
    const points = route(10).map((p, i) => (i === 4 ? { ...p, ele: null } : p));
    const some = decode(encodeFitCourse(baseInput({ points, coursePoints: [] }))).messages.recordMesgs;
    expect(some[4].altitude).toBeUndefined();
    expect(some[5].altitude).toBeCloseTo(points[5].ele!, 0);
    const flat = route(10).map(({ ele: _ele, ...p }) => p);
    const none = decode(encodeFitCourse(baseInput({ points: flat, coursePoints: [] }))).messages.recordMesgs;
    expect(none.every(r => !('altitude' in r))).toBe(true);
  });

  it('clamps altitude and drops a climb too large for the lap field', () => {
    const points = route(3).map((p, i) => ({ ...p, ele: [-600, 8848.8, 20000][i] }));
    const { messages } = decode(
      encodeFitCourse(baseInput({ points, coursePoints: [], totalAscent: 90000, totalDescent: 100 }))
    );
    expect(messages.recordMesgs.map(r => r.altitude)).toEqual([-500, 8848.8, 12606.8]);
    expect(messages.lapMesgs[0].totalAscent).toBeUndefined();
    expect(messages.lapMesgs[0].totalDescent).toBe(100);
  });

  it('accepts the caller’s own time model', () => {
    const points = route(5);
    const { messages } = decode(
      encodeFitCourse(baseInput({ points, coursePoints: [], timing: { elapsedSeconds: [0, 60, 60, 200, 1000] } }))
    );
    const fitStart = START - FIT_EPOCH_OFFSET;
    expect(messages.recordMesgs.map(r => r.timestamp - fitStart)).toEqual([0, 60, 60, 200, 1000]);
    expect(messages.recordMesgs[2].speed).toBe(0);
    expect(messages.recordMesgs[1].speed).toBeCloseTo(50 / 60, 3);
    expect(messages.lapMesgs[0].totalTimerTime).toBe(1000);
  });

  it('without a pace, writes no record timestamps, speed or lap times', () => {
    const { messages } = decode(encodeFitCourse(baseInput({ timing: undefined })));
    expect(messages.recordMesgs).toHaveLength(200);
    expect(messages.recordMesgs.every(r => !('timestamp' in r) && !('speed' in r))).toBe(true);
    expect(messages.coursePointMesgs.every(cp => !('timestamp' in cp))).toBe(true);
    expect(messages.coursePointMesgs[1].distance).toBeCloseTo(2000, 2);
    expect('totalTimerTime' in messages.lapMesgs[0]).toBe(false);
  });

  describe('route breaks', () => {
    // Points 0–99, a break, then 100–199 somewhere else; the km does not advance across it.
    const points = route(200).map((p, i) => (i < 100 ? p : { ...p, lat: p.lat - 0.2, dist: p.dist - 0.05 }));
    const coursePoints: FitCoursePoint[] = [
      { ...points[99], name: 'Trail ends', type: 'alert' },
      { ...points[100], name: 'Trail resumes', type: 'alert' },
    ];

    it('by default just continues the records', () => {
      const { messages } = decode(encodeFitCourse(baseInput({ points, coursePoints, breaks: [100] })));
      expect(messages.eventMesgs).toHaveLength(2);
      expect(messages.recordMesgs).toHaveLength(200);
      expect(messages.recordMesgs[100].distance).toBe(messages.recordMesgs[99].distance);
    });

    it('can stop and restart the timer either side, with course points on the right side', () => {
      const { messages, order } = decode(
        encodeFitCourse(baseInput({ points, coursePoints, breaks: [100], options: { gaps: 'timer-events' } }))
      );
      expect(messages.eventMesgs.map(e => e.eventType)).toEqual(['start', 'stopAll', 'start', 'stopDisableAll']);
      const at = order.findIndex(([num, m]) => num === 21 && m.eventType === 'stopAll');
      const around = order.slice(at - 2, at + 4).map(([num, m]) => (num === 32 ? m.name : num));
      expect(around).toEqual([20, 'Trail ends', 21, 21, 20, 'Trail resumes']);
      expect(order[at - 2][1].positionLat).toBe(toSemicircles(points[99].lat));
      expect(order[at + 2][1].positionLat).toBe(toSemicircles(points[100].lat));
      expect(order[at + 2][1].speed).toBe(0); // nobody walked across the break
      expect(order[at][1].timestamp).toBe(order[at + 1][1].timestamp);
    });
  });

  it('rejects input a course cannot hold', () => {
    expect(() => encodeFitCourse(baseInput({ points: route(1) }))).toThrow(/two points/);
    expect(() => encodeFitCourse(baseInput({ timing: {} }))).toThrow(/speedKmh/);
    expect(() => encodeFitCourse(baseInput({ timing: { speedKmh: 0 } }))).toThrow(/speedKmh/);
    expect(() => encodeFitCourse(baseInput({ timing: { elapsedSeconds: [0, 1] } }))).toThrow(/one entry per point/);
    const backwards = route(5);
    backwards[3] = { ...backwards[3], dist: 0 };
    expect(() => encodeFitCourse(baseInput({ points: backwards, coursePoints: [] }))).toThrow(/backwards/);
    const nan = route(5);
    nan[2] = { ...nan[2], lat: NaN };
    expect(() => encodeFitCourse(baseInput({ points: nan, coursePoints: [] }))).toThrow(/non-finite/);
  });

  it('is read the same way by an independent decoder (fit-file-parser)', async () => {
    const input = baseInput();
    const bytes = encodeFitCourse(input);
    const parser = new FitParser({ force: false, speedUnit: 'm/s', lengthUnit: 'm', elapsedRecordField: false });
    const data: any = await new Promise((resolve, reject) =>
      parser.parse(
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        (error: unknown, d: unknown) =>
          error ? reject(error instanceof Error ? error : new Error(String(error))) : resolve(d)
      )
    );
    expect(data.records).toHaveLength(200);
    expect(data.records[199].position_lat).toBeCloseTo(input.points[199].lat, 6);
    expect(data.records[199].position_long).toBeCloseTo(input.points[199].lon, 6);
    expect(data.records[199].distance).toBeCloseTo(9950, 1);
    expect(data.records[199].altitude).toBeCloseTo(input.points[199].ele!, 0);
    expect(data.course_points.map((cp: Mesg) => cp.name)).toEqual([
      'Start',
      'Ōtaki Forks',
      'Waitewaewae Hut',
      'Summit',
    ]);
    expect(data.course.name ?? data.courses?.[0]?.name).toBe('Te Araroa – Ōtaki');
  });
});

describe('Tracknotes trails', () => {
  it('gives every waypoint type a course point type, and no turn-off a facility icon', () => {
    for (const type of WAYPOINT_TYPES) {
      expect(COURSE_POINT_TYPE[COURSE_POINT_FOR_WAYPOINT[type]], type).toBeTypeOf('number');
      if (type.endsWith('-access')) expect(COURSE_POINT_FOR_WAYPOINT[type], type).toBe('generic');
    }
  });

  it('slices a trail by km, re-basing its breaks and keeping only its waypoints', () => {
    const points = route(200).map((p, i) => (i < 100 ? p : { ...p, dist: p.dist - 0.05 }));
    const trail = {
      config: { name: 'Synthetic' },
      track: { points, breaks: [{ index: 100 }] },
      waypoints: [
        { name: 'Before', lat: 0, lon: 0, type: 'hut', trackIndex: 10 },
        { name: 'Inside', lat: -41, lon: 175, type: 'water-access', trackIndex: 110 },
        { name: 'Tank', lat: -41, lon: 175, type: 'water-tank', trackIndex: 120 },
      ],
    };
    const course = courseFromTrail(trail, { fromKm: 4, toKm: 7, startTime: START, timing: { speedKmh: 3 } });
    expect(course.points[0]).toBe(points[80]);
    expect(course.breaks).toEqual([20]);
    expect(course.coursePoints).toEqual([
      { lat: points[110].lat, lon: points[110].lon, dist: points[110].dist, name: 'Inside', type: 'generic' },
      { lat: points[120].lat, lon: points[120].lon, dist: points[120].dist, name: 'Tank', type: 'water' },
    ]);
    decode(encodeFitCourse(course));
  });
});

// The files `npm run samples` wrote from real trail data: each must be sound and match its manifest.
const samplesDir = join(here, 'samples');
const manifestPath = join(samplesDir, 'manifest.json');
describe.skipIf(!existsSync(manifestPath))('samples from real trail data', () => {
  const manifest: Array<{
    file: string;
    name: string;
    km: number;
    points: number;
    coursePoints: number;
    breaks: number;
  }> = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : [];
  const fitFiles = existsSync(samplesDir) ? readdirSync(samplesDir).filter(f => f.endsWith('.fit')) : [];

  it.each(fitFiles)('%s decodes cleanly and matches the manifest', file => {
    const entry = manifest.find(m => file.startsWith(m.file + '.'))!;
    expect(entry).toBeDefined();
    const { messages } = decode(new Uint8Array(readFileSync(join(samplesDir, file))));
    expect(messages.fileIdMesgs[0].type).toBe('course');
    expect(messages.courseMesgs[0].name).toBe(entry.name);
    expect(messages.recordMesgs).toHaveLength(entry.points);
    expect(messages.coursePointMesgs ?? []).toHaveLength(entry.coursePoints);
    expect(messages.lapMesgs[0].totalDistance).toBeCloseTo(entry.km * 1000, 0);
    expect(messages.recordMesgs[entry.points - 1].distance).toBeCloseTo(entry.km * 1000, 0);
    const timerGaps = file.includes('.timer-gaps.');
    expect(messages.eventMesgs).toHaveLength(2 + (timerGaps ? entry.breaks * 2 : 0));
    const distances = messages.recordMesgs.map(r => r.distance as number);
    expect(distances.every((d, i) => i === 0 || d >= distances[i - 1])).toBe(true);
  });
});
