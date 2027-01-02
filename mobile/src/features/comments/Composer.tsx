/**
 * Comment composer — note text, optional water-flow chip, one optional photo,
 * plus the inline display-name prompt for first-time posters.
 *
 * Posting is offline-first (`submitComment` writes to SQLite and enqueues), so
 * the only hard network dependency in this flow is registering the device the
 * very first time. That request CAN fail, and when it does the composer must
 * say so instead of silently swallowing a rejected promise: `finish()` catches
 * everything, keeps the draft (text / water status / photo) and the typed name,
 * and renders the failure inline. Retrying is then one tap.
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import type { WaterStatus } from '@lib/comments-api-types';
import { Modal } from '../../navigation/Modal';
import { useTheme } from '../../theme';
import { KeyboardAvoidingModalContent } from '../../navigation/KeyboardAwareScrollView';
import { glyphSizes, radii, spacing, touchTarget, typography } from '../../tokens';
import { apiErrorMessage } from '../../api/error-message';
import {
  WATER_STATUS_OPTIONS,
  isWaterFamily,
  relativeDate,
  waterStatusMeta,
} from '../guide/waypoint-detail';
import { useCommentDraftsStore } from './comment-drafts-store';
import { photoExists } from './photo-files';
import {
  MAX_COMMENT_LENGTH,
  PHOTO_QUALITY,
  canPostComment,
  selectedPhotoFromResult,
  type SelectedPhoto,
} from './photo-upload';
import { prepareIosPhoto } from './ios-photo';
import { MAX_DISPLAY_NAME_LENGTH, validateDisplayName } from './display-name';
import { ContributionLicence } from './ContributionLicence';

/** Fallback copy when the failure isn't something we can be specific about. */
export const POST_FAILED_MESSAGE = "Couldn't post your comment. Please try again.";

/** Shown when the OS picker / camera throws (denied, cancelled mid-flight, …). */
export const PHOTO_FAILED_MESSAGE = "Couldn't attach that photo. Please try again.";

/** Characters remaining at which the composer starts counting down. */
const COUNTDOWN_FROM = 200;

const isIos = () => Platform.OS === 'ios';

/** The picked photo ready to upload, or null when the hiker cancelled. */
async function photoFromResult(
  result: ImagePicker.ImagePickerResult,
): Promise<SelectedPhoto | null> {
  if (!isIos()) return selectedPhotoFromResult(result);
  return result.canceled ? null : prepareIosPhoto(result.assets[0]);
}

export interface ComposerSubmitArgs {
  text: string | null;
  waterStatus: WaterStatus | null;
  /** When the hiker chose the water status, ISO; null without one. */
  observedAt: string | null;
  photo: SelectedPhoto | null;
  displayName?: string;
}

