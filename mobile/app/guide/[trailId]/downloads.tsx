/**
 * Offline maps screen — download / cancel / delete a guide's map tiles.
 *
 * Download state comes from the downloads store (which wraps the filesystem
 * tile manager). The tile base URL is read from EXPO_PUBLIC_TILE_BASE_URL and
 * passed into the store — services never read env themselves.
 *
 * The screen never assumes the guide owns a pack. `offline-pack-resolver`
 * decides which tile directory this guide actually maps to: its own for a
 * bundled trail, a *borrowed* bundled pack for an import whose track sits
 * inside one's coverage, or none at all. Everything below — the store key, the
 * on-disk size, the update check, download / cancel / delete — is driven by
 * that resolved pack id rather than by the route's trailId, so borrowing is a
 * single substitution and an uncovered import disables the actions instead of
 * requesting a pack the server has never heard of.
 *
 * An import or community route outside every bundled pack gets a **corridor
 * pack** instead (`plan.corridor`): built on the phone from the tiles along the
 * route (`services/corridor-pack`), under the guide's own id. How far either
 * side of the route it covers is the hiker's call — a chip row whose initial
 * value is visible and editable (the width of the pack on disk, else
 * {@link INITIAL_CORRIDOR_KM}), with the tile count it comes to shown before
 * anything is fetched. The width is recorded in the pack's manifest, on this
 * device only. Its "update" is the route having changed since the pack was
 * built (the manifest's `sourceVersion` against the route's fingerprint now) —
 * never a request to the pack bucket.
 *
 * An interrupted build only resumes for the corridor it was started for: any
 * other width, or a changed route, starts afresh and discards its tiles. So
 * while one is on disk the chips default to its width, "Resume" is offered only
 * when the chosen width and the route still match it, and any other choice says
 * plainly what it will throw away.
 *
 * A bundled or catalog trail's download also fetches its full-resolution track
 * file (`services/track-file`), which a GPX or watch export is written from, so
 * a hiker who prepared for no signal has it; Delete removes it with the maps,
 * and removes it alone ("Delete track") when an export fetched it and there is
 * no pack. Download also records that the hiker wants the track
 * (`wantTrackFile`), so one that is not published for this copy of the trail
 * yet is fetched when it is; Delete clears that.
 * It is small beside a tile pack, has no progress of its own, and a failure
 * leaves the maps download as it was: the line under the size says whether the
 * track is on the phone.
 *
 * A pack from the bucket (not a corridor one) says what it weighs before the
 * hiker spends data on it, and how much room the phone has; one interrupted part
 * way says how much of it is kept, and "Resume download" carries on from there.
 * Delete asks first: with no signal the maps cannot be fetched again. While
 * anything here downloads the screen stays awake, because the download stops
 * with the app.
 *
 * A guide with NZ Topo50 section packs (Te Araroa: one per island) lists them
 * below, each optional and with its own actions (`features/guide/Topo50Packs`).
 */

import { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { nzTopo50Packs } from '@lib/nz-topo50';
import { useTheme } from '../../../src/theme';
import { radii, spacing, touchTarget, typography } from '../../../src/tokens';
import { ScreenScrollView } from '../../../src/navigation/ScreenScrollView';
import { ChoiceChips } from '../../../src/features/community/CommunityUi';
import { corridorResume } from '../../../src/features/guide/corridor-resume';
import { useGuide } from '../../../src/features/guide/GuideContext';
import { useTrailTitle } from '../../../src/features/guide/use-trail-title';
import { formatBytes } from '../../../src/features/guide/topo50-pack-card';
import { Topo50Packs } from '../../../src/features/guide/Topo50Packs';
import {
  hasCorridorProgress,
  planCorridor,
  readCorridorProgress,
  readCorridorRecord,
  tooLargeMessage,
} from '../../../src/services/corridor-pack';
import {
  CORRIDOR_TILE_URLS,
  CORRIDOR_TILES_CONFIGURED,
  offlinePackPlan,
  resolveOfflinePack,
} from '../../../src/services/offline-pack-resolver';
import { tileManager } from '../../../src/services/tile-manager';
import {
  deleteTrackFile,
  downloadTrackFile,
  isTrackFileWanted,
  trackFileOnDisk,
  trackFileStatus,
  wantTrackFile,
} from '../../../src/services/track-file';
import { useTrackFileDownloading, useTrackFileStatus } from '../../../src/hooks/useTrackFileStatus';
import { useDownloadsStore, type TrailDownload } from '../../../src/state/downloads-store';

const TILE_BASE_URL = process.env.EXPO_PUBLIC_TILE_BASE_URL ?? '';

/** Corridor widths offered, in km either side of the route. */
const CORRIDOR_WIDTH_CHOICES_KM = [2, 5, 10, 20] as const;
/** The chip selected before the hiker picks one, when no pack is on disk yet. */
const INITIAL_CORRIDOR_KM = 5;

const KEEP_AWAKE_TAG = 'tracknotes-map-download';

const IDLE: TrailDownload = { state: 'absent', downloading: false, progress: 0 };

export default function DownloadsScreen() {
  const { colors } = useTheme();
  const { trailId } = useLocalSearchParams<{ trailId: string }>();
  // The corridor is planned and fingerprinted from the stored (NOBO) trail: the
  // direction-applied one reverses its points, so flipping direction read as
  // "route changed" and threw away an interrupted download.
  const { trail, baseTrail } = useGuide();
  const title = useTrailTitle(trailId, trailId);
  const topo50Sections = useMemo(() => nzTopo50Packs(trailId), [trailId]);

  // Which pack this guide maps to (its own, a borrowed bundled one, or none).
  const plan = useMemo(
    () => offlinePackPlan(resolveOfflinePack(trailId, trail), trailId),
    [trailId, trail],
  );
  const packTrailId = plan.packTrailId;

  const download =
    useDownloadsStore((s) => (packTrailId ? s.byTrail[packTrailId] : undefined)) ?? IDLE;
  const startDownload = useDownloadsStore((s) => s.startDownload);
  const startCorridorDownload = useDownloadsStore((s) => s.startCorridorDownload);
  const cancel = useDownloadsStore((s) => s.cancel);
  const deleteTiles = useDownloadsStore((s) => s.deleteTiles);
  const refreshStatus = useDownloadsStore((s) => s.refreshStatus);
  const checkForUpdates = useDownloadsStore((s) => s.checkForUpdates);
  const loadRemoteSizes = useDownloadsStore((s) => s.loadRemoteSizes);
  const anyDownloading = useDownloadsStore(
    (s) =>
      download.downloading || topo50Sections.some((pack) => s.byTrail[pack.packId]?.downloading),
  );

  // Once the phone sleeps the app is suspended and the download with it.
  useEffect(() => {
    if (!anyDownloading) return;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      void deactivateKeepAwake(KEEP_AWAKE_TAG);
    };
  }, [anyDownloading]);

  // Re-derive the store's on-disk state on open and whenever it moves. This is
  // the only part of the pair that belongs in an effect: it writes to an
  // external store, it doesn't set local state.
  useEffect(() => {
    if (packTrailId) refreshStatus(packTrailId);
  }, [packTrailId, refreshStatus, download.state]);

  // On-disk size, re-read whenever the download state changes. Derived rather
  // than held in state: `getTrailStatus` is a handful of file stats, and the
  // download state is exactly what makes the previous answer stale. `absent`
  // means no pack file exists, so it short-circuits the stat calls.
  const sizeBytes = useMemo(
    () =>
      packTrailId && download.state !== 'absent'
        ? tileManager.getTrailStatus(packTrailId).totalSizeBytes
        : 0,
    [packTrailId, download.state],
  );

  // What an interrupted download left: re-read when one ends or the pack is
  // deleted (either replaces `download`), not on progress ticks.
  const keptBytes = useMemo(
    () =>
      packTrailId && !plan.corridor && !download.downloading
        ? tileManager.getKeptDownloadBytes(packTrailId)
        : 0,
    [packTrailId, plan.corridor, download],
  );

  // --- Corridor packs -------------------------------------------------------
  // What is on disk now: re-read whenever a build starts or ends (`downloading`
  // flips; a rebuild over a complete pack leaves `state` as it was) or the pack
  // is deleted (`state` goes to absent) — not on every progress tick, which
  // would read the manifest from disk a few times a second.
  const record = useMemo(
    () => (plan.corridor && packTrailId ? readCorridorRecord(packTrailId) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- these move the disk
    [plan.corridor, packTrailId, download.state, download.downloading],
  );
  const interrupted = useMemo(
    () =>
      plan.corridor && packTrailId != null && !download.downloading
        ? hasCorridorProgress(packTrailId)
        : false,
    [plan.corridor, packTrailId, download],
  );
  // Which corridor the interrupted build's tiles are for (null when unknown).
  const progress = useMemo(
    () => (interrupted && packTrailId ? readCorridorProgress(packTrailId) : null),
    [interrupted, packTrailId],
  );
  // The hiker's pick; until they make one, the interrupted build's width (so
  // the default resumes it), else the pack's own, else the initial.
  const [pickedKm, setPickedKm] = useState<number | null>(null);
  const bufferKm = pickedKm ?? progress?.bufferKm ?? record?.bufferKm ?? INITIAL_CORRIDOR_KM;
  const corridor = useMemo(
    () => (plan.corridor ? planCorridor(baseTrail, bufferKm) : null),
    [plan.corridor, baseTrail, bufferKm],
  );
  // Only the same width over the same route picks up the interrupted tiles.
  const resume = corridor
    ? corridorResume(interrupted, progress, bufferKm, corridor.sourceVersion)
    : null;
  const resumable = resume?.resumable ?? false;
  const routeChanged =
    record != null && corridor != null && record.sourceVersion !== corridor.sourceVersion;
  const widthChanged = record != null && record.bufferKm !== bufferKm;

  const missingBaseUrl = plan.corridor ? !CORRIDOR_TILES_CONFIGURED : TILE_BASE_URL.length === 0;
  const canDownload =
    plan.packAvailable &&
    !missingBaseUrl &&
    packTrailId != null &&
    (!plan.corridor || (corridor != null && !corridor.tooLarge));

  // The guide's own full-resolution track (never a borrowed pack's trail).
  const track = useTrackFileStatus(trailId);
  const trackDownloading = useTrackFileDownloading(trailId);
  const [trackError, setTrackError] = useState(false);
  // Any version of it on disk: one kept for an earlier copy counts, for Delete.
  const trackOnDisk = useMemo(
    () => track.state === 'cached' || trackFileOnDisk(trailId),
    [track, trailId],
  );
  // Read on every render: it is in memory, and the store's revision moves with it.
  const trackWanted = isTrackFileWanted(trailId);
  const fetchTrack = () => {
    // Recorded whether or not there is one to fetch now: the app fetches it
    // when the published data catches up with this copy of the trail.
    wantTrackFile(trailId);
    if (trackFileStatus(trailId).state !== 'available') return;
    setTrackError(false);
    downloadTrackFile(trailId).catch((err) => {
      console.warn(`[downloads] track file of ${trailId} failed`, err);
      setTrackError(true);
    });
  };
  const trackText =
    track.state === 'unavailable'
      ? track.reason === 'no-track' && trackWanted
        ? 'Full-resolution track for exports: not published for this version of the guide yet. It downloads when it is.'
        : null
      : track.state === 'cached'
        ? `Full-resolution track for exports: on device (${formatBytes(track.bytes)})`
        : trackDownloading
          ? 'Full-resolution track for exports: downloading…'
          : trackError
            ? "Full-resolution track for exports: couldn't download. The next download tries again."
            : `Full-resolution track for exports: not on device (${formatBytes(track.bytes)}), downloads with the maps`;

  // Something of the maps is on the phone to delete. The track can be there
  // without it (fetched by an export), and is then offered for deletion alone.
  const hasPack =
    packTrailId != null &&
    (download.state === 'complete' || download.state === 'partial' || interrupted || keptBytes > 0);

  const onDownload = () => {
    if (!packTrailId) return;
    fetchTrack();
    if (plan.corridor) {
      void startCorridorDownload(packTrailId, baseTrail, {
        bufferKm,
        ...CORRIDOR_TILE_URLS,
        name: title,
      });
    } else {
      void startDownload(packTrailId, TILE_BASE_URL);
    }
  };

  // Ask the server whether a newer pack exists — on open, and again once a
  // download finishes so the badge is re-derived rather than guessed. The store
  // ignores anything that isn't a complete pack and swallows network failures,
  // so this is a no-op when there is nothing to say.
  // A corridor pack is never asked about: it has no server manifest.
  useEffect(() => {
    if (missingBaseUrl || !packTrailId || plan.corridor) return;
    void checkForUpdates([packTrailId], TILE_BASE_URL);
  }, [
    packTrailId,
    checkForUpdates,
    missingBaseUrl,
    plan.corridor,
    download.state,
    download.downloading,
  ]);

  // The pack's size, to quote before it is downloaded; again when the state
  // moves, since a delete clears the entry it is kept in.
  useEffect(() => {
    if (missingBaseUrl || !packTrailId || plan.corridor) return;
    void loadRemoteSizes([packTrailId], TILE_BASE_URL);
  }, [packTrailId, loadRemoteSizes, missingBaseUrl, plan.corridor, download.state]);

  const updateAvailable =
    !!download.updateAvailable && download.state === 'complete' && !download.downloading;

  // Read when the pack's state moves, which is when the answer changes.
  const freeBytes = useMemo(
    () => (download.downloading ? null : tileManager.getFreeSpaceBytes()),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a download or delete moves the disk
    [download.state, download.downloading],
  );
  const toFetch = download.downloading || (download.state === 'complete' && !updateAvailable);
  const sizeText =
    !toFetch && !plan.corridor && download.remoteSizeBytes
      ? `Download size: ${updateAvailable || keptBytes > 0 ? 'up to' : 'about'} ${formatBytes(download.remoteSizeBytes)}` +
        (freeBytes != null ? ` · ${formatBytes(freeBytes)} free on this phone` : '')
      : null;

  const deletePack = (id: string) => {
    const size = sizeBytes > 0 ? ` (${formatBytes(sizeBytes)})` : '';
    const shared =
      id === trailId ? '' : ' They belong to another guide, which will lose them as well.';
    Alert.alert(
      'Delete offline maps?',
      `The offline maps${size} will be removed from this phone.${shared} ` +
        'You need a connection to download them again.',
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            deleteTiles(id);
            deleteTrackFile(trailId);
          },
        },
      ],
    );
  };

  const statusText = useMemo(() => {
    if (!plan.packAvailable) return 'Offline maps unavailable';
    if (download.downloading) {
      const pct = Math.round(download.progress * 100);
      if (plan.corridor && download.tilesTotal) {
        return `Downloading… ${pct}% (${download.tilesDone ?? 0} of ${download.tilesTotal} tiles)`;
      }
      return `Downloading… ${pct}%`;
    }
    if (download.error) return `Download failed. ${download.error}`;
    switch (download.state) {
      case 'complete':
        return 'Offline maps ready';
      case 'partial':
        return 'Partial download — re-download to finish';
      default:
        if (keptBytes > 0) return 'Download interrupted';
        if (!interrupted) return 'Not downloaded';
        return progress
          ? `Download at ${progress.bufferKm} km interrupted — resume to finish`
          : 'Download interrupted';
    }
  }, [download, plan.packAvailable, plan.corridor, interrupted, progress, keptBytes]);

  const actionLabel = plan.corridor
    ? resumable
      ? 'Resume download'
      : download.state === 'complete'
        ? widthChanged
          ? `Rebuild at ${bufferKm} km`
          : 'Rebuild'
        : 'Download'
    : keptBytes > 0
      ? 'Resume download'
      : updateAvailable
        ? 'Update'
        : download.state === 'complete'
          ? 'Re-download'
          : 'Download';

  return (
    <ScreenScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.container}
    >
      <View
        style={[
          styles.panel,
          { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
        ]}
      >
        <Text style={[styles.title, { color: colors.textPrimary }]}>{title}</Text>
        {/* Spoken when it changes, but not for every percent of a download. */}
        <Text
          style={[styles.status, { color: colors.textSecondary }]}
          accessibilityLiveRegion={download.downloading ? 'none' : 'polite'}
        >
          {statusText}
        </Text>
        {plan.note && (
          <Text style={[styles.meta, { color: colors.textSecondary }]}>{plan.note}</Text>
        )}
        {updateAvailable && (
          <Text
            style={[
              styles.badge,
              { color: colors.downloadActive, borderColor: colors.downloadActive },
            ]}
          >
            Update available{download.remoteVersion ? ` (${download.remoteVersion})` : ''}
          </Text>
        )}
        {routeChanged && !download.downloading && (
          <Text
            style={[
              styles.badge,
              { color: colors.downloadActive, borderColor: colors.downloadActive },
            ]}
          >
            Route changed since this map was built — rebuild to match it
          </Text>
        )}
        {sizeBytes > 0 && (
          <Text style={[styles.meta, { color: colors.textSecondary }]}>
            On device: {formatBytes(sizeBytes)}
            {record ? ` · ${record.bufferKm} km either side` : ''}
          </Text>
        )}
        {sizeText && <Text style={[styles.meta, { color: colors.textSecondary }]}>{sizeText}</Text>}
        {keptBytes > 0 && (
          <Text style={[styles.meta, { color: colors.textSecondary }]}>
            {formatBytes(keptBytes)} of an interrupted download is kept. The next one carries on
            from there.
          </Text>
        )}
        {trackText && (
          <Text style={[styles.meta, { color: colors.textSecondary }]}>{trackText}</Text>
        )}
        {record && !record.contours && (
          <Text style={[styles.meta, { color: colors.textSecondary }]}>
            No contour lines were available along this route, so this map has none.
          </Text>
        )}

        {download.downloading && (
          <>
            <View
              style={[styles.progressTrack, { backgroundColor: colors.surface }]}
              accessible
              accessibilityRole="progressbar"
              accessibilityLabel="Offline maps download"
              accessibilityValue={{ min: 0, max: 100, now: Math.round(download.progress * 100) }}
            >
              <View
                style={[
                  styles.progressFill,
                  {
                    backgroundColor: colors.downloadActive,
                    width: `${Math.round(download.progress * 100)}%`,
                  },
                ]}
              />
            </View>
            <Text style={[styles.meta, { color: colors.textSecondary }]}>
              Keep the app open until it finishes. The screen stays on while you are on this page.
            </Text>
          </>
        )}
      </View>

      {plan.corridor && corridor && (
        <View
          style={[
            styles.panel,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
          ]}
        >
          <Text style={[styles.status, { color: colors.textPrimary }]}>
            Cover how far either side of the route?
          </Text>
          <ChoiceChips
            accessibilityLabel="Distance either side of the route"
            choices={CORRIDOR_WIDTH_CHOICES_KM.map((km) => ({
              value: String(km),
              label: `${km} km`,
            }))}
            selected={String(bufferKm)}
            onSelect={(value) => {
              if (!download.downloading) setPickedKm(Number(value));
            }}
          />
          <Text style={[styles.meta, { color: colors.textSecondary }]}>
            {corridor.totalTiles.toLocaleString('en')} map tiles to fetch at {bufferKm} km either
            side. A wider corridor shows more around the route and takes more space.
          </Text>
          {resume?.warning && !download.downloading && (
            <Text style={[styles.warning, { color: colors.warning }]}>{resume.warning}</Text>
          )}
          {corridor.tooLarge && (
            <Text style={[styles.warning, { color: colors.warning }]}>
              {tooLargeMessage(corridor.totalTiles)}
            </Text>
          )}
        </View>
      )}

      {missingBaseUrl && plan.packAvailable && (
        <Text style={[styles.warning, { color: colors.warning }]}>
          {plan.corridor
            ? 'EXPO_PUBLIC_BASEMAP_TILE_URL or EXPO_PUBLIC_CONTOUR_TILE_URL'
            : 'EXPO_PUBLIC_TILE_BASE_URL'}{' '}
          is not set — downloads are disabled.
        </Text>
      )}

      <View style={styles.actions}>
        {download.downloading && packTrailId ? (
          <ActionButton label="Cancel" variant="danger" onPress={() => cancel(packTrailId)} />
        ) : (
          <ActionButton
            label={actionLabel}
            variant="accent"
            disabled={!canDownload}
            onPress={onDownload}
          />
        )}

        {(hasPack || trackOnDisk) && !download.downloading && (
          <ActionButton
            label={hasPack ? 'Delete' : 'Delete track'}
            variant="danger"
            onPress={() => {
              if (hasPack && packTrailId) deletePack(packTrailId);
              else deleteTrackFile(trailId);
            }}
          />
        )}
      </View>

      {topo50Sections.length > 0 && (
        <Topo50Packs sections={topo50Sections} baseUrl={TILE_BASE_URL} />
      )}
    </ScreenScrollView>
  );
}

