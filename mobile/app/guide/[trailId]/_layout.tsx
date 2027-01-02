/**
 * Guide navigator — a nested Stack scoped to one trail.
 *
 * Wraps its screens in a GuideProvider so `index` and `downloads` share a
 * single loaded (and direction-applied) trail. The header exposes the guide
 * title plus icon-only quick actions: routes, plan, offline maps and app
 * settings — and, for a community route, "About this route" (status, report,
 * delete), or for an import, "Share to community".
 */

import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useTheme } from '../../../src/theme';
import {
  HeaderActions,
  HeaderIconButton,
  headerRightOptions,
  headerStatusBarOptions,
  nestedBackOptions,
} from '../../../src/navigation/HeaderIconButton';
import { GuideProvider } from '../../../src/features/guide/GuideContext';
import { useTrailTitle } from '../../../src/features/guide/use-trail-title';
import { GuidePositionProvider } from '../../../src/features/guide/GuidePositionContext';
import { isCommunityRouteId } from '@lib/community-types';
import { isApiConfigured } from '../../../src/api/client';
import { TodayHeaderButton } from '../../../src/features/plan/TodayHeaderButton';

export default function GuideLayout() {
  const { trailId } = useLocalSearchParams<{ trailId: string }>();
  const { colors, isDark } = useTheme();
  const router = useRouter();
  const title = useTrailTitle(trailId);
  const community = isCommunityRouteId(trailId);
  // Only an import can be shared (a community route already is one).
  const shareable = trailId.startsWith('u_') && isApiConfigured();

  return (
    <GuideProvider trailId={trailId}>
      {/* Hoisted so the index panes AND the waypoint detail screen share one
          GPS session (distance-from-me / ETA on the detail screen). */}
      <GuidePositionProvider>
        <Stack
          screenOptions={({ navigation, route }) => ({
            headerStyle: { backgroundColor: colors.accent },
            headerTintColor: colors.accentText,
            headerTitleStyle: { color: colors.accentText },
            contentStyle: { backgroundColor: colors.background },
            ...headerStatusBarOptions(isDark),
            ...nestedBackOptions(
              navigation.getState().routes[0]?.key === route.key,
              navigation.canGoBack(),
              () => navigation.goBack(),
            ),
          })}
        >
          <Stack.Screen
            name="index"
            options={{
              title,
              // `calendar-today` for today's plan (only when there is one),
              // `routes` (a branching path) for alternates, `calendar-check` for
              // the day-split planner, `download` for tile packs, `cog` for the
              // app-wide settings the root header also links to.
              ...headerRightOptions(
                <HeaderActions>
                  {community && (
                    <HeaderIconButton
                      name="information-outline"
                      accessibilityLabel="About this community route"
                      onPress={() =>
                        router.push({ pathname: '/community-route', params: { id: trailId } })
                      }
                    />
                  )}
                  {shareable && (
                    <HeaderIconButton
                      name="share-variant"
                      accessibilityLabel="Share to community"
                      onPress={() => router.push({ pathname: '/share-route', params: { trailId } })}
                    />
                  )}
                  {/* Only while the plan has a day dated today. */}
                  <TodayHeaderButton trailId={trailId} />
                  <HeaderIconButton
                    name="routes"
                    accessibilityLabel="Routes"
                    onPress={() =>
                      router.push({
                        pathname: '/guide/[trailId]/routes',
                        params: { trailId },
                      })
                    }
                  />
                  <HeaderIconButton
                    name="calendar-check"
                    accessibilityLabel="Plan"
                    onPress={() =>
                      router.push({
                        pathname: '/guide/[trailId]/plan',
                        params: { trailId },
                      })
                    }
                  />
                  <HeaderIconButton
                    name="download"
                    accessibilityLabel="Offline maps"
                    onPress={() =>
                      router.push({
                        pathname: '/guide/[trailId]/downloads',
                        params: { trailId },
                      })
                    }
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
          <Stack.Screen name="downloads" options={{ title: 'Offline maps' }} />
          <Stack.Screen name="routes" options={{ title: 'Routes' }} />
          <Stack.Screen name="plan" options={{ title: 'Plan' }} />
          <Stack.Screen name="today" options={{ title: 'Today' }} />
          {/* A Plan screen day card's waypoints; titled "Day N" from within. */}
          <Stack.Screen name="day" options={{ title: 'Day' }} />
          {/* A stretch of the route as a file for a GPS watch (Plan, Day, Today). */}
          <Stack.Screen name="watch-export" options={{ title: 'For your watch' }} />
          {/* The resupply planner: a place in the guide of its own (from the
            Plan screen's Resupply row and a resupply waypoint's detail), not a
            task over the plan, so a regular screen rather than a modal. */}
          <Stack.Screen name="resupply" options={{ title: 'Resupply' }} />
          {/* Title is overridden with the waypoint name from within the screen. */}
          <Stack.Screen name="waypoint/[waypointId]" options={{ title: 'Waypoint' }} />
          {/* Add / edit a hiker waypoint; the screen sets its own title. */}
          <Stack.Screen
            name="waypoint-edit"
            options={{ title: 'New waypoint', presentation: 'modal' }}
          />
          {/* The on-phone OpenStreetMap search for an import, from the map's
            layers sheet: a modal, since it is a task with its own Done
            rather than a place in the guide. */}
          <Stack.Screen
            name="find-pois"
            options={{ title: 'Points of interest', presentation: 'modal' }}
          />
          {/* Title is overridden with the POI name from within the screen. */}
          <Stack.Screen name="poi/[poiKey]" options={{ title: 'Point of interest' }} />
        </Stack>
      </GuidePositionProvider>
    </GuideProvider>
  );
}
