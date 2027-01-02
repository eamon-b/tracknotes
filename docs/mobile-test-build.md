# Tracknotes — Test Build Runbook

How to get an installable Android build of the Tracknotes app (`mobile/`) onto a phone or
emulator for testing, without a store release. Everything here was run end to end on
2026-09-22 from a fresh clone. iPhones get test builds through TestFlight instead (see "iOS:
TestFlight" below). The release story (worker, site, store build) is under "Full
release" at the end.

## What you need

| Thing | Where it comes from |
| --- | --- |
| `EXPO_TOKEN` in the environment | An Expo access token for the `eamonb123` account (expo.dev → Account settings → Access tokens). Set as an env var; `eas` reads it and never prompts. Without it, `npx eas-cli login` interactively once instead. |
| Node 22 + the mobile deps | `cd mobile && npm ci` — `eas` resolves `app.json` through the project's own `expo` package, so the install has to exist even though the compile happens in the cloud. |
| Android signing | Already on EAS ("Build Credentials 5VV8EkbWj9"); nothing to supply. Every profile signs with it, so any build upgrades over any other install of `com.tracknotes.app`. |

No Android SDK, Java or Xcode is needed locally: EAS compiles in the cloud and hands back an
artifact URL.

## Make the APK

```bash
cd mobile
npm ci
npx eas-cli@latest build --non-interactive --profile preview --platform android
```

- `preview` is the test profile: a standalone release-mode app (no Metro, no dev menu) built
  as an **`.apk`**, which is what a phone can install directly. `production` builds an
  **`.aab`** that only Play Console can consume; `development` builds the dev client, which is
  useless without a running Metro.
- The command blocks for ~20-25 minutes (queue + build). Add `--no-wait` to return
  immediately and poll instead:

  ```bash
  npx eas-cli@latest build:list --platform android --limit 3 --non-interactive
  npx eas-cli@latest build:view <build-id> --json | grep -E '"status"|applicationArchiveUrl'
  ```

- The build bakes in the `env` block of `eas.json`'s `base` profile: the deployed comments/plans
  API (`https://api.tracknotes.info`), the contour tile server and the offline tile
  bucket. A test build therefore talks to **production** data and syncs to the real account of
  whichever device installs it. To point a test build somewhere else, edit those values in
  `eas.json` before building — `.env.local` is only read by Metro, never by EAS.
- **Check the worker is current first.** A build that calls a route the deployed worker lacks
  gets 404s: shared-waypoint shares stay queued, but shared-waypoint deletes and reports are
  discarded as if they had succeeded (`mobile/src/sync/comment-sync.ts`), and deploying later
  does not bring them back. Shared waypoints shipped this way (#141). The *Deploy comments API*
  workflow deploys `main` after every merge that changes the worker (`docs/deploys.md`), so
  before any build check that its latest run's `deploy` job succeeded, that
  `npx wrangler d1 migrations list DB --remote` (in `workers/comments-api/`, with the Cloudflare
  credentials) lists nothing to apply, and that `scripts/probe-comments-api.sh` passes. If any
  fails, deploy `main` per step 1 of "Full release". Never deploy the worker from an unmerged branch for a test build: test builds use the
  production API, so that would ship unreviewed worker code to every installed app.
- The version is `expo.version` in `app.json` (`0.1.0`). The Android `versionCode` is kept by
  EAS, not `app.json` (`cli.appVersionSource: "remote"` in `eas.json`; the first build after the
  switch seeds it from the local value, `1`). Test builds reuse the current `versionCode`; each `production` build bumps
  it (`autoIncrement`), since Play rejects a reused one — see "Full release".
  `npx eas-cli@latest build:version:get -p android` shows the current value.
- Each cloud profile compiles two ABIs, not React Native's default four, set by
  `ORG_GRADLE_PROJECT_reactNativeArchitectures` in `eas.json`: `preview` is `arm64-v8a,x86_64`
  (64-bit phones and the emulator), `development-device` and `production` are
  `arm64-v8a,armeabi-v7a` (every phone, no emulator). `development` keeps all four. So a
  `preview` APK will not install on a 32-bit-only phone; add `armeabi-v7a` to its list for one,
  and see "Things that go wrong" before going back to more than two. The same profiles cap
  Gradle at two workers (`--max-workers=2` in `gradleCommand`).

### From CI

`.github/workflows/mobile-build.yml` runs the mobile tests and typecheck, then the same command,
waiting for the build to finish (about 25 minutes, mostly EAS's queue). It is manual
only, so nothing builds on push: Actions → *Mobile build* → *Run workflow*, with a choice of
branch and profile (`preview` by default). This works from the GitHub mobile app too.

It needs an `EXPO_TOKEN` repository secret (Settings → Secrets and variables → Actions). The
run fails if the tests fail (no build is started) or the EAS build errors or is canceled, and
its summary links the build page and, once finished, the install file.

## Install it

When the build finishes, `build:view` (or the build page at
`https://expo.dev/accounts/eamonb123/projects/tracknotes/builds/<build-id>`) gives an
`applicationArchiveUrl`. Artifacts expire 30 days after the build.

**On a phone:** open the build page on the phone and tap *Install*, or send the artifact URL
to the phone and open it. Android asks to allow installs from the browser the first time.

**On the emulator / a USB-connected phone:**

```bash
curl -L -o /tmp/tracknotes.apk '<applicationArchiveUrl>'
adb install -r /tmp/tracknotes.apk
adb shell am start -n com.tracknotes.app/.MainActivity
```

`-r` replaces whatever `com.tracknotes.app` is already there — including the dev client, so
reinstall the dev build (`eas build --profile development --platform android`) when you go back
to Metro work. App data (SQLite plans, comments outbox, downloaded tiles) survives the swap
because the package name and signing key are the same.

### Check a photo keeps its location

Needs a phone whose picker can be asked: Android 13 or later where `adb shell getprop build.version.extensions.t` prints 23 or more.
Posting is to the API the build uses: on production, delete the comment afterwards.

- Attach a library photo that has a location (the gallery's details show a map) to a comment.
  The app itself must not ask for access to your photos; the picker may offer to include the location.
  Include it, post, save the posted photo on a computer and run `exiftool <file>`: the position, hemisphere and capture time match the gallery, and the photo is the right way up.
- Attach it again, choosing not to include the location: the photo still posts, and `exiftool` lists its capture time and no GPS values at all.
  Zeros, or a position of 0 deg, 0 deg, are a fail: Android blanks a location rather than removing its tags, and the app must not copy the blanks.
- Attach a third: note whether the picker asks again or remembers the last answer.
- Attach a photo saved with no fix, including its location if asked: take it indoors with the phone's own camera, location tagging on, and run `exiftool` on the original to check that it has no position, or one of 0 deg, 0 deg (the moto g86 writes 0,0 with N and E).
  It posts with its capture time and no GPS values at all; a position of 0 deg, 0 deg is a fail.
- On an older phone the picker asks nothing, and the photo posts with no GPS values.

## iOS: TestFlight

iPhones get test builds through TestFlight, not ad hoc installs: testers are invited by email instead of having their device registered and the app rebuilt, the TestFlight app installs and updates the build, and the build is the same `production` build an App Store release uses.
There is no `preview` build for iOS.

What you need on top of the table above:

| Thing | Where it comes from |
| --- | --- |
| Apple Developer Program membership | The maintainer's account. |
| iOS signing | EAS made and keeps the App Store distribution certificate and provisioning profile. A new capability needs the profile renewed, and so an Apple sign-in (below). |
| App Store Connect app record | Exists, bundle id `com.tracknotes.app`. |

`ios.infoPlist.ITSAppUsesNonExemptEncryption` is `false` in `app.json`: the app's only encryption is HTTPS and the iOS Keychain (expo-secure-store), which are exempt, and declaring it stops App Store Connect asking the export-compliance question on every build.

### Getting the current app onto an iPhone (owner checklist)

Signing, the App Store Connect app, the upload and an internal tester group all work: build 0.1.0 (1), from commit `1b30c470` (2026-12-13), is processed in TestFlight, in the internal group "Team (Expo)", until mid-March 2027.
As of 2027-01-02 nobody has installed it, so the app has no recorded run on an iPhone.
Install a current build rather than that one: `main` has moved on a long way, and the iOS fixes for opening files and attaching photos came after it.

1. Check *iOS simulator check* (below) is green for what you are about to build, and that the worker is current (see "Make the APK").
2. From an up-to-date `main` with nothing uncommitted, in a real terminal:

   ```bash
   cd mobile
   npm ci
   npx eas-cli@latest build --profile production --platform ios --auto-submit
   ```

   Leave out `--non-interactive` this once.
   The app has gained one capability since build 1, Associated Domains (`ios.associatedDomains`, for shared-plan links), and the provisioning profile made for build 1 predates it.
   EAS turns the capability on for the app id and renews the profile only when it can sign in to Apple, so sign in when asked and accept its offer to update the profile.
   Without that, the build is expected to fail at signing, saying the profile doesn't support Associated Domains.
   If it asks to set up push notifications, answer no: the app's notifications are all local.
   Nothing else native is new: background location is an `Info.plist` key, which needs no capability.
3. Apple processes the upload for about 10-30 minutes; it then shows in App Store Connect → the app → TestFlight.
   "Ready to Submit" there is about external testing: internal testers need no Beta App Review.
4. On the iPhone, accept the tester invitation (sent to the invited Apple Account's email), install the TestFlight app, and install Tracknotes from it.

The build number is kept by EAS (`cli.appVersionSource: "remote"`) and bumped on every `production` build (`autoIncrement`), as App Store Connect rejects a reused one.
`--auto-submit` uploads the finished build with `eas submit` (the `submit.production` profile in `eas.json`).

Then, on the iPhone, the things no simulator shows:

- **Background GPS**: on a guide's map, turn GPS on, tap the record button, Start recording, Continue, and allow location "Always" (iOS may ask about that later, by itself).
  Lock the phone and walk for 15 minutes or more: the blue location indicator shows, and the dotted line has no gap when you come back.
  Then close the app while recording: recording stops, and the track is under Breadcrumb tracks.
- **Off-route alert**: set a short distance in Settings → Breadcrumb tracks, allow notifications, and walk past it, once with the app open and once locked with a recording running.
- **Battery**: note the percentage before and after an hour's recording with the screen off.
- **Offline maps**: download a pack on Wi-Fi with the app left open, turn on airplane mode, close and reopen the app, and pan and zoom that trail.
- **App links**: tap a `https://tracknotes.info/shared-plan.html?s=…` link in Messages or Notes; it opens the plan in the app, not Safari.
  (Typing it into Safari's address bar never opens an app.)
- **Files**: in Files (iCloud Drive too) and Mail, open a `.gpx` with Tracknotes; the import review opens.
- **Photos**: attach a library photo to a comment and check it shows on the website. This posts to the production API: delete the comment afterwards.
- **Photo location**: in the Photos app, pick a photo that shows a map when you swipe up on it, and attach it to a comment from the library.
  The app must not ask for access to your photos.
  Open the posted photo on a computer, save the file, and look at its details (Preview on a Mac: Tools → Show Inspector → GPS; or `exiftool <file>`): the position, hemisphere and capture time match the Photos app, and the photo is the right way up.
  Do it with a portrait photo and, on a phone that has it, a 48 MP one (HEIF Max): that one must upload too, as a JPEG under 5 MB.
  Then pick the photo again with Location switched off under the picker's Options: the posted file has no position.
  A photo taken with the comment's own Camera button has a capture time but no position; that is expected.
- **Screens opened from a sheet**: the map's layers sheet → "Find places along this route" on an imported guide, and the record sheet → "Tracks and settings": each screen opens and the app still takes taps.
- **Compass and share sheet**: the map arrow turns with the phone; Export GPX offers Save to Files and your watch's app.

### iOS: simulator check

`.github/workflows/ios-simulator.yml` (*iOS simulator check*) is the only thing here that compiles for iOS, as nobody works on it on a Mac.
It runs on a pull request that touches the native config (`app.json`, `eas.json`, dependencies, `plugins/`, `modules/`) or the check itself, and from Actions → *Run workflow* on any branch.
It uses no EAS build, no secrets and no Apple account, and runs on GitHub's standard `macos-26` runner, which is free for a public repository (the `-large` and `-xlarge` labels are not).

- *Build* compiles the Release app twice: for the simulator, and for a phone, which is the compile a TestFlight build does, less the signing.
  They use Xcode 26; EAS builds Expo SDK 58 with Xcode 27.1.
  GitHub has an `xcode-27` runner too, but on 2027-01-02 four of five jobs asking for it were dropped after 15 minutes without one; the fifth compiled the simulator app with Xcode 27.1.
- *Smoke* installs the simulator app on an iPhone and an iPad and runs `mobile/scripts/ios/smoke.sh`: it opens every main screen a `tracknotes://` link reaches, opens GPX and `.tracknotes.json` files, sets a location, puts an offline pack in place, and fails if the app dies, the log has a fatal error, or a screen is not what `mobile/scripts/ios/screen-rules.js` expects.
  Each screen must show phrases from its body (not just its title), have something drawn under the header, and show neither error boundary's message nor "Loading map"; a map must also have its tiles drawn.
  A screen that is only waiting for the network (a map without tiles or still loading, or "Couldn't reach the server") is opened again after 30 seconds, at most twice, and at most six times in a run: a simulator sometimes takes minutes to check a server's certificate.
  Nothing else gets a second chance: not a crash, a restart, an error message, an empty screen, the offline map, or the map while walking (a fresh map would hide one that went blank on the way).
  Each reopening is a `RETRY` line in the run's summary and a warning on the run, with the stalled picture kept as `<screen>-stalled-<n>.png`; a screen that often needs one has a fault to look for.
  The rules are plain JavaScript, so `npx jest scripts/ios` shows on any machine that each one fails on a bad screen; a new screen needs a rule there as well as a `check` line.
  The screenshots, the text read from them, and the app's log are the `smoke-iphone` and `smoke-ipad` artifacts.
- Nothing taps the screen, so anything behind a button is unchecked. `?pane=elevation` and `?pane=list` on a guide link exist so the other two panes can be seen.
- It reads from the production API and tile servers and writes to neither: the app registers a device only when a hiker first posts.

### Testers

In App Store Connect → the app → TestFlight, add internal testers (people on the App Store Connect team, up to 100; no review) and they get an email invite to install through the TestFlight app.
External testers (up to 10,000, by email or a public link) need each build to pass Beta App Review first, which needs the Test Information page filled in.
A TestFlight build expires 90 days after upload.

### Later builds

`eas build --non-interactive --profile production --platform ios --auto-submit` does not work yet: without prompts `eas submit` refuses to run unless `submit.production.ios.ascAppId` is set in `eas.json` (the app's Apple ID number, App Store Connect → App Information), and it is not.
It also needs an App Store Connect API key stored on EAS (`eas credentials`, or when `eas submit` offers; role App Manager); whether the first submit stored one has not been checked.
With both, later builds should run without prompts; that is untested.
The *Mobile build* workflow builds Android only.

Every build still talks to the production API (see "Make the APK"), and iOS builds come out of the Expo Free plan's monthly iOS allowance.

## App links (shared-plan URLs open the app)

A shared-plan link, `https://tracknotes.info/shared-plan.html?s=<id>`, opens the app when the site vouches for the build's signature (docs/architecture/mobile.md, `navigation/`).
The two values live in the site's files, not the app, so a new value goes live with a Vercel deploy and needs no new build:

- iOS: `public/.well-known/apple-app-site-association` `appIDs` is `<Team ID>.com.tracknotes.app`, the Team ID from developer.apple.com → Membership details.
  The build's provisioning profile needs the Associated Domains capability; EAS adds it from `ios.associatedDomains` when it builds (an interactive build asks to sync capabilities the first time).
  iOS reads the file through Apple's CDN when the app is installed, so a change can take a day to reach an installed build; reinstall to pick it up sooner.
- Android: `public/.well-known/assetlinks.json` `sha256_cert_fingerprints` lists the SHA-256 of every certificate a shipped build is signed with: the EAS upload keystore (`eas credentials -p android` → the build's keystore shows it), and, once the app is on Google Play, Play's app signing key (Play Console → Test and release → App integrity → App signing).
  Android verifies when the app is installed; `adb shell pm get-app-links com.tracknotes.app` should say `tracknotes.info: verified`, and `adb shell pm verify-app-links --re-verify com.tracknotes.app` asks again.

`src/web/app-links.test.ts` fails while either file still holds a placeholder or names another app.

## Things that go wrong

- **`Gradle build daemon disappeared unexpectedly`, EAS error
  `EAS_BUILD_UNKNOWN_GRADLE_ERROR`** — the worker (4 vCPU, 15.6 GB) ran out of memory, or
  something else killed the daemon: the daemon log stops with no `OutOfMemoryError` and no JVM
  crash report. Since Expo SDK 58, compiling all four ABIs overlaps the JVMs, Metro, `hermesc`
  and clang by more than the worker has (build `8ad43463`, killed in worklets `x86_64`), which
  is why `eas.json` builds two. If it comes back, take an ABI off the failing profile, or set
  `android.resourceClass` to `large` in `eas.json` if the Expo plan allows it (the account is on
  the Free plan). The GitHub log only says `Build failed`; the Gradle output is on the EAS build
  page.
- **The build is `CANCELED` at exactly 45 minutes and the Gradle output stops long before** — EAS
  ended it at its time limit; the Actions run fails with it. Build `796c9c6e`, on two ABIs and
  four Gradle workers, printed nothing after 620 s, with `:app:configureCMakeRelWithDebInfo` as
  the last `:app` task, although that task finishes locally. The cause was not found; `eas.json`
  caps the workers because of it.
- **`This account has used its Android builds from the Free plan this month`** — not a build
  failure. EAS refuses the build straight after the upload, so no build page exists and the
  Actions run fails in the *EAS build* step after about two minutes. The message gives the reset
  date.
- **`Distribution Certificate is not validated for non-interactive builds`** — iOS only.
  EAS has no Apple sign-in to check the certificate with; run the build once without
  `--non-interactive`. Android never needs this. See "iOS: TestFlight".
- **The build picks up uncommitted changes.** `eas` uploads the working tree (minus
  `.gitignore`/`.easignore`), not `HEAD`, and records `HEAD`'s hash as `gitCommitHash`. Commit
  first if the recorded commit is meant to match what was built.
- **No EAS Update / OTA.** `expo-updates` is not installed and `app.json` has no
  `updates`/`runtimeVersion`, so every change — JS included — reaches a phone only through a
  new build. (Installing `expo-updates` is itself a native change and would need a new build.)

## Full release

The three pieces ship independently; the app is last because it is the only one that cannot
be rolled forward without a reinstall. The detailed rationale is under "Deploy" in
`plans/day-planner.md`.

1. **Comments/plans worker** (`workers/comments-api/`). The *Deploy comments API* workflow
   does this after every merge that changes the worker (`docs/deploys.md`): check its latest
   run's `deploy` job succeeded (a destructive migration fails it, and is applied by hand). By hand (or *Run workflow* on it), migration first, from `main`,
   with `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` in the environment:

   ```bash
   cd workers/comments-api && npm ci
   npx wrangler d1 migrations list DB --remote   # what would apply
   npm run migrate:remote && npm run deploy
   cd ../.. && scripts/probe-comments-api.sh
   ```

   `/health` answers even while a new route 404s, so the probe script also checks a route from
   each migration that added routes (200 once deployed, 404 before) and one that needs a token
   (401 once deployed). Add a line to its `PROBES` whenever a new migration adds routes.

2. **Site.** Vercel builds `main` on push. `VITE_API_BASE_URL=https://api.tracknotes.info`
   is set on the Vercel project's Production environment (added 2026-09-22, moved from
   `api.contour-map-tiles.net` 2026-10-31; Preview builds take the staging API instead,
   `docs/architecture/workers.md` "staging"); without it the
   planner is local-only. To confirm a deploy carries it, grep every script `my-plan.html`
   loads (its entry and `modulepreload` chunks) for `api.tracknotes.info`. The URL sits in
   whichever chunk Rollup puts the shared API client in — `assets/client-*.js` in the
   6 Nov 2026 build, not `plan-viewer-*.js` — and that moves between builds, so don't
   look in one named file:

   ```bash
   site=https://tracknotes.info
   curl -s "$site/my-plan.html" | grep -oE 'assets/[^"'"'"']+\.js' | sort -u |
     while read -r asset; do
       curl -s "$site/$asset" | grep -q api.tracknotes.info && echo "carries the API base: $asset"
     done
   ```

   No line printed means the deploy was built without `VITE_API_BASE_URL`.

3. **App, store build.** Release checklist gate (the rest of the store checklist is issue
   #31): before building, the comments API's remote migrations are all applied
   (`npx wrangler d1 migrations list DB --remote` lists nothing to apply) and
   the worker is deployed from `main` (the latest *Deploy comments API* run's `deploy` job succeeded), with
   `scripts/probe-comments-api.sh` passing. A build
   that ships ahead of its worker loses writes to routes that 404 (#141).

   Bump `expo.version` in `mobile/app.json`; the `versionCode` is bumped
   by EAS on every `production` build (the first upload used `1`). Then run (or use the
   *Mobile build* workflow with the `production` profile):

   ```bash
   cd mobile && npx eas-cli@latest build --non-interactive --profile production --platform android
   ```

   The `.aab` it produces is uploaded through Play Console (or `eas submit`, not yet set up).
   On iOS the same `production` build goes to TestFlight (see "iOS: TestFlight"), and an App Store release is submitted for review from App Store Connect using a build that has already been through TestFlight.

   **Release notes for the first build after #228.** Since the Australia contour archive was
   retired, the worker's `contours` source serves Copernicus GLO-30, so installed builds from
   before #228 now draw GLO-30 contours on Australian trails while their credits screen
   (`CONTOURS_LINE`) still says "SRTM (NASA) in Australia". No code can change a shipped build
   (no OTA), and the line still carries the full Copernicus notice, so the licence is met; the
   wording is only out of date until hikers update. Say so in the store release notes, e.g.
   "Contour lines in Australia now come from the Copernicus GLO-30 elevation model, as
   everywhere else; the map credits say so." The current `credits.ts` names only GLO-30.
