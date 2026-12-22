/**
 * Import screen — the review step between picking a GPX file and getting a
 * guide.
 *
 * The picker itself runs from the My Guides header (`pickGpxFile`), and this
 * screen is pushed with the resulting `file://` URI. Keeping the picker out of
 * here means this screen has exactly one job — process a URI and show what came
 * out — instead of also having to cope with being remounted into a picker it
 * already launched.
 *
 * Nothing is written until Save: an unusable file, or a report the user doesn't
 * like the look of, leaves no registry row, no file on disk and no guide.
 *
 * A `.tracknotes.json` exported with "Include my plan" carries the hiker's web
 * plan too. It is shown here with a switch (on by default) and saved after the
 * trail, as another named plan beside any the phone has for it (#400) — so
 * nothing is replaced and nothing is asked, as saving a shared plan does.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { formatDistance } from '@lib/format-distance';
import { useTheme } from '../src/theme';
import { KeyboardAwareScrollView } from '../src/navigation/KeyboardAwareScrollView';
import { radii, spacing, touchTarget, typography } from '../src/tokens';
import { useSettingsStore } from '../src/state/settings-store';
import { usePlansStore } from '../src/state/plans-store';
import {
  importGpxFromUri,
  saveImport,
  type ImportStage,
  type ImportedGpx,
} from '../src/features/import/import-gpx';
import { saveImportedPlan } from '../src/features/import/import-plan';
import {
  backfillImportElevation,
  elevationRequestEstimate,
} from '../src/features/import/elevation-backfill-flow';

const STAGE_LABELS: Record<ImportStage, string> = {
  reading: 'Reading file…',
  ingesting: 'Building your guide…',
};

type ScreenState =
  | { status: 'working'; stage: ImportStage }
  | { status: 'ready'; imported: ImportedGpx }
  | { status: 'saving' }
  | { status: 'failed'; message: string };

/**
 * Elevation backfill is an *offer*, not a step: a file with no `<ele>` data
 * still imports and still saves. So its progress and failures live in their own
 * state rather than in {@link ScreenState} — a failed lookup must leave the
 * review screen standing, with Save still available.
 */
type BackfillState =
  | { status: 'idle' }
  | { status: 'running'; done: number; total: number }
  | { status: 'failed'; message: string };

