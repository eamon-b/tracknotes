/**
 * Small GPX 1.1 and TCX v2 course writers, for comparing against the FIT
 * encoder on the same input. Proof-of-concept only: the repo already has a GPX
 * serialiser in `src/lib/gpx-parser.ts`, which is what production should use.
 *
 * Platform-neutral like `fit-course.ts`: strings in, a string out.
 */

import { COURSE_POINT_TYPE, legacyCoursePointType } from './fit-course';
import type { CoursePointType, FitCourseInput } from './fit-course';

function escapeXml(text: string): string {
  return (
    text
      // Characters XML 1.0 cannot carry at all, escaped or not.
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, ' ')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
  );
}

const iso = (unixSeconds: number): string =>
  new Date(Math.round(unixSeconds) * 1000).toISOString().replace('.000Z', 'Z');
const deg = (value: number): string => value.toFixed(6);

/** Seconds since the start at each point, or null when the input has no pace. Mirrors the FIT encoder. */
function elapsedSeconds(input: FitCourseInput): number[] | null {
  const { timing, points } = input;
  if (!timing) return null;
  if (timing.elapsedSeconds) return Array.from(timing.elapsedSeconds);
  if (!timing.speedKmh || timing.speedKmh <= 0) throw new Error('timing needs speedKmh or elapsedSeconds');
  const metresPerSecond = timing.speedKmh / 3.6;
  return points.map(p => ((p.dist - points[0].dist) * 1000) / metresPerSecond);
}

/** `points` cut at the breaks: one stretch per continuous piece of route. */
function stretches(input: FitCourseInput): Array<[start: number, end: number]> {
  const cuts = [...(input.breaks ?? [])]
    .filter(i => Number.isInteger(i) && i > 0 && i < input.points.length)
    .sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  let start = 0;
  for (const cut of cuts) {
    out.push([start, cut]);
    start = cut;
  }
  out.push([start, input.points.length]);
  return out;
}

/** Garmin's GPX symbol names, for the course point types that have an obvious one. */
const GPX_SYMBOL: Partial<Record<CoursePointType, string>> = {
  summit: 'Summit',
  water: 'Drinking Water',
  food: 'Restaurant',
  danger: 'Skull and Crossbones',
  firstAid: 'Medical Facility',
  campsite: 'Campground',
  shelter: 'Lodge',
  store: 'Shopping Center',
  service: 'City (Small)',
  toilet: 'Restroom',
  crossing: 'Crossing',
  bridge: 'Bridge',
  tunnel: 'Tunnel',
  overlook: 'Scenic Area',
  transport: 'Ground Transportation',
  info: 'Information',
  mileMarker: 'Mile Marker',
};

/**
 * GPX 1.1: `<wpt>` per course point, one `<trk>` whose `<trkseg>`s are the
 * stretches between route breaks. GPX needs no times, so pace is optional.
 */
export function writeGpxCourse(input: FitCourseInput): string {
  const elapsed = elapsedSeconds(input);
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Tracknotes" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
    '  <metadata>',
    `    <name>${escapeXml(input.name)}</name>`,
    `    <time>${iso(input.startTime)}</time>`,
    '  </metadata>',
  ];
  const sorted = [...(input.coursePoints ?? [])].sort((a, b) => a.dist - b.dist);
  for (const cp of sorted) {
    lines.push(`  <wpt lat="${deg(cp.lat)}" lon="${deg(cp.lon)}">`, `    <name>${escapeXml(cp.name)}</name>`);
    const symbol = GPX_SYMBOL[cp.type];
    if (symbol) lines.push(`    <sym>${symbol}</sym>`);
    lines.push(`    <type>${cp.type}</type>`, '  </wpt>');
  }
  lines.push('  <trk>', `    <name>${escapeXml(input.name)}</name>`, '    <type>hiking</type>');
  for (const [start, end] of stretches(input)) {
    lines.push('    <trkseg>');
    for (let i = start; i < end; i++) {
      const p = input.points[i];
      let inner = '';
      if (p.ele !== null && p.ele !== undefined && Number.isFinite(p.ele)) inner += `<ele>${p.ele.toFixed(1)}</ele>`;
      if (elapsed) inner += `<time>${iso(input.startTime + elapsed[i])}</time>`;
      lines.push(
        inner
          ? `      <trkpt lat="${deg(p.lat)}" lon="${deg(p.lon)}">${inner}</trkpt>`
          : `      <trkpt lat="${deg(p.lat)}" lon="${deg(p.lon)}"/>`
      );
    }
    lines.push('    </trkseg>');
  }
  lines.push('  </trk>', '</gpx>', '');
  return lines.join('\n');
}

