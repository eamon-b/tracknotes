/**
 * Breadcrumb tracks: what the app has recorded of where the hiker walked (on
 * this phone only), with export, save-as-guide and delete, and the settings
 * that decide when it records: the two automatic triggers, the
 * back-on-trail minutes, off-route alerts, and the background permission.
 * Reached from Settings and from the map's record sheet.
 */

import { StyleSheet, Text } from 'react-native';
import { useTheme } from '../src/theme';
import { KeyboardAwareScrollView } from '../src/navigation/KeyboardAwareScrollView';
import { spacing, typography } from '../src/tokens';
import { BreadcrumbSettingsSection } from '../src/features/breadcrumb/BreadcrumbSettingsSection';
import { BreadcrumbTrackList } from '../src/features/breadcrumb/BreadcrumbTrackList';
import { RecordingBanner } from '../src/features/breadcrumb/RecordingBanner';

export default function BreadcrumbsScreen() {
  const { colors } = useTheme();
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
      <BreadcrumbSettingsSection />
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flexGrow: 1, padding: spacing.lg, gap: spacing.xl },
  intro: { ...typography.body },
});
