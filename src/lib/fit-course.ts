/**
 * A dependency-free encoder for FIT *course* files (FIT file type 6), the
 * format Garmin watches and bike computers navigate from. Only Garmin
 * documents reading it, so the watch export offers it for Garmin alone.
 *
 * Platform-neutral and Hermes-safe (`src/lib` rules): `Uint8Array` and `DataView` only. No Node
 * `Buffer`, no `TextEncoder` (UTF-8 is encoded by hand), no `crypto`, no
 * `Date.now()` — the caller passes every time in, so the output is a pure
 * function of the input and the same course always encodes to the same bytes.
 *
 * The layout follows Garmin's own course recipe (FIT SDK,
 * `cs/Cookbook/CourseEncode/Program.cs`):
 *
 *   file_id, course, lap, event(timer start),
 *   record … (course_point interleaved where the route reaches it) … record,
 *   event(timer stop_disable_all)
 *
 * `plans/watch-export.md` says why each decision was made and what a device
 * must still settle. The encoder knows nothing of trails: `watch-export`
 * builds its input from `watch-route`'s pieces (course points already on the
 * route, names already shortened, the type taken from `WAYPOINT_SYMBOLS`).
 */

// ---------------------------------------------------------------------------
// The FIT profile's `course_point` enum, complete (profile 21.223).
// 26 is unassigned in the profile.
// ---------------------------------------------------------------------------

export const COURSE_POINT_TYPE = {
  generic: 0,
  summit: 1,
  valley: 2,
  water: 3,
  food: 4,
  danger: 5,
  left: 6,
  right: 7,
  straight: 8,
  firstAid: 9,
  fourthCategory: 10,
  thirdCategory: 11,
  secondCategory: 12,
  firstCategory: 13,
  horsCategory: 14,
  sprint: 15,
  leftFork: 16,
  rightFork: 17,
  middleFork: 18,
  slightLeft: 19,
  sharpLeft: 20,
  slightRight: 21,
  sharpRight: 22,
  uTurn: 23,
  segmentStart: 24,
  segmentEnd: 25,
  campsite: 27,
  aidStation: 28,
  restArea: 29,
  generalDistance: 30,
  service: 31,
  energyGel: 32,
  sportsDrink: 33,
  mileMarker: 34,
  checkpoint: 35,
  shelter: 36,
  meetingSpot: 37,
  overlook: 38,
  toilet: 39,
  shower: 40,
  gear: 41,
  sharpCurve: 42,
  steepIncline: 43,
  tunnel: 44,
  bridge: 45,
  obstacle: 46,
  crossing: 47,
  store: 48,
  transition: 49,
  navaid: 50,
  transport: 51,
  alert: 52,
  info: 53,
} as const;

export type CoursePointType = keyof typeof COURSE_POINT_TYPE;

/**
 * The course point types added to the profile after the original set (0–25).
 * Older firmware may not know them; {@link legacyCoursePointType} gives the
 * nearest original type for a caller that wants to play safe.
 */
const LEGACY_FALLBACK: Partial<Record<CoursePointType, CoursePointType>> = {
  aidStation: 'firstAid',
  energyGel: 'food',
  sportsDrink: 'water',
  store: 'food',
  steepIncline: 'danger',
  obstacle: 'danger',
  sharpCurve: 'danger',
};

/**
 * The nearest type from the original 0–25 set, or the type itself if it is
 * one. `alert` falls back to `generic`, not `danger`: the app uses it for the
 * edge of a route break (a ferry landing), which is no hazard.
 */
