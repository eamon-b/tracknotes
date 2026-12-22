/**
 * A full-screen message with one way out: what the app shows when a link leads
 * nowhere (`app/+not-found.tsx`) and when a screen crashes (`CrashScreen`).
 */

import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../theme';
import { radii, spacing, touchTarget, typography } from '../tokens';
import { ScreenScrollView } from './ScreenScrollView';

export function DeadEndScreen({
  title,
  body,
  detail,
  action,
  onAction,
}: {
  title: string;
  body: string;
  /** Small print under the body, selectable: the error's own message. */
  detail?: string;
  action: string;
  onAction: () => void;
}) {
  const { colors } = useTheme();
  return (
    <ScreenScrollView
      style={{ backgroundColor: colors.background }}
      contentContainerStyle={styles.content}
    >
      <View style={styles.text}>
        <Text accessibilityRole="header" style={[styles.title, { color: colors.textPrimary }]}>
          {title}
        </Text>
        <Text style={[styles.body, { color: colors.textSecondary }]}>{body}</Text>
        {detail ? (
          <Text selectable style={[styles.detail, { color: colors.textSecondary }]}>
            {detail}
          </Text>
        ) : null}
      </View>
      <Pressable
        onPress={onAction}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.button,
          { backgroundColor: colors.accent },
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.buttonText, { color: colors.accentText }]}>{action}</Text>
      </Pressable>
    </ScreenScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.xl,
    gap: spacing.lg,
  },
  text: { gap: spacing.md },
  title: { ...typography.displaySmall, textAlign: 'center' },
  body: { ...typography.body, textAlign: 'center' },
  detail: { ...typography.caption, textAlign: 'center' },
  button: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    borderRadius: radii.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.xl,
  },
  buttonText: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
