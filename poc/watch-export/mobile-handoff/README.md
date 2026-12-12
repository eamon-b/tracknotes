# Watch export: mobile handoff layer (proof of concept)

How the Tracknotes app gets a route file (GPX, FIT, TCX) into a watch vendor's phone app.
Written 2026-12-13 against Expo SDK 58 (`expo-file-system` 58.0.14, `expo-sharing` 58.0.23, `expo-intent-launcher` 58.0.3).
Nothing under `mobile/` was changed; this folder is self-contained.

## What is here

- `handoff.ts` — the handoff layer: `writeHandoffFile`, `shareFile`, `openWith`, `saveToDevice`, `handoffActions`, and the `FORMAT_TYPES` and `WATCH_APPS` tables.
- `HandoffExampleScreen.tsx` — a bare test screen that runs each action and prints what the layer reported; it is the tool for the device checklist below, not app UI.
- `__tests__/handoff.test.ts` — 22 Jest cases with the native modules mocked.
- `evidence/coros-android-4.12.8-intent-filters.txt` — COROS's typed intent filters, read off an installed copy.
- `package.json`, `tsconfig.json`, `jest.config.js` — run the POC against the mobile project's own TypeScript, Jest and packages.

```bash
cd mobile && npm ci                       # the POC resolves its packages from mobile/node_modules
cd ../poc/watch-export/mobile-handoff
npm install                               # symlinks into mobile/node_modules, plus expo-intent-launcher
npm run typecheck                         # tsc 6.0.3, mobile's compiler options: passes
npm test                                  # mobile's Jest (jest-expo preset): 22 passed
```

## Findings in short

- COROS on Android is settled from its own manifest: it takes `ACTION_VIEW` on a `content://` URI for GPX under `application/gpx+xml`, `application/xml`, `text/xml`, `application/octet-stream` and by `.gpx` path, and it also has a catch-all `ACTION_SEND` filter.
- For every other vendor the filters are still unread; what exists is vendor instructions and forum reports, and they point the same way: "Open with" (`ACTION_VIEW`) is the route that works, and the share sheet (`ACTION_SEND`) is unreliable or absent.
- `application/vnd.ant.fit` and `application/vnd.garmin.tcx+xml` resolve to no app at all on the test phone, so a FIT has to travel as `application/octet-stream` and a TCX as `application/xml`.
- "Share" and "Save to device" need no new package and no rebuild; "Open with" needs `expo-intent-launcher`, a native module, so a new dev build and a new store build.
- `expo-intent-launcher` has three limits that matter here (below); if the device test shows they bite, a small local Expo module replaces it at the same rebuild cost.
- Nothing about iOS could be verified from this machine: no vendor publishes its document types, and there is no Mac or iPhone here.

## Per-vendor intent filters and document types

Confidence: **verified** = read from the installed app's manifest; **reported** = vendor instructions or user reports; **unknown** = no evidence found.

| App | Android package | `ACTION_VIEW` ("Open with") | `ACTION_SEND` (share sheet) | MIME types and extensions | iOS | Confidence |
| --- | --- | --- | --- | --- | --- | --- |
| COROS | `com.yf.smart.coros.dist` | Yes, `ExploreDetailActivity`, `content` and `file` schemes | Yes, `*/*` on `UriEntryActivity`; whether it imports a GPX from it is untested | `application/gpx+xml`, `application/gpx`, `application/xml`, `text/xml`, `text/plain`, the KML types; `application/octet-stream` and `binary/octet-stream` with no path condition; `*/*` only with a path matching `.gpx`, `.GPX`, `.kml`, `.KML` | "Copy to COROS" in the share sheet; UTIs unpublished | Android verified (4.12.8), iOS reported |
| Garmin Connect | `com.garmin.android.apps.connectmobile` | Yes: "listed as an app that can open it" for a downloaded GPX | Conflicting: a developer sending `application/gpx+xml` with a FileProvider URI did not see Connect; a user reports sharing from WhatsApp worked | Unread | "Copy to Connect" reported as coming and going | reported |
| Suunto | `com.stt.android.suunto` | Yes, but not from every file manager (ES File Explorer no, Solid Explorer yes), which suggests a narrow filter | No report of it | Unread | In-app file picker is the documented route; share-sheet reports conflict | reported |
| Zepp (Amazfit) | `com.huami.watch.hmwatchmanager` | Yes, the vendor's documented route | "Send it from the third-party app to Zepp" in one trade-press guide | GPX, TCX, KML by documentation; filter types unread | Share sheet / "Open with", per the same guides | reported |
| Polar Flow | `fi.polar.polarflow` | No evidence | No evidence | — | No evidence; file import is on the Flow website | unknown |
| Huawei Health | `com.huawei.health` | No evidence | No evidence | — | In-app import from Files | reported (in-app picker only) |
| Samsung Health | `com.sec.android.app.shealth` | No evidence | No evidence | — | — | reported (in-app picker only) |

