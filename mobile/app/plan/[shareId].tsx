/**
 * A plan someone sent you: `tracknotes://plan/<shareId>`.
 *
 * The share link is read-only by design (plans/day-planner.md) — two hikers
 * walking together each keep their own plan, and merging concurrent edits is
 * explicitly out of scope — so this screen shows the days and offers one
 * action: take a COPY. The copy is a document under this device's account —
 * a new id, never the sharer's — which is what keeps "save" from meaning
 * "join their plan". It is added as another of the hiker's named plans for
 * the trail (#400), beside any they have, so nothing is replaced.
 *
 * Two URLs reach it. `tracknotes://plan/<shareId>` (the website's "Open in
 * Tracknotes" button) is mapped onto this file by Expo Router off `app.json`'s
 * `tracknotes` scheme. The share link itself,
 * `https://tracknotes.info/shared-plan.html?s=<shareId>`, is an app link
 * (`ios.associatedDomains` and a verified Android filter in `app.json`, proved
 * by the site's `.well-known` files), rewritten to this route by
 * `app/+native-intent.tsx` (`src/navigation/app-links.ts`).
 *
 * The trail is the one thing that cannot be shared: a plan names a trail id,
 * and a phone that does not have that guide has nothing to compute days
 * against. A trail published to the R2 catalog after this build, or a
 * community route, is downloaded here, as opening its guide would; anything
 * else says so plainly rather than rendering an empty list.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import {
  computePlanDays,
  startZeroDaysOf,
  refreshStopKms,
  splitUnplannedTail,
  stampPlanData,
} from '@lib/plan-editor';
import { finalDayMaxHours } from '@lib/plan-suggest';
import type { PlanTrail } from '@lib/day-calculator';
import type { PlanDocument } from '@lib/plan-types';
import { useTheme } from '../../src/theme';
import { radii, spacing, touchTarget, typography } from '../../src/tokens';
import { ApiError, getBaseUrl } from '../../src/api/client';
import { apiErrorMessage } from '../../src/api/error-message';
import { fetchSharedPlan } from '../../src/api/plans';
import { uuidv4 } from '../../src/api/uuid';
import { getTrailIndexEntry, loadTrail, type TrailJson } from '../../src/services/trail-loader';
import { ensureTrailDownloaded, trailDataUpdatedAt } from '../../src/services/trail-data-updates';
import { isCatalogTrailId } from '../../src/services/trail-catalog';
import {
  CommunityRouteTakenDownError,
  ensureCommunityRouteDownloaded,
} from '../../src/services/community-routes';
import { isCommunityRouteId } from '@lib/community-types';
import { ScreenScrollView } from '../../src/navigation/ScreenScrollView';
import { resolveGuideTrail } from '../../src/features/guide/guide-trail';
import { plannableTrail, planRouteOf } from '../../src/features/plan/use-plan-route';
import { plannedRouteFor, planToRoute } from '@lib/plan-alternates';
import { useSettingsStore } from '../../src/state/settings-store';
import { usePlansStore } from '../../src/state/plans-store';
import { incomingPlanName } from '../../src/features/import/import-plan';
import { selectPrefs, usePlanInputsStore } from '../../src/features/plan/plan-inputs-store';
import {
  campKmsOf,
  PACE_KMH,
  toPlanDay,
  type PlanDay,
} from '../../src/features/plan/plan-adapters';
import { formatPlanDate } from '../../src/features/plan/plan-format';
import { DaySplitList } from '../../src/features/plan/DaySplitList';
import { stopAtActiveKm } from '../../src/features/plan/plan-stops';
import { StopIssuesCard } from '../../src/features/plan/StopIssuesCard';
import { dayEndWarning, stopIssueRows } from '../../src/features/plan/stop-issues';
import { planStopIssues, stopIssuesNotice, type StopIssuesTrail } from '@lib/plan-stop-issues';

export const LOAD_FAILED_MESSAGE =
  "Couldn't open that shared plan. The link may have been revoked.";
export const SAVE_FAILED_MESSAGE = "Couldn't save the plan. Please try again.";
export const UNKNOWN_TRAIL_MESSAGE = 'This plan is for a trail this app does not have.';
/** The trail exists as far as the phone knows; fetching it failed (usually: offline). */
export const TRAIL_DOWNLOAD_FAILED_MESSAGE =
  "Couldn't download the trail this plan is for — check your connection and try again.";
export const UNCONFIGURED_MESSAGE =
  'This build has no server configured, so shared plans cannot be opened.';

