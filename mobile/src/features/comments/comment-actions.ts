/**
 * The waypoint feed's own-comment actions — delete and retry — as the screen
 * runs them: a delete is confirmed first (a tap on the wrong row should not
 * remove a trail report for good), and either one that fails says so instead
 * of becoming an unhandled rejection from an `onPress`. Also why a write the
 * outbox gave up on was refused, in words.
 */

import { Alert } from 'react-native';
import { apiErrorMessage } from '../../api/error-message';

/**
 * Run an async action, alerting `failureTitle` with a sentence the hiker can
 * act on if it throws. Never rejects; resolves to whether it succeeded.
 */
export async function runCommentAction(
  action: () => Promise<unknown>,
  failureTitle: string,
  fallbackMessage: string,
): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    Alert.alert(failureTitle, apiErrorMessage(error, fallbackMessage));
    return false;
  }
}

/**
 * The reason a failed outbox row gives, as something to show after "Failed to
 * send", or '' when it has none worth showing. A row stores `code: message`,
 * and the server's messages are written for people ("Photo must be at most
 * 5 MB"); a body that was not the API's (`http_error`, a hotspot's sign-in page)
 * and an exception on this phone (`local_error`) are not; `localReason` is what
 * to say for the latter, when the caller knows what it can only mean.
 */
export function failureReason(lastError: string | null, localReason = ''): string {
  const split = lastError?.indexOf(': ') ?? -1;
  if (!lastError || split < 0) return '';
  const code = lastError.slice(0, split);
  const message = lastError.slice(split + 2).trim();
  if (code === 'local_error') return localReason && `: ${localReason}`;
  if (code === 'http_error' || message === '') return '';
  return `: ${message}`;
}

/** Ask before deleting the hiker's own comment; `onDelete` runs only on Delete. */
export function confirmDeleteComment(onDelete: () => Promise<unknown>): void {
  Alert.alert('Delete comment', 'Delete your comment? This can’t be undone.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Delete',
      style: 'destructive',
      onPress: () =>
        void runCommentAction(
          onDelete,
          'Couldn’t delete comment',
          'Your comment wasn’t deleted. Please try again.',
        ),
    },
  ]);
}

/** Re-send what is waiting in the outbox, alerting if that fails outright. */
export function retryComment(onRetry: () => Promise<unknown>): Promise<boolean> {
  return runCommentAction(
    onRetry,
    'Couldn’t send comment',
    'Your comment is still saved on this phone. Please try again.',
  );
}
