/**
 * App settings — units, "Check now" for guide updates, Breadcrumb tracks, the account sections (rename the comment display name,
 * link a browser to this account's plans, the routes it shared to the
 * community, export its comments, delete the account), and About, which
 * carries the privacy-policy link the app stores require in-app and the terms of service.
 */

import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../src/theme';
import { KeyboardAwareScrollView } from '../src/navigation/KeyboardAwareScrollView';
import { spacing, typography } from '../src/tokens';
import { SegmentedControl } from '../src/features/guide/SegmentedControl';
import { GuideUpdatesSection } from '../src/features/settings/GuideUpdatesSection';
import { BreadcrumbsSection } from '../src/features/settings/BreadcrumbsSection';
import { DisplayNameSection } from '../src/features/settings/DisplayNameSection';
import { LinkedBrowsersSection } from '../src/features/settings/LinkedBrowsersSection';
import { SharedRoutesSection } from '../src/features/settings/SharedRoutesSection';
import { CommentExportSection } from '../src/features/settings/CommentExportSection';
import { DeleteAccountSection } from '../src/features/settings/DeleteAccountSection';
import { AboutSection } from '../src/features/settings/AboutSection';
import { useSettingsStore, type Units } from '../src/state/settings-store';

const UNIT_OPTIONS = [
  { value: 'km' as const, label: 'Kilometres' },
  { value: 'mi' as const, label: 'Miles' },
];

export default function SettingsScreen() {
  const { colors } = useTheme();
  const units = useSettingsStore((s) => s.units);
  const setUnits = useSettingsStore((s) => s.setUnits);

  return (
    <KeyboardAwareScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.container}
    >
      <View style={styles.section}>
        <Text style={[styles.label, { color: colors.textSecondary }]}>Units</Text>
        <SegmentedControl<Units> options={UNIT_OPTIONS} value={units} onChange={setUnits} />
      </View>

      <GuideUpdatesSection />
      <BreadcrumbsSection />
      <DisplayNameSection />
      {/* Between the name and the delete button: both are about the account,
          and linking is the one that needs the account to exist first. */}
      <LinkedBrowsersSection />
      <SharedRoutesSection />
      <CommentExportSection />
      <DeleteAccountSection />
      {/* Last: About is always visible, while the account sections above
          hide themselves when they have nothing to offer (no server
          configured, or for some, no registered identity yet). */}
      <AboutSection />
    </KeyboardAwareScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    padding: spacing.lg,
    gap: spacing.xl,
  },
  section: {
    gap: spacing.sm,
  },
  label: {
    ...typography.titleLarge,
  },
});