export function Composer({
  draftKey,
  waypointType,
  registered,
  onSubmit,
}: {
  /** Which place's draft this is (`comment-drafts-store` `commentDraftKey`). */
  draftKey: string;
  waypointType: string;
  registered: boolean;
  onSubmit: (args: ComposerSubmitArgs) => Promise<void>;
}) {
  const { colors } = useTheme();
  const showWater = isWaterFamily(waypointType);
  // The draft lives in the store, not here, so it outlasts this screen and the app.
  const draft = useCommentDraftsStore((s) => s.drafts[draftKey]);
  const updateDraft = useCommentDraftsStore((s) => s.update);
  const clearDraft = useCommentDraftsStore((s) => s.clear);
  const text = draft?.text ?? '';
  const waterStatus = draft?.waterStatus ?? null;
  const observedAt = waterStatus ? (draft?.waterStatusAt ?? null) : null;
  const photo = draft?.photo ?? null;
  const [openedAtMs] = useState(() => Date.now());
  /** The hiker has changed the draft since this screen opened: it is no longer a find. */
  const [touched, setTouched] = useState(false);
  const change = useCallback(
    (next: Parameters<typeof updateDraft>[1]) => {
      setTouched(true);
      updateDraft(draftKey, next);
    },
    [updateDraft, draftKey],
  );
  const setPhoto = useCallback((next: SelectedPhoto | null) => change({ photo: next }), [change]);
  // An old draft's photo may have been cleared from the cache since.
  const photoUri = photo?.uri;
  useEffect(() => {
    if (photoUri && !photoExists(photoUri)) updateDraft(draftKey, { photo: null });
  }, [photoUri, updateDraft, draftKey]);
  const [busy, setBusy] = useState(false);
  /** A photo is being picked, converted or shrunk: Post waits, or it would go without it. */
  const [preparing, setPreparing] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [error, setError] = useState<string | null>(null);

  const hasContent = canPostComment({ text, waterStatus });
  const canPost = hasContent && !busy && !preparing;
  const charactersLeft = MAX_COMMENT_LENGTH - text.length;

  // Both picker flows are fire-and-forget from an onPress, so they own their
  // failures rather than leaving a rejected promise behind.
  const pickFromLibrary = useCallback(async () => {
    setError(null);
    setPreparing(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: PHOTO_QUALITY,
        exif: isIos(),
        allowsMultipleSelection: false,
        base64: false,
        // iPhone photos are HEIC, which the picker passes through untouched
        // and the API does not take. This has iOS convert them, so `quality`
        // applies; the metadata that drops is put back by `prepareIosPhoto`.
        // No effect on Android.
        preferredAssetRepresentationMode:
          ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      });
      const selected = await photoFromResult(result);
      if (selected) setPhoto(selected);
    } catch {
      setError(PHOTO_FAILED_MESSAGE);
    } finally {
      setPreparing(false);
    }
  }, [setPhoto]);

  const takePhoto = useCallback(async () => {
    setError(null);
    setPreparing(true);
    try {
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return;
      const result = await ImagePicker.launchCameraAsync({
        quality: PHOTO_QUALITY,
        exif: isIos(),
        base64: false,
      });
      const selected = await photoFromResult(result);
      if (selected) setPhoto(selected);
    } catch {
      setError(PHOTO_FAILED_MESSAGE);
    } finally {
      setPreparing(false);
    }
  }, [setPhoto]);

  // Never rejects: a failed submit becomes inline error state with the draft
  // (and the typed display name) intact.
  const finish = useCallback(
    async (displayName?: string) => {
      setBusy(true);
      setError(null);
      try {
        await onSubmit({
          text: text.trim().length > 0 ? text.trim() : null,
          waterStatus,
          observedAt,
          photo,
          displayName,
        });
        clearDraft(draftKey);
        setPromptOpen(false);
      } catch (err) {
        // Keep `promptOpen` as-is so "Save & post" is the retry button.
        setError(apiErrorMessage(err, POST_FAILED_MESSAGE));
      } finally {
        setBusy(false);
      }
    },
    [onSubmit, text, waterStatus, observedAt, photo, clearDraft, draftKey],
  );

  const handleSubmit = useCallback(() => {
    if (!canPost) return;
    if (!registered) {
      setError(null);
      setPromptOpen(true);
      return;
    }
    void finish();
  }, [canPost, registered, finish]);

  const savePromptedName = useCallback(() => {
    if (busy) return;
    const check = validateDisplayName(nameDraft);
    if (!check.ok) {
      setError(check.message);
      return;
    }
    void finish(check.value);
  }, [busy, nameDraft, finish]);

  const errorText = error ? (
    <Text style={[styles.error, { color: colors.danger }]} accessibilityRole="alert">
      {error}
    </Text>
  ) : null;

  return (
    <View
      style={[styles.composer, { borderColor: colors.border, backgroundColor: colors.surface }]}
    >
      {draft && !touched && (
        <View style={styles.draftRow}>
          <Text style={[styles.hint, { color: colors.textSecondary }]}>
            {`Unsent draft · ${relativeDate(draft.savedAt, openedAtMs)}`}
          </Text>
          <Pressable
            onPress={() => clearDraft(draftKey)}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Discard draft"
            hitSlop={spacing.md}
          >
            <Text style={[styles.actionLink, { color: colors.textSecondary }]}>Discard</Text>
          </Pressable>
        </View>
      )}

      {showWater && (
        <View style={styles.waterChips}>
          {WATER_STATUS_OPTIONS.map((status) => {
            const meta = waterStatusMeta(status);
            const color = colors[meta.colorToken];
            const active = waterStatus === status;
            return (
              <Pressable
                key={status}
                onPress={() =>
                  change(
                    active
                      ? { waterStatus: null, waterStatusAt: null }
                      : { waterStatus: status, waterStatusAt: new Date().toISOString() },
                  )
                }
                accessibilityRole="button"
                accessibilityLabel={`Water report: ${meta.label}`}
                accessibilityState={{ selected: active }}
                style={[
                  styles.waterChip,
                  { borderColor: color },
                  active && { backgroundColor: color },
                ]}
              >
                <Text
                  style={[styles.waterChipText, { color: active ? colors.textInverse : color }]}
                >
                  {meta.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <TextInput
        style={[styles.input, { color: colors.textPrimary, borderColor: colors.border }]}
        placeholder={showWater ? 'Add a note or water report…' : 'Add a note…'}
        placeholderTextColor={colors.textSecondary}
        value={text}
        onChangeText={(next) => {
          change({ text: next });
          setError(null);
        }}
        multiline
        // The server refuses a longer one for good, and by then the hiker may be
        // days past where it was written.
        maxLength={MAX_COMMENT_LENGTH}
        editable={!busy}
      />
      {charactersLeft <= COUNTDOWN_FROM && (
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          {`${charactersLeft} character${charactersLeft === 1 ? '' : 's'} left`}
        </Text>
      )}

      {photo ? (
        <View style={styles.photoChip}>
          <Image
            source={{ uri: photo.uri }}
            style={[styles.photoChipImage, { backgroundColor: colors.background }]}
            contentFit="cover"
            cachePolicy="disk"
            accessibilityIgnoresInvertColors
          />
          <Pressable
            onPress={() => setPhoto(null)}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="Remove photo"
            hitSlop={spacing.sm}
            style={[styles.photoChipRemove, { backgroundColor: colors.scrim }]}
          >
            <Text style={[styles.photoChipRemoveIcon, { color: colors.textInverse }]}>×</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.photoActions}>
          <Pressable
            onPress={() => void pickFromLibrary()}
            disabled={busy || preparing}
            accessibilityRole="button"
            accessibilityLabel="Add photo from library"
            hitSlop={spacing.xs}
            style={[styles.photoButton, { borderColor: colors.border }]}
          >
            <Text style={[styles.photoButtonIcon, { color: colors.accent }]}>🖼</Text>
            <Text style={[styles.photoButtonText, { color: colors.textSecondary }]}>Photo</Text>
          </Pressable>
          <Pressable
            onPress={() => void takePhoto()}
            disabled={busy || preparing}
            accessibilityRole="button"
            accessibilityLabel="Take a photo"
            hitSlop={spacing.xs}
            style={[styles.photoButton, { borderColor: colors.border }]}
          >
            <Text style={[styles.photoButtonIcon, { color: colors.accent }]}>📷</Text>
            <Text style={[styles.photoButtonText, { color: colors.textSecondary }]}>Camera</Text>
          </Pressable>
        </View>
      )}

      {preparing && (
        <View style={styles.preparing} accessibilityLiveRegion="polite">
          <ActivityIndicator color={colors.accent} />
          <Text style={[styles.hint, { color: colors.textSecondary }]}>Preparing your photo…</Text>
        </View>
      )}

      {photo && !hasContent && (
        <Text style={[styles.hint, { color: colors.textSecondary }]}>
          {showWater
            ? 'Add a few words or a water report to post this photo.'
            : 'Add a few words to post this photo.'}
        </Text>
      )}

      {/* Inline failure surface. While the name prompt is open the same message
          is repeated inside the modal, which is what the user is looking at. */}
      {!promptOpen && errorText}

      <ContributionLicence
        verb="posting"
        what={photo ? 'your comment and photo' : 'your comment'}
      />

      <Pressable
        onPress={handleSubmit}
        disabled={!canPost}
        accessibilityState={{ disabled: !canPost, busy: busy || preparing }}
        accessibilityRole="button"
        accessibilityLabel="Post comment"
        style={[styles.submit, { backgroundColor: canPost ? colors.accent : colors.accentMuted }]}
      >
        {busy ? (
          <ActivityIndicator color={colors.accentText} />
        ) : (
          <Text style={[styles.submitText, { color: colors.accentText }]}>Post</Text>
        )}
      </Pressable>

      <Modal
        visible={promptOpen}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (!busy) setPromptOpen(false);
        }}
      >
        {/* The name field sits mid-screen; edge-to-edge Android no longer
            resizes the window for the keyboard, so without this it covers
            the field and the Save button (see KeyboardAvoidingModalContent). */}
        <KeyboardAvoidingModalContent>
          <View style={[styles.modalBackdrop, { backgroundColor: colors.scrim }]}>
            <View style={[styles.modalCard, { backgroundColor: colors.surfaceElevated }]}>
              <Text style={[styles.modalTitle, { color: colors.textPrimary }]}>
                Choose a display name
              </Text>
              <Text style={[styles.modalHint, { color: colors.textSecondary }]}>
                Shown next to your comments. You can change it later in Settings.
              </Text>
              <TextInput
                style={[styles.input, { color: colors.textPrimary, borderColor: colors.border }]}
                placeholder="e.g. Trail Ghost"
                placeholderTextColor={colors.textSecondary}
                value={nameDraft}
                onChangeText={(next) => {
                  setNameDraft(next);
                  setError(null);
                }}
                autoFocus
                editable={!busy}
                maxLength={MAX_DISPLAY_NAME_LENGTH}
              />
              {errorText}
              <View style={styles.modalActions}>
                <Pressable
                  onPress={() => setPromptOpen(false)}
                  disabled={busy}
                  accessibilityRole="button"
                  style={styles.modalButton}
                >
                  <Text style={[styles.actionLink, { color: colors.textSecondary }]}>Cancel</Text>
                </Pressable>
                <Pressable
                  onPress={savePromptedName}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel={
                    error ? 'Retry posting comment' : 'Save display name and post'
                  }
                  style={[styles.modalButton, styles.modalSave, { backgroundColor: colors.accent }]}
                >
                  {busy ? (
                    <ActivityIndicator color={colors.accentText} />
                  ) : (
                    <Text style={[styles.submitText, { color: colors.accentText }]}>
                      {error ? 'Try again' : 'Save & post'}
                    </Text>
                  )}
                </Pressable>
              </View>
            </View>
          </View>
        </KeyboardAvoidingModalContent>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  composer: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.md,
    padding: spacing.md,
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  draftRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  waterChips: { flexDirection: 'row', gap: spacing.sm },
  waterChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  waterChipText: { ...typography.dataSmall, fontWeight: '600' },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.sm,
    padding: spacing.md,
    minHeight: 64,
    ...typography.body,
    textAlignVertical: 'top',
  },
  error: { ...typography.bodySmall },
  hint: { ...typography.bodySmall },

  photoActions: { flexDirection: 'row', gap: spacing.sm },
  photoButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  photoButtonIcon: { ...typography.dataSmall },
  photoButtonText: { ...typography.dataSmall, fontWeight: '600' },
  preparing: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  photoChip: { alignSelf: 'flex-start' },
  photoChipImage: { width: 88, height: 88, borderRadius: radii.md },
  photoChipRemove: {
    position: 'absolute',
    top: -spacing.xs,
    right: -spacing.xs,
    width: glyphSizes.xl,
    height: glyphSizes.xl,
    borderRadius: radii.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  photoChipRemoveIcon: { ...typography.titleSmall, lineHeight: glyphSizes.md },

  submit: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.md,
    borderRadius: radii.sm,
    minHeight: touchTarget.min,
  },
  submitText: { ...typography.titleSmall },
  actionLink: { ...typography.titleSmall },

  modalBackdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  modalCard: { width: '100%', borderRadius: radii.lg, padding: spacing.lg, gap: spacing.md },
  modalTitle: { ...typography.titleLarge },
  modalHint: { ...typography.bodySmall },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.sm },
  modalButton: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radii.sm,
  },
  modalSave: { minWidth: touchTarget.min, alignItems: 'center' },
});
