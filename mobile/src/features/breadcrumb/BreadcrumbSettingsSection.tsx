/**
 * The breadcrumb settings, on the Breadcrumb tracks screen: the two automatic
 * triggers with the minutes-back-on-trail figure they stop by, the off-route
 * alert distance, and whether the phone allows recording with the screen off.
 *
 * Every figure is the hiker's own, in an editable field. Switching a trigger
 * on goes through the background-location explanation the first time.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  AppState,
  Linking,
  Pressable,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { OFF_TRAIL_THRESHOLD_M } from '@lib/position-on-trail';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import {
  DEFAULT_OFF_ROUTE_ALERT_M,
  useBreadcrumbSettingsStore,
} from '../../state/breadcrumb-settings-store';
import { getBackgroundPermissionStatus } from '../../services/background-location';
import type { PermissionStatus } from '../../services/location-service';
import {
  ALWAYS_PERMISSION_NAME,
  BACKGROUND_TRIGGERS,
  FOREGROUND_ONLY_NOTE,
  useBackgroundConsent,
} from './BackgroundLocationExplainer';
import { requestOffRouteAlertPermission } from './off-route-alert';
import { parsePositive } from './RecordSheet';

export function BreadcrumbSettingsSection() {
  const { colors } = useTheme();
  const s = useBreadcrumbSettingsStore();
  const { ensure, element } = useBackgroundConsent();

  const [minutesText, setMinutesText] = useState(String(s.backOnTrailMinutes));
  const [alertText, setAlertText] = useState(String(s.offRouteAlertM ?? DEFAULT_OFF_ROUTE_ALERT_M));
  const [bg, setBg] = useState<PermissionStatus | null>(null);

  const readBg = useCallback(() => {
    getBackgroundPermissionStatus()
      .then(setBg)
      .catch(() => setBg(null));
  }, []);
  useEffect(() => {
    readBg();
    // Back from the system settings: the answer may have changed.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') readBg();
    });
    return () => sub.remove();
  }, [readBg]);

  const switchTrigger = async (which: 'offTrail' | 'sections', on: boolean) => {
    if (on && !(await ensure())) return;
    if (which === 'offTrail') s.setAutoRecordOffTrail(on);
    else s.setAutoRecordOffTrackSections(on);
    readBg();
  };

  const switchAlerts = async (on: boolean) => {
    if (!on) {
      s.setOffRouteAlertM(null);
      return;
    }
    const metres = parsePositive(alertText) ?? DEFAULT_OFF_ROUTE_ALERT_M;
    setAlertText(String(metres));
    s.setOffRouteAlertM(metres);
    await requestOffRouteAlertPermission();
  };

  const field = [styles.input, { color: colors.textPrimary, borderColor: colors.border }];
  const panel = [
    styles.panel,
    { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
  ];

  return (
    <View style={styles.section}>
      <Text style={[styles.label, { color: colors.textSecondary }]}>Automatic recording</Text>
      <View style={panel}>
        <Row
          title="Record when I leave the trail"
          detail={`Starts a breadcrumb when you go more than ${OFF_TRAIL_THRESHOLD_M} m from the trail while a guide has your location on. It begins at the point where you left.`}
          value={s.autoRecordOffTrail}
          onChange={(on) => void switchTrigger('offTrail', on)}
        />
        <Row
          title="Record in marked off-track sections"
          detail="Starts a breadcrumb when you enter a section the trail's data marks as off-track (only on trails that mark them)."
          value={s.autoRecordOffTrackSections}
          onChange={(on) => void switchTrigger('sections', on)}
        />
        <View style={styles.fieldRow}>
          <Text style={[styles.body, { color: colors.textPrimary }]}>Stop after</Text>
          <TextInput
            value={minutesText}
            onChangeText={setMinutesText}
            onEndEditing={() => {
              const m = parsePositive(minutesText);
              if (m != null) s.setBackOnTrailMinutes(m);
              else setMinutesText(String(s.backOnTrailMinutes));
            }}
            keyboardType="number-pad"
            accessibilityLabel="Minutes back on the trail before an automatic recording stops"
            style={field}
          />
          <Text style={[styles.body, styles.flex, { color: colors.textPrimary }]}>
            min back on the trail
          </Text>
        </View>
      </View>

      <Text style={[styles.label, { color: colors.textSecondary }]}>Off-route alerts</Text>
      <View style={panel}>
        <Row
          title="Alert me when I am off the trail"
          detail="A buzz and a notification when you are further from the trail than this. With Tracknotes open: whenever your location is on. With the screen locked: only while a breadcrumb is recording."
          value={s.offRouteAlertM != null}
          onChange={(on) => void switchAlerts(on)}
        />
        {s.offRouteAlertM != null && (
          <View style={styles.fieldRow}>
            <Text style={[styles.body, { color: colors.textPrimary }]}>Further than</Text>
            <TextInput
              value={alertText}
              onChangeText={setAlertText}
              onEndEditing={() => {
                const m = parsePositive(alertText);
                if (m != null) s.setOffRouteAlertM(m);
                else setAlertText(String(s.offRouteAlertM ?? DEFAULT_OFF_ROUTE_ALERT_M));
              }}
              keyboardType="number-pad"
              accessibilityLabel="Off-route alert distance in metres"
              style={field}
            />
            <Text style={[styles.body, styles.flex, { color: colors.textPrimary }]}>
              m from the trail
            </Text>
          </View>
        )}
      </View>

      <Text style={[styles.label, { color: colors.textSecondary }]}>
        Recording with the screen off
      </Text>
      <View style={panel}>
        <Text style={[styles.body, { color: colors.textPrimary }]}>
          {bg === 'granted'
            ? `Allowed (location ${ALWAYS_PERMISSION_NAME}). Tracknotes uses it only at these times:`
            : `Not allowed. ${FOREGROUND_ONLY_NOTE} With location ${ALWAYS_PERMISSION_NAME}, it would record in the background only at these times:`}
        </Text>
        {BACKGROUND_TRIGGERS.map((line, i) => (
          <View key={i} style={styles.bulletRow}>
            <Text style={[styles.small, { color: colors.textSecondary }]}>{'•'}</Text>
            <Text style={[styles.small, styles.flex, { color: colors.textSecondary }]}>{line}</Text>
          </View>
        ))}
        <Text style={[styles.small, { color: colors.textSecondary }]}>
          Tracks stay on this phone unless you export or share one.
        </Text>
        <Pressable
          onPress={() => void Linking.openSettings()}
          accessibilityRole="button"
          style={({ pressed }) => [styles.action, pressed && styles.pressed]}
        >
          <Text style={[styles.actionText, { color: colors.accent }]}>Open phone settings</Text>
        </Pressable>
      </View>
      {element}
    </View>
  );
}

function Row({
  title,
  detail,
  value,
  onChange,
}: {
  title: string;
  detail: string;
  value: boolean;
  onChange: (on: boolean) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <View style={styles.flex}>
        <Text style={[styles.body, { color: colors.textPrimary }]}>{title}</Text>
        <Text style={[styles.small, { color: colors.textSecondary }]}>{detail}</Text>
      </View>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={title} />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  label: { ...typography.titleLarge },
  panel: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    gap: spacing.md,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
  body: { ...typography.body },
  small: { ...typography.bodySmall },
  bulletRow: { flexDirection: 'row', gap: spacing.sm },
  fieldRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  input: {
    ...typography.body,
    minWidth: 64,
    minHeight: touchTarget.min,
    borderWidth: 1,
    borderRadius: radii.md,
    paddingHorizontal: spacing.sm,
    textAlign: 'right',
  },
  action: { minHeight: touchTarget.min, justifyContent: 'center', alignSelf: 'flex-start' },
  actionText: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
