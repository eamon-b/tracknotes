/**
 * Settings' "Breadcrumb tracks" row — the way to `app/breadcrumbs.tsx`, where
 * recorded tracks and the auto-record and off-route alert settings live.
 */

import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';

export function BreadcrumbsSection() {
  const { colors } = useTheme();
  const router = useRouter();
  return (
    <View style={styles.section}>
      <Text style={[styles.label, { color: colors.textSecondary }]}>Breadcrumb tracks</Text>
      <View
        style={[
          styles.panel,
          { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
        ]}
      >
        <View style={styles.row}>
          <Text style={[styles.hint, styles.rowMain, { color: colors.textSecondary }]}>
            Tracks of where you walked, kept on this phone; when the app records them; off-route
            alerts.
          </Text>
          <Pressable
            onPress={() => router.push('/breadcrumbs')}
            accessibilityRole="button"
            accessibilityLabel="View breadcrumb tracks"
            hitSlop={spacing.sm}
            style={styles.action}
          >
            <Text style={[styles.actionLink, { color: colors.accent }]}>View</Text>
          </Pressable>
        </View>
      </View>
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
    gap: spacing.sm,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  rowMain: { flex: 1 },
  hint: { ...typography.bodySmall },
  action: {
    minHeight: touchTarget.min,
    minWidth: touchTarget.min,
    paddingHorizontal: spacing.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.sm,
  },
  actionLink: { ...typography.titleSmall },
});
