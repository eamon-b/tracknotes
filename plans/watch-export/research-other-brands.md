# Watch export research: brands other than Garmin, Coros, Suunto and Polar

Researched 2026-12-13.
Scope: getting a Tracknotes route (up to ~3000 km, tens of thousands of track points, hundreds of named waypoints, plus day-by-day plans) onto Apple Watch, Wear OS, Amazfit, Huawei, Wahoo RIVAL and minor brands, and the aggregator route (Strava, Komoot, Ride with GPS and others).
Every claim carries a source and a status: **verified** means the cited page or source file was read directly during this research; **uncertain** means it rests on a search-result summary, a forum post, an old source, or an absence of evidence.
Nothing here was tested on a device.

## Summary

- No watch platform in this group lets a third-party phone app push a planned route into the vendor's own workout app through a public API; every native path is "the user opens a GPX file in the vendor's phone app".
- The one thing Tracknotes controls is the file and how it is handed over, so the quality of the GPX and of the share/open-with step is what decides whether this works.
- Strava has no API to create a route, Komoot's API is partner-only, and Ride with GPS is the only aggregator found with a documented public route-upload endpoint.
- Apple Watch has no native GPX import at all, so Apple Watch users need a third-party watch app (WorkOutDoors, Footpath, Gaia GPS, Komoot, Strava) or a Tracknotes watchOS app.

## Apple Watch

### What Apple's own apps do

- WorkoutKit syncs structured workouts (`CustomWorkout`, `SingleGoalWorkout`, `PacerWorkout`, `SwimBikeRunWorkout`) to the Workout app and has no route, course or map-path type. **verified** — https://developer.apple.com/documentation/workoutkit
- `HKWorkoutRoute` is recorded location data built with `HKWorkoutRouteBuilder` during a workout and finished after it ends, so it cannot carry a planned route for the Workout app to follow. **verified** — https://developer.apple.com/documentation/healthkit/hkworkoutroute
- Writing a fake workout with an `HKWorkoutRoute` to get a line onto the watch would pollute the hiker's health history and is not a supported route-following mechanism. **uncertain** (inference from the two documents above; one report says watchOS 26 offers "Race Route" against routes you have previously done, which is where such a hack would aim) — https://www.dcrainmaker.com/2025/09/apple-watch-workout-builder-ios26-watchos26.html
- Apple Maps lets users create and save custom walking and hiking routes, and they work without signal when synced to Apple Watch. **verified** (Apple newsroom, September 2024, so two years old) — https://www.apple.com/newsroom/2024/09/apple-maps-introduces-new-ways-to-explore-the-world/
- Apple Maps custom routes are drawn in Maps by tapping points; no source found describes importing a GPX file into Maps, in iOS 18 or iOS 26. **uncertain** (absence of evidence) — https://appleinsider.com/inside/apple-maps/tips/inside-apple-maps---how-to-get-the-most-out-of-your-iphones-navigation-app
- A November 2025 Apple Support Community thread asking for a native way to follow a GPX in the Workout app got only third-party suggestions (WorkOutDoors). **uncertain** (search summary; the page itself would not load) — https://discussions.apple.com/thread/256190635
- No 2026 source found announces native GPX import in watchOS 26 or later. **uncertain** (absence of evidence).

### Third-party Apple Watch apps that take a route