/** The schema's `CoursePointType_t`, which is exactly FIT's types 0–15. */
const TCX_POINT_TYPE = [
  'Generic',
  'Summit',
  'Valley',
  'Water',
  'Food',
  'Danger',
  'Left',
  'Right',
  'Straight',
  'First Aid',
  '4th Category',
  '3rd Category',
  '2nd Category',
  '1st Category',
  'Hors Category',
  'Sprint',
];

/** An XSD token of at most `max` characters: collapsed whitespace, never empty. */
function token(text: string, max: number): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  const cut = Array.from(collapsed).slice(0, max).join('').trim();
  return cut || '-';
}

/**
 * TCX v2 course. The schema makes `Time` mandatory on every trackpoint and
 * course point, so unlike FIT and GPX this cannot be written without a pace.
 * It also caps the course name at 15 characters and a course point name at 10;
 * the full name goes in `Notes`. Route breaks become separate `<Track>`s.
 */
export function writeTcxCourse(input: FitCourseInput): string {
  const elapsed = elapsedSeconds(input);
  if (!elapsed) throw new Error('TCX course: the schema requires times, so timing is required');
  const { points } = input;
  const origin = points[0].dist;
  const metres = (dist: number): number => (dist - origin) * 1000;
  const first = points[0];
  const last = points[points.length - 1];
  const position = (lat: number, lon: number): string =>
    `<Position><LatitudeDegrees>${deg(lat)}</LatitudeDegrees><LongitudeDegrees>${deg(lon)}</LongitudeDegrees></Position>`;

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2 http://www.garmin.com/xmlschemas/TrainingCenterDatabasev2.xsd">',
    '  <Courses>',
    '    <Course>',
    `      <Name>${escapeXml(token(input.name, 15))}</Name>`,
    '      <Lap>',
    `        <TotalTimeSeconds>${elapsed[points.length - 1].toFixed(0)}</TotalTimeSeconds>`,
    `        <DistanceMeters>${metres(last.dist).toFixed(1)}</DistanceMeters>`,
    `        <BeginPosition>${position(first.lat, first.lon).slice(10, -11)}</BeginPosition>`,
    `        <EndPosition>${position(last.lat, last.lon).slice(10, -11)}</EndPosition>`,
    '        <Intensity>Active</Intensity>',
    '      </Lap>',
  ];
  for (const [start, end] of stretches(input)) {
    lines.push('      <Track>');
    for (let i = start; i < end; i++) {
      const p = points[i];
      let inner = `<Time>${iso(input.startTime + elapsed[i])}</Time>${position(p.lat, p.lon)}`;
      if (p.ele !== null && p.ele !== undefined && Number.isFinite(p.ele)) {
        inner += `<AltitudeMeters>${p.ele.toFixed(1)}</AltitudeMeters>`;
      }
      inner += `<DistanceMeters>${metres(p.dist).toFixed(1)}</DistanceMeters>`;
      lines.push(`        <Trackpoint>${inner}</Trackpoint>`);
    }
    lines.push('      </Track>');
  }
  const sorted = [...(input.coursePoints ?? [])].sort((a, b) => a.dist - b.dist);
  let from = 0;
  for (const cp of sorted) {
    // Time at the course point's distance, from the record at or before it.
    while (from + 1 < points.length && points[from + 1].dist <= cp.dist) from++;
    const next = Math.min(from + 1, points.length - 1);
    const span = points[next].dist - points[from].dist;
    const t = span > 0 ? Math.min(1, Math.max(0, (cp.dist - points[from].dist) / span)) : 0;
    const seconds = elapsed[from] + t * (elapsed[next] - elapsed[from]);
    const type = TCX_POINT_TYPE[COURSE_POINT_TYPE[legacyCoursePointType(cp.type)]] ?? 'Generic';
    lines.push(
      '      <CoursePoint>',
      `        <Name>${escapeXml(token(cp.name, 10))}</Name>`,
      `        <Time>${iso(input.startTime + seconds)}</Time>`,
      `        ${position(cp.lat, cp.lon)}`,
      `        <PointType>${type}</PointType>`,
      `        <Notes>${escapeXml(cp.name)}</Notes>`,
      '      </CoursePoint>'
    );
  }
  lines.push('    </Course>', '  </Courses>', '</TrainingCenterDatabase>', '');
  return lines.join('\n');
}
