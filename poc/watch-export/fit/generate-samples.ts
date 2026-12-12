/**
 * Write sample FIT, GPX and TCX courses from built Tracknotes trails.
 *
 *   npx tsx generate-samples.ts --data <dir of public/data/generated> --speed-kmh <pace>
 *
 * The pace has no default: it is the hiker's figure, and the samples' timestamps
 * are only as meaningful as it is.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeFitCourse } from './fit-course';
import { writeGpxCourse, writeTcxCourse } from './gpx-tcx';
import { courseFromTrail } from './tracknotes-course';
import type { BuiltTrail } from './tracknotes-course';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const dataDir = arg('data') ?? join(here, '../../../public/data/generated');
const speedKmh = Number(arg('speed-kmh'));
if (!(speedKmh > 0)) {
  console.error('Give the pace: --speed-kmh <km/h>');
  process.exit(1);
}
const outDir = join(here, 'samples');
mkdirSync(outDir, { recursive: true });

/** A fixed start so the samples are reproducible byte for byte. */
const startTime = Date.UTC(2027, 0, 1, 20, 0, 0) / 1000;

const cases: Array<{ file: string; trail: string; name?: string; fromKm?: number; toKm?: number }> = [
  { file: 'six_foot_track-full', trail: 'six_foot_track' },
  { file: 'six_foot_track-day-0-25km', trail: 'six_foot_track', name: 'Six Foot Track day 1', fromKm: 0, toKm: 25 },
  // Crosses the first Te Araroa route break (km 406.4, 1.1 km across).
  { file: 'te_araroa-day-395-420km', trail: 'te_araroa', name: 'Te Araroa km 395–420', fromKm: 395, toKm: 420 },
  { file: 'te_araroa-full', trail: 'te_araroa' },
];

const manifest: unknown[] = [];
const trails = new Map<string, BuiltTrail>();
for (const c of cases) {
  let trail = trails.get(c.trail);
  if (!trail) {
    trail = JSON.parse(readFileSync(join(dataDir, `${c.trail}.json`), 'utf8')) as BuiltTrail;
    trails.set(c.trail, trail);
  }
  const course = courseFromTrail(trail, {
    name: c.name,
    fromKm: c.fromKm,
    toKm: c.toKm,
    startTime,
    timing: { speedKmh },
  });
  const fit = encodeFitCourse(course);
  const fitNoTime = encodeFitCourse({ ...course, timing: undefined });
  const gpx = writeGpxCourse({ ...course, timing: undefined });
  const tcx = writeTcxCourse(course);
  writeFileSync(join(outDir, `${c.file}.fit`), fit);
  writeFileSync(join(outDir, `${c.file}.notime.fit`), fitNoTime);
  if (course.breaks?.length) {
    // The experimental gap encoding, for trying on a device beside the default.
    const timerGaps = encodeFitCourse({ ...course, options: { gaps: 'timer-events' } });
    writeFileSync(join(outDir, `${c.file}.timer-gaps.fit`), timerGaps);
  }
  writeFileSync(join(outDir, `${c.file}.gpx`), gpx);
  writeFileSync(join(outDir, `${c.file}.tcx`), tcx);
  const entry = {
    file: c.file,
    name: course.name,
    km: +(course.points[course.points.length - 1].dist - course.points[0].dist).toFixed(3),
    points: course.points.length,
    coursePoints: course.coursePoints?.length ?? 0,
    breaks: course.breaks?.length ?? 0,
    speedKmh,
    bytes: {
      fit: fit.length,
      fitNoTime: fitNoTime.length,
      gpx: Buffer.byteLength(gpx),
      tcx: Buffer.byteLength(tcx),
    },
  };
  manifest.push(entry);
  console.log(JSON.stringify(entry));
}
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