### Sources

- COROS filters: `adb shell dumpsys package com.yf.smart.coros.dist` on a moto g86 power 5G, Android 16, COROS 4.12.8; saved in `evidence/`.
- Garmin, "listed as an app that can open it" and the `ACTION_SEND` report, with the sender's code: <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-andriod/332336/download-a-file-from-android-share-intent>.
- Garmin, "Open with" working or failing by file manager and app version: <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-andriod/224472/gpx-import-via-android-connect-app>.
- Garmin, the WhatsApp share and the iOS reports: `plans/watch-export/research-garmin.md` section 1b.
- Suunto, which file managers list it: <https://forum.suunto.com/topic/1459/gpx-import-into-sa-how-to-guide-android/35>.
- Zepp: <https://gadgetsandwearables.com/2026/02/10/amazfit-route-planning/> and the Amazfit "How to use navigation?" support pages.
- Polar, Huawei, Samsung, and the iOS column: `plans/watch-export/research-coros-suunto-polar.md` and `plans/watch-export/research-other-brands.md`.
- What `expo-sharing` sends: its source in `mobile/node_modules/expo-sharing/android/.../SharingModule.kt` (`ACTION_SEND`, `EXTRA_STREAM`, inside a chooser) and `ios/SharingModule.swift`.

### What the test phone resolves

`adb shell cmd package query-activities --brief` asks Android which activities would take an intent, without sending it.
The data URI was the one the app would really send, `content://com.tracknotes.app.FileSystemFileProvider/cached_expo_files/plan-export/day-3.<ext>`.

| Intent | Type | COROS | Tracknotes itself | Handlers in all |
| --- | --- | --- | --- | --- |
| `VIEW` `.gpx` | `application/gpx+xml` | yes | yes | 6 |
| `VIEW` `.gpx` | `application/octet-stream` | yes | yes | 11 |
| `VIEW` `.fit` | `application/octet-stream` | yes | no | 8 |
| `VIEW` `.fit` | `application/vnd.ant.fit` | no | no | 0 |
| `VIEW` `.tcx` | `application/vnd.garmin.tcx+xml` | no | no | 0 |
| `VIEW` `.tcx` | `application/xml` | yes | no | 3 |
| `SEND` | `application/gpx+xml` | yes | yes | 18 |
| `SEND` | `application/octet-stream` | yes | yes | 18 |
| `SEND` | `application/vnd.ant.fit` | yes | no | 15 |

- COROS matching a `.fit` or `.tcx` says only that its filter is loose (octet-stream and XML with no path condition), not that it can read the file.
- Strava is installed on that phone and takes none of the `VIEW` intents, so it is not an "Open with" target for a route file.
- Tracknotes resolves its own GPX intents, because the app registers as a GPX importer; whether Android hides the calling app from the list is a device-test question.

### What could not be established

- The Android filters of Garmin Connect, Suunto, Zepp, Polar Flow, Huawei Health and Samsung Health: none is installed on the test phone, and no published manifest excerpt was found.
- Reading them from a mirror's copy of the APK was attempted and refused by this session's permission check, so it was not pursued by another route.
- The clean way to close the gap is to install each app from Google Play on the test phone (no account or watch is needed to read a manifest) and run the two commands above; ten minutes for all six.
- Every iOS `CFBundleDocumentTypes` / UTI declaration: vendors do not publish their `Info.plist`, and reading one needs the app bundle from a Mac or a jailbroken phone.
- Whether any vendor app declares a FIT type on iOS (`com.garmin.fit` is not a system identifier), so `handoff.ts` passes no UTI for FIT and lets iOS use the `.fit` extension.

## The handoff API

