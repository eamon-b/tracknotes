/**
 * The banner that is on screen whenever a breadcrumb is armed: "Recording",
 * with what it has recorded, when it will stop and a Stop button; or, armed
 * for an automatic trigger with nothing recording yet, what it is watching
 * for and a button to turn that off. It also says whether recording carries
 * on with the screen off or only while the app is open, and in the second
 * case links to the phone's settings, where background location is allowed
 * (the app asks for it only once).
 *
 * Shown above the guide's panes and on My Guides, so it is never more than a
 * screen away while the app uses location for a breadcrumb.
 */

import React, { useCallback } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { formatDistance } from '@lib/format-distance';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import { useBreadcrumbSettingsStore } from '../../state/breadcrumb-settings-store';
import { useSettingsStore } from '../../state/settings-store';
import { stopRecording, useBreadcrumbStore, type ActiveRecording } from './breadcrumb-recorder';

export function stopRuleText(
  recording: Pick<ActiveRecording, 'autoStop' | 'autoStopDisplayKm' | 'trigger'>,
  units: 'km' | 'mi',
): string {
  const stop = recording.autoStop;
  switch (stop.kind) {
    case 'manual':
      return 'Stops when you tap Stop';
    case 'at-km':
      return `Stops at ${formatDistance(recording.autoStopDisplayKm ?? stop.km, units)} along the trail`;
    case 'back-on-trail':
      return recording.trigger === 'off-track-section'
        ? `Stops ${stop.minutes} min after you leave the section and are back on the trail`
        : `Stops ${stop.minutes} min after you are back on the trail`;
  }
}

export function RecordingBanner() {
  const { colors } = useTheme();
  const units = useSettingsStore((s) => s.units);
  const recording = useBreadcrumbStore((s) => s.recording);
  const watching = useBreadcrumbStore((s) => s.watching);
  const background = useBreadcrumbStore((s) => s.background);
  const clearAutoRecord = useBreadcrumbSettingsStore((s) => s.clearAutoRecord);

  const onStop = useCallback(() => {
    stopRecording().catch(() => undefined);
  }, []);
  const watchedTrail = watching?.trailId ?? null;
  const onTurnOff = useCallback(() => {
    if (watchedTrail) clearAutoRecord(watchedTrail);
  }, [clearAutoRecord, watchedTrail]);

  if (!recording && !watching) return null;

  // Nothing about the screen until arming knows: while it starts neither
  // answer is true yet.
  const mode =
    background === 'on' ? (
      ' Also with the screen off.'
    ) : background === 'starting' ? (
      ''
    ) : (
      <>
        {' Only while Tracknotes is open on screen. '}
        <Text
          onPress={() => void Linking.openSettings()}
          accessibilityRole="link"
          accessibilityLabel="Open phone settings to allow recording with the screen off"
          style={{ color: colors.accent }}
        >
          Phone settings
        </Text>
      </>
    );

  if (recording) {
    return (
      <View
        accessibilityRole="alert"
        accessibilityLabel={`Recording a breadcrumb, ${formatDistance(recording.distanceM / 1000, units)} so far`}
        style={[
          styles.banner,
          { backgroundColor: colors.surfaceElevated, borderColor: colors.danger },
        ]}
      >
        <View style={[styles.dot, { backgroundColor: colors.danger }]} />
        <View style={styles.main}>
          <Text style={[styles.title, { color: colors.textPrimary }]}>
            Recording breadcrumb · {formatDistance(recording.distanceM / 1000, units)}
          </Text>
          <Text style={[styles.detail, { color: colors.textSecondary }]}>
            {stopRuleText(recording, units)}.{mode}
          </Text>
        </View>
        <Pressable
          onPress={onStop}
          accessibilityRole="button"
          accessibilityLabel="Stop recording the breadcrumb"
          style={({ pressed }) => [
            styles.button,
            { backgroundColor: colors.danger },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[styles.buttonText, { color: colors.dangerText }]}>Stop</Text>
        </Pressable>
      </View>
    );
  }

  const what =
    watching?.offTrail && watching.offTrackSections
      ? 'leave the trail or enter a marked off-track section'
      : watching?.offTrackSections
        ? 'enter a marked off-track section'
        : 'leave the trail';
  return (
    <View
      style={[
        styles.banner,
        { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
      ]}
    >
      <View style={[styles.dot, { backgroundColor: colors.warning }]} />
      <View style={styles.main}>
        <Text style={[styles.title, { color: colors.textPrimary }]}>
          Breadcrumb auto-record on for this trail
        </Text>
        <Text style={[styles.detail, { color: colors.textSecondary }]}>
          Records if you {what}.{mode}
        </Text>
      </View>
      <Pressable
        onPress={onTurnOff}
        accessibilityRole="button"
        accessibilityLabel="Turn breadcrumb auto-record off for this trail"
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <Text style={[styles.buttonText, { color: colors.accent }]}>Turn off</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.md,
    marginVertical: spacing.xs,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    paddingVertical: spacing.xs,
    borderRadius: radii.lg,
    borderWidth: 1,
  },
  dot: { width: 10, height: 10, borderRadius: radii.full },
  main: { flex: 1, gap: 2 },
  title: { ...typography.titleSmall },
  detail: { ...typography.caption },
  button: {
    minHeight: touchTarget.min,
    minWidth: touchTarget.min,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
  },
  buttonText: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