export function legacyCoursePointType(type: CoursePointType): CoursePointType {
  if (COURSE_POINT_TYPE[type] <= 25) return type;
  return LEGACY_FALLBACK[type] ?? 'generic';
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/** One point of the route line. */
export interface FitTrackPoint {
  lat: number;
  lon: number;
  /** Metres. Omitted or non-finite means "unknown", which FIT can say. */
  ele?: number | null;
  /**
   * Cumulative route distance in km. Need not start at zero: the encoder
   * subtracts the first point's, so a slice of a trail can pass its points
   * (and its course points) with their whole-trail km untouched.
   */
  dist: number;
}

/** A named place on the route: FIT's `course_point`. */
export interface FitCoursePoint {
  lat: number;
  lon: number;
  /** Route km, on the same ladder as {@link FitTrackPoint.dist}. */
  dist: number;
  name: string;
  type: CoursePointType;
}

/**
 * How long the walk takes, which a FIT course expresses as a timestamp on every
 * record. The figures are the hiker's: there is deliberately no default pace.
 *
 * Give either a flat `speedKmh`, or `elapsedSeconds` — one entry per track
 * point, seconds since the start, non-decreasing — when the caller already has
 * a better model (the shared day calculator's time index, say).
 */
export interface FitCourseTiming {
  speedKmh?: number;
  elapsedSeconds?: ArrayLike<number>;
}

export interface FitCourseInput {
  name: string;
  points: readonly FitTrackPoint[];
  /**
   * Indices into `points` of the first point after each route break
   * (`RouteBreak.index`, re-based if `points` is a slice). See `gaps`.
   */
  breaks?: readonly number[];
  coursePoints?: readonly FitCoursePoint[];
  /**
   * When the course starts, Unix seconds. Also the file's `time_created` and
   * serial number, as in Garmin's recipe. Required so encoding stays pure.
   */
  startTime: number;
  /**
   * Omit to write a course with no pace. Garmin's course document requires
   * timestamps, so `watch-export` always passes one; the untimed file exists
   * for a device experiment only.
   */
  timing?: FitCourseTiming;
  /** Metres climbed and descended, for the lap summary. Written only if given. */
  totalAscent?: number;
  totalDescent?: number;
  options?: FitCourseOptions;
}

export interface FitCourseOptions {
  /** FIT `sport` and `sub_sport` numbers. Default: hiking (17), no sub-sport. */
  sport?: number;
  subSport?: number;
  /**
   * How a route break is written.
   * - `'line'` (default): nothing; the records simply continue, as every
   *   course file found in the wild does. A device will likely join them.
   * - `'timer-events'`: a timer `stop_all` event after the last record before
   *   the break and a timer `start` before the first after it. Experimental:
   *   no document or exporter describes it, so it needs a device to judge.
   */
  gaps?: 'timer-events' | 'line';
  /** Write `speed` on each record (needs `timing`). Default true, as Garmin's recipe does. */
  speed?: boolean;
  /**
   * Longest course name and course point name, in UTF-8 bytes, excluding the
   * terminator. Default, and at most, what the field carries
   * ({@link FIT_COURSE_NAME_BYTES}, {@link FIT_COURSE_POINT_NAME_BYTES}): names
   * are shortened to a watch's length by the caller, not here.
   */
  maxCourseNameBytes?: number;
  maxCoursePointNameBytes?: number;
  /** Map course point types the original profile lacked to ones it had. Default false. */
  legacyCoursePointTypes?: boolean;
  /** `file_id.manufacturer` and `.product`. Default 255 (`development`) and 0, as Garmin's recipe. */
  manufacturer?: number;
  product?: number;
}

// ---------------------------------------------------------------------------
// FIT primitives
// ---------------------------------------------------------------------------

/** Seconds between the Unix epoch and FIT's (1989-12-31T00:00:00Z). */
export const FIT_EPOCH_OFFSET = 631065600;

const SEMICIRCLES_PER_DEGREE = 2147483648 / 180;

const UINT16_INVALID = 0xffff;
const UINT32_INVALID = 0xffffffff;

/** The most UTF-8 bytes a course name and a course point name carry, excluding the terminator. */
export const FIT_COURSE_NAME_BYTES = 47;
export const FIT_COURSE_POINT_NAME_BYTES = 31;

function nameBytes(wanted: number | undefined, most: number): number {
  if (wanted === undefined || !Number.isFinite(wanted)) return most;
  return Math.max(0, Math.min(most, Math.floor(wanted)));
}

/** FIT base type bytes (number | endian-ability flag). */
const T = {
  enum: 0x00,
  uint8: 0x02,
  uint16: 0x84,
  sint32: 0x85,
  uint32: 0x86,
  string: 0x07,
  uint32z: 0x8c,
} as const;

const SIZE: Record<number, number> = {
  [T.enum]: 1,
  [T.uint8]: 1,
  [T.uint16]: 2,
  [T.sint32]: 4,
  [T.uint32]: 4,
  [T.uint32z]: 4,
};

/** Global message numbers. */
const MESG = { fileId: 0, lap: 19, record: 20, event: 21, course: 31, coursePoint: 32 } as const;

/** Local message types: one per message kind, each defined once. */
const LOCAL = { fileId: 0, course: 1, lap: 2, event: 3, record: 4, coursePoint: 5 } as const;

const FILE_TYPE_COURSE = 6;
const EVENT_TIMER = 0;
const EVENT_TYPE_START = 0;
const EVENT_TYPE_STOP_ALL = 4;
const EVENT_TYPE_STOP_DISABLE_ALL = 9;

const PROTOCOL_VERSION = 0x10; // 1.0 — nothing here needs protocol 2 (no developer fields)
const PROFILE_VERSION = 21223; // 21.223, the profile the course_point enum above was taken from
const HEADER_SIZE = 14;

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01,
  0x8801, 0x4400,
];

