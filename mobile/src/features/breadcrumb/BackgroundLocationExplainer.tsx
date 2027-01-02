/**
 * The explanation shown before the app first asks for background ("Always" /
 * "Allow all the time") location, and the hook that puts it in front of the
 * system prompt.
 *
 * It says exactly when the app records in the background (the three ways a
 * breadcrumb is armed, and nothing else), that the off-route alert reads the
 * same location (Google Play wants every use listed), that the track never leaves the
 * phone unless the hiker exports or shares it, and how to stop. Declining
 * still records, only while the app is open, and the hiker is told so.
 *
 * `useBackgroundConsent().ensure()` is what arming code awaits: it resolves
 * true once foreground location is granted (with or without background), and
 * false when the hiker has no location at all for the app. With background
 * location allowed it also asks (Android 13+, once) to post the notification
 * that shows the recording: here, from the hiker's own tap, and never from the
 * recorder, which also runs with the phone locked.
 */

import React, { useCallback, useRef, useState } from 'react';
import {
  Alert,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { OFF_TRAIL_THRESHOLD_M } from '@lib/position-on-trail';
import { Modal } from '../../navigation/Modal';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import {
  ensureRecordingNoticeAllowed,
  getBackgroundPermissionStatus,
  requestBackgroundPermission,
} from '../../services/background-location';
import { requestLocationPermission } from '../../services/location-service';
import { useBreadcrumbSettingsStore } from '../../state/breadcrumb-settings-store';

/** The system's name for the permission, as the hiker will see it. */
export const ALWAYS_PERMISSION_NAME = Platform.OS === 'ios' ? '"Always"' : '"Allow all the time"';

/** The three triggers, word for word wherever the app lists them. */
export const BACKGROUND_TRIGGERS: readonly string[] = [
  'After you tap Record from here, until the recording stops: at the trail km you chose, after you have been back on the trail for the minutes you set, or when you tap Stop.',
  `On a trail where you have turned on "Record when I leave this trail": while that trail's guide has your location on, to notice when you go more than ${OFF_TRAIL_THRESHOLD_M} m from the trail, and then while that recording runs.`,
  'On a trail where you have turned on "Record in marked off-track sections" (and its data marks some): while that trail\'s guide has your location on, to notice when you enter one, and then while that recording runs.',
];

/** The automatic triggers are per trail, and off until turned on. */
export const PER_TRAIL_NOTE =
  'Both automatic switches are off on every trail until you turn them on for that trail. On any other trail nothing runs in the background.';

/** The off-route alert has no background location of its own: it reads the recording's. */
export const OFF_ROUTE_ALERT_NOTE =
  'If you have turned on the alert for being off the trail, it also uses your location in the background, but only while a breadcrumb is recording.';

export const FOREGROUND_ONLY_NOTE =
  'Without background location, a breadcrumb records only while Tracknotes is open on screen. It stops adding points when the screen locks or you switch apps, and carries on when you come back.';

interface Props {
  visible: boolean;
  onAllow: () => void;
  onForegroundOnly: () => void;
}

export function BackgroundLocationExplainer({ visible, onAllow, onForegroundOnly }: Props) {
  const { colors } = useTheme();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onForegroundOnly}>
      <View style={[styles.backdrop, { backgroundColor: colors.scrim }]}>
        <View
          style={[styles.card, { backgroundColor: colors.surfaceElevated }]}
          accessibilityViewIsModal
        >
          <ScrollView contentContainerStyle={styles.content} bounces={false}>
            <Text style={[styles.title, { color: colors.textPrimary }]} accessibilityRole="header">
              Record with the screen off?
            </Text>
            <Text style={[styles.body, { color: colors.textPrimary }]}>
              A breadcrumb is a track of where you have walked, so you can retrace your steps in
              fog, whiteout or thick bush. To keep recording while your phone is locked, Tracknotes
              needs location {ALWAYS_PERMISSION_NAME}. It uses your location in the background only
              at these times:
            </Text>
            {BACKGROUND_TRIGGERS.map((line, i) => (
              <View key={i} style={styles.bulletRow}>
                <Text style={[styles.body, { color: colors.textPrimary }]}>{'•'}</Text>
                <Text style={[styles.body, styles.bulletText, { color: colors.textPrimary }]}>
                  {line}
                </Text>
              </View>
            ))}
            <Text style={[styles.body, { color: colors.textPrimary }]}>
              At no other time. While it does,{' '}
              {Platform.OS === 'ios'
                ? 'your phone shows the blue location indicator'
                : 'a notification says what is being recorded'}
              .
            </Text>
            <Text style={[styles.body, { color: colors.textPrimary }]}>{OFF_ROUTE_ALERT_NOTE}</Text>
            <Text style={[styles.body, { color: colors.textPrimary }]}>
              The track is stored on this phone only. It never leaves it unless you export or share
              it yourself.
            </Text>
            <Text style={[styles.body, { color: colors.textPrimary }]}>
              {PER_TRAIL_NOTE} To stop: tap Stop on the Recording banner, and turn a trail&apos;s
              auto-record off from its map&apos;s record button or in Breadcrumb tracks. You can
              delete any track there, and take the permission back in your phone&apos;s settings at
              any time.
            </Text>
            <Text style={[styles.note, { color: colors.textSecondary }]}>
              {FOREGROUND_ONLY_NOTE}
            </Text>
          </ScrollView>
          <View style={styles.actions}>
            <Pressable
              onPress={onForegroundOnly}
              accessibilityRole="button"
              style={({ pressed }) => [styles.button, pressed && styles.pressed]}
            >
              <Text style={[styles.secondary, { color: colors.textSecondary }]}>
                Only while open
              </Text>
            </Pressable>
            <Pressable
              onPress={onAllow}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.button,
                styles.primaryButton,
                { backgroundColor: colors.accent },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.primary, { color: colors.accentText }]}>Continue</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * Put the explanation before the background permission prompt, once. Render
 * `element` in the screen that calls `ensure`.
 */
