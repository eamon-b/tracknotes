/**
 * A recorded breadcrumb, out of the database and into a GPX file in the app's
 * cache: for the share sheet (Export GPX), or for the import screen (Save as a
 * guide, which makes it an imported guide like any picked GPX, and so one the
 * hiker can then share to the community from that guide).
 *
 * Nothing leaves the phone here: the share sheet is the hiker's choice of
 * where it goes.
 */

import * as Sharing from 'expo-sharing';
import { Directory, File, Paths } from 'expo-file-system';
import { getDatabase } from '../../db/database';
import * as repo from '../../db/breadcrumbs-repo';
import { breadcrumbFileName, breadcrumbToGpx } from './breadcrumb-gpx';

function exportDir(): Directory {
  return new Directory(Paths.cache, 'breadcrumb-export');
}

const TRIGGER_TEXT: Record<repo.BreadcrumbTrigger, string> = {
  manual: 'started with Record from here',
  'off-trail': 'started automatically on leaving the trail',
  'off-track-section': 'started automatically in a marked off-track section',
};

/** Build the GPX for a stored track; null when it is gone or has no points. */
export async function buildTrackGpx(
  trackId: string,
): Promise<{ fileName: string; contents: string } | null> {
  const db = await getDatabase();
  const track = await repo.getTrack(db, trackId);
  if (!track) return null;
  const points = await repo.getTrackPoints(db, trackId);
  if (points.length < 2) return null;
  const startedMs = Date.parse(track.startedAt);
  const contents = breadcrumbToGpx({
    name: track.name,
    description: [
      'Breadcrumb recorded with Tracknotes',
      track.trailName ? `on ${track.trailName}` : null,
      TRIGGER_TEXT[track.trigger],
    ]
      .filter(Boolean)
      .join(', '),
    points: points.map((p) => ({ lat: p.lat, lon: p.lon, ele: p.ele, time: p.timeMs })),
  });
  return { fileName: breadcrumbFileName(track.trailName ?? track.name, startedMs), contents };
}

/** Write the export file (replacing the last one); returns its URI. */
export function writeBreadcrumbFile(fileName: string, contents: string): string {
  const dir = exportDir();
  if (dir.exists) dir.delete();
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, fileName);
  file.writeSync(contents);
  return file.uri;
}

/** Remove the last export file, if any. */
export function deleteBreadcrumbExportFile(): void {
  const dir = exportDir();
  if (dir.exists) dir.delete();
}

/** Export a track as GPX through the share sheet. */
export async function shareTrackGpx(trackId: string): Promise<void> {
  const built = await buildTrackGpx(trackId);
  if (!built) throw new Error('This track has too few points to export.');
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error('Sharing is not available on this device');
  }
  const uri = writeBreadcrumbFile(built.fileName, built.contents);
  await Sharing.shareAsync(uri, {
    mimeType: 'application/gpx+xml',
    UTI: 'com.topografix.gpx',
    dialogTitle: 'Share breadcrumb as GPX',
  });
}

/** Write a track as GPX for the import screen; returns what it is pushed with. */
export async function trackFileForImport(
  trackId: string,
): Promise<{ uri: string; fileName: string }> {
  const built = await buildTrackGpx(trackId);
  if (!built) throw new Error('This track has too few points to make a guide.');
  return { uri: writeBreadcrumbFile(built.fileName, built.contents), fileName: built.fileName };
}
