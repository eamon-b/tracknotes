/**
 * "Where am I", every way it might be asked for: decimal degrees, DMS, the
 * local grid reference (NZTM2000 / MGA2020 / UTM), a Plus Code, and — only on
 * a tap, online, and only when the build has a key — what3words. Each line can
 * be copied; the share button sends them all.
 *
 * Everything but what3words is worked out on the phone and works offline
 * (`location-formats.ts`). The what3words line sends this one position to
 * what3words when, and only when, the hiker taps it (`what3words.ts`).
 */

import React, { useMemo, useState } from 'react';
import { Pressable, Share, StyleSheet, Text, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { useTheme } from '../../theme';
import { glyphSizes, spacing, touchTarget, typography } from '../../tokens';
import { copyToClipboard } from './clipboard';
import { locationFormats, locationShareText } from './location-formats';
import { fetchThreeWordAddress, isW3wEnabled } from './what3words';

type W3wState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'done'; words: string }
  | { kind: 'failed'; message: string };

export function LocationReadout({ lat, lon }: { lat: number; lon: number }) {
  const { colors } = useTheme();
  const formats = useMemo(() => locationFormats(lat, lon), [lat, lon]);
  const [w3w, setW3w] = useState<W3wState>({ kind: 'idle' });
  const [copied, setCopied] = useState<string | null>(null);
  // A new position is a new address: never show the last one's words.
  const [w3wFor, setW3wFor] = useState({ lat, lon });
  if (w3wFor.lat !== lat || w3wFor.lon !== lon) {
    setW3wFor({ lat, lon });
    setW3w({ kind: 'idle' });
  }

  const words = w3w.kind === 'done' ? w3w.words : null;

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

  const showW3w = async () => {
    setW3w({ kind: 'loading' });
    const result = await fetchThreeWordAddress(lat, lon);
    setW3w(
      result.ok
        ? { kind: 'done', words: result.words }
        : { kind: 'failed', message: result.message },
    );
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

      {isW3wEnabled() ? (
        <View style={styles.row}>
          <View style={styles.text}>
            <Text style={[styles.label, { color: colors.textSecondary }]}>what3words</Text>
            {w3w.kind === 'done' ? (
              <Text selectable style={[styles.value, { color: colors.textPrimary }]}>
                {`///${w3w.words}`}
              </Text>
            ) : w3w.kind === 'failed' ? (
              <Text style={[styles.note, { color: colors.danger }]}>{w3w.message}</Text>
            ) : (
              <Text style={[styles.note, { color: colors.textSecondary }]}>
                Online only. Showing it sends this position to what3words.
              </Text>
            )}
          </View>
          {w3w.kind === 'done' ? (
            <IconButton
              icon={copied === 'w3w' ? 'check' : 'content-copy'}
              a11y="Copy what3words address"
              onPress={() => void copy('w3w', `///${w3w.words}`)}
            />
          ) : (
            <Pressable
              onPress={() => void showW3w()}
              disabled={w3w.kind === 'loading'}
              accessibilityRole="button"
              accessibilityLabel="Show the what3words address (sends this position to what3words)"
              style={({ pressed }) => [styles.textButton, pressed && styles.pressed]}
            >
              <Text style={[styles.textButtonLabel, { color: colors.accent }]}>
                {w3w.kind === 'loading' ? 'Asking…' : w3w.kind === 'failed' ? 'Try again' : 'Show'}
              </Text>
            </Pressable>
          )}
        </View>
      ) : null}

      <Pressable
        onPress={() => void share(locationShareText(formats, words))}
        accessibilityRole="button"
        accessibilityLabel="Share this position"
        style={({ pressed }) => [styles.shareRow, pressed && styles.pressed]}
      >
        <MaterialCommunityIcons name="share-variant" size={glyphSizes.sm} color={colors.accent} />
        <Text style={[styles.textButtonLabel, { color: colors.accent }]}>Share all</Text>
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
  pressed: {
    opacity: 0.6,
  },
});
