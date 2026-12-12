/**
 * Breadcrumb tracks: what the app has recorded of where the hiker walked (on
 * this phone only), with export, save-as-guide and delete, and the settings
 * that decide when it records: the per-trail automatic triggers (the guide's
 * own switches when opened from its record sheet, and the trails they are on
 * for), the
 * back-on-trail minutes, off-route alerts, and the background permission.
 * Reached from Settings and from the map's record sheet.
 */

import { StyleSheet, Text } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useTheme } from '../src/theme';
import { KeyboardAwareScrollView } from '../src/navigation/KeyboardAwareScrollView';
import { spacing, typography } from '../src/tokens';
import { BreadcrumbSettingsSection } from '../src/features/breadcrumb/BreadcrumbSettingsSection';
import { BreadcrumbTrackList } from '../src/features/breadcrumb/BreadcrumbTrackList';
import { RecordingBanner } from '../src/features/breadcrumb/RecordingBanner';

export default function BreadcrumbsScreen() {
  const { colors } = useTheme();
  // Opened from a guide's record sheet: that trail's auto-record switches.
  const params = useLocalSearchParams<{
    trailId?: string;
    trailName?: string;
    sections?: string;
  }>();
  const trail = params.trailId
    ? {
        id: params.trailId,
        name: params.trailName || params.trailId,
        sectionCount: Number(params.sections) || 0,
      }
    : null;
  return (
    <KeyboardAwareScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.container}
    >
      <RecordingBanner />
      <Text style={[styles.intro, { color: colors.textPrimary }]}>
        A breadcrumb is a record of where you have walked, drawn on the guide&apos;s map as a dotted
        line so you can retrace your steps. Tracks are kept on this phone and never leave it unless
        you export or share one.
      </Text>
      <BreadcrumbTrackList />
      <BreadcrumbSettingsSection trail={trail} />
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, padding: spacing.lg, gap: spacing.xl },
  intro: { ...typography.body },
});
