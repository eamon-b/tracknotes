/**
 * One trail's automatic breadcrumb triggers: "Record when I leave this trail"
 * and "Record in this trail's marked off-track sections". Off until the hiker
 * turns them on, for this trail only. Turning one on is what may need
 * background location, so it goes through the background-location
 * explanation the first time.
 */

import React from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { OFF_TRAIL_THRESHOLD_M } from '@lib/position-on-trail';
import { useTheme } from '../../theme';
import { spacing, typography } from '../../tokens';
import {
  autoRecordFor,
  useBreadcrumbSettingsStore,
  type AutoTriggerKind,
} from '../../state/breadcrumb-settings-store';
import { useBackgroundConsent } from './BackgroundLocationExplainer';

export interface TrailAutoRecordSwitchesProps {
  trailId: string;
  trailName: string;
  /** How many off-track sections the trail's data marks. */
  sectionCount: number;
}

export function TrailAutoRecordSwitches({
  trailId,
  trailName,
  sectionCount,
}: TrailAutoRecordSwitchesProps) {
  const { colors } = useTheme();
  const on = useBreadcrumbSettingsStore((s) => autoRecordFor(s, trailId));
  const setAutoRecord = useBreadcrumbSettingsStore((s) => s.setAutoRecord);
  const { ensure, element } = useBackgroundConsent();

  const flip = async (kind: AutoTriggerKind, value: boolean) => {
    if (value && !(await ensure())) return;
    setAutoRecord(trailId, trailName, kind, value);
  };

  return (
    <View style={styles.box}>
      <Text style={[styles.heading, { color: colors.textPrimary }]}>
        Automatic recording on {trailName}
      </Text>
      <Text style={[styles.small, { color: colors.textSecondary }]}>
        Off unless you turn it on here. It applies to this trail only.
      </Text>
      <Row
        title="Record when I leave this trail"
        detail={`Starts a breadcrumb when you go more than ${OFF_TRAIL_THRESHOLD_M} m from the trail while this guide has your location on. It begins where you left.`}
        value={on.offTrail}
        onChange={(v) => void flip('offTrail', v)}
      />
      <Row
        title="Record in marked off-track sections"
        detail={
          sectionCount > 0
            ? `Starts a breadcrumb when you enter one of the ${sectionCount} off-track sections this trail's data marks.`
            : "This trail's data marks no off-track sections yet, so this does nothing here for now."
        }
        value={on.offTrackSections}
        onChange={(v) => void flip('offTrackSections', v)}
      />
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
  box: { gap: spacing.sm },
  heading: { ...typography.titleSmall },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  flex: { flex: 1 },
  body: { ...typography.body },
  small: { ...typography.bodySmall },
});
