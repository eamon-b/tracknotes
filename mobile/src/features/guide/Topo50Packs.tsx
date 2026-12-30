/**
 * The Offline maps screen's NZ Topo50 section: on a guide with Topo50 section
 * packs (`@lib/nz-topo50` `nzTopo50Packs`; Te Araroa: one per island), a
 * short note that they are optional, then a card per section with its own
 * Download / Cancel / Delete / Update (`topo50-pack-card`).
 *
 * Each pack is an ordinary pack to the downloads store, under its own id; the
 * tile service takes its one raster file from the id. The map draws a section
 * once the hiker has picked NZ Topo50 as the background map.
 */
import { useEffect, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { NzTopo50SectionPack } from '@lib/nz-topo50';
import { useTheme } from '../../theme';
import { radii, spacing, touchTarget, typography } from '../../tokens';
import { tileManager } from '../../services/tile-manager';
import { useDownloadsStore, type TrailDownload } from '../../state/downloads-store';
import { topo50CardModel } from './topo50-pack-card';

const IDLE: TrailDownload = { state: 'absent', downloading: false, progress: 0 };

/** The note above the cards. */
export const TOPO50_PACKS_NOTE =
  'Optional: the NZ Topo50 printed map for use with no signal, 5 km either side of the trail ' +
  '(2 km at the closest zoom), one download per island. The map shows it when you pick NZ Topo50 ' +
  'under Map layers → Background map; the offline map above still covers everywhere else.';

export function Topo50Packs({
  sections,
  baseUrl,
}: {
  sections: readonly NzTopo50SectionPack[];
  /** The pack host (`EXPO_PUBLIC_TILE_BASE_URL`); empty disables downloads. */
  baseUrl: string;
}) {
  const { colors } = useTheme();
  const packIds = useMemo(() => sections.map((s) => s.packId), [sections]);
  const hydrate = useDownloadsStore((s) => s.hydrate);
  const loadRemoteSizes = useDownloadsStore((s) => s.loadRemoteSizes);
  const checkForUpdates = useDownloadsStore((s) => s.checkForUpdates);

  // On open: what is on disk, what each pack weighs, and whether a downloaded
  // one has a newer version. The last two are quiet when the host is
  // unreachable.
  useEffect(() => {
    hydrate(packIds);
    if (!baseUrl) return;
    void loadRemoteSizes(packIds, baseUrl);
    void checkForUpdates(packIds, baseUrl);
  }, [packIds, baseUrl, hydrate, loadRemoteSizes, checkForUpdates]);

  return (
    <View
      style={[
        styles.panel,
        { backgroundColor: colors.surfaceElevated, borderColor: colors.border },
      ]}
    >
      <Text style={[styles.heading, { color: colors.textPrimary }]}>NZ Topo50 (optional)</Text>
      <Text style={[styles.meta, { color: colors.textSecondary }]}>{TOPO50_PACKS_NOTE}</Text>
      {sections.map((section) => (
        <Topo50PackCard key={section.packId} section={section} baseUrl={baseUrl} />
      ))}
    </View>
  );
}

function Topo50PackCard({ section, baseUrl }: { section: NzTopo50SectionPack; baseUrl: string }) {
  const { colors } = useTheme();
  const download = useDownloadsStore((s) => s.byTrail[section.packId]) ?? IDLE;
  const startDownload = useDownloadsStore((s) => s.startDownload);
  const cancel = useDownloadsStore((s) => s.cancel);
  const deleteTiles = useDownloadsStore((s) => s.deleteTiles);
  const checkForUpdates = useDownloadsStore((s) => s.checkForUpdates);

  // Bytes on the phone, re-read when the state moves (not on progress ticks).
  const sizeOnDisk = useMemo(
    () =>
      download.state === 'absent' ? 0 : tileManager.getTrailStatus(section.packId).totalSizeBytes,
    [section.packId, download.state],
  );
  // What an interrupted download left: re-read when one ends or the pack is
  // deleted (either replaces `download`), not on progress ticks.
  const keptBytes = useMemo(
    () => (download.downloading ? 0 : tileManager.getKeptDownloadBytes(section.packId)),
    [section.packId, download],
  );
  // A finished download re-derives the update badge rather than guessing it.
  useEffect(() => {
    if (baseUrl && !download.downloading && download.state === 'complete') {
      void checkForUpdates([section.packId], baseUrl);
    }
  }, [baseUrl, download.downloading, download.state, section.packId, checkForUpdates]);

  const model = topo50CardModel(section, download, {
    configured: baseUrl.length > 0,
    sizeOnDisk,
    keptBytes,
  });

  return (
    <View
      accessibilityLabel={model.title}
      style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}
    >
      <Text style={[styles.title, { color: colors.textPrimary }]}>{model.title}</Text>
      <Text style={[styles.meta, { color: colors.textSecondary }]}>{model.status}</Text>
      {model.updateBadge && (
        <Text
          style={[
            styles.badge,
            { color: colors.downloadActive, borderColor: colors.downloadActive },
          ]}
        >
          {model.updateBadge}
        </Text>
      )}
      {model.onDevice && (
        <Text style={[styles.meta, { color: colors.textSecondary }]}>{model.onDevice}</Text>
      )}
      {model.progress != null && (
        <View style={[styles.progressTrack, { backgroundColor: colors.surfaceElevated }]}>
          <View
            style={[
              styles.progressFill,
              {
                backgroundColor: colors.downloadActive,
                width: `${Math.round(model.progress * 100)}%`,
              },
            ]}
          />
        </View>
      )}
      <View style={styles.actions}>
        <CardButton
          label={model.primary.label}
          accessibilityLabel={`${model.primary.label} NZ Topo50 ${section.name}`}
          variant={model.primary.action === 'cancel' ? 'danger' : 'accent'}
          disabled={model.primary.disabled}
          onPress={() =>
            model.primary.action === 'cancel'
              ? void cancel(section.packId)
              : void startDownload(section.packId, baseUrl)
          }
        />
        {model.canDelete && (
          <CardButton
            label="Delete"
            accessibilityLabel={`Delete NZ Topo50 ${section.name}`}
            variant="danger"
            onPress={() => deleteTiles(section.packId)}
          />
        )}
      </View>
    </View>
  );
}

function CardButton({
  label,
  accessibilityLabel,
  variant,
  onPress,
  disabled,
}: {
  label: string;
  accessibilityLabel: string;
  variant: 'accent' | 'danger';
  onPress: () => void;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const bg = variant === 'accent' ? colors.accent : colors.danger;
  const fg = variant === 'accent' ? colors.accentText : colors.dangerText;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: !!disabled }}
      style={[styles.button, { backgroundColor: bg }, disabled && styles.buttonDisabled]}
    >
      <Text style={[styles.buttonLabel, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  panel: {
    borderRadius: radii.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.lg,
    gap: spacing.md,
  },
  heading: {
    ...typography.body,
    fontWeight: '600',
  },
  card: {
    borderRadius: radii.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    gap: spacing.sm,
  },
  title: {
    ...typography.body,
  },
  meta: {
    ...typography.caption,
  },
  badge: {
    ...typography.caption,
    alignSelf: 'flex-start',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.full,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  progressTrack: {
    height: spacing.sm,
    borderRadius: radii.full,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: radii.full,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  button: {
    flex: 1,
    minHeight: touchTarget.field,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.md,
    paddingHorizontal: spacing.md,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  buttonLabel: {
    ...typography.body,
    fontWeight: '600',
  },
});
