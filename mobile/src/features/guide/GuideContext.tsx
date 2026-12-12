/**
 * Guide context — one loaded trail, shared by every screen in the
 * `guide/[trailId]` navigator subtree.
 *
 * Design decision: a React context (not a zustand store). The active guide's
 * heavy trail JSON is scoped to the lifetime of the guide navigator — it does
 * not need to be global or persisted, and it should be dropped from memory when
 * you leave the guide. A context keyed to the route param is the natural fit;
 * only ONE guide's full JSON is ever held at a time.
 *
 * Loading is asynchronous, because an imported trail's JSON — and a newer
 * downloaded copy of a bundled one — is a file on disk (`loadTrail`). A bundled
 * trail with no newer download still resolves synchronously from the Metro
 * require() map, so it never renders a spinner frame. A trail only the R2
 * catalog knows about is downloaded the first time it is opened, behind the
 * same spinner, with a retry when that fails — and so is a community route
 * (`c_…`), from its public URL. A community route the server says is no longer
 * shared (a 404) gets its own state, "This route is no longer shared", with no
 * retry — trying again cannot bring it back — and the community list is
 * refreshed at once so My Guides stops offering it. Crucially the spinner is
 * rendered **instead of `children`**: the context value is therefore never
 * partially loaded, `trail` stays non-null, and no consumer
 * (`useGuidePosition`, the panes, the plan screen) has to learn about loading.
 * An id that resolves to nothing keeps the "not found" empty state.
 *
 * The provider re-applies direction (from the settings store) whenever it
 * changes, re-reversing the trail as needed.
 *
 * Newer data for an open guide. The guide keeps the copy it opened with, even
 * when a newer one downloads in the background: changing the data under a
 * hiker mid-hike could move the waypoint they are reading or drop the screen
 * they are on. Instead the provider remembers which copy it opened
 * (`trailDataVersion`, the md5) and, when the installed copy moves past it,
 * reports `dataUpdate.available`; the guide home shows a banner whose Reload
 * swaps the new copy in **without** the spinner, so the navigator and its
 * screens stay mounted. Plans and positions are km along the route and
 * waypoint ids are stable, so nothing the hiker saved depends on the old copy.
 * Imports and community routes never update this way (no background download
 * replaces them), so their version is null and no banner shows.
 */

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../theme';
import { radii, spacing, typography } from '../../tokens';
import { getTrailJson, loadTrail, type TrailJson } from '../../services/trail-loader';
import {
  ensureTrailDownloaded,
  trailDataUpdatedAt,
  trailDataVersion,
} from '../../services/trail-data-updates';
import { useTrailDataStore } from '../../state/trail-data-store';
import { isCatalogTrailId } from '../../services/trail-catalog';
import {
  CommunityRouteTakenDownError,
  ensureCommunityRouteDownloaded,
  refreshCommunityRoutes,
} from '../../services/community-routes';
import { isCommunityRouteId } from '@lib/community-types';
import { selectDirection, useSettingsStore, type Direction } from '../../state/settings-store';
import { selectUserWaypoints, useUserWaypointsStore } from '../../state/user-waypoints-store';
import { placeUserWaypoints } from '@lib/user-waypoints';
import { resolveGuideTrail } from './guide-trail';

export interface GuideContextValue {
  trailId: string;
  /** Trail with the current direction applied. */
  trail: TrailJson;
  /**
   * The trail as stored (NOBO). For what has to work in the data's own km —
   * the planner splices a plan's alternates into it (`plan/use-plan-route`).
   */
  baseTrail: TrailJson;
  direction: Direction;
  /**
   * When the copy the guide shows was published (`trailDataUpdatedAt`); null
   * for an import or community route. A plan is saved against it.
   */
  dataUpdatedAt: string | null;
  /**
   * The md5 of the copy the guide shows (`trailDataVersion` when it was read);
   * null for an import or community route. It stays the older copy's after an
   * update lands, until Reload — so anything paired with a copy by md5 (the
   * full-resolution track, `services/track-file`) is asked for by this.
   */
  dataVersion: string | null;
  /** A newer copy of this trail is on the phone than the one the guide shows. */
  dataUpdate: GuideDataUpdate;
  /**
   * Re-read the trail from disk, keeping every screen mounted — after the
   * phone itself changed the file (the OSM POI search on an import). The same
   * read as `dataUpdate.reload`.
   */
  reloadTrail: () => void;
}

export interface GuideDataUpdate {
  /** True while the installed copy is newer than the one shown. */
  available: boolean;
  /** The installed copy's md5, so a dismissal can be scoped to it. */
  version: string | null;
  /** A reload is reading the new copy. */
  reloading: boolean;
  /** Swap the newer copy in, keeping every screen mounted. */
  reload: () => void;
}