/** FIT's CRC-16, over `bytes[start, end)`. */
export function fitCrc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = bytes[i];
    let tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[byte & 0xf];
    tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(byte >> 4) & 0xf];
  }
  return crc;
}

/** Degrees to FIT semicircles, clamped into sint32's valid range. */
export function toSemicircles(degrees: number): number {
  const s = Math.round(degrees * SEMICIRCLES_PER_DEGREE);
  if (s > 0x7ffffffe) return 0x7ffffffe; // 0x7fffffff is "invalid"
  if (s < -0x80000000) return -0x80000000;
  return s;
}

/**
 * UTF-8 bytes of `text`, cut at a code point boundary so it fits `maxBytes`.
 * Hand-rolled because Hermes has not always shipped `TextEncoder`. Lone
 * surrogates become U+FFFD, as `TextEncoder` makes them. Control characters
 * (including NUL, which would end the FIT string early) become spaces.
 */
export function utf8Truncated(value: string, maxBytes: number): Uint8Array {
  // A missing name is an empty one: the platforms' waypoint names are optional, and a course never fails on one.
  const text = typeof value === 'string' ? value : '';
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i++;
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x20 || cp === 0x7f) cp = 0x20;

    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (out.length + size > maxBytes) break;
    if (size === 1) {
      out.push(cp);
    } else if (size === 2) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (size === 3) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }
  while (out.length > 0 && out[out.length - 1] === 0x20) out.pop(); // no trailing space left by the cut
  return Uint8Array.from(out);
}

/** A growable little-endian byte sink. */
class ByteWriter {
  private buffer: Uint8Array;
  private view: DataView;
  length = 0;

  constructor(capacity: number) {
    this.buffer = new Uint8Array(capacity);
    this.view = new DataView(this.buffer.buffer);
  }

  private reserve(extra: number): void {
    if (this.length + extra <= this.buffer.length) return;
    let capacity = this.buffer.length * 2;
    while (capacity < this.length + extra) capacity *= 2;
    const grown = new Uint8Array(capacity);
    grown.set(this.buffer.subarray(0, this.length));
    this.buffer = grown;
    this.view = new DataView(grown.buffer);
  }