export default function ImportScreen() {
  const { colors } = useTheme();
  const router = useRouter();
  const units = useSettingsStore((s) => s.units);
  const { uri, fileName } = useLocalSearchParams<{ uri?: string; fileName?: string }>();

  const [state, setState] = useState<ScreenState>({ status: 'working', stage: 'reading' });
  const [name, setName] = useState('');
  // Why the last Save failed, shown over the button. Not a ScreenState: the
  // review, with its name and any fetched elevation, stays to save again.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [backfill, setBackfill] = useState<BackfillState>({ status: 'idle' });
  // Whether to bring the file's plan along; only read when the file has one.
  const [includePlan, setIncludePlan] = useState(true);
  // Set on the first Save tap. Save looks up the trail's existing plan before
  // the screen leaves 'ready', and a second tap in that window would start a
  // second save (or stack a second "Replace your plan?").
  const saveStarted = useRef(false);
  // The import runs once per URI. Without this guard a re-render from the
  // stage callback (or a fast-refresh remount) would re-parse the file.
  const startedFor = useRef<string | null>(null);
  // Held in a ref so leaving the screen can abort a lookup that may still have
  // minutes of batches to go — nobody is waiting for it any more.
  const backfillAbort = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      backfillAbort.current?.abort();
      backfillAbort.current = null;
    },
    [],
  );

  useEffect(() => {
    if (!uri || startedFor.current === uri) return;
    startedFor.current = uri;

    let cancelled = false;
    setState({ status: 'working', stage: 'reading' });
    importGpxFromUri(uri, {
      fileName,
      onStage: (stage) => {
        if (!cancelled) setState({ status: 'working', stage });
      },
    })
      .then((imported) => {
        if (cancelled) return;
        setName(imported.suggestedName);
        setState({ status: 'ready', imported });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          status: 'failed',
          message: err instanceof Error ? err.message : 'This file could not be read as GPX.',
        });
      });

    return () => {
      cancelled = true;
    };
  }, [uri, fileName]);

  const onFetchElevation = useCallback(async () => {
    if (state.status !== 'ready') return;
    const imported = state.imported;

    backfillAbort.current?.abort();
    const controller = new AbortController();
    backfillAbort.current = controller;

    // 0/0 until the first batch reports: the real total is the *sampled* point
    // count, which the lookup decides, and guessing it would make the counter
    // jump backwards on a long track.
    setBackfill({ status: 'running', done: 0, total: 0 });
    try {
      const backfilled = await backfillImportElevation(imported, {
        signal: controller.signal,
        onProgress: (done, total) => {
          if (!controller.signal.aborted) setBackfill({ status: 'running', done, total });
        },
      });
      if (controller.signal.aborted) return;
      // Spread over the original so `suggestedName` (and anything else
      // ImportedGpx adds on top of ImportGpxResult) survives.
      setState({ status: 'ready', imported: { ...imported, ...backfilled } });
      setBackfill({ status: 'idle' });
    } catch (err: unknown) {
      // Leaving the screen is not a failure worth rendering — and there is no
      // screen left to render it on.
      if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
      setBackfill({
        status: 'failed',
        message: err instanceof Error ? err.message : 'Could not fetch elevation data.',
      });
    } finally {
      if (backfillAbort.current === controller) backfillAbort.current = null;
    }
  }, [state]);

  // Save waits for the lookup, so there has to be a way to stop waiting: it is
  // minutes of requests on a long track, to a service that may be slow.
  const onStopElevation = useCallback(() => {
    backfillAbort.current?.abort();
    setBackfill({ status: 'idle' });
  }, []);

  const save = useCallback(
    async (imported: ImportedGpx, withPlan: boolean) => {
      setState({ status: 'saving' });
      setSaveError(null);
      try {
        const trailId = await saveImport(imported, name);
        if (withPlan && imported.plan) {
          const stored = await saveImportedPlan(imported.plan, trailId, name.trim() || undefined);
          // The guide is saved either way; say so rather than dropping the
          // plan without a word.
          if (!stored) {
            Alert.alert(
              'The plan wasn’t imported',
              `The guide was saved, but its plan could not be: ${
                usePlansStore.getState().lastError[trailId] ?? 'please try again.'
              }`,
            );
          }
        }
        // replace, not push: backing out of the new guide should land on My
        // Guides, not on a review screen for a trail that already exists.
        router.replace({ pathname: '/guide/[trailId]', params: { trailId } });
      } catch (err: unknown) {
        // Saving again is safe: the id is the file's, so it overwrites.
        saveStarted.current = false;
        setSaveError(err instanceof Error && err.message ? err.message : 'Please try again.');
        setState({ status: 'ready', imported });
      }
    },
    [name, router],
  );

  const onSave = useCallback(async () => {
    if (state.status !== 'ready' || saveStarted.current) return;
    saveStarted.current = true;
    const imported = state.imported;
    // Re-importing a trail the phone already has may meet a plan made here:
    // the file's plan is added beside it as another named plan (#400), so
    // there is nothing to ask.
    void save(imported, Boolean(imported.plan) && includePlan);
  }, [state, includePlan, save]);

  if (!uri) {
    return (
      <Message
        title="Nothing to import"
        body="Choose a GPX file from My Guides to import it."
        onClose={() => router.back()}
      />
    );
  }

  if (state.status === 'failed') {
    return <Message title="Import failed" body={state.message} onClose={() => router.back()} />;
  }

  if (state.status === 'working' || state.status === 'saving') {
    return (
      <View style={[styles.centered, { backgroundColor: colors.background }]}>
        <ActivityIndicator color={colors.accent} size="large" />
        <Text style={[styles.stage, { color: colors.textSecondary }]}>
          {state.status === 'saving' ? 'Saving…' : STAGE_LABELS[state.stage]}
        </Text>
      </View>
    );
  }

  const { report, trail, plan, existing } = state.imported;
  const fetching = backfill.status === 'running';

  return (
    <KeyboardAwareScrollView
      style={[styles.root, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
    >
      <View style={styles.field}>
        <Text style={[styles.label, { color: colors.textSecondary }]}>Guide name</Text>
        <TextInput
          style={[styles.input, { color: colors.textPrimary, borderColor: colors.border }]}
          value={name}
          onChangeText={setName}
          placeholder="Name this guide"
          placeholderTextColor={colors.textSecondary}
          accessibilityLabel="Guide name"
          autoCorrect={false}
          returnKeyType="done"
        />
        {existing && (
          <Text style={[styles.hint, { color: colors.textSecondary }]}>
            This guide is already on this phone. Saving updates it, and keeps its plans, notes,
            favourites and routes.
          </Text>
        )}
      </View>

      <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
        <Stat label="Length" value={formatDistance(trail.config.lengthKm, units)} />
        <Stat label="Track points" value={String(report.pointCount)} />
        <Stat label="Waypoints" value={String(report.waypointCount)} />
        {report.offTrailWaypointCount > 0 && (
          <Stat label="Off-trail waypoints" value={String(report.offTrailWaypointCount)} />
        )}
        {report.tracksFound > 1 && (
          <Stat label="Tracks" value={`${report.tracksCombined} of ${report.tracksFound} joined`} />
        )}
        {(report.alternateCount > 0 || report.sideTripCount > 0) && (
          <Stat
            label="Variants"
            value={`${report.alternateCount} alternate · ${report.sideTripCount} side trip`}
          />
        )}
        {report.simplified && (
          <Stat label="Simplified from" value={`${report.sourcePointCount} points`} />
        )}
        {report.poiCount > 0 && (
          <Stat label="Points of interest" value={`${report.poiCount} (OpenStreetMap)`} />
        )}
        {/* A GPX carries no POIs — say where they come from rather than
            staying silent about a feature the guide will visibly lack. The
            search is the hiker's to start (it uses data), so it is not run
            here. */}
        {report.poiCount === 0 && !trail.pois && (
          <Text style={[styles.hint, { color: colors.textSecondary }]}>
            Points of interest from OpenStreetMap can be added after import: open the guide’s map,
            tap the layers button (◫) and choose “Find places along this route”.
          </Text>
        )}
      </View>

      {plan && (
        <View
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <View style={styles.planRow}>
            <View style={styles.planText}>
              <Text style={[styles.warningTitle, { color: colors.textPrimary }]}>
                Import this plan
              </Text>
              <Text style={[styles.warning, { color: colors.textSecondary }]}>
                {planSummary(plan.name, plan.stops.length, plan.startDate)}
              </Text>
            </View>
            <Switch
              value={includePlan}
              onValueChange={setIncludePlan}
              accessibilityLabel="Import this plan"
              accessibilityRole="switch"
            />
          </View>
          <Text style={[styles.hint, { color: colors.textSecondary }]}>
            The plan you made on the web. Pace and hours per day stay this phone’s own.
          </Text>
        </View>
      )}

      {report.warnings.length > 0 && (
        <View
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.warning }]}
        >
          <Text style={[styles.warningTitle, { color: colors.textPrimary }]}>
            {report.warnings.length === 1 ? 'Heads up' : `${report.warnings.length} things to know`}
          </Text>
          {report.warnings.map((warning) => (
            <Text key={warning} style={[styles.warning, { color: colors.textSecondary }]}>
              • {warning}
            </Text>
          ))}
        </View>
      )}

      {!report.hasElevation && (
        <View
          style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}
        >
          <Text style={[styles.warningTitle, { color: colors.textPrimary }]}>Elevation</Text>
          <Text style={[styles.warning, { color: colors.textSecondary }]}>
            Without a profile, day estimates are distance-only — climbing time isn&apos;t included.
            Terrain heights can be looked up now instead.
            {existing?.hasElevation &&
              ' The guide on this phone has a profile; saving without fetching one removes it.'}
          </Text>

          {fetching ? (
            <View style={styles.progress}>
              <ActivityIndicator color={colors.accent} />
              <Text style={[styles.warning, styles.progressText, { color: colors.textSecondary }]}>
                {backfill.total > 0
                  ? `Fetching elevation… ${formatCount(backfill.done)} / ${formatCount(backfill.total)} points`
                  : 'Fetching elevation…'}
              </Text>
              <Pressable
                onPress={onStopElevation}
                accessibilityRole="button"
                accessibilityLabel="Stop fetching elevation"
                style={({ pressed }) => [styles.stop, pressed && styles.pressed]}
              >
                <Text style={[styles.secondaryButtonText, { color: colors.accent }]}>Stop</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={() => void onFetchElevation()}
              accessibilityRole="button"
              accessibilityLabel={
                backfill.status === 'failed' ? 'Try fetching elevation again' : 'Fetch elevation'
              }
              style={({ pressed }) => [
                styles.secondaryButton,
                { borderColor: colors.accent },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.secondaryButtonText, { color: colors.accent }]}>
                {backfill.status === 'failed' ? 'Try again' : 'Fetch elevation'} · ~
                {elevationRequestEstimate(trail)} requests
              </Text>
            </Pressable>
          )}

          {backfill.status === 'failed' && (
            <Text style={[styles.warning, { color: colors.danger }]}>
              {backfill.message} You can try again, or save without elevation.
            </Text>
          )}
        </View>
      )}

      {saveError && (
        <Text accessibilityRole="alert" style={[styles.warning, { color: colors.danger }]}>
          Couldn’t save this guide: {saveError}
        </Text>
      )}

      <Pressable
        onPress={() => void onSave()}
        disabled={fetching}
        accessibilityRole="button"
        accessibilityLabel="Save guide"
        accessibilityState={{ disabled: fetching }}
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: fetching ? colors.accentMuted : colors.accent },
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.buttonText, { color: colors.accentText }]}>Save guide</Text>
      </Pressable>

      <Pressable
        onPress={() => router.back()}
        accessibilityRole="button"
        style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
      >
        <Text style={[styles.secondaryText, { color: colors.textSecondary }]}>Cancel</Text>
      </Pressable>
    </KeyboardAwareScrollView>
  );
}

