/**
 * The recorded breadcrumbs on this phone, newest first, each with Export GPX
 * (the share sheet), Save as a guide (the import screen, after which it is an
 * imported guide that can be shared to the community like any other) and
 * Delete. A recording still running is marked and cannot be deleted until it
 * stops.
 */

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { formatDistance } from '@lib/format-distance';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import { getDatabase } from '../../db/database';
import * as repo from '../../db/breadcrumbs-repo';
import { useSettingsStore } from '../../state/settings-store';
import { shareTrackGpx, trackFileForImport } from './breadcrumb-export';
import { useBreadcrumbStore } from './breadcrumb-recorder';

const HOW: Record<repo.BreadcrumbTrigger, string> = {
  manual: 'Record from here',
  'off-trail': 'Left the trail',
  'off-track-section': 'Off-track section',
};

function durationText(track: repo.BreadcrumbTrack): string | null {
  if (!track.endedAt) return null;
  const ms = Date.parse(track.endedAt) - Date.parse(track.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const min = Math.round(ms / 60000);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

export function BreadcrumbTrackList() {
  const { colors } = useTheme();
  const router = useRouter();
  const units = useSettingsStore((s) => s.units);
  const recordingId = useBreadcrumbStore((s) => s.recording?.trackId ?? null);
  const [tracks, setTracks] = useState<repo.BreadcrumbTrack[] | null>(null);

  // Bumped after a delete, and a recording starting or stopping, to re-read.
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let live = true;
    getDatabase()
      .then((db) => repo.listTracks(db))
      .then((list) => {
        if (live) setTracks(list);
      })
      .catch(() => {
        if (live) setTracks([]);
      });
    return () => {
      live = false;
    };
  }, [version, recordingId]);

  const fail = (title: string) => (e: unknown) =>
    Alert.alert(title, e instanceof Error ? e.message : 'Something went wrong.');

  const onExport = (id: string) => {
    shareTrackGpx(id).catch(fail('Could not export the track'));
  };

  const onSaveAsGuide = (id: string) => {
    trackFileForImport(id)
      .then(({ uri, fileName }) => router.push({ pathname: '/import', params: { uri, fileName } }))
      .catch(fail('Could not make a guide'));
  };

  const onDelete = (track: repo.BreadcrumbTrack) => {
    Alert.alert('Delete this track?', `${track.name} will be removed from this phone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          getDatabase()
            .then((db) => repo.deleteTrack(db, track.id))
            .then(reload)
            .catch(fail('Could not delete the track'));
        },
      },
    ]);
  };

  return (
    <View style={styles.section}>
      <Text style={[styles.label, { color: colors.textSecondary }]}>Recorded tracks</Text>
      {tracks && tracks.length === 0 && (
        <Text style={[styles.small, { color: colors.textSecondary }]}>
          None yet. Start one with the record button on a guide&apos;s map.
        </Text>
      )}
      {tracks?.map((t) => {
        const live = t.id === recordingId;
        const meta = [
          formatDistance(t.distanceM / 1000, units),
          durationText(t),
          `${t.pointCount} points`,
          HOW[t.trigger],
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <View
            key={t.id}
            style={[
              styles.panel,
              { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
            ]}
          >
            <Text style={[styles.body, { color: colors.textPrimary }]}>{t.name}</Text>
            <Text style={[styles.small, { color: colors.textSecondary }]}>
              {live ? 'Recording now · ' : ''}
              {meta}
            </Text>
            {!live && (
              <View style={styles.actions}>
                <Action label="Export GPX" onPress={() => onExport(t.id)} />
                <Action label="Save as a guide" onPress={() => onSaveAsGuide(t.id)} />
                <Action label="Delete" danger onPress={() => onDelete(t)} />
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

function Action({
  label,
  onPress,
  danger,
}: {
  label: string;
  onPress: () => void;
  danger?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      style={({ pressed }) => [styles.action, pressed && styles.pressed]}
    >
      <Text style={[styles.actionText, { color: danger ? colors.danger : colors.accent }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { gap: spacing.sm },
  label: { ...typography.titleLarge },
  panel: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    gap: spacing.xs,
  },
  body: { ...typography.body },
  small: { ...typography.bodySmall },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  action: { minHeight: touchTarget.min, justifyContent: 'center' },
  actionText: { ...typography.titleSmall },
  pressed: { opacity: 0.6 },
});
