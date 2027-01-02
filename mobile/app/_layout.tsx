import { useEffect } from 'react';
import { Stack, useRouter, router, type ErrorBoundaryProps } from 'expo-router';
import { Alert } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StatusBar } from 'expo-status-bar';
import { ThemeProvider, useTheme } from '../src/theme';
import {
  HeaderActions,
  HeaderIconButton,
  headerRightOptions,
  headerStatusBarOptions,
} from '../src/navigation/HeaderIconButton';
import { DeadEndScreen } from '../src/navigation/DeadEndScreen';
import { pickGpxFile } from '../src/features/import/import-gpx';
import { forgetLaunchUrl, useIncomingFile } from '../src/features/import/incoming-file';
import { registerPlanSync, unregisterPlanSync } from '../src/sync/plan-sync';
import { useTrailDataUpdates } from '../src/hooks/useTrailDataUpdates';
// Also defines the background-location task, which TaskManager needs at load.
import { restoreBreadcrumbsOnLaunch } from '../src/features/breadcrumb/breadcrumb-recorder';

/**
 * My Guides is under whatever a link opens. Without an anchor a cold start from
 * a shared-plan link has that one screen and nothing beneath it: no back arrow,
 * and on iOS no way to the rest of the app but closing it.
 */
export const unstable_settings = { anchor: 'index' };

function ThemedStack() {
  const { colors, isDark } = useTheme();
  const router = useRouter();

  // A GPX or .tracknotes.json opened from outside the app — a file manager's
  // "open with", a downloaded attachment, the share sheet — arrives as a launch
  // URL rather than through the picker below, and lands on the same review
  // screen. Mounted here because it is the one component guaranteed to exist
  // for the whole app lifetime.
  useIncomingFile();

  // Newer trail data published to R2 since this build (waypoint fixes, new
  // trails) is fetched in the background; a guide picks it up when next opened.
  useTrailDataUpdates();

  // Every local plan edit goes through one store hook; this is where that hook
  // is pointed at the outbox. Mounted here for the same reason as the line
  // above — the root layout is the only component alive for the whole session,
  // and a plan can be edited from the Plan screen, a waypoint detail or a
  // shared-plan import, none of which should each have to wire their own sync.
  useEffect(() => {
    registerPlanSync();
    return () => unregisterPlanSync();
  }, []);

  // A fresh launch has nothing armed: make sure no background location is
  // left running, and close a breadcrumb the app was closed while recording.
  useEffect(() => {
    restoreBreadcrumbsOnLaunch().catch(() => undefined);
  }, []);

  // The picker runs here rather than on the import screen so that screen only
  // ever has to process a URI it was given — see app/import.tsx.
  const onImport = async () => {
    try {
      const picked = await pickGpxFile();
      if (!picked) return;
      router.push({
        pathname: '/import',
        params: { uri: picked.uri, fileName: picked.fileName },
      });
    } catch (err: unknown) {
      Alert.alert(
        'Could not open that file',
        err instanceof Error ? err.message : 'The file picker failed.',
      );
    }
  };

  return (
    <>
      <Stack
        screenOptions={{
          headerStyle: { backgroundColor: colors.accent },
          headerTintColor: colors.accentText,
          headerTitleStyle: { color: colors.accentText },
          contentStyle: { backgroundColor: colors.background },
          ...headerStatusBarOptions(isDark),
        }}
      >
        <Stack.Screen
          name="index"
          options={{
            title: 'Tracknotes',
            // `plus` imports a GPX file as a new guide. `cog` is the same
            // affordance — and the same icon — as the guide header: Settings is
            // app-wide, so it must be reachable without opening a guide first.
            ...headerRightOptions(
              <HeaderActions>
                <HeaderIconButton
                  name="plus"
                  accessibilityLabel="Import GPX"
                  onPress={() => void onImport()}
                />
                <HeaderIconButton
                  name="cog"
                  accessibilityLabel="Settings"
                  onPress={() => router.push('/settings')}
                />
              </HeaderActions>,
            ),
          }}
        />
        <Stack.Screen name="settings" options={{ title: 'Settings' }} />
        {/* Every route this account shared, hidden ones included (Settings,
            and the share screen's "already shared" message). */}
        <Stack.Screen name="my-shared-routes" options={{ title: 'My shared routes' }} />
        {/* Recorded breadcrumbs (export, save as a guide, delete) and the
            auto-record and off-route alert settings. */}
        <Stack.Screen name="breadcrumbs" options={{ title: 'Breadcrumb tracks' }} />
        {/* About a community route (status, report, delete, remove). Root
            level, not in the guide stack, so it opens without the trail being
            downloaded — offline included. */}
        <Stack.Screen name="community-route" options={{ title: 'Community route' }} />
        {/* Modal: review an imported GPX before it becomes a guide. */}
        <Stack.Screen name="import" options={{ title: 'Import GPX', presentation: 'modal' }} />
        {/* Modal: share an imported guide to the community. */}
        <Stack.Screen
          name="share-route"
          options={{ title: 'Share to community', presentation: 'modal' }}
        />
        {/* A plan someone shared: `tracknotes://plan/<shareId>`, or the
            share link on tracknotes.info, which `+native-intent.tsx` rewrites
            to this route (`src/navigation/app-links.ts`). */}
        <Stack.Screen name="plan/[shareId]" options={{ title: 'Shared plan' }} />
        {/* A link the app has no screen for. */}
        <Stack.Screen name="+not-found" options={{ title: 'Tracknotes' }} />
        {/* Guide group renders its own nested Stack (header + provider). */}
        <Stack.Screen name="guide/[trailId]" options={{ headerShown: false }} />
      </Stack>
      {/* Android's; iOS takes the style from each screen (headerStatusBarOptions). */}
      <StatusBar style={colors.statusBarStyle} />
    </>
  );
}

export default function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <ThemeProvider>
        <ThemedStack />
      </ThemeProvider>
    </GestureHandlerRootView>
  );
}

/**
 * Expo Router shows this in place of the whole app when any screen throws while
 * drawing. Without it the error reaches React Native, which closes a release
 * build, and a crash in the guide marked "Hiking now" then repeats on every
 * launch, since a launch opens that guide: the hiker loses every other guide
 * with it. The way out goes to My Guides before remounting the stack, so a crash
 * on the screen a link opened is not drawn again (the launch's own jump to the
 * current guide happens once per process, and a file that started the app is not
 * imported again: `forgetLaunchUrl`).
 *
 * Outside `RootLayout`, so it brings its own theme.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  return (
    <ThemeProvider>
      <DeadEndScreen
        title="Something went wrong"
        body="That screen couldn’t be shown. Your guides, plans and downloads are still on this phone."
        detail={error.message}
        action="Go to My Guides"
        onAction={() => {
          router.dismissTo('/');
          forgetLaunchUrl();
          void retry();
        }}
      />
    </ThemeProvider>
  );
}