/** Offline or a server fault: asking again can work. A refusal (a revoked link) stands. */
function isWorthRetrying(err: unknown): boolean {
  return err instanceof ApiError ? err.status >= 500 || err.status === 429 : true;
}

interface Shared {
  document: PlanDocument;
  trailId: string;
  ownerDisplayName: string;
}

export default function SharedPlanScreen() {
  const { shareId } = useLocalSearchParams<{ shareId: string }>();
  const { colors } = useTheme();
  const router = useRouter();
  const units = useSettingsStore((s) => s.units);
  const addPlan = usePlansStore((s) => s.addPlan);
  const hydratePlan = usePlansStore((s) => s.hydrate);

  const [shared, setShared] = useState<Shared | null>(null);
  const [error, setError] = useState<{ message: string; retry: boolean } | null>(null);
  // Bumped by "Try again", for whichever of the two loads failed.
  const [planAttempt, setPlanAttempt] = useState(0);
  const [trailAttempt, setTrailAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  // Apart from `error` (a load failure, which replaces the whole body): a failed
  // save keeps the plan and the button on screen so the hiker can try again.
  const [saveError, setSaveError] = useState<string | null>(null);

  // Read once per render rather than inside the effect: an unconfigured build
  // is a render-time fact ("this app cannot open shared plans"), not an error
  // that happens, so it belongs in the output and not in state.
  const baseUrl = getBaseUrl();

  useEffect(() => {
    if (!shareId || !baseUrl) return;
    let cancelled = false;
    fetchSharedPlan({ baseUrl }, shareId)
      .then((res) => {
        if (!cancelled) setShared(res);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError({
          message: apiErrorMessage(err, LOAD_FAILED_MESSAGE),
          retry: isWorthRetrying(err),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [shareId, baseUrl, planAttempt]);

  // Nothing has opened this trail's guide on a cold start from a deep link, so
  // the plan cache is empty — and an empty cache is indistinguishable from
  // "this hiker has no plan", which is exactly the question Save has to answer.
  // Read SQLite as soon as the shared plan names its trail.
  const sharedTrailId = shared?.trailId;
  useEffect(() => {
    if (sharedTrailId) void hydratePlan(sharedTrailId);
  }, [hydratePlan, sharedTrailId]);

  // The guide's trail as this phone has it (a newer download over the bundle,
  // or fetched now for a catalog-only trail). Tagged with the id it belongs to;
  // undefined while it resolves, null when the phone cannot get it.
  // `dataUpdatedAt` is when the copy read was published, taken just before the
  // read (as the guide does): a download landing mid-read can only make it
  // understate the copy, never claim data the screen does not show.
  const [rawTrail, setRawTrail] = useState<{
    id: string;
    trail: TrailJson | null;
    dataUpdatedAt: string | null;
    /** The download failed, which is not the same as there being no such trail. */
    failed: boolean;
  } | null>(null);
  useEffect(() => {
    if (!sharedTrailId) return;
    let cancelled = false;
    let dataUpdatedAt: string | null = null;
    const read = () => {
      dataUpdatedAt = trailDataUpdatedAt(sharedTrailId);
      return loadTrail(sharedTrailId);
    };
    (async () => {
      let found = await read();
      if (!found && isCatalogTrailId(sharedTrailId)) {
        if (await ensureTrailDownloaded(sharedTrailId)) found = await read();
      }
      // A plan on a community route: fetched as opening its guide would. A
      // route no longer shared throws too, and reads as "not on this phone".
      if (!found && isCommunityRouteId(sharedTrailId)) {
        if (await ensureCommunityRouteDownloaded(sharedTrailId)) found = await read();
      }
      return found;
    })()
      .then((found) => ({ trail: found, failed: false }))
      .catch((err: unknown) => ({
        trail: null,
        failed: !(err instanceof CommunityRouteTakenDownError),
      }))
      .then((result) => {
        if (!cancelled) setRawTrail({ id: sharedTrailId, dataUpdatedAt, ...result });
      });
    return () => {
      cancelled = true;
    };
  }, [sharedTrailId, trailAttempt]);

  const retry = () => {
    if (shared) {
      setRawTrail(null);
      setTrailAttempt((n) => n + 1);
    } else {
      setError(null);
      setPlanAttempt((n) => n + 1);
    }
  };

  // Oriented the way the plan was made: `computePlanDays` converts the stops
  // out of their NOBO-absolute storage, but it cannot reverse a track, so a
  // SOBO plan needs the reversed guide trail.
  const trailResolved = !!shared && rawTrail?.id === shared.trailId;
  // A stop saved before a data update moved its place is read at the place's
  // km on this phone's data, so its day ends where the walk in leaves the
  // route (`refreshStopKms`) — unless the plan was saved against newer data
  // than this copy, where moving it would undo the newer correction. The
  // shared plan itself is never written; "Save as my plan" saves exactly this.
  const shownDocument = useMemo<PlanDocument | null>(() => {
    if (!shared || !trailResolved || !rawTrail?.trail) return null;
    return refreshStopKms(shared.document, rawTrail.trail, {
      dataUpdatedAt: rawTrail.dataUpdatedAt,
    });
  }, [shared, trailResolved, rawTrail]);
  // Along the route the plan walks: the alternates it takes are spliced in
  // (`@lib/plan-alternates`), and its stops read in that route's km.
  const routed = useMemo<{ trail: TrailJson; plan: PlanDocument } | null>(() => {
    if (!shownDocument || !rawTrail?.trail) return null;
    const route = plannedRouteFor(plannableTrail(rawTrail.trail), shownDocument);
    return {
      trail: planRouteOf(
        rawTrail.trail,
        resolveGuideTrail(
          rawTrail.trail,
          shownDocument.direction === 'SOBO' ? 'reversed' : 'default',
        ),
        shownDocument.direction === 'SOBO' ? 'reversed' : 'default',
        route,
      ),
      plan: planToRoute(shownDocument, route),
    };
  }, [shownDocument, rawTrail]);
  const trail = routed?.trail ?? null;

  // Estimated at the reader's own pace and hours for this trail (defaults
  // until they set some): the estimates are for whoever is reading the plan.
  const prefs = usePlanInputsStore(selectPrefs(sharedTrailId ?? ''));

  // Like the Plan screen, the stretch after the last stop is "not planned
  // yet" unless it fits in a day — a plan shared a few days in is not one
  // enormous final day.
  const { days, unplanned } = useMemo<{ days: PlanDay[]; unplanned: PlanDay | null }>(() => {
    if (!shared || !routed || !trail) return { days: [], unplanned: null };
    const computed = computePlanDays(trail as unknown as PlanTrail, routed.plan, {
      baseKmh: PACE_KMH[prefs.pace],
    });
    const split = splitUnplannedTail(computed, finalDayMaxHours(prefs.dailyHours));
    // The day cards as the Plan screen draws them: the camp glyph for a day
    // that ends at a campsite or hut, the flag for the finish.
    const total = trail.track.totalDistance;
    const camps = campKmsOf(trail);
    const card = (day: (typeof computed)[number]) => toPlanDay(day, total, camps);
    return {
      days: split.days.map(card),
      unplanned: split.unplanned ? card(split.unplanned) : null,
    };
  }, [shared, routed, trail, prefs.pace, prefs.dailyHours]);

  // The stops this phone's data no longer explains, named as on the Plan
  // screen; read-only here, so there is nothing to remove.
  const issues = useMemo(() => {
    if (!shownDocument || !rawTrail?.trail) return [];
    return planStopIssues(shownDocument, rawTrail.trail as unknown as StopIssuesTrail, {
      dataUpdatedAt: rawTrail.dataUpdatedAt,
    });
  }, [shownDocument, rawTrail]);
  const issueDirection = shownDocument?.direction ?? 'NOBO';
  const routeTotalKm = trail?.track.totalDistance ?? 0;
  const issueRows = useMemo(
    () => stopIssueRows(issues, days, issueDirection, routeTotalKm),
    [issues, days, issueDirection, routeTotalKm],
  );
  const endWarning = useMemo(
    () => dayEndWarning(issues, issueDirection, routeTotalKm),
    [issues, issueDirection, routeTotalKm],
  );

  const save = useCallback(
    async (doc: PlanDocument, trailId: string) => {
      setSaving(true);
      setSaveError(null);
      try {
        // Never the sharer's id: this is a copy under this account, not a
        // second device on someone else's document. Named apart from the
        // hiker's own plans, and added beside them as the one the guide opens
        // on; the store's sync hook queues the write (or keeps it local, for
        // an imported trail).
        const copy: PlanDocument = {
          ...doc,
          id: uuidv4(),
          trailId,
          name: await incomingPlanName(
            trailId,
            doc.name,
            getTrailIndexEntry(trailId)?.name ?? 'Shared plan',
          ),
          updatedAt: new Date().toISOString(),
        };
        const stored = await addPlan(trailId, copy);
        if (!stored) {
          setSaveError(usePlansStore.getState().lastError[trailId] ?? SAVE_FAILED_MESSAGE);
          return;
        }
        router.replace({ pathname: '/guide/[trailId]/plan', params: { trailId } });
      } finally {
        setSaving(false);
      }
    },
    [addPlan, router],
  );

  const onSave = useCallback(async () => {
    if (!shared || !trail || !shownDocument || saving) return;
    // The days on screen, stamped with the data they were worked out on.
    const document = stampPlanData(shownDocument, rawTrail?.dataUpdatedAt);
    void save(document, shared.trailId);
  }, [shared, trail, shownDocument, rawTrail, saving, save]);

  const retryButton = (
    <Pressable
      onPress={retry}
      accessibilityRole="button"
      accessibilityLabel="Try again"
      style={[styles.action, { backgroundColor: colors.accent }]}
    >
      <Text style={[styles.actionLabel, { color: colors.accentText }]}>Try again</Text>
    </Pressable>
  );

  const body = () => {
    if (!baseUrl) {
      return (
        <Text style={[styles.message, { color: colors.textSecondary }]}>
          {UNCONFIGURED_MESSAGE}
        </Text>
      );
    }
    if (error) {
      return (
        <>
          <Text style={[styles.message, { color: colors.danger }]} accessibilityRole="alert">
            {error.message}
          </Text>
          {error.retry && retryButton}
        </>
      );
    }
    if (!shared || !trailResolved) {
      return <ActivityIndicator color={colors.accent} />;
    }
    if (!trail && rawTrail?.failed) {
      return (
        <>
          <Text style={[styles.message, { color: colors.danger }]} accessibilityRole="alert">
            {TRAIL_DOWNLOAD_FAILED_MESSAGE}
          </Text>
          {retryButton}
        </>
      );
    }
    if (!trail) {
      return (
        <Text style={[styles.message, { color: colors.textSecondary }]}>
          {UNKNOWN_TRAIL_MESSAGE}
        </Text>
      );
    }
    return (
      <>
        <View
          style={[
            styles.card,
            { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
          ]}
        >
          <Text style={[styles.planName, { color: colors.textPrimary }]}>
            {shared.document.name || getTrailIndexEntry(shared.trailId)?.name || 'Shared plan'}
          </Text>
          <Text style={[styles.byline, { color: colors.textSecondary }]}>
            Shared by {shared.ownerDisplayName}
          </Text>
          <Text style={[styles.byline, { color: colors.textSecondary }]}>
            {days.length} {days.length === 1 ? 'day' : 'days'}
            {shared.document.startDate ? ` from ${formatPlanDate(shared.document.startDate)}` : ''}
          </Text>
        </View>

        <StopIssuesCard notice={stopIssuesNotice(issues)} rows={issueRows} />

        <DaySplitList
          days={days}
          unplanned={unplanned}
          startZeroDays={startZeroDaysOf(shared.document)}
          units={units}
          endWarning={endWarning}
          endStop={(km) =>
            routed ? stopAtActiveKm(routed.plan, km, issueDirection, routeTotalKm) : undefined
          }
        />

        <Pressable
          onPress={() => void onSave()}
          disabled={saving}
          accessibilityRole="button"
          accessibilityLabel="Save as my plan"
          accessibilityState={{ disabled: saving }}
          style={[styles.action, { backgroundColor: colors.accent }, saving && styles.disabled]}
        >
          {saving ? (
            <ActivityIndicator color={colors.accentText} />
          ) : (
            <Text style={[styles.actionLabel, { color: colors.accentText }]}>Save as my plan</Text>
          )}
        </Pressable>
        {saveError ? (
          <Text style={[styles.message, { color: colors.danger }]} accessibilityRole="alert">
            {saveError}
          </Text>
        ) : null}
        <Text style={[styles.footnote, { color: colors.textSecondary }]}>
          Saving makes your own copy. Their plan is not changed by anything you do here.
        </Text>
      </>
    );
  };

  return (
    <ScreenScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.container}
    >
      <Stack.Screen options={{ title: 'Shared plan' }} />
      {body()}
    </ScreenScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, padding: spacing.lg, gap: spacing.lg },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  planName: { ...typography.titleLarge },
  byline: { ...typography.bodySmall },
  message: { ...typography.body, textAlign: 'center' },
  footnote: { ...typography.caption, textAlign: 'center' },
  action: {
    minHeight: touchTarget.min,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
  },
  actionLabel: { ...typography.titleSmall },
  disabled: { opacity: 0.5 },
});
