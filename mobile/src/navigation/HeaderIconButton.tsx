/**
 * Header chrome for the Expo Router stacks — the icon-only actions that sit in
 * `headerRight` on the root header (Import GPX, Settings) and the guide header
 * (Routes, Plan, Offline maps, Settings).
 *
 * Lives in `src/navigation/` rather than a feature slice because the feature
 * slices never import each other, and this is shared by two navigators that
 * belong to no single feature — Settings in particular is deliberately the same
 * affordance in both headers (see app/_layout.tsx).
 *
 * Icons are MaterialCommunityIcons: one family for all six actions, so stroke
 * weight and optical size match across the header, and the set has purpose-drawn
 * glyphs for the trail vocabulary (a branching route) that a generic UI set
 * lacks. Imported by subpath so Metro bundles one icon font, not all of them.
 */

import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { useTheme } from '../theme';
import { glyphSizes, spacing } from '../tokens';

export type HeaderIconName = ComponentProps<typeof MaterialCommunityIcons>['name'];

type HeaderIconButtonProps = {
  /** MaterialCommunityIcons glyph name. */
  name: HeaderIconName;
  /** Spoken name of the action — the only label a screen reader gets. */
  accessibilityLabel: string;
  onPress: () => void;
};

/**
 * One header action. Padding plus `hitSlop` give the touch target; the icon
 * itself does not grow with the OS font-size setting, so a long title and a
 * large-text setting can no longer collide in the header.
 */
export function HeaderIconButton({ name, accessibilityLabel, onPress }: HeaderIconButtonProps) {
  const { colors } = useTheme();

  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      onPress={onPress}
      style={styles.button}
      hitSlop={spacing.sm}
    >
      <MaterialCommunityIcons name={name} size={glyphSizes.lg} color={colors.accentText} />
    </Pressable>
  );
}

/** Row wrapper for a header's actions — keeps the gap consistent everywhere. */
export function HeaderActions({ children }: { children: ReactNode }) {
  return <View style={styles.actions}>{children}</View>;
}

/** On iOS, an item without the pale glass capsule iOS 26 puts behind header buttons: our icons are white. */
const bareItem = (element: ReactElement) => () => [
  { type: 'custom' as const, element, hidesSharedBackground: true },
];

/** The screen options that put `element` on the right of the header. */
export function headerRightOptions(element: ReactElement) {
  return Platform.OS === 'ios'
    ? { headerRight: () => element, unstable_headerRightItems: bareItem(element) }
    : { headerRight: () => element };
}

/**
 * The screen options that give the first screen of a stack inside another stack
 * its Back button. Android's header draws one whenever the outer stack can go
 * back; iOS only looks at its own stack, so an open guide had no way back to My
 * Guides but the edge swipe. No options anywhere else: the system's button stays.
 */
export function nestedBackOptions(isFirst: boolean, canGoBack: boolean, onPress: () => void) {
  if (Platform.OS !== 'ios' || !isFirst || !canGoBack) return {};
  return {
    unstable_headerLeftItems: bareItem(
      <HeaderIconButton name="chevron-left" accessibilityLabel="Back" onPress={onPress} />,
    ),
  };
}

/**
 * The stack options that keep the clock and battery readable over the accent
 * header, which is dark in the light theme and light in the dark one. On iOS
 * the screen on show decides this and expo-status-bar has no effect; on Android
 * the root layout's StatusBar sets the same thing (`statusBarStyle`).
 */
export function headerStatusBarOptions(isDark: boolean) {
  if (Platform.OS !== 'ios') return {};
  return { statusBarStyle: isDark ? ('dark' as const) : ('light' as const) };
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  button: {
    paddingHorizontal: spacing.sm,
  },
});