`handoff.ts` has one function per way out of the app, and none of them reports "sent", because none of the three mechanisms says whether the other app imported the file.

| Function | Android | iOS | Package |
| --- | --- | --- | --- |
| `writeHandoffFile(name, contents, format)` | Writes to `{cache}/watch-export/`, one file at a time, synchronously; refuses a name whose extension does not match the format | Same | `expo-file-system` (installed) |
| `shareFile(file, format)` | `ACTION_SEND` chooser | Share sheet: "Copy to <app>", "Save to Files", AirDrop | `expo-sharing` (installed) |
| `openWith(file, format, app?)` | `ACTION_VIEW` on a `content://` URI with `FLAG_GRANT_READ_URI_PERMISSION`; names the app's activity first when it is known, then falls back to Android's "Open with" list, then to the next MIME type | Throws: there is no such intent | `expo-intent-launcher` (**not installed**) and `expo-file-system/legacy` `getContentUriAsync` (installed) |
| `saveToDevice(file, format)` | Folder picker (`Directory.pickDirectoryAsync`), then `createFile` and write through the Storage Access Framework; a dismissed picker is `cancelled` | The share sheet, where "Save to Files" is | `expo-file-system` (installed) |
| `handoffActions(platform, app?)` | All three, ordered by the chosen app's route | `['share']` only | — |

Types per format (`FORMAT_TYPES`):

| Format | `ACTION_SEND` type | `ACTION_VIEW` types, in order | iOS UTI |
| --- | --- | --- | --- |
| GPX | `application/gpx+xml` | `application/gpx+xml`, then `application/octet-stream` | `com.topografix.gpx` (as the plan export already does) |
| FIT | `application/octet-stream` | `application/octet-stream` | none; the `.fit` extension decides |
| TCX | `application/vnd.garmin.tcx+xml` | `application/xml`, then `application/octet-stream` | none; the `.tcx` extension decides |

Checked against the installed packages rather than assumed:

- `File.contentUri` does not exist in `expo-file-system` 58; the only content-URI accessor is `getContentUriAsync` in `expo-file-system/legacy`, which wraps the file in the module's own provider, authority `com.tracknotes.app.FileSystemFileProvider`, whose paths cover the cache directory.
- `File.write` is asynchronous in 58 and `File.writeSync` is the synchronous one; the handoff file is written with `writeSync`, as `plan-export-file.ts` does, so a sheet never opens on a half-written file.
- On iOS `expo-sharing` uses `UTI` and `mimeType` only to correct the file's extension, and does nothing when the extension already matches, so on iOS the file name's extension is the whole type declaration.
- Starting an intent needs no `<queries>` manifest entry: package visibility limits queries, not launches, so `openWith` starts the intent and catches the failure instead of asking first.
- So there is no app.json or config-plugin change in this design.

### Limits of `expo-intent-launcher` 58.0.3 (from its Kotlin source)

- `packageName` is only applied together with `className`, as an explicit component; there is no `Intent.setPackage`.
  "Open in COROS" therefore needs COROS's internal activity name, which an app update can rename; `openWith` falls back to the open list when the named activity is refused, and only COROS has a known activity today.
- It never wraps the intent in `Intent.createChooser`.
  If the hiker once chose "Always" for GPX files, the untargeted intent goes straight to that app with no list, and Tracknotes cannot be removed from its own list.
- It starts the activity for a result, so the promise settles only when the hiker comes back, and its result `data` is the result intent's `toString()`, not its URI.
  That makes `ACTION_CREATE_DOCUMENT` (a single "save as" dialog) unusable through it, which is why `saveToDevice` uses the folder picker.
