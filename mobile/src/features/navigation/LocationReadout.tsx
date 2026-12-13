/**
 * "Where am I", every way it might be asked for: decimal degrees, DMS, the
 * local grid reference (NZTM2000 / MGA2020 / UTM) and a Plus Code. Each line
 * can be copied; the share button sends them all. All of it is worked out on
 * the phone and works offline (`location-formats.ts`); nothing is sent
 * anywhere.
 *
 * In Australia it also points to Emergency+, the free Triple Zero app, which
 * calls 000 and shows the caller's location to read out to the operator.
 * There is no what3words line: turning a position into its three words needs
 * what3words' paid API, and the free app does it for the hiker.
 */

import React, { useMemo, useState } from 'react';
import { Linking, Platform, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useTheme } from '../../theme';
import { glyphSizes, spacing, touchTarget, typography } from '../../tokens';
import { copyToClipboard } from './clipboard';
import { isInAustralia, locationFormats, locationShareText } from './location-formats';

/** Emergency+'s store pages, as the Triple Zero site links them. */
export const EMERGENCY_PLUS_URL = {
  ios: 'https://apps.apple.com/au/app/emergency-plus/id691814685',
  android: 'https://play.google.com/store/apps/details?id=com.threesixtyentertainment.nesn',
} as const;

export function LocationReadout({ lat, lon }: { lat: number; lon: number }) {
  const { colors } = useTheme();
  const formats = useMemo(() => locationFormats(lat, lon), [lat, lon]);
  const [copied, setCopied] = useState<string | null>(null);
  const inAustralia = useMemo(() => isInAustralia(lat, lon), [lat, lon]);

  const share = async (text: string) => {
    try {
      await Share.share({ message: text });
    } catch {
      // Dismissed or unavailable: nothing to undo.
    }
  };
  const copy = async (key: string, text: string) => {
    if (await copyToClipboard(text)) setCopied(key);
    else void share(text);
  };

  const rows: { key: string; label: string; value: string }[] = [
    { key: 'decimal', label: 'Latitude, longitude', value: formats.decimal },
    { key: 'dms', label: 'Degrees, minutes, seconds', value: formats.dms },
  ];
  if (formats.grid) {
    const gridLabel =
      formats.grid.system === 'NZTM2000'
        ? 'NZTM2000 grid'
        : formats.grid.system === 'MGA2020'
          ? 'MGA2020 grid (GDA2020)'
          : 'UTM (WGS84)';
    rows.push({ key: 'grid', label: gridLabel, value: formats.grid.text });
  }
  rows.push({ key: 'plus', label: 'Plus Code', value: formats.plusCode });

  return (
    <View style={styles.root}>
      {rows.map((row) => (
        <View key={row.key} style={styles.row}>
          <View style={styles.text}>
            <Text style={[styles.label, { color: colors.textSecondary }]}>{row.label}</Text>
            <Text selectable style={[styles.value, { color: colors.textPrimary }]}>
              {row.value}
            </Text>
          </View>
          <IconButton
            icon={copied === row.key ? 'check' : 'content-copy'}
            a11y={`Copy ${row.label}`}
            onPress={() => void copy(row.key, row.value)}
          />
        </View>
      ))}

      <Pressable
        onPress={() => void share(locationShareText(formats))}
        accessibilityRole="button"
        accessibilityLabel="Share this position"
        style={({ pressed }) => [styles.shareRow, pressed && styles.pressed]}
      >
        <MaterialCommunityIcons name="share-variant" size={glyphSizes.sm} color={colors.accent} />
        <Text style={[styles.textButtonLabel, { color: colors.accent }]}>Share all</Text>
      </Pressable>

      {inAustralia ? <EmergencyPlusNote /> : null}
    </View>
  );
}

/** In Australia: call 000, and Emergency+ shows where you are to read out. */
function EmergencyPlusNote() {
  const { colors } = useTheme();
  const url = Platform.OS === 'ios' ? EMERGENCY_PLUS_URL.ios : EMERGENCY_PLUS_URL.android;
  return (
    <View style={[styles.emergency, { borderColor: colors.border }]}>
      <Text style={[styles.note, { color: colors.textSecondary }]}>
        In an emergency in Australia, call 000. Emergency+, the free Triple Zero app, calls 000 and
        shows your location to read out to the operator. Install it before you go.
      </Text>
      <Pressable
        onPress={() => void Linking.openURL(url).catch(() => undefined)}
        accessibilityRole="link"
        accessibilityLabel="Get Emergency+ from the app store"
        style={({ pressed }) => [styles.textButton, styles.alignStart, pressed && styles.pressed]}
      >
        <Text style={[styles.textButtonLabel, { color: colors.accent }]}>Get Emergency+</Text>
      </Pressable>
    </View>
  );
}

function IconButton({
  icon,
  a11y,
  onPress,
}: {
  icon: 'content-copy' | 'check';
  a11y: string;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
    >
      <MaterialCommunityIcons name={icon} size={glyphSizes.sm} color={colors.accent} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: {
    gap: spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  text: {
    flex: 1,
  },
  label: {
    ...typography.caption,
  },
  value: {
    ...typography.dataSmall,
    fontVariant: ['tabular-nums'],
  },
  note: {
    ...typography.caption,
  },
  iconButton: {
    width: touchTarget.min,
    height: touchTarget.min,
    alignItems: 'center',
    justifyContent: 'center',
  },
  textButton: {
    minHeight: touchTarget.min,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  textButtonLabel: {
    ...typography.bodySmall,
    fontWeight: '600',
  },
  shareRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    minHeight: touchTarget.min,
  },
  emergency: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: spacing.sm,
    marginTop: spacing.xs,
  },
  alignStart: {
    alignSelf: 'flex-start',
    paddingHorizontal: 0,
  },
  pressed: {
    opacity: 0.6,
  },
});
