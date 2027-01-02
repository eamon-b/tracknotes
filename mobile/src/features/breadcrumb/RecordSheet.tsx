/**
 * "Record from here": the map's sheet for starting a breadcrumb by hand, with
 * the hiker's choice of how it stops — when they tap Stop, on reaching a trail
 * km they type, or after they have been back on the trail for a number of
 * minutes (their figure; the field starts at their last one).
 *
 * Starting goes through `useBackgroundConsent`, so the first recording is
 * where the background-location explanation is shown.
 */

import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { convertDistance, type DistanceUnit } from '@lib/format-distance';
import { Modal } from '../../navigation/Modal';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import { useBreadcrumbSettingsStore } from '../../state/breadcrumb-settings-store';
import { SegmentedControl } from '../guide/SegmentedControl';
import { noboKmFromDisplay, type AutoStop } from './breadcrumb-logic';
import { startManualRecording } from './breadcrumb-recorder';
import { useBackgroundConsent } from './BackgroundLocationExplainer';
import { TrailAutoRecordSwitches } from './TrailAutoRecordSwitches';

type StopKind = AutoStop['kind'];

const STOP_OPTIONS = [
  { value: 'manual' as const, label: 'When I stop' },
  { value: 'at-km' as const, label: 'At a km' },
  { value: 'back-on-trail' as const, label: 'Back on trail' },
];

export interface RecordSheetProps {
  visible: boolean;
  onClose: () => void;
  units: DistanceUnit;
  /** The hiker's km along the trail as shown (their direction), or null. */
  currentKm: number | null;
  /** Whether the guide shows the trail reversed, and its length (km). */
  reversed: boolean;
  lengthKm: number;
  /** The guide's trail, for its own auto-record switches. */
  trailId: string;
  trailName: string;
  sectionCount: number;
  /** Whether the guide has location on; Start turns it on when not. */
  gpsOn: boolean;
  startGps: () => Promise<void>;
}