- WorkOutDoors imports GPX, TCX and FIT routes, stores vector maps on the watch for offline use, shows a breadcrumb of the whole route, uses turn directions if the file has them and otherwise generates them by "bend detection", gives off-route alerts, supports waypoints, and costs USD 8.99 once. **verified** (App Store listing, version 6.4, supports watchOS 26) — https://apps.apple.com/us/app/workoutdoors/id1241909999
- The WorkOutDoors listing does not state a route-length or point limit, nor which import methods (share sheet, Files, URL) it accepts. **verified** as a gap — same URL.
- Footpath imports GPX "from other apps and websites" and has an Apple Watch app with turn-by-turn navigation, but the watch app, offline maps and all exporting need the Elite subscription. **verified** — https://footpathapp.com/user-guide/
- Gaia GPS has an Apple Watch app: a saved route is sent from the phone with More > Send to Watch, it arrives with a Gaia Topo offline map, and only routes (not tracks) can be sent. **uncertain** (search summary of the help article; not fetched) — https://help.gaiagps.com/hc/en-us/articles/360058372613
- Gaia GPS imports GPX, KML, KMZ, GeoJSON and FIT, and no official public upload API was found (an unofficial CLI client exists). **uncertain** — https://help.gaiagps.com/hc/en-us/articles/115003639048 and https://gaiagpsclient.readthedocs.io/en/latest/cookbook.html
- AllTrails' Apple Watch app is not standalone (the phone must be nearby) and needs watchOS 10 and iOS 17; no source says it accepts an imported GPX on the watch. **uncertain** (search summary; the support page returned 403) — https://support.alltrails.com/hc/en-us/articles/37215421576724-Downloading-and-using-the-AllTrails-Apple-Watch-app
- Strava's Apple Watch app gained route selection, a map and navigation in a beta first seen in January 2026; whether it stays free and whether it works offline were not stated. **verified** (MacRumors, 26 January 2026) — https://www.macrumors.com/2026/01/26/strava-apple-watch-app-route-navigation/
- Komoot has a standalone Apple Watch app that browses and navigates planned routes. **uncertain** (search summary of Komoot's page) — https://www.komoot.com/applewatch
- Smaller GPX-on-watch apps exist (WristTopo, Tooboo, TouchTrails, Sports Tracker) and import GPX on the phone then sync to the watch. **uncertain** (App Store listings via search summary) — https://apps.apple.com/us/app/wristtopo-offline-navigation/id6739765329

### Could Tracknotes ship its own watchOS app?

- An Expo app can carry a native watchOS companion target through `@bacons/apple-targets` (`npx create-target watch`), which the package itself describes as experimental and outside the official Expo workflow. **uncertain** (search summary of the docs) — https://github.com/EvanBacon/expo-apple-targets
- A community `expo-watch-connectivity` module wraps WatchConnectivity for sending data from the phone app to that target. **uncertain** — https://github.com/ixacik/expo-watch-connectivity
- The watch app itself would be native Swift/SwiftUI (map or breadcrumb drawing, `HKWorkoutSession` for background GPS, off-route alerts), so it is a separate product to build and maintain, not a feature of the React Native app. **uncertain** (engineering judgement, not sourced).

## Wear OS: Pixel Watch, Samsung Galaxy Watch, OnePlus

### Samsung Health (native GPX route)

- Samsung Health imports a GPX file on the phone (Exercise tile > workout > Route target > Select route > Import GPX files, or from the watch's workout Settings > Route > Add on phone > Import from My Files) and the route is then followed on the watch. **verified** — https://www.samsung.com/us/support/answer/ANS10003407/
- Samsung states GPX routes are compatible with the Galaxy Watch5 Pro and Galaxy Watch Ultra only, and "not compatible with other Galaxy watch models". **verified** — same URL.
- Samsung's 2026 marketing mentions GPX import for the Galaxy Watch Ultra2, and nothing found extends it to the Watch8 or Watch8 Classic. **uncertain** (search summary) — https://www.samsung.com/us/samsung-health/
- The route applies to hiking, cycling and (on the Ultra) running, and the page gives no file-size, point-count or route-count limit and does not mention waypoints or turn-by-turn. **verified** as a gap — same Samsung URL.
- The import is a file picker inside Samsung Health; nothing found says Samsung Health appears as a share or open-with target for a `.gpx` file. **uncertain** (absence of evidence).
- Users report Samsung Health rejecting valid GPX files as "corrupt or invalid data", crashing on import, and needing broad media permission before a transfer to the Watch Ultra works. **uncertain** (community posts, various dates) — https://eu.community.samsung.com/t5/mobile-apps-services/unable-to-deploy-gpx-file-to-watch-ultra-via-samsung-health/td-p/11587405
- Samsung advises leaving distance between a route's start and end because the watch may not detect them when they are too close. **verified** — same Samsung URL.

### Pixel Watch and Google's apps

- No source found shows the Pixel Watch (Fitbit exercise app or Google Maps for Wear OS) importing a GPX or following a custom route; a retailer Q&A says the Pixel Watch 3 has no GPX import. **uncertain** (weak source, absence of evidence) — https://www.digitec.ch/en/s1/questionandanswer/i-would-like-to-use-the-watch-for-hiking-i-use-the-swisstopo-app-can-i-make-a-gpx-file-of-the-routes-858334
- Health Connect's `ExerciseRoute` is location data attached to an `ExerciseSessionRecord`, not an independent record, so like HealthKit it describes a recorded session and is not a channel for a planned route. **uncertain** (search summary of the Android docs) — https://developer.android.com/health-and-fitness/health-connect/features/exercise-routes

### Third-party Wear OS apps

- Komoot launched a rebuilt Wear OS app in October 2026 with offline maps, standalone navigation and rerouting on Galaxy Watch, Pixel Watch and OnePlus Watch. **uncertain** (search summary of trade press) — https://www.bikeradar.com/news/komoot-extends-its-phone-free-tech-to-wear-os-devices
- Komoot's own Samsung page lists Galaxy Watch 3 to 8 and Ultra, with saved routes browsable on the watch, turn-by-turn and offline maps. **verified** — https://www.komoot.com/samsung
- Strava's Wear OS app gained route following in late November 2026: routes saved in the phone app sync to the watch and show on a live map, saving routes needs a Strava subscription, and the app needs Wear OS 3+ and an Android phone. **verified** (the5krunner, 30 November 2026) — https://the5krunner.com/2026/11/30/quick-read-strava-wear-os/
- WristNav is a standalone Wear OS app that imports GPX from a file manager, Drive or email and navigates offline. **uncertain** (developer's own site via search summary) — https://boothy91.github.io/wrist-nav-site/guide.html
- Nothing was found either way on OsmAnd, Locus Map or AllTrails route following on Wear OS. **uncertain** (not researched to a conclusion).

## Amazfit / Zepp

- The Zepp app accepts GPX, TCX and KML track files; the documented flow is "Track file > Open via Zepp app > Save track > Send to watch". **verified** (Amazfit T-Rex 3 support page) — https://support.amazfit.com/en/amazfit_t-rex_3/docs/YIKVdXyA5oF5j9xZZXychDOwnBd
- The file reaches Zepp through the phone's "Open with" menu or by sharing from another app, and Zepp shows distance, gain and an elevation profile before saving to My Route. **verified** (Gadgets & Wearables, 10 February 2026) — https://gadgetsandwearables.com/2026/02/10/amazfit-route-planning/
- Route import is supported on the T-Rex series, Falcon, Cheetah models, GTR 4, GTS 4, Balance and newer Active and Bip devices, depending on firmware and Zepp version. **verified** — same Gadgets & Wearables URL.
- The watch flags drift from the course and recalculates if you stray more than 500 m, and simpler models show only a route line and position marker. **verified** — same URL.
- No source states a point, distance, file-size or route-count limit for Zepp imports, and none says whether GPX `<wpt>` waypoints survive the import. **verified** as a gap (both pages above); the limit itself is **uncertain**.
- Komoot routes sync into the Zepp app once the Komoot account is connected in the Zepp profile, on GTR 4, GTS 4, Active 2, Balance, Cheetah Pro/R/S, Falcon, T-Rex 2, T-Rex 3 and T-Rex Ultra. **verified** — https://www.komoot.com/amazfit
- An APK teardown of Zepp 10.3.0 in May 2026 found Strava saved-route import, said to be live on iOS and coming to Android; neither Zepp nor Strava was found confirming it. **uncertain** — https://gadgetsandwearables.com/2026/05/13/zepp-health-strava-import/

## Huawei / Huawei Health

- Huawei Health imports a downloaded route file at Me > My route > Import route, and the saved route is pushed with the upper-right menu > Send to wearable, then chosen on the watch under Workout > settings > Routes (HarmonyOS 6 watches: swipe up to More > Routes). **verified** — https://consumer.huawei.com/en/support/content/en-us15856822
- Huawei Health imports only `.gpx`, `.kml` and `.tcx`, and route import/export applies only to outdoor running, cycling and walking. **verified** (Huawei China support page) — https://consumer.huawei.com/cn/support/content/zh-cn15893332/
- Huawei's pages describe only the in-app import button and say nothing of opening a file from another app into Huawei Health; a Slovak how-to says importing from a phone file manager does not work. **uncertain** (the second half is a search summary) — https://touchit.sk/ako-importovat-gpx-trasu-do-huawei-hodiniek/812675/
- No file-size, point, distance or route-count limit is documented. **verified** as a gap (both Huawei pages).
- A route in a new area also needs the matching offline map downloaded to the watch. **uncertain** (search summary) — https://consumer.huawei.com/uk/support/content/en-gb16016532
- Komoot routes sync to Huawei Watch Fit 2, Fit 3, GT 3, GT 3 Pro, GT Runner, GT 4, GT 5, GT 5 Pro and Ultimate, with turn-by-turn on the watch. **verified** — https://www.komoot.com/huawei
- Wikiloc sends a trail to Huawei Health by converting it to GPX and following the same import and Send to wearable steps. **uncertain** (search summary; page returned 403) — https://help.wikiloc.com/article/1108-send-trails-from-wikiloc-to-your-huawei
- Huawei Health is not on Google Play for most Android phones (it is sideloaded or installed from AppGallery), which affects whether it ever appears in an Android chooser. **uncertain** (general knowledge, not sourced in this research).

## Wahoo ELEMNT RIVAL

- Wahoo's current route documentation (import of FIT, GPX or TCX through the Wahoo app, third-party route sync) names only the ELEMNT ACE, BOLT 3 and ROAM 3 bike computers and never the RIVAL watch. **uncertain** (search summary of titles) — https://support.wahoofitness.com/hc/en-us/articles/25936827245970
- A Wahoo forum answer to "can I load a GPS track onto the RIVAL" is "nope", and a 2022 review says the RIVAL's map feature is far from navigation. **uncertain** (undated forum post and a four-year-old review) — https://wahoox.forum.wahoofitness.com/t/rival-issues/16104?page=4 and https://the5krunner.com/2022/09/28/wahoo-rival-maps/
- The Wahoo Cloud API has create, update and delete route operations under a `routes_write` OAuth scope, with routes backed by FIT files, which serves the bike computers and not the RIVAL. **uncertain** (third-party mirror of the spec) — https://apis.io/apis/wahoo/wahoo-routes-api/
- Treat the RIVAL as unsupported for route following.

## Xiaomi, Mobvoi, Kospet and similar

- Xiaomi's Watch S4 pages and FAQs mention dual-band GNSS but no GPX import, route following or offline maps via Mi Fitness. **uncertain** (absence of evidence) — https://www.mi.com/global/product/xiaomi-watch-s4/
- Mobvoi TicWatch runs Wear OS, so it is covered by whichever Wear OS app the hiker installs (Komoot, Strava, WristNav). **uncertain** (not sourced specifically).
- Nothing was found for Kospet or other budget rugged brands, and they are not worth targeting beyond "here is a standard GPX file". **uncertain**.

## Aggregators and bridges

### Strava

- The Strava API v3 swagger has 29 paths and the only route operations are GET: `/routes/{id}`, `/athletes/{id}/routes`, `/routes/{id}/export_gpx`, `/routes/{id}/export_tcx` and `/routes/{id}/streams`. **verified** (swagger downloaded and parsed) — https://developers.strava.com/swagger/swagger.json
- `POST /uploads` creates an activity, not a route, so there is no way for Tracknotes to push a route into a user's Strava account. **verified** — same swagger and https://developers.strava.com/docs/reference/
- A user can create a Strava route from a GPX by hand on the website only: Dashboard > My Routes > Create New Route > upload. **verified** — https://support.strava.com/en-us/articles/15402061-how-do-i-create-a-route-from-a-gpx-file
- A July 2026 developer-forum post reports that Strava simplifies an imported GPX to fewer points. **uncertain** (user report) — https://communityhub.strava.com/developers-api-7/how-to-create-a-route-with-a-gpx-file-that-doesn-t-lose-resolution-13717
- Strava routes now reach Apple Watch and Wear OS through Strava's own watch apps, Garmin through Courses sync, and possibly Amazfit through Zepp (see above). **verified** for the first two, **uncertain** for Zepp — MacRumors and the5krunner URLs above, https://support.strava.com/en-us/articles/15401810-syncing-strava-routes-to-your-garmin-device
- Strava's API base URL moves to `api-v3.strava.com` on 4 January 2027. **uncertain** (search summary of the changelog) — https://developers.strava.com/docs/changelog/

### Komoot

- Komoot is the widest bridge in this group: its own apps on Apple Watch and Wear OS, and account-link route sync to Amazfit (Zepp), Huawei, Samsung, plus Garmin, Polar, Coros, Suunto and Wahoo. **verified** for Amazfit, Huawei and Samsung (pages above), **uncertain** for the full list — https://www.komoot.com/devices
- Komoot's OAuth2 document has a `tour-upload` scope beside `profile`, and client credentials come from "your account manager at komoot", so the API is partner-only with no self-service signup. **verified** — https://static.komoot.de/doc/auth/oauth2.html
- Since 27 February 2025 new Komoot users need Premium (USD 4.99/month or 59/year) to sync routes to connected devices; accounts with an earlier purchase keep sync. **verified** (DC Rainmaker, March 2025) — https://dcrainmaker.com/2025/03/komoots-expanded-paywalls-trying-to-make-sense-of-it.html
- Komoot was acquired by Bending Spoons in March 2025, which makes the terms of any partner programme hard to predict. **uncertain** (article comments) — same URL.
- Komoot imports GPX, FIT and TCX by hand on web and in the apps. **uncertain** (support page returned 403) — https://support.komoot.com/hc/articles/10115477099674
- A trail of thousands of kilometres is likely beyond what Komoot will plan or sync as one tour, so it would need splitting into sections. **uncertain** (not sourced; needs a test).

### Ride with GPS

- Ride with GPS has a documented public API with `POST /api/v1/routes.json`, a multipart upload of a GPX, TCX, KML or FIT file that is processed in the background and returns a task to poll. **verified** — https://ridewithgps.com/api/v1/doc/endpoints/routes.md
- It offers OAuth 2 for apps used by other people and an API key plus user token otherwise, and keys are requested from Ride with GPS. **verified** (docs index) — https://ridewithgps.com/api/v1/doc/llms.txt
- The upload page states no size limit and does not say whether waypoints are kept; route privacy follows the account default. **verified** as a gap — routes URL above.
- Ride with GPS syncs routes to Garmin, Wahoo and Hammerhead and to Apple Watch, and no Wear OS, Amazfit or Huawei support was found. **uncertain** (App Store listing via search summary) — https://apps.apple.com/us/app/id893687399
- It is a cycling product, so it reaches few of the watches in this document that the plain GPX file does not already reach.

### Others

- Footpath is a route planner with Apple Watch navigation and paid export to Garmin, Wahoo and Coros; no public API was found. **verified** for the features, **uncertain** for the API — https://footpathapp.com/user-guide/
- Gaia GPS: Apple Watch only among watches, manual import, no official API found. **uncertain** — sources above.
- Outdooractive and plotaroute: nothing conclusive was found on watch sync or an upload API in this research. **uncertain** (not researched to a conclusion).

## Share sheet and "Open with" behaviour

### What Tracknotes does today

- `mobile/src/features/plan/plan-export-share.ts` writes the plan GPX to the cache and calls `Sharing.shareAsync(uri, { mimeType: 'application/gpx+xml', UTI: 'com.topografix.gpx' })`. **verified** (repo).
- The app already declares `com.topografix.gpx` as an imported UTI and registers Android intent filters for `application/gpx+xml`, `text/xml`, `application/xml` and `application/octet-stream` with a `.gpx` path pattern, so it knows the receiving side of this problem. **verified** (repo, `mobile/app.json`).

### iOS

- `expo-sharing` on iOS presents a `UIActivityViewController` with the file URL, and uses the `UTI` option only to fix the file extension. **verified** (source) — https://github.com/expo/expo/blob/main/packages/expo-sharing/ios/SharingModule.swift
- An iOS app appears for a GPX file only if it declares the document type; developers report having to add an imported UTI declaration, and that some apps declare other identifiers or `public.xml`. **uncertain** (Apple developer forum threads) — https://developer.apple.com/forums/thread/118932
- One developer reports that on iOS 26 their app no longer appears under "Open with…" for GPX in Files. **uncertain** (single report) — https://developer.apple.com/forums/thread/804542
- Which of WorkOutDoors, Footpath, Gaia GPS, Komoot, Zepp and Huawei Health actually appear in the iOS share sheet for a `com.topografix.gpx` file from Tracknotes was not verifiable from documentation. **uncertain** — needs a device.

### Android

- `expo-sharing` on Android fires `Intent.ACTION_SEND` with `EXTRA_STREAM` and the given MIME type inside a chooser. **verified** (source) — https://github.com/expo/expo/blob/main/packages/expo-sharing/android/src/main/java/expo/modules/sharing/SharingModule.kt
- The vendor instructions for Zepp describe "Open with" from a file manager or chat app, which on Android is `ACTION_VIEW`, a different intent from the `ACTION_SEND` that `expo-sharing` sends. **verified** for the instructions (Amazfit pages above); that Zepp ignores `ACTION_SEND` is **uncertain**.
- So a watch companion app that only registers a view filter for GPX would not appear in Tracknotes' current share sheet, and the user would have to save the file and open it from a file manager. **uncertain** (inference; needs a device).
- Reaching those apps directly would need an `ACTION_VIEW` intent on a `content://` URI with read permission granted (for example `expo-intent-launcher`, which is not currently a dependency of `mobile/`). **verified** that it is not a dependency (repo); the approach is **uncertain** until tested.
- Receivers also differ on which MIME type they match (`application/gpx+xml`, `application/xml`, `text/xml`, `application/octet-stream`), which is why Tracknotes' own import filters list all four. **uncertain** for third-party apps (not sourced).
- Samsung Health and Huawei Health document only an in-app file picker, so for them the working step is "Save to Files/Downloads", then import inside the health app. **verified** for the documented flows (pages above).

## What the route file should look like

- GPX 1.1 is the one format every native path here accepts: Samsung Health takes only GPX; Zepp and Huawei Health take GPX, TCX and KML; WorkOutDoors takes GPX, TCX and FIT. **verified** (pages above).
- No vendor in this group documents a point or distance limit, so a whole 3000 km trail in one file is untested everywhere and should not be the default. **verified** as a gap.
- Per-section or per-day files, simplified to a few thousand points each, are the conservative shape, and the day plan already gives natural cut points. **uncertain** (judgement; the right point budget needs device tests).
- Whether named `<wpt>` waypoints show on the watch is undocumented for Samsung Health, Zepp and Huawei Health; WorkOutDoors supports waypoints. **verified** as a gap / **verified** for WorkOutDoors.

## Recommendation for Tracknotes

1. Make the GPX file the product for these brands: add a "For your watch" export that writes GPX 1.1 with a single `<trk>` (and optionally the same line as `<rte>` if testing shows a watch app needs it), split by plan day or by section, and simplified with the existing `src/lib/gpx-optimizer.ts` to a stated point budget.
2. Keep waypoints in the file but assume the watch may drop them; never rely on the watch to show water or resupply points, and say so in the export screen.
3. On Android, offer two actions rather than one: "Share" (today's `ACTION_SEND`) and "Open with…" (`ACTION_VIEW`), plus "Save to device", because Samsung Health and Huawei Health only import through their own file picker and Zepp is documented as an "Open with" target.
4. On iOS, keep `expo-sharing` with the `com.topografix.gpx` UTI and make sure "Save to Files" works, since Huawei Health and Samsung-style pickers start from Files.
5. Ship short per-brand instructions in the app and on the web (Apple Watch: WorkOutDoors / Footpath / Gaia; Galaxy Watch Ultra and Watch5 Pro: Samsung Health; other Wear OS: Komoot or a GPX app; Amazfit: Zepp; Huawei: Huawei Health), each naming the supported models and the unsupported ones (Pixel Watch natively, non-Ultra Galaxy Watches natively, Wahoo RIVAL, Xiaomi).
6. Do not build a Strava integration for routes: the API cannot create one.
7. Do not depend on Komoot: the API is partner-only, device sync is paywalled for new users, and ownership changed in 2025; at most, document "import the GPX into Komoot" as a manual bridge for users who already pay for it.
8. Park Ride with GPS: it is the only open route-upload API, but its device reach (Garmin, Wahoo, Hammerhead, Apple Watch) barely overlaps this document's brands.
9. Treat a Tracknotes watchOS app as a separate, later project: it is the only way to give Apple Watch users route following without a second paid app, but it is native Swift work on an experimental Expo target.
10. Before building, buy or borrow test time on four devices and settle the open questions below; the file shape and the Android intent choice both depend on them.

## Open questions only a real device can settle

- Does a GPX shared from Tracknotes with `ACTION_SEND` show Zepp, Komoot, WorkOutDoors-equivalents or Huawei Health in the Android chooser, or only with `ACTION_VIEW`?
- Which MIME type does each Android receiver match (`application/gpx+xml` versus `application/octet-stream` or XML types)?
- Which watch apps appear in the iOS share sheet for `com.topografix.gpx` on iOS 26 (WorkOutDoors, Footpath, Gaia GPS, Komoot, Zepp, Huawei Health)?
- What is the largest track (points and kilometres) Samsung Health, Zepp and Huawei Health will import and then transfer to the watch, and how do they fail past it (silent truncation, simplification, error)?
- Do Samsung Health, Zepp and Huawei Health keep `<wpt>` waypoints and their names, and do they read `<rte>` or only `<trk>`?
- Do they keep elevation from the file for the on-watch profile, and do they cope with multi-segment tracks (our route breaks) or join the segments with a straight line?
- Does a multi-`<trk>` file import as several routes or only the first?
- Does Samsung Health's route work on Galaxy Watch Ultra2 and anything newer than the two documented models?
- How does WorkOutDoors behave with a 30,000-point route and several hundred waypoints on the watch (memory, redraw speed, battery)?
- Does Strava's simplification of an uploaded GPX make a long hiking route unusable on its watch apps?