function ActionButton({
  label,
  variant,
  onPress,
  disabled,
}: {
  label: string;
  variant: 'accent' | 'danger';
  onPress: () => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const bg = variant === 'accent' ? colors.accent : colors.danger;
  const fg = variant === 'accent' ? colors.accentText : colors.dangerText;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      style={[styles.button, { backgroundColor: bg }, disabled && styles.buttonDisabled]}
    >
      <Text style={[styles.buttonLabel, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    padding: spacing.lg,
    gap: spacing.lg,
  },
  panel: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  title: {
    ...typography.displaySmall,
  },
  status: {
    ...typography.body,
  },
  meta: {
    ...typography.caption,
  },
  badge: {
    ...typography.caption,
    alignSelf: 'flex-start',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.full,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  progressTrack: {
    height: spacing.sm,
    borderRadius: radii.full,
    overflow: 'hidden',
    marginTop: spacing.sm,
  },
  progressFill: {
    height: '100%',
    borderRadius: radii.full,
  },
  warning: {
    ...typography.bodySmall,
  },
  actions: {
    gap: spacing.md,
  },
  button: {
    minHeight: touchTarget.field,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    paddingHorizontal: spacing.lg,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  buttonLabel: {
    ...typography.body,
    fontWeight: '600',
  },
});