- The folder picker cannot grant the Downloads root itself on Android 11 and later (Android's documented restriction on `ACTION_OPEN_DOCUMENT_TREE`), so the hiker picks or makes a subfolder.

If the device test shows the default-handler or self-listing problem is real, the replacement is a local Expo module of about sixty lines of Kotlin: `createChooser` with `EXTRA_EXCLUDE_COMPONENTS`, `setPackage`, and `ACTION_CREATE_DOCUMENT` returning the URI.
It costs the same rebuild as `expo-intent-launcher` and removes all four limits, at the price of native code the repo does not have today.

## Recommended handoff UX

### Android

- Offer three actions, in this order by default: **Open with…**, **Share**, **Save to device**.
- **Open with…** leads because it is the one intent COROS is verified to import from and the one Garmin, Suunto and Zepp are reported to; the hiker picks the watch app from Android's own list.
- If the hiker has told the app which watch they use, name it ("Open in COROS") and reorder: Samsung, Huawei and Polar users get **Save to device** first, with one line saying to import the file from inside the health app.
- Which watch the hiker uses is a per-device choice the hiker makes, like the other plan inputs; the app must not guess it from installed packages (which would also need `<queries>` entries).
- Send GPX by default; offer FIT only where the research says the vendor app reads it, because a FIT goes out as `application/octet-stream` and the "Open with" list for that type is long and mostly irrelevant (8 handlers on the test phone).
- Say what happened in the terms the layer knows: "Opened in another app" or "No app on this phone opens GPX files", never "Sent to your watch".

### iOS

- One action, **Share**: the share sheet holds "Copy to COROS", "Copy to Connect", "Save to Files" and AirDrop, and a second button would open the same sheet.
- Put the instruction in the app, under the button: which entry to look for, and that it may be behind "More".
- For Suunto, Huawei and Polar say "Save to Files, then import in the watch app", since their documented route is an in-app picker.
- Keep the file name's extension exact (`.gpx`, `.fit`), since that is what iOS types the file by.

## Packages and rebuilds

| Need | Package | In `mobile/package.json` | Rebuild |
| --- | --- | --- | --- |
| Share | `expo-sharing` ~58.0.23 | yes | none |
| Write the file, content URI, folder picker | `expo-file-system` ~58.0.10 (58.0.14 installed) | yes | none |
| Open with | `expo-intent-launcher` ~58.0.3 | **no** | new native module |

- Add it with `npx expo install expo-intent-launcher` from `mobile/`, never `npm install` (`mobile/CLAUDE.md`).
- It has no config plugin and an empty manifest, so `app.json` does not change, but it is native code: `npx expo prebuild --clean`, a new dev build, and the device check `mobile/CLAUDE.md` asks for after a native dependency.
- There are no OTA updates in this app, so the feature ships in a store build either way; the native module adds nothing to that.
- A first slice with Share and Save only needs no native change at all, and would already serve iOS fully and COROS on Android if its `ACTION_SEND` entry imports the file (checklist A, step 8).
- `mobile/jest.setup.js` mocks `expo-file-system` with the legacy shape, so tests for the real module mock the object API per test file, as `plan-export-file.test.ts` does.

## What this machine can test

- `adb` is installed and one phone is attached: a moto g86 power 5G on Android 16 with Tracknotes (`com.tracknotes.app`) and COROS 4.12.8 installed.
- There is no emulator binary and no AVD here (`~/Android/Sdk` has no `emulator/`), so `npm run device:emulator` cannot run on this machine.
- There is no Mac, Xcode or iOS simulator.
- `aapt2` and `apkanalyzer` are present (`~/Android/Sdk/build-tools/37.0.0`), for reading a manifest out of an APK pulled from the phone.
- Only read-only queries were run against the phone (`pm list packages` filtered to the vendor names, `dumpsys package` for COROS, `cmd package query-activities`); nothing was installed, pushed or launched.
- So on this machine today: part A of the checklist needs no build at all, and part B needs a dev build with `expo-intent-launcher`, for arm64 (the `device:build` script builds x86_64 for the emulator; the EAS `preview` profile in `docs/mobile-test-build.md` gives an installable APK).

## Device-test checklist

Record every row, including the dull ones: the table at the top is filled from these.
Use the sample files in `poc/watch-export/fit/samples/` (`six_foot_track-day-0-25km.gpx`, `.fit`, `.tcx`).
For each vendor app, note its version from its Play Store or App Store page.

### A. Android, no build needed (the receiving side)

Do this first: it decides whether the rest is worth building.

1. Install the vendor apps you can from Google Play: Garmin Connect, Suunto, Zepp, Polar Flow, Huawei Health, Samsung Health (COROS is already there).
2. For each, run `adb shell dumpsys package <package> | sed -n '/Activity Resolver Table/,/Receiver Resolver Table/p'` and save the output under `evidence/`.
   Expect `android.intent.action.VIEW` entries with GPX or XML types for Garmin, Suunto and Zepp, and none for Polar, Huawei and Samsung.
   Record: the action, schemes, MIME types and path patterns of every file filter, and the activity class name.
3. Run the nine `query-activities` commands from "What the test phone resolves" again and record which vendor apps appear in each.
4. `adb push` the three sample files to `/sdcard/Download/`.
5. In the Files app, tap the `.gpx`.
   Expect an "Open with" list.
   Record: every watch app in it, and whether Tracknotes is in it.
6. Choose COROS.
   Expect COROS to open on the route.
   Record: what it shows (distance, elevation, waypoints or not), whether the route appears in its library after saving, and whether it syncs to the watch.
7. Repeat 5 and 6 for each vendor app in the list.
8. In the Files app, long-press the `.gpx`, choose Share, and pick COROS (this is `ACTION_SEND`, what today's Share button sends).
   Record: does COROS import the route, open on its home screen, or show an error.
9. Repeat 8 for each vendor app that appears in the share sheet, and record which do not appear at all.
10. Repeat 5 to 9 with the `.fit` and the `.tcx`.
    Record: which apps are listed, and for each whether it imports, errors, or opens and ignores the file.

### B. Android, dev build with the POC screen

Setup: on a scratch branch run `npx expo install expo-intent-launcher` in `mobile/`, copy `handoff.ts` and `HandoffExampleScreen.tsx` into the app, add a temporary route that renders the screen with the three samples, and install an arm64 build.

1. Format GPX, app COROS, tap **Open with…**.
   Expect COROS to open directly, with no list.
   Record: the screen's log line (it should say `launched` with a `target`), and whether COROS shows the route.
2. Return to Tracknotes.
   Record: whether the log line appeared only now (the promise settles on return), and whether the app state survived.
3. App Garmin Connect, tap **Open with…**.
   Expect Android's "Open with" list.
   Record: the apps listed, whether Tracknotes is among them, and whether "Just once / Always" is offered.
4. Choose a vendor app and "Always", go back, and tap **Open with…** again.
   Expect it to go straight to that app with no list.
   Record: whether that happened (this is the default-handler limit), then clear the default in Android settings.
5. Uninstall or disable COROS, choose app COROS, tap **Open with…**.
   Expect the fallback to the open list, and the log to show an attempt without a `target`.
6. With no watch app installed that takes FIT, format FIT, tap **Open with…**.
   Record: the list shown, or the `no-handler` result and its `lastError` text.
7. Tap **Share** with GPX.
   Record: which watch apps are in the sheet, whether Tracknotes itself is, and what each does with the file.
8. Tap **Share** with FIT.
   Record: the same, and the file name the receiving app saw (it should still end `.fit`).
9. Tap **Save to device**.
   Expect a folder picker and a permission prompt for the folder.
   Record: whether Downloads itself can be chosen, the name of the saved file (watch for `day.gpx.gpx` or a `.bin` suffix on the FIT), and whether its size matches.
10. Dismiss the folder picker with Back.
    Expect the log to say `cancelled`, not `threw`.
11. Open Samsung Health or Huawei Health, use its own route import, and pick the saved file.
    Record: whether its picker can see the folder and accepts the file.
12. Run `adb logcat -d -t 200 ReactNativeJS:* *:E` after any failure and keep the lines naming the intent.

### C. iOS, any build (Share needs no new native code)

1. Install the vendor apps you can: Garmin Connect, COROS, Suunto, Zepp, Polar Flow, Huawei Health.
2. In Tracknotes, Plan screen, tap **Share GPX** (today's export is enough for this).
   Expect the share sheet.
   Record: every "Copy to <app>" or app icon that is a watch app, including those behind "More", and the iOS version.
3. Choose "Copy to COROS".
   Record: what COROS shows, and whether the route is in its library afterwards.
4. Repeat 3 for each watch app listed.
5. Choose "Save to Files", then in the Files app long-press the file and choose Share, then Open in.
   Record: whether the list differs from step 2 (it does for some apps).
6. In Suunto, Huawei Health and Polar Flow, use the in-app import and pick the saved file.
   Record: whether the file is selectable or greyed out.
7. With the POC screen in a build, tap **Share** with FIT.
   Record: the file name shown at the top of the sheet (it must end `.fit`, not `.fit.bin`), and which apps offer to take it.
8. On an iPad, tap **Share**.
   Record: whether the sheet appears, and where it is anchored.