  u8(value: number): void {
    this.reserve(1);
    this.view.setUint8(this.length, value);
    this.length += 1;
  }
  u16(value: number): void {
    this.reserve(2);
    this.view.setUint16(this.length, value, true);
    this.length += 2;
  }
  u32(value: number): void {
    this.reserve(4);
    this.view.setUint32(this.length, value, true);
    this.length += 4;
  }
  i32(value: number): void {
    this.reserve(4);
    this.view.setInt32(this.length, value, true);
    this.length += 4;
  }
  /** A fixed-width FIT string field: the bytes, then NULs to `width` (at least one). */
  fixedString(bytes: Uint8Array, width: number): void {
    this.reserve(width);
    this.buffer.set(bytes.subarray(0, width - 1), this.length);
    this.buffer.fill(0, this.length + Math.min(bytes.length, width - 1), this.length + width);
    this.length += width;
  }
  setU32(at: number, value: number): void {
    this.view.setUint32(at, value, true);
  }
  setU16(at: number, value: number): void {
    this.view.setUint16(at, value, true);
  }
  bytes(): Uint8Array {
    return this.buffer.subarray(0, this.length);
  }
  /** A copy exactly as long as what was written. */
  finish(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }
}

/** [field definition number, base type, size in bytes]. */
type FieldDef = readonly [num: number, baseType: number, size?: number];