/** Parse a positive number the hiker typed, or null. */
export function parsePositive(text: string): number | null {
  const n = Number(text.replace(',', '.').trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function RecordSheet(props: RecordSheetProps) {
  const { colors } = useTheme();
  return (
    <Modal visible={props.visible} transparent animationType="slide" onRequestClose={props.onClose}>
      <Pressable
        style={[styles.backdrop, { backgroundColor: colors.scrim }]}
        accessibilityRole="button"
        accessibilityLabel="Close"
        onPress={props.onClose}
      >
        {/* Mounted only while open, so each opening starts from the hiker's
            saved figures rather than whatever was typed last time. */}
        {props.visible && <RecordSheetBody {...props} />}
      </Pressable>
    </Modal>
  );
}

function RecordSheetBody({
  onClose,
  trailId,
  trailName,
  sectionCount,
  units,
  currentKm,
  reversed,
  lengthKm,
  gpsOn,
  startGps,
}: RecordSheetProps) {
  const { colors } = useTheme();
  const { bottom } = useSafeAreaInsets();
  const router = useRouter();
  const savedMinutes = useBreadcrumbSettingsStore((s) => s.backOnTrailMinutes);
  const setSavedMinutes = useBreadcrumbSettingsStore((s) => s.setBackOnTrailMinutes);
  const { ensure, element } = useBackgroundConsent();

  const [kind, setKind] = useState<StopKind>('manual');
  const [kmText, setKmText] = useState('');
  const [minutesText, setMinutesText] = useState(String(savedMinutes));
  const [problem, setProblem] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const unitFactor = convertDistance(1, units);

  const onStart = async () => {
    let autoStop: AutoStop = { kind: 'manual' };
    let displayKm: number | null = null;
    if (kind === 'at-km') {
      const typed = parsePositive(kmText);
      const km = typed == null ? null : typed / unitFactor;
      if (km == null || km > lengthKm) {
        setProblem(
          `Enter a distance along the trail, up to ${(lengthKm * unitFactor).toFixed(1)} ${units}.`,
        );
        return;
      }
      displayKm = km;
      autoStop = { kind: 'at-km', km: noboKmFromDisplay(km, reversed, lengthKm) };
    } else if (kind === 'back-on-trail') {
      const minutes = parsePositive(minutesText);
      if (minutes == null) {
        setProblem('Enter how many minutes back on the trail before it stops.');
        return;
      }
      setSavedMinutes(minutes);
      autoStop = { kind: 'back-on-trail', minutes };
    }
    setStarting(true);
    try {
      if (!(await ensure())) return;
      if (!gpsOn) await startGps();
      await startManualRecording(autoStop, displayKm);
      onClose();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The recording could not start.');
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <Pressable
        style={[
          styles.sheet,
          { backgroundColor: colors.surfaceElevated, paddingBottom: spacing.xl + bottom },
        ]}
        accessibilityViewIsModal
      >
        <Text style={[styles.title, { color: colors.textPrimary }]} accessibilityRole="header">
          Record a breadcrumb from here
        </Text>
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          Records where you walk, on this phone only, and draws it on the map as a dotted line so
          you can retrace your steps.
        </Text>

        <Text style={[styles.label, { color: colors.textSecondary }]}>Stop recording</Text>
        <SegmentedControl<StopKind> options={STOP_OPTIONS} value={kind} onChange={setKind} />

        {kind === 'at-km' && (
          <View style={styles.fieldRow}>
            <Text style={[styles.fieldLabel, { color: colors.textPrimary }]}>At</Text>
            <TextInput
              value={kmText}
              onChangeText={setKmText}
              keyboardType="decimal-pad"
              placeholder={currentKm != null ? (currentKm * unitFactor).toFixed(1) : ''}
              placeholderTextColor={colors.textSecondary}
              accessibilityLabel={`Stop at this distance along the trail, in ${units}`}
              style={[styles.input, { color: colors.textPrimary, borderColor: colors.border }]}
            />
            <Text style={[styles.fieldLabel, { color: colors.textPrimary }]}>
              {units} along the trail
            </Text>
          </View>
        )}
        {kind === 'back-on-trail' && (
          <View style={styles.fieldRow}>
            <Text style={[styles.fieldLabel, { color: colors.textPrimary }]}>After</Text>
            <TextInput
              value={minutesText}
              onChangeText={setMinutesText}
              keyboardType="number-pad"
              accessibilityLabel="Minutes back on the trail before it stops"
              style={[styles.input, { color: colors.textPrimary, borderColor: colors.border }]}
            />
            <Text style={[styles.fieldLabel, { color: colors.textPrimary }]}>
              min back on the trail
            </Text>
          </View>
        )}
        {kind === 'manual' && (
          <Text style={[styles.hint, { color: colors.textSecondary }]}>
            It records until you tap Stop on the Recording banner.
          </Text>
        )}

        {problem && <Text style={[styles.hint, { color: colors.danger }]}>{problem}</Text>}

        <View style={[styles.divider, { backgroundColor: colors.border }]} />
        <TrailAutoRecordSwitches
          trailId={trailId}
          trailName={trailName}
          sectionCount={sectionCount}
        />

        <View style={styles.actions}>
          <Pressable
            onPress={() => {
              onClose();
              router.push({
                pathname: '/breadcrumbs',
                params: { trailId, trailName, sections: String(sectionCount) },
              });
            }}
            accessibilityRole="button"
            style={({ pressed }) => [styles.button, pressed && styles.pressed]}
          >
            <Text style={[styles.link, { color: colors.accent }]}>Tracks and settings</Text>
          </Pressable>
          <Pressable
            onPress={() => void onStart()}
            disabled={starting}
            accessibilityRole="button"
            accessibilityLabel="Start recording"
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: colors.danger },
              (pressed || starting) && styles.pressed,
            ]}
          >
            <Text style={[styles.link, { color: colors.dangerText }]}>
              {starting ? 'Starting…' : 'Start recording'}
            </Text>
          </Pressable>
        </View>
      </Pressable>
      {element}
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: radii.xl,
    borderTopRightRadius: radii.xl,
    padding: spacing.lg,
    gap: spacing.md,
  },
  title: { ...typography.titleLarge },
  divider: { height: StyleSheet.hairlineWidth },
  label: { ...typography.titleSmall },
  hint: { ...typography.bodySmall },
  fieldRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  fieldLabel: { ...typography.body },
  input: {
    ...typography.body,
    minWidth: 72,
    minHeight: touchTarget.min,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.sm,
    textAlign: 'right',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.md,
  },
  button: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.md,
  },
  link: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
