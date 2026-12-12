/**
 * A recorded breadcrumb as GPX 1.1: one track, one segment, each point with
 * its elevation and time when the fix had them. Pure, so it is tested without
 * a file system; `breadcrumb-export.ts` writes it out and opens the share sheet.
 *
 * The times stay in: the file is for the hiker (retracing, a log, an import
 * into another app), and it only leaves the phone when they send it somewhere.
 */

import { escapeXml } from '@lib/gpx-parser';

export interface GpxTrackPoint {
  lat: number;
  lon: number;
  ele: number | null;
  /** Epoch milliseconds. */
  time: number;
}

export interface BreadcrumbGpxInput {
  name: string;
  /** A line for `<desc>` (the trail it was recorded on, how it started). */
  description?: string;
  points: readonly GpxTrackPoint[];
}

function coord(n: number): string {
  // ~1 cm: more than any phone fix carries, without float noise.
  return n.toFixed(7);
}

export function breadcrumbToGpx(input: BreadcrumbGpxInput): string {
  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<gpx version="1.1" creator="Tracknotes" xmlns="http://www.topografix.com/GPX/1/1">');
  lines.push('  <trk>');
  lines.push(`    <name>${escapeXml(input.name)}</name>`);
  if (input.description) lines.push(`    <desc>${escapeXml(input.description)}</desc>`);
  lines.push('    <trkseg>');
  for (const p of input.points) {
    const inner: string[] = [];
    if (p.ele != null && Number.isFinite(p.ele)) inner.push(`<ele>${p.ele.toFixed(1)}</ele>`);
    if (Number.isFinite(p.time)) inner.push(`<time>${new Date(p.time).toISOString()}</time>`);
    lines.push(
      `      <trkpt lat="${coord(p.lat)}" lon="${coord(p.lon)}">${inner.join('')}</trkpt>`,
    );
  }
  lines.push('    </trkseg>');
  lines.push('  </trk>');
  lines.push('</gpx>');
  return `${lines.join('\n')}\n`;
}

/** A file name for a breadcrumb export: `breadcrumb-<slug>-<date>.gpx`. */
export function breadcrumbFileName(name: string, startedAt: number): string {
  const slug = String(name ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  const date = Number.isFinite(startedAt) ? new Date(startedAt).toISOString().slice(0, 10) : '';
  return `${['breadcrumb', slug, date].filter(Boolean).join('-')}.gpx`;
}
