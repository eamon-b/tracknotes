/**
 * Minimal segmented control for the guide's Map | Elevation | List switch.
 * Pure presentational — parent owns the selected value.
 */

import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

/**
 * How far the guide's tab labels follow the system's text size. At twice the
 * size they just fit a 320 pt screen, and iOS goes past three times.
 */
const WHOLE_LABEL_MAX_SCALE = 2;

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  wholeLabels = false,
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /**
   * For a control that fills what is left of a wrapping row: keep every label
   * on one line. The control is never narrower than its labels, so the row
   * wraps instead, and the segments are equal unless only the longest label's
   * needs more than its share. For a few short labels; longer ones could run
   * off the screen.
   */
  wholeLabels?: boolean;
}) {
  const { colors } = useTheme();
  // Yoga has no minimum-content width, so the labels are measured.
  const [labelWidths, setLabelWidths] = useState<Record<string, number>>({});
  const fit = wholeLabels ? fitLabels(options.map((opt) => labelWidths[opt.label])) : null;
  const maxScale = wholeLabels ? WHOLE_LABEL_MAX_SCALE : undefined;
  return (
    <View
      style={[
        styles.track,
        wholeLabels && styles.fill,
        fit && { minWidth: fit.minWidth },
        { backgroundColor: colors.surface, borderColor: colors.border },
      ]}
      accessibilityRole="tablist"
    >
      {options.map((opt, i) => {
        const active = opt.value === value;
        return (
          <Pressable
            key={opt.value}
            onPress={() => onChange(opt.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={[styles.segment, fit?.segments[i], active && { backgroundColor: colors.accent }]}
          >
            <Text
              maxFontSizeMultiplier={maxScale}
              style={[styles.label, { color: active ? colors.accentText : colors.textSecondary }]}
            >
              {opt.label}
            </Text>
          </Pressable>
        );
      })}
      {wholeLabels && (
        // Out of the layout, unseen and unread: each label at its natural width.
        <View
          style={styles.ruler}
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {options.map(({ label }) => (
            <Text
              key={label}
              style={styles.label}
              maxFontSizeMultiplier={maxScale}
              onLayout={(e) => {
                // A point over: a label given exactly its own width can still break.
                const width = Math.ceil(e.nativeEvent.layout.width) + 1;
                setLabelWidths((w) => (w[label] === width ? w : { ...w, [label]: width }));
              }}
            >
              {label}
            </Text>
          ))}
        </View>
      )}
    </View>
  );
}

/**
 * The styles that keep labels of these widths whole; null until all are
 * measured. Every segment starts as wide as the widest label and grows alike,
 * so they are equal whenever that fits. When it does not, each gives up room in
 * proportion to what its own label leaves spare, so all reach their labels'
 * widths together and none goes under.
 */
function fitLabels(widths: (number | undefined)[]) {
  const known = widths.filter((w) => w !== undefined);
  if (known.length === 0 || known.length < widths.length) return null;
  const widest = Math.max(...known);
  const between = spacing.xs * (known.length - 1);
  const edges = 2 * (spacing.xs + StyleSheet.hairlineWidth);
  // Some air round each label before the row gives up on one line.
  const air = 2 * spacing.xs * known.length;
  return {
    minWidth: known.reduce((sum, w) => sum + w, 0) + air + between + edges,
    segments: known.map((w) => ({ flexBasis: widest, flexShrink: widest - w })),
  };
}

const styles = StyleSheet.create({
  fill: {
    flex: 1,
  },
  track: {
    flexDirection: 'row',
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.xs,
    gap: spacing.xs,
  },
  segment: {
    flex: 1,
    minHeight: touchTarget.min,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.sm,
  },
  label: {
    ...typography.dataSmall,
  },
  // Wide enough that no label is squeezed.
  ruler: {
    position: 'absolute',
    width: 2000,
    height: 0,
    overflow: 'hidden',
    opacity: 0,
    alignItems: 'flex-start',
  },
});