/** One line describing a file's plan, for the review card. */
export function planSummary(name: string, stopCount: number, startDate: string | null): string {
  const parts = [
    name.trim() ? `“${name.trim()}”` : 'Untitled plan',
    stopCount === 1 ? '1 stop' : `${stopCount} stops`,
  ];
  if (startDate) parts.push(`starts ${startDate}`);
  return parts.join(' · ');
}

/**
 * Thousands separators for the progress counter. Written by hand rather than
 * via `toLocaleString`, whose grouping depends on whether this Hermes build
 * shipped with full Intl — a progress line is not worth that variance.
 */
function formatCount(value: number): string {
  return String(Math.max(0, Math.round(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function Stat({ label, value }: { label: string; value: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.stat}>
      <Text style={[styles.statLabel, { color: colors.textSecondary }]}>{label}</Text>
      <Text style={[styles.statValue, { color: colors.textPrimary }]}>{value}</Text>
    </View>
  );
}

function Message({ title, body, onClose }: { title: string; body: string; onClose: () => void }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.centered, { backgroundColor: colors.background }]}>
      <Text style={[styles.messageTitle, { color: colors.textPrimary }]}>{title}</Text>
      <Text style={[styles.messageBody, { color: colors.textSecondary }]}>{body}</Text>
      <Pressable
        onPress={onClose}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: colors.accent },
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.buttonText, { color: colors.accentText }]}>Close</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: spacing.lg, gap: spacing.lg },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.md,
  },
  stage: { ...typography.bodySmall, textAlign: 'center' },
  field: { gap: spacing.sm },
  label: { ...typography.caption },
  input: {
    ...typography.body,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  stat: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.md },
  statLabel: { ...typography.bodySmall },
  statValue: { ...typography.dataSmall },
  hint: { ...typography.caption },
  planRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  planText: { flex: 1, gap: spacing.xs },
  warningTitle: { ...typography.titleSmall },
  warning: { ...typography.bodySmall },
  button: {
    borderRadius: radii.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
    alignItems: 'center',
  },
  buttonText: { ...typography.titleSmall },
  secondaryButton: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    alignItems: 'center',
  },
  secondaryButtonText: { ...typography.titleSmall },
  progress: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.sm,
  },
  progressText: { flex: 1 },
  stop: {
    minHeight: touchTarget.min,
    minWidth: touchTarget.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondary: { alignItems: 'center', paddingVertical: spacing.sm },
  secondaryText: { ...typography.bodySmall },
  messageTitle: { ...typography.displaySmall, textAlign: 'center' },
  messageBody: { ...typography.bodySmall, textAlign: 'center' },
  pressed: { opacity: 0.6 },
});