export function useBackgroundConsent(): {
  ensure: () => Promise<boolean>;
  element: React.ReactElement;
} {
  const [visible, setVisible] = useState(false);
  const resolver = useRef<((allow: boolean) => void) | null>(null);
  const explained = useBreadcrumbSettingsStore((s) => s.backgroundExplained);
  const setExplained = useBreadcrumbSettingsStore((s) => s.setBackgroundExplained);

  const answer = useCallback(
    (allow: boolean) => {
      setVisible(false);
      setExplained(true);
      resolver.current?.(allow);
      resolver.current = null;
    },
    [setExplained],
  );

  const ensure = useCallback(async (): Promise<boolean> => {
    const fg = await requestLocationPermission();
    if (fg !== 'granted') {
      Alert.alert(
        'Location is off for Tracknotes',
        'A breadcrumb needs your location. Turn it on for Tracknotes in your phone’s settings.',
        [
          { text: 'Not now', style: 'cancel' },
          { text: 'Open settings', onPress: () => void Linking.openSettings() },
        ],
      );
      return false;
    }
    const bg = await getBackgroundPermissionStatus().catch(() => 'undetermined' as const);
    if (bg === 'granted') {
      await ensureRecordingNoticeAllowed();
      return true;
    }
    // Asked once only. After that the way back is the phone's settings, which
    // the banner and Breadcrumb tracks both link to.
    if (explained) return true;
    const allow = await new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setVisible(true);
    });
    if (!allow) return true;
    const result = await requestBackgroundPermission().catch(() => 'denied' as const);
    if (result === 'granted') {
      await ensureRecordingNoticeAllowed();
    } else {
      Alert.alert('Recording only while the app is open', FOREGROUND_ONLY_NOTE, [
        { text: 'OK', style: 'cancel' },
        { text: 'Open settings', onPress: () => void Linking.openSettings() },
      ]);
    }
    return true;
  }, [explained]);

  const element = (
    <BackgroundLocationExplainer
      visible={visible}
      onAllow={() => answer(true)}
      onForegroundOnly={() => answer(false)}
    />
  );

  return { ensure, element };
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', padding: spacing.lg },
  card: { borderRadius: radii.xl, maxHeight: '90%', overflow: 'hidden' },
  content: { padding: spacing.lg, gap: spacing.md },
  title: { ...typography.titleLarge },
  body: { ...typography.body },
  note: { ...typography.bodySmall },
  bulletRow: { flexDirection: 'row', gap: spacing.sm },
  bulletText: { flex: 1 },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.md,
    padding: spacing.lg,
    paddingTop: spacing.sm,
  },
  button: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.lg,
    borderRadius: radii.md,
  },
  primaryButton: {},
  primary: { ...typography.titleSmall },
  secondary: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
