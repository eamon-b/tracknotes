/**
 * A link the app has no screen for: a mistyped or truncated `tracknotes://`
 * link, or one made by a newer version. In place of Expo Router's own
 * "Unmatched Route" page, which is written for developers (it prints the URL
 * and links to a sitemap of every screen).
 */

import { useRouter } from 'expo-router';
import { DeadEndScreen } from '../src/navigation/DeadEndScreen';

export default function NotFoundScreen() {
  const router = useRouter();
  return (
    <DeadEndScreen
      title="This link doesn’t open anything"
      body="It may be incomplete, or made by a newer version of Tracknotes."
      action="Go to My Guides"
      onAction={() => router.dismissTo('/')}
    />
  );
}