const GuideContext = createContext<GuideContextValue | null>(null);

export function GuideProvider({
  trailId,
  children,
}: {
  trailId: string;
  children: React.ReactNode;
}) {
  // Read together, synchronously: a bundled hit means no download is active,
  // so the version is the bundle's.
  const { bundled, bundledVersion, bundledDataUpdatedAt } = useMemo(
    () => ({
      bundled: getTrailJson(trailId),
      bundledVersion: trailDataVersion(trailId),
      bundledDataUpdatedAt: trailDataUpdatedAt(trailId),
    }),
    [trailId],
  );
  // The async result carries the id it belongs to. That is what makes a read
  // still in flight when the route param changes harmless: its result fails the
  // `=== trailId` check below and is ignored, so the screen falls back to the
  // spinner rather than briefly showing the previous trail.
  const [loaded, setLoaded] = useState<{
    id: string;
    trail: TrailJson | null;
    /** `trailDataVersion` when the read started. */
    version: string | null;
    /** `trailDataUpdatedAt` when the read started, taken with `version`. */
    dataUpdatedAt: string | null;
    error?: string;
    /** A community route the server says is no longer shared. */
    takenDown?: boolean;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Tagged with its trail id, like `loaded`: a download cancelled by a route
  // change must not label the next trail's spinner.
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const downloading = downloadingId === trailId;

  useEffect(() => {
    if (bundled) return;
    let cancelled = false;
    // A read that throws is indistinguishable from a missing file to the user:
    // the guide cannot be opened either way.
    // The version is taken before the read: a download landing mid-read can
    // then only cause a needless Reload offer, never a missed one.
    let version: string | null = null;
    let dataUpdatedAt: string | null = null;
    const read = () => {
      version = trailDataVersion(trailId);
      dataUpdatedAt = trailDataUpdatedAt(trailId);
      return loadTrail(trailId).catch(() => null);
    };
    (async () => {
      const trail = await read();
      if (trail) return trail;
      // A community route another hiker shared: fetched from its public URL
      // the first time it is opened (`services/community-routes`).
      if (isCommunityRouteId(trailId)) {
        if (!cancelled) setDownloadingId(trailId);
        return (await ensureCommunityRouteDownloaded(trailId)) ? read() : null;
      }
      // Not on the device: a trail published after this build was made is
      // fetched now. Imported ids are never asked for — they exist nowhere else.
      if (!isCatalogTrailId(trailId)) return trail;
      if (!cancelled) setDownloadingId(trailId);
      return (await ensureTrailDownloaded(trailId)) ? read() : null;
    })()
      .then((trail) => {
        if (!cancelled) setLoaded({ id: trailId, trail, version, dataUpdatedAt });
      })
      .catch((err: unknown) => {
        if (err instanceof CommunityRouteTakenDownError) {
          // Past the 30-minute throttle: the cached list still offers it.
          void refreshCommunityRoutes({ force: true });
          if (!cancelled) {
            setLoaded({
              id: trailId,
              trail: null,
              version: null,
              dataUpdatedAt: null,
              takenDown: true,
            });
          }
          return;
        }
        // Only the download can throw here (usually: offline); it gets a retry.
        if (!cancelled) {
          setLoaded({
            id: trailId,
            trail: null,
            version: null,
            dataUpdatedAt: null,
            error: err instanceof Error ? err.message : 'The download failed.',
          });
        }
      })
      .finally(() => {
        if (!cancelled) setDownloadingId(null);
      });
    return () => {
      cancelled = true;
    };
  }, [bundled, trailId, attempt]);

  const retry = useCallback(() => {
    setLoaded(null);
    setAttempt((n) => n + 1);
  }, []);

  // A reloaded copy, tagged with its trail id like `loaded`. It wins over the
  // first read, and the spinner is never shown for it.
  const [reloaded, setReloaded] = useState<{
    id: string;
    trail: TrailJson;
    version: string | null;
    dataUpdatedAt: string | null;
  } | null>(null);
  const [reloadingId, setReloadingId] = useState<string | null>(null);
  const reloading = reloadingId === trailId;

  const reload = useCallback(() => {
    const id = trailId;
    setReloadingId(id);
    const version = trailDataVersion(id);
    const dataUpdatedAt = trailDataUpdatedAt(id);
    loadTrail(id)
      .catch(() => null)
      .then((trail) => {
        // Nothing readable: keep showing what is open rather than nothing.
        if (trail) setReloaded({ id, trail, version, dataUpdatedAt });
      })
      .finally(() => setReloadingId((current) => (current === id ? null : current)));
  }, [trailId]);

  const direction = useSettingsStore(selectDirection(trailId));
  // Bumped by every catalog check and download: re-read the installed version.
  useTrailDataStore((s) => s.revision);
  const latestVersion = trailDataVersion(trailId);

  // undefined = still resolving; null = no such trail.
  const current = loaded?.id === trailId ? loaded : null;
  const fresh = reloaded?.id === trailId ? reloaded : null;
  const raw: TrailJson | null | undefined =
    fresh?.trail ?? bundled ?? (current ? current.trail : undefined);
  const shownVersion = fresh
    ? fresh.version
    : bundled
      ? bundledVersion
      : (current?.version ?? null);
  const available =
    shownVersion !== null && latestVersion !== null && latestVersion !== shownVersion;
  // Recorded with the copy as it was read, not looked up by md5 afterwards:
  // once a newer copy is installed, the one shown is in no index any more.
  const dataUpdatedAt = fresh
    ? fresh.dataUpdatedAt
    : bundled
      ? bundledDataUpdatedAt
      : (current?.dataUpdatedAt ?? null);

  // The hiker's own waypoints (private and shared) are placed into the trail as
  // stored, before direction: from here on every screen — map, list, profile,
  // detail, planner — reads them as ordinary waypoints.
  const hydrateUserWaypoints = useUserWaypointsStore((s) => s.hydrate);
  useEffect(() => {
    void hydrateUserWaypoints(trailId).catch(() => {});
  }, [hydrateUserWaypoints, trailId]);
  const userWaypoints = useUserWaypointsStore(selectUserWaypoints(trailId));
  const placed = useMemo(
    () => (raw ? placeUserWaypoints(raw, userWaypoints) : raw),
    [raw, userWaypoints],
  );

  // Apart from the value: a banner state change must not re-reverse the trail
  // or hand every consumer a new trail object.
  const trail = useMemo(
    () => (placed ? resolveGuideTrail(placed, direction) : null),
    [placed, direction],
  );
  const value = useMemo<GuideContextValue | null>(() => {
    if (!trail || !raw || !placed) return null;
    return {
      trailId,
      trail,
      baseTrail: placed,
      direction,
      dataUpdatedAt,
      dataVersion: shownVersion,
      dataUpdate: { available, version: latestVersion, reloading, reload },
      reloadTrail: reload,
    };
  }, [
    trail,
    raw,
    placed,
    trailId,
    direction,
    dataUpdatedAt,
    shownVersion,
    available,
    latestVersion,
    reloading,
    reload,
  ]);

  if (raw === undefined) return <GuideLoading downloading={downloading} />;
  if (!value && current?.takenDown) return <GuideTakenDown />;
  if (!value && current?.error)
    return <GuideDownloadFailed message={current.error} onRetry={retry} />;
  if (!value) return <GuideNotFound trailId={trailId} />;

  return <GuideContext.Provider value={value}>{children}</GuideContext.Provider>;
}

export function useGuide(): GuideContextValue {
  const ctx = useContext(GuideContext);
  if (!ctx) throw new Error('useGuide must be used within a GuideProvider');
  return ctx;
}

function GuideLoading({ downloading }: { downloading: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.centered, { backgroundColor: colors.background }]}>
      <ActivityIndicator
        accessibilityLabel={downloading ? 'Downloading guide' : 'Loading guide'}
        color={colors.accent}
        size="large"
      />
      {downloading ? (
        <Text style={[styles.subtitle, { color: colors.textSecondary }]}>Downloading guide…</Text>
      ) : null}
    </View>
  );
}

function GuideDownloadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.centered, { backgroundColor: colors.background }]}>
      <Text style={[styles.title, { color: colors.textPrimary }]}>
        Couldn’t download this guide
      </Text>
      <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
        It needs a connection the first time it is opened. {message}
      </Text>
      <Pressable
        onPress={onRetry}
        accessibilityRole="button"
        style={[styles.retry, { backgroundColor: colors.accent }]}
      >
        <Text style={[styles.retryLabel, { color: colors.accentText }]}>Try again</Text>
      </Pressable>
    </View>
  );
}

function GuideTakenDown() {
  const { colors } = useTheme();
  return (
    <View style={[styles.centered, { backgroundColor: colors.background }]}>
      <Text style={[styles.title, { color: colors.textPrimary }]}>
        This route is no longer shared
      </Text>
      <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
        The hiker who shared it removed it, or it was hidden from the community list.
      </Text>
    </View>
  );
}

function GuideNotFound({ trailId }: { trailId: string }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.centered, { backgroundColor: colors.background }]}>
      <Text style={[styles.title, { color: colors.textPrimary }]}>Guide not found</Text>
      <Text style={[styles.subtitle, { color: colors.textSecondary }]}>
        No trail with id “{trailId}”.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.sm,
  },
  title: { ...typography.displaySmall },
  subtitle: { ...typography.bodySmall, textAlign: 'center' },
  retry: {
    marginTop: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radii.md,
  },
  retryLabel: { ...typography.titleSmall },
});
