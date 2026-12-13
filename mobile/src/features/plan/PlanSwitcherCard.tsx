/**
 * The trail's named plans (#400), at the top of the plan settings sheet: which
 * one the screen shows, a tap to open another, and New, Duplicate and Delete.
 * Renaming is the name field just below (`PlanHeaderCard`).
 *
 * Presentational: the screen hands over the list (in `@lib/plan-list`
 * `sortPlans` order, labelled with `planLabel`) and the store's actions. The
 * one decision made here is to ask before a delete, which goes from every
 * device the plan is synced to.
 */

import React from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { PLAN_LIMITS } from '@lib/plan-types';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';

export interface PlanSwitcherItem {
  id: string;
  /** The plan's name, or the trail's for an unnamed plan. */
  label: string;
}

export interface PlanSwitcherCardProps {
  plans: PlanSwitcherItem[];
  /** The plan the screen shows; null before the trail has one. */
  activeId: string | null;
  /** Whether another plan fits under `PLAN_LIMITS.plansPerTrailMax`. */
  canAdd: boolean;
  /** The trail's plans never leave this phone (an imported trail): the delete confirm says so. */
  localOnly?: boolean;
  onSwitch: (id: string) => void;
  onNew: () => void;
  onDuplicate: () => void;
  /** Called once the hiker has confirmed. */
  onDelete: () => void;
}

/**
 * The confirmation a delete asks for, worded for the last plan or one of
 * several, and for a trail whose plans stay on this phone (never synced).
 */
export function deletePlanMessage(label: string, others: number, localOnly = false): string {
  const where = localOnly ? 'this phone' : 'this phone and every device it is synced to';
  return others > 0
    ? `“${label}” goes from ${where}.`
    : `“${label}” is your only plan for this trail. It goes from ${where}.`;
}

export function PlanSwitcherCard(props: PlanSwitcherCardProps) {
  const { colors } = useTheme();
  const active = props.plans.find((p) => p.id === props.activeId) ?? null;

  const confirmDelete = () => {
    if (!active) return;
    Alert.alert(
      'Delete this plan?',
      deletePlanMessage(active.label, props.plans.length - 1, props.localOnly),
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: props.onDelete },
      ],
    );
  };

  const action = (label: string, onPress: () => void, disabled: boolean, danger = false) => (
    <Pressable
      key={label}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={[styles.action, { borderColor: colors.border, opacity: disabled ? 0.4 : 1 }]}
    >
      <Text style={[styles.actionText, { color: danger ? colors.danger : colors.accent }]}>
        {label}
      </Text>
    </Pressable>
  );

  return (
    <View style={[styles.card, { backgroundColor: colors.surface, borderColor: colors.border }]}>
      <Text style={[styles.title, { color: colors.textSecondary }]}>
        {props.plans.length > 1
          ? `Your plans for this trail (${props.plans.length})`
          : 'Your plans for this trail'}
      </Text>
      {props.plans.map((plan) => {
        const current = plan.id === props.activeId;
        return (
          <Pressable
            key={plan.id}
            onPress={() => props.onSwitch(plan.id)}
            disabled={current}
            accessibilityRole="button"
            accessibilityLabel={current ? `${plan.label}, the plan shown` : `Open ${plan.label}`}
            accessibilityState={{ selected: current }}
            style={[styles.row, { borderBottomColor: colors.border }]}
          >
            <Text
              style={[
                styles.rowText,
                { color: colors.textPrimary, fontWeight: current ? '600' : '400' },
              ]}
              numberOfLines={1}
            >
              {plan.label}
            </Text>
            {current && <Text style={[styles.badge, { color: colors.textSecondary }]}>Shown</Text>}
          </Pressable>
        );
      })}
      <View style={styles.actions}>
        {action('New plan', props.onNew, !props.canAdd)}
        {action('Duplicate', props.onDuplicate, !props.canAdd || !active)}
        {action('Delete', confirmDelete, !active, true)}
      </View>
      {!props.canAdd && (
        <Text style={[styles.note, { color: colors.textSecondary }]}>
          {`A trail holds at most ${PLAN_LIMITS.plansPerTrailMax} plans: delete one to make another.`}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.lg,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  title: { ...typography.bodySmall },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: touchTarget.min,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: spacing.md,
  },
  rowText: { ...typography.body, flex: 1 },
  badge: { ...typography.caption },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingTop: spacing.sm },
  action: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
    minHeight: touchTarget.min,
    justifyContent: 'center',
  },
  actionText: { ...typography.bodySmall, fontWeight: '600' },
  note: { ...typography.caption },
});
