/**
 * What an NZ Topo50 section card on the Offline maps screen says and offers:
 * pure, so the screen's states are tested without rendering it.
 *
 * The packs are optional extras beside the trail's vector pack (`@lib/nz-topo50`
 * `nzTopo50Packs`): each has its own Download / Cancel / Delete / Update.
 */
import type { NzTopo50SectionPack } from '@lib/nz-topo50';
import type { TrailDownload } from '../../state/downloads-store';

/** Bytes as the Offline maps screen shows them ("12.3 MB", "1.4 GB"). */
export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  return `${mb.toFixed(1)} MB`;
}

/** A size to quote before downloading: whole megabytes, "~430 MB". */
export function approxSize(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `~${(mb / 1024).toFixed(1)} GB`;
  return `~${Math.max(1, Math.round(mb))} MB`;
}

export interface Topo50CardModel {
  /** "NZ Topo50 — North Island (~430 MB)". */
  title: string;
  status: string;
  /** "Update available (2027-03-01)", when the server has a newer pack. */
  updateBadge?: string;
  /** "On device: 431.0 MB", when any of the pack is on the phone. */
  onDevice?: string;
  /** 0..1 while downloading, else null. */
  progress: number | null;
  /** The main button: start (or update, or repeat) a download, or cancel one. */
  primary: { action: 'download' | 'cancel'; label: string; disabled: boolean };
  /** Whether to offer Delete. */
  canDelete: boolean;
}

/**
 * The card for one section, from its download state. `configured` is false
 * when the app has no pack host (`EXPO_PUBLIC_TILE_BASE_URL`); `sizeOnDisk` is
 * the bytes on the phone (the tile manager's status); `keptBytes` what an
 * interrupted download left for the next one, which Delete also clears.
 */
export function topo50CardModel(
  section: Pick<NzTopo50SectionPack, 'name' | 'approxBytes'>,
  download: TrailDownload,
  options: { configured: boolean; sizeOnDisk: number; keptBytes?: number },
): Topo50CardModel {
  const size = download.remoteSizeBytes ?? section.approxBytes;
  const title = `NZ Topo50 — ${section.name} (${approxSize(size)})`;
  const update =
    !!download.updateAvailable && download.state === 'complete' && !download.downloading;

  const keptBytes = download.downloading ? 0 : (options.keptBytes ?? 0);

  let status: string;
  if (download.downloading) status = `Downloading… ${Math.round(download.progress * 100)}%`;
  else if (download.error) status = `Error: ${download.error}`;
  else if (download.state === 'complete') status = 'Downloaded';
  else if (download.state === 'partial') status = 'Partial download — download again to finish';
  else status = keptBytes > 0 ? 'Download interrupted' : 'Not downloaded';

  const primary: Topo50CardModel['primary'] = download.downloading
    ? { action: 'cancel', label: 'Cancel', disabled: false }
    : {
        action: 'download',
        label:
          keptBytes > 0
            ? 'Resume download'
            : update
              ? 'Update'
              : download.state === 'complete'
                ? 'Re-download'
                : 'Download',
        disabled: !options.configured,
      };

  return {
    title,
    status,
    updateBadge: update
      ? `Update available${download.remoteVersion ? ` (${download.remoteVersion})` : ''}`
      : undefined,
    onDevice:
      options.sizeOnDisk > 0 && download.state !== 'absent'
        ? `On device: ${formatBytes(options.sizeOnDisk)}`
        : keptBytes > 0
          ? `${formatBytes(keptBytes)} of an interrupted download is kept`
          : undefined,
    progress: download.downloading ? download.progress : null,
    primary,
    canDelete:
      !download.downloading &&
      (download.state === 'complete' || download.state === 'partial' || keptBytes > 0),
  };
}