function writeDefinition(w: ByteWriter, local: number, global: number, fields: readonly FieldDef[]): void {
  w.u8(0x40 | local);
  w.u8(0); // reserved
  w.u8(0); // architecture: little-endian
  w.u16(global);
  w.u8(fields.length);
  for (const [num, baseType, size] of fields) {
    w.u8(num);
    w.u8(size ?? SIZE[baseType]);
    w.u8(baseType);
  }
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

const clampUint = (value: number, max: number): number => (value < 0 ? 0 : value > max ? max : Math.round(value));

/** FIT `altitude`: (m + 500) × 5 in a uint16, or the invalid value when unknown. */
function encodeAltitude(ele: number | null | undefined): number {
  if (ele === null || ele === undefined || !Number.isFinite(ele)) return UINT16_INVALID;
  return clampUint((ele + 500) * 5, UINT16_INVALID - 1);
}

/** Seconds since the start at each point, non-decreasing, or null when the course has no pace. */
function elapsedSecondsFor(input: FitCourseInput, metres: Float64Array): Float64Array | null {
  const { timing, points } = input;
  if (!timing) return null;
  const out = new Float64Array(points.length);
  if (timing.elapsedSeconds) {
    if (timing.elapsedSeconds.length !== points.length) {
      throw new Error('FIT course: timing.elapsedSeconds must have one entry per point');
    }
    let previous = 0;
    for (let i = 0; i < points.length; i++) {
      const seconds = timing.elapsedSeconds[i];
      if (!Number.isFinite(seconds) || seconds < previous) {
        throw new Error(`FIT course: timing.elapsedSeconds must be finite and non-decreasing (index ${i})`);
      }
      out[i] = previous = seconds;
    }
    return out;
  }
  const speedKmh = timing.speedKmh;
  if (speedKmh === undefined || !Number.isFinite(speedKmh) || speedKmh <= 0) {
    throw new Error('FIT course: timing needs a positive speedKmh or an elapsedSeconds array');
  }
  const metresPerSecond = speedKmh / 3.6;
  for (let i = 0; i < points.length; i++) out[i] = metres[i] / metresPerSecond;
  return out;
}

/** Time at a route distance, interpolated between the records either side of it. */
function elapsedAtMetres(target: number, metres: Float64Array, elapsed: Float64Array, from: number): number {
  let i = from;
  while (i + 1 < metres.length && metres[i + 1] < target) i++;
  if (i + 1 >= metres.length) return elapsed[metres.length - 1];
  const span = metres[i + 1] - metres[i];
  if (span <= 0) return elapsed[i];
  const t = Math.min(1, Math.max(0, (target - metres[i]) / span));
  return elapsed[i] + t * (elapsed[i + 1] - elapsed[i]);
}

/**
 * Encode a course. Throws on input a FIT course cannot hold (fewer than two
 * points, non-finite coordinates, distance running backwards).
 */
export function encodeFitCourse(input: FitCourseInput): Uint8Array {
  const { points } = input;
  const options = input.options ?? {};
  if (points.length < 2) throw new Error('FIT course: at least two points are needed');
  if (!Number.isFinite(input.startTime)) throw new Error('FIT course: startTime is required');

  // Distances in metres from the first point.
  const origin = points[0].dist;
  const metres = new Float64Array(points.length);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || !Number.isFinite(p.dist)) {
      throw new Error(`FIT course: point ${i} has a non-finite lat, lon or dist`);
    }
    metres[i] = (p.dist - origin) * 1000;
    if (i > 0 && metres[i] < metres[i - 1]) throw new Error(`FIT course: dist runs backwards at point ${i}`);
  }
  const totalMetres = metres[points.length - 1];

  const elapsed = elapsedSecondsFor(input, metres);
  const timed = elapsed !== null;
  const withSpeed = timed && options.speed !== false;
  const withAltitude = points.some(p => p.ele !== null && p.ele !== undefined && Number.isFinite(p.ele));
  const fitStart = Math.round(input.startTime) - FIT_EPOCH_OFFSET;
  if (fitStart < 0 || fitStart > UINT32_INVALID - 1) throw new Error('FIT course: startTime is outside FIT range');
  const fitTime = (seconds: number): number => clampUint(fitStart + seconds, UINT32_INVALID - 1);
  const totalSeconds = timed ? elapsed[points.length - 1] : 0;

  const breakStarts = new Set<number>();
  if (options.gaps === 'timer-events') {
    for (const index of input.breaks ?? []) {
      if (Number.isInteger(index) && index > 0 && index < points.length) breakStarts.add(index);
    }
  }

  // Course points: on the route, in route order, names cut to one shared width.
  const maxPointName = nameBytes(options.maxCoursePointNameBytes, FIT_COURSE_POINT_NAME_BYTES);
  const coursePoints = (input.coursePoints ?? [])
    .map(cp => {
      if (!Number.isFinite(cp.lat) || !Number.isFinite(cp.lon) || !Number.isFinite(cp.dist)) {
        throw new Error(`FIT course: course point "${cp.name ?? ''}" has a non-finite lat, lon or dist`);
      }
      const type = options.legacyCoursePointTypes ? legacyCoursePointType(cp.type) : cp.type;
      const typeNumber = COURSE_POINT_TYPE[type];
      if (typeNumber === undefined) throw new Error(`FIT course: unknown course point type "${String(cp.type)}"`);
      return {
        lat: toSemicircles(cp.lat),
        lon: toSemicircles(cp.lon),
        metres: Math.min(totalMetres, Math.max(0, (cp.dist - origin) * 1000)),
        type: typeNumber,
        name: utf8Truncated(cp.name, maxPointName),
      };
    })
    .sort((a, b) => a.metres - b.metres); // stable: equal distances keep the caller's order
  const pointNameWidth = coursePoints.reduce((width, cp) => Math.max(width, cp.name.length), 0) + 1;

  const courseName = utf8Truncated(input.name, nameBytes(options.maxCourseNameBytes, FIT_COURSE_NAME_BYTES));

  const w = new ByteWriter(HEADER_SIZE + 256 + points.length * 21 + coursePoints.length * (21 + pointNameWidth));

  // --- File header: size, protocol, profile, data size (patched below), ".FIT", header CRC.
  w.u8(HEADER_SIZE);
  w.u8(PROTOCOL_VERSION);
  w.u16(PROFILE_VERSION);
  w.u32(0);
  w.u8(0x2e);
  w.u8(0x46);
  w.u8(0x49);
  w.u8(0x54);
  w.u16(0);

  // --- file_id
  writeDefinition(w, LOCAL.fileId, MESG.fileId, [
    [0, T.enum], // type
    [1, T.uint16], // manufacturer
    [2, T.uint16], // product
    [3, T.uint32z], // serial_number
    [4, T.uint32], // time_created
  ]);
  w.u8(LOCAL.fileId);
  w.u8(FILE_TYPE_COURSE);
  w.u16(options.manufacturer ?? 255);
  w.u16(options.product ?? 0);
  w.u32(fitStart === 0 ? 1 : fitStart); // uint32z: zero is the invalid value
  w.u32(fitStart);

  // --- course
  const courseFields: FieldDef[] = [
    [5, T.string, courseName.length + 1], // name
    [4, T.enum], // sport
  ];
  if (options.subSport !== undefined) courseFields.push([7, T.enum]);
  writeDefinition(w, LOCAL.course, MESG.course, courseFields);
  w.u8(LOCAL.course);
  w.fixedString(courseName, courseName.length + 1);
  w.u8(options.sport ?? 17);
  if (options.subSport !== undefined) w.u8(options.subSport);

  // --- lap: the course's summary
  const first = points[0];
  const last = points[points.length - 1];
  const lapFields: FieldDef[] = [
    [253, T.uint32], // timestamp
    [2, T.uint32], // start_time
    [3, T.sint32], // start_position_lat
    [4, T.sint32], // start_position_long
    [5, T.sint32], // end_position_lat
    [6, T.sint32], // end_position_long
    [9, T.uint32], // total_distance, cm
  ];
  if (timed) {
    lapFields.push([7, T.uint32], [8, T.uint32]); // total_elapsed_time, total_timer_time, ms
  }
  const withClimb = input.totalAscent !== undefined || input.totalDescent !== undefined;
  if (withClimb) lapFields.push([21, T.uint16], [22, T.uint16]); // total_ascent, total_descent, m
  writeDefinition(w, LOCAL.lap, MESG.lap, lapFields);
  w.u8(LOCAL.lap);
  w.u32(fitStart);
  w.u32(fitStart);
  w.i32(toSemicircles(first.lat));
  w.i32(toSemicircles(first.lon));
  w.i32(toSemicircles(last.lat));
  w.i32(toSemicircles(last.lon));
  w.u32(clampUint(totalMetres * 100, UINT32_INVALID - 1));
  if (timed) {
    // A uint32 of milliseconds holds 49.7 days. A longer course (a whole long trail) says
    // "unknown" here, not a clamped figure that reads as valid; the records carry the real times.
    const exact = Math.round(totalSeconds * 1000);
    const ms = exact >= 0 && exact < UINT32_INVALID ? exact : UINT32_INVALID;
    w.u32(ms);
    w.u32(ms);
  }
  if (withClimb) {
    // A uint16 of metres: a climb past 65 km is written as "unknown", not wrapped.
    const climb = (m: number | undefined): number =>
      m === undefined || !Number.isFinite(m) || m < 0 || m >= UINT16_INVALID ? UINT16_INVALID : Math.round(m);
    w.u16(climb(input.totalAscent));
    w.u16(climb(input.totalDescent));
  }

  // --- event, record and course_point definitions
  writeDefinition(w, LOCAL.event, MESG.event, [
    [253, T.uint32], // timestamp
    [0, T.enum], // event
    [1, T.enum], // event_type
    [4, T.uint8], // event_group
  ]);
  const writeTimerEvent = (seconds: number, eventType: number): void => {
    w.u8(LOCAL.event);
    w.u32(fitTime(seconds));
    w.u8(EVENT_TIMER);
    w.u8(eventType);
    w.u8(0);
  };

  const recordFields: FieldDef[] = [];
  if (timed) recordFields.push([253, T.uint32]); // timestamp
  recordFields.push([0, T.sint32], [1, T.sint32], [5, T.uint32]); // position_lat, position_long, distance (cm)
  if (withAltitude) recordFields.push([2, T.uint16]); // altitude
  if (withSpeed) recordFields.push([6, T.uint16]); // speed, mm/s
  writeDefinition(w, LOCAL.record, MESG.record, recordFields);

  if (coursePoints.length > 0) {
    const fields: FieldDef[] = [[254, T.uint16]]; // message_index
    if (timed) fields.push([1, T.uint32]); // timestamp
    fields.push(
      [2, T.sint32], // position_lat
      [3, T.sint32], // position_long
      [4, T.uint32], // distance, cm
      [5, T.enum], // type
      [6, T.string, pointNameWidth] // name
    );
    writeDefinition(w, LOCAL.coursePoint, MESG.coursePoint, fields);
  }

  // --- timer start, then the route with its course points where it reaches them
  writeTimerEvent(0, EVENT_TYPE_START);

  let nextCoursePoint = 0;
  const semi = points.map(p => [toSemicircles(p.lat), toSemicircles(p.lon)] as const);
  /**
   * Write the course points the route has reached by record `recordIndex`.
   * A break does not advance the distance, so a course point *at* a break's km
   * could sit on either side of it: one nearer the point where the route
   * resumes is held back until after the break's timer events.
   */
  const writeCoursePointsUpTo = (limitMetres: number, recordIndex: number): void => {
    const breakNext = breakStarts.has(recordIndex + 1);
    while (nextCoursePoint < coursePoints.length && coursePoints[nextCoursePoint].metres <= limitMetres) {
      const cp = coursePoints[nextCoursePoint];
      if (breakNext && cp.metres >= metres[recordIndex + 1]) {
        const [aLat, aLon] = semi[recordIndex];
        const [bLat, bLon] = semi[recordIndex + 1];
        const before = (cp.lat - aLat) ** 2 + (cp.lon - aLon) ** 2;
        const after = (cp.lat - bLat) ** 2 + (cp.lon - bLon) ** 2;
        if (after < before) break;
      }
      nextCoursePoint++;
      w.u8(LOCAL.coursePoint);
      w.u16(nextCoursePoint - 1);
      if (timed) w.u32(fitTime(elapsedAtMetres(cp.metres, metres, elapsed, Math.max(0, recordIndex - 1))));
      w.i32(cp.lat);
      w.i32(cp.lon);
      w.u32(clampUint(cp.metres * 100, UINT32_INVALID - 1));
      w.u8(cp.type);
      w.fixedString(cp.name, pointNameWidth);
    }
  };

  for (let i = 0; i < points.length; i++) {
    const seconds = timed ? elapsed[i] : 0;

    // A break: the timer stops where the walking stops, and starts where it resumes.
    if (breakStarts.has(i)) {
      writeTimerEvent(timed ? elapsed[i - 1] : 0, EVENT_TYPE_STOP_ALL);
      writeTimerEvent(seconds, EVENT_TYPE_START);
    }

    w.u8(LOCAL.record);
    if (timed) w.u32(fitTime(seconds));
    w.i32(semi[i][0]);
    w.i32(semi[i][1]);
    w.u32(clampUint(metres[i] * 100, UINT32_INVALID - 1));
    if (withAltitude) w.u16(encodeAltitude(points[i].ele));
    if (withSpeed) {
      // Speed over the step that arrives here; the first record, and the step across a break, are 0.
      let speed = 0;
      if (i > 0 && !breakStarts.has(i)) {
        const dt = elapsed![i] - elapsed![i - 1];
        if (dt > 0) speed = (metres[i] - metres[i - 1]) / dt;
      }
      w.u16(clampUint(speed * 1000, UINT16_INVALID - 1));
    }

    // Course points reached by this record follow it, as in Garmin's recipe.
    writeCoursePointsUpTo(metres[i], i);
  }
  writeCoursePointsUpTo(Infinity, points.length - 1);

  // Garmin's course document asks for stop_disable_all here, and Garmin Connect writes it.
  writeTimerEvent(totalSeconds, EVENT_TYPE_STOP_DISABLE_ALL);

  // --- patch the header, then the file CRC over header + data
  w.setU32(4, w.length - HEADER_SIZE);
  w.setU16(12, fitCrc16(w.bytes(), 0, 12));
  w.u16(fitCrc16(w.bytes(), 0, w.length));

  return w.finish();
}
