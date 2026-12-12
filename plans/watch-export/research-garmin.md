# Watch export research: Garmin

Status: research only, written 2026-12-13.
Nothing here is implemented.
Each claim is tagged **[verified]** (Garmin's own docs, SDK or PDF, read directly), **[reported]** (forum threads, press or another vendor's help page, consistent but not official) or **[uncertain]** (single source, old, contradictory, or not found).
Garmin's forum pages show only relative dates ("7 months ago"), so forum dates below are approximate.

## Summary

- There is no zero-friction path we can build alone: every route to a Garmin watch goes through Garmin Connect (the user's import, or Garmin's partner API), a USB cable, or a Connect IQ app the hiker installs.
- The cheapest useful thing is a "Garmin-ready" per-day or per-section GPX plus short instructions; Garmin Connect has turned GPX waypoints near the track into working course points since about July 2025.
- The lowest-friction thing is the Garmin Connect Courses API ("Send to Garmin"), which reopened to new applicants on 21 October 2026 in a free-to-start "Starter" tier, but is aimed at businesses and needs approval.
- A whole 3000 km trail must not be sent as one course: no watch limit is published, but watches lag or freeze well below our point counts, and course points are capped at 50 to 200 on many models.

## 1. Transfer paths, ranked by friction for a non-technical hiker

### 1a. Partner sync through the Courses API (lowest friction, not available to us yet)

- The hiker links their Garmin account once, and courses we publish appear in Garmin Connect and sync to the watch's Courses menu. **[verified]** <https://developer.garmin.com/gc-developer-program/enterprise/courses-api/>
- See section 2 for what it takes to get access.

### 1b. Garmin Connect mobile app, via the phone's "Open with" or share sheet

- The Connect app has no "Import course" button of its own; its Courses screen only creates courses. **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-andriod/424495/garmin-connect-app-not-opening-gpx>
- Android: download the GPX, tap it in a file manager (Google Files, Drive), choose Garmin Connect in the app chooser, pick a course type, save, and it syncs to the watch. **[reported]**, confirmed working by several users around May 2026. <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-andriod/435183/how-to-import-course-on-mobile>
- Android: sharing the file to Connect from WhatsApp also works, so Connect answers both "view" and "send" intents for GPX. **[reported]** (same thread).
- Android: one user's import silently saved nothing until they cleared the app's data and set it up again. **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-andriod/424495/garmin-connect-app-not-opening-gpx>
- iOS: Files app, share button, Connect, pick a course type, Save, works for GPX and FIT according to one user (about 2024). **[reported]** <https://forums.garmin.com/sports-fitness/cycling/f/edge-540-series/388785/connect-on-iphone-vs-tcx-and-gpx-files>
- iOS: the same thread's original poster saw Connect offered only for FIT files, never for TCX or GPX, and never from Google Drive's "send a copy". **[reported]**, contradictory, same URL.
- iOS: in about 2018 Garmin support said share-sheet GPX import "was not an intended feature" and users found "Copy to Connect" came and went depending on which other GPX apps were installed. **[reported]**, old. <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-ios/195022/no-ability-to-import-gpx-files-via-ios-share-function-response-from-support>
- iOS: a 2026 thread shows GPX import into the iOS app working, with a since-fixed bug where point-to-point courses could not be sent to a device. **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-ios/439520/fixed-bug-workaround-gpx-export-to-garmin-not-working>
- A multi-day hiking app (The Hiking Club) tells its users, as of June 2025, to use the web importer because "the Garmin mobile app only accepts Garmin GPX files" or GPX with a timestamp on every point. **[reported]**, conflicts with the Android reports above. <https://parakeet-sawfish-9h3k.squarespace.com/how-to-load-map-files-into-garmin>
- Which file types, UTIs and intent filters Connect registers is not documented anywhere I could find. **[uncertain]**
- Net: this is the best phone-only path today, reliable on Android and inconsistent on iOS, and it needs testing with our own files on both.

### 1c. Garmin Connect web: Training & Planning > Courses > Import

- The web Courses page has an Import button, it works in a phone browser too, and each imported course is then sent with "Send to device" or from the app's course screen. **[reported]**, many consistent sources. <https://parakeet-sawfish-9h3k.squarespace.com/how-to-load-map-files-into-garmin> <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-andriod/424495/garmin-connect-app-not-opening-gpx>
- Formats: GPX, FIT and TCX are the three Connect accepts; KML is not accepted by Connect (it is by Garmin Explore's web map). **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/80043/import-track-file-gpx-tcx-to-garmin-connect/527059> <https://www8.garmin.com/manuals/webhelp/explorewebsitepro/EN-US/GUID-5F906255-6086-4CD6-9D8F-A038C01C2FB9.html>
- The rule "GPX must have timestamps" applies to the *activity* importer (Import Data), not to Courses > Import, which takes plain planned tracks. **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/91470/how-to-import-courses-into-garmin-connect/503478>
- I could not find an official Garmin support article for course import; the watch manuals only document creating a course. **[uncertain]** <https://www8.garmin.com/manuals-apac/webhelp/forerunner955/EN-SG/GUID-98B68568-88FB-4939-A2D6-B10431179354-9954.html>
- FIT course import was reported broken from early July 2026 (courses import and display, then the Edge 1040, 530 and Explore reject them as "Invalid course"), including for Connect's own exports, with no fix recorded in the locked thread. **[reported]**, cycling computers only, current status unknown. <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/439629/bug-report-garmin-connect-fit-course-import-creates-corrupt-courses-invalid-course-on-device>
- TCX import keeps the track but strips course points. **[reported]**, same thread.

### 1d. USB copy to the watch

- Copy a FIT course (or a GPX) into `GARMIN/NewFiles`; the device ingests it on disconnect and it appears under Courses with its course points exactly as written. **[reported]** for watches (fenix 7 users), **[verified]** for handhelds. <https://forums.garmin.com/outdoor-recreation/outdoor-recreation/f/fenix-7-series/369450/is-garmin-going-to-ever-fix-a-glaring-bug-with-garmin-connect-gpx-course-import-which-results-in-up-ahead-simply-not-working> <https://www8.garmin.com/manuals/webhelp/GUID-A494ACED-FFD6-481B-9DAF-D521E717FE5F/EN-US/GUID-7A0A0748-A379-4FE5-9D3A-277C4B406A1E.html>
- Garmin's handheld manuals say "GPX routes and tracks are converted to FIT courses" when dropped in NewFiles. **[verified]** for eTrex SE, not confirmed for watches. <https://www8.garmin.com/manuals/webhelp/GUID-76DD39C5-047F-4599-892F-60C9207A6637/EN-US/GUID-1E6727B3-C2DA-497E-BE58-D1AC732D08D0.html>
- On a fenix 7 a GPX of bare `<wpt>` elements in NewFiles becomes Saved Locations (not course points), with mixed success between users. **[reported]** <https://forums.garmin.com/outdoor-recreation/outdoor-recreation/f/fenix-7-series/350978/how-to-load-gps-waypoints-directly-into-watch-folder/1692391>
- Current watches mount as MTP devices, so macOS does not show them without extra software; Garmin's manuals say to use Garmin Express on a Mac, and forum users use Android File Transfer. **[verified]** for the manual text (GPSMAP 67i manual), **[reported]** for watches. <https://www8.garmin.com/manuals/webhelp/GUID-11021D65-32D1-4558-A83E-F7F74FF88D7E/EN-GB/GUID-7E9B2540-FC7A-4233-97E3-8703987AD8E5.html>
- Per-model folder behaviour (fenix, Epix, Forerunner, Instinct, Enduro; `NewFiles` versus `Courses`) is not documented in one place and I could not confirm it model by model. **[uncertain]**
- An Edge 840 thread reports a firmware that stopped ingesting NewFiles courses, so this path is not immune to regressions either. **[reported]** <https://forums.garmin.com/sports-fitness/cycling/f/edge-840-series/403471/edge-840-not-accepting-new-course-files-in-newfiles-folder-sw-25-25>
- Net: the most faithful path (our FIT, our course point types, no Connect re-encoding) but it needs a computer and a cable, which a hiker on trail does not have.

### 1e. Garmin Explore app and website

- Explore is not discontinued: Garmin manuals dated up to October 2026 still direct users to it, and it is still in the App Store. **[verified]** <https://www8.garmin.com/manuals/webhelp/GUID-25EFCCBC-D0EB-4E1B-AE9F-B4B900891C20/EN-US/GUID-870D246F-E11E-4E62-A970-62EB9147A1DD.html> <https://apps.apple.com/gb/app/garmin-explore/id1276675721>
- Reviews complain of sync problems after a 2025 redesign. **[reported]** <https://unitq.com/unitq-scorecards/garminexplore>
- Explore imports GPX (and KML/KMZ on its web map), keeps waypoints as waypoints in a collection, and syncs to outdoor watches and handhelds. **[verified]** <https://www8.garmin.com/manuals/webhelp/explorewebsitepro/EN-US/GUID-5F906255-6086-4CD6-9D8F-A038C01C2FB9.html>
- Explore is a second app most watch owners do not have, and a forum user cites a 10,000 track point limit for it. **[reported]**, about 2023. <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/328885/importing-gpx-tracks-reduced-number-of-points>
- Net: worth one line in our help text for inReach and handheld owners, not a primary path.

### 1f. Garmin Express

- Express does not import course files; it syncs courses already in Connect to the device over USB, and is Garmin's stated way to reach the device's files from a Mac. **[verified]** for the Mac statement (manual above), **[uncertain]** otherwise.

### 1g. Bluetooth through third-party Connect IQ apps

- gimporter (watch) with gexporter (Android only) sends GPX or FIT from the phone to the watch with no cable and no Connect upload, converting GPX to a FIT course on the phone. **[reported]**, old thread, one report of a Forerunner 945 firmware update breaking it. <https://forums.garmin.com/developer/connect-iq/f/showcase/5150/gimporter-gexporter---import-fit-gpx-courses-from-your-android-phone/35224>
- Forum users also name IQMapReceiver with OsmAnd, and the dynamicWatch and Komoot Connect IQ apps. **[reported]** <https://forums.garmin.com/outdoor-recreation/outdoor-recreation/f/fenix-7-series/369450/is-garmin-going-to-ever-fix-a-glaring-bug-with-garmin-connect-gpx-course-import-which-results-in-up-ahead-simply-not-working> <https://support.komoot.com/hc/articles/5192720671130>
- Net: too fiddly to recommend to a non-technical hiker; relevant only as proof that section 3 works.

## 2. Garmin Connect Developer Program: Courses API

### What it does

- "Courses API allows you to publish courses to Garmin Connect", after which they are "available for users to sync with their compatible Garmin devices" and followed "from the standard Courses menu". **[verified]** <https://developer.garmin.com/gc-developer-program/enterprise/courses-api/>
- The Training API is the same idea for structured workouts and is not what we need. **[verified]**, same page.
- The page shows a "Course Points" graphic, so course points are supported, but gives no schema. **[verified]** that it is shown, **[uncertain]** on which types are accepted.
- The programme overview lists the Courses API payload as JSON (not a FIT or GPX upload). **[verified]** <https://developer.garmin.com/gc-developer-program/overview>
- The endpoint reference, JSON schema, point limits and rate limits are only in the Developer Portal after approval. **[verified]** that docs are gated ("After approval, you get access to the Garmin Developer Portal"). <https://developer.garmin.com/gc-developer-program/enterprise/program-faq/>
- A leaked copy of the Training API document says the first key is an "evaluation key" that is rate limited and for testing only, with production keys after review; I could not read the numbers. **[uncertain]** <https://www.scribd.com/document/794187143/Garmin-Connect-Developer-Program-Training-API>

### Access, cost, eligibility (changed in 2026)

- Garmin stopped taking new applications around March 2026 and reopened the programme on 21 October 2026 with three tiers: Personal, Starter and Enterprise. **[reported]**, several outlets citing DC Rainmaker. <https://the5krunner.com/2026/10/22/garmin-personal-api/> <https://openwearables.io/blog/garmin-connect-developer-program-reopened>
- Personal is a self-serve key for your own account, read-only, pull-only, and has no Courses or Training API, so it cannot push a course even to your own watch. **[verified]** for the tier table, <https://developer.garmin.com/gc-developer-program/overview>
- Starter includes the Activity, Courses, Health, Training and Women's Health APIs, push only, no historical data, "limited" user capacity. **[verified]**, same page.
- Enterprise adds unlimited users, support and multi-project; terms are "tailored". **[verified]**, same page.
- Press reports put Starter at free for up to 1,000 connected users, and Enterprise at a US$1,000 entry fee credited against per-active-user monthly fees, with billing from 1 April 2027. **[reported]**, Garmin publishes no prices. <https://garminrumors.com/garmin-connect-developer-program-personal-starter-enterprise/> <https://openwearables.io/blog/garmin-connect-developer-program-reopened>
- Eligibility is contradictory: Garmin's overview says the programme supports "a broad range of organizations, from individual developers and startups" (**[verified]**), while the request form is reported to be for "businesses, organizations, and other commercial entities" and asks for company details, a privacy policy URL, a business model and expected users (**[reported]**). <https://developer.garmin.com/gc-developer-program/overview> <https://garminrumors.com/garmin-connect-developer-program-personal-starter-enterprise/>
- Starter apps reportedly carry an "unverified" label and capped new connections until Garmin reviews them, and need a public website and published privacy policy. **[reported]** <https://the5krunner.com/2026/10/22/garmin-personal-api/>
- At least one developer reports an application rejected without notice. **[reported]** <https://forums.garmin.com/developer/connect-iq/f/discussion/434542/garmin-connect-developer-program---access-request-rejected-without-notification/2025653>
- Garmin says a typical integration takes "between 1 and 4 weeks" after approval. **[verified]** <https://developer.garmin.com/gc-developer-program/enterprise/program-faq/>
- Whether a free, donation-free, one-maintainer site is accepted is the main unknown; Tracknotes has the public website and privacy policy, and asks only for the Courses API (no health data), which is the lightest possible request.

### OAuth

- "All APIs in the Developer Program use OAUTH 2.0", specifically authorization code with PKCE (S256); OAuth 1.0a is gone. **[verified]** <https://developerportal.garmin.com/sites/default/files/OAuth2PKCE.pdf>
- Authorise at `GET https://connect.garmin.com/oauth2Confirm` with `client_id`, `response_type=code`, `code_challenge`, `code_challenge_method=S256`, optional `redirect_uri` and `state`. **[verified]**, same PDF.
- Exchange at `POST https://connectapi.garmin.com/di-oauth2-service/oauth/token`, and `client_secret` is **required** as well as `code_verifier`, so this is not a public-client flow. **[verified]**, same PDF.
- "CORS pre-flight requests (OPTIONS) are not supported", so the exchange cannot run in the browser. **[verified]**, same PDF.
- Access tokens last 86,400 s and refresh tokens about 90 days (`refresh_token_expires_in: 7775998`), with a new refresh token on every refresh. **[verified]**, same PDF.
- There are no request scopes; the user ticks permissions on Garmin's consent screen and we read them from `GET https://apis.garmin.com/wellness-api/rest/user/permissions`, where the one we need is `COURSE_IMPORT`. **[verified]**, same PDF.
- A "Disconnect" in our UI must call `DELETE https://apis.garmin.com/wellness-api/rest/user/registration`. **[verified]**, same PDF.
- A static site plus a Cloudflare Worker fits: the Worker holds the client secret, hosts the redirect URI, does the token exchange and the course POST. **[verified]** against the flow's requirements; nothing in the PDF restricts the redirect host beyond matching.
- Cost to us: the Worker must store a Garmin user id and refresh token per user (or hold them only in the user's device and proxy each call), which is new personal data, so `docs/privacy-policy.md`, `docs/data-residency.md` and `docs/content-legal-posture.md` apply.
- The mobile app can run the same flow in a system browser with the Worker as the redirect target. **[reported]** <https://dev.to/alexanderhodes/implement-garmin-connect-oauth2-authentication-in-react-native-with-expo-1j55>

### Who uses it

- Strava and Komoot were the launch partners in May 2020. **[verified]** <https://www.garmin.com/en-GB/blog/garmin-announces-garmin-connect-courses-api>
- plotaroute and Ride with GPS followed in 2020. **[reported]** <https://the5krunner.com/2020/06/17/garmin-plotaroute-advanced-plotting-linkup/>
- AllTrails ("enable both activities and courses"), HiiKER and PeakVisor have "connect your Garmin account, we send a course" flows that match the API. **[reported]** <https://support.alltrails.com/hc/en-gb/articles/37215864354836-How-to-send-AllTrails-routes-to-Garmin-Connect> <https://support.hiiker.app/article/sending-routes-to-your-garmin-from-the-hiiker-website/> <https://peakvisor.com/en/news/share-routes-to-garmin-and-suunto.html>
- I found no evidence either way for Gaia GPS, CalTopo, FarOut, Outdooractive or Wikiloc; FATMAP has shut down. **[uncertain]**
- Komoot notes that courses sync is not offered on watches without course support (Venu, vívoactive), and that long routes may be simplified and device storage is limited. **[reported]**, from search excerpts; the article itself blocks automated fetches. <https://support.komoot.com/hc/articles/360041441552>

## 3. Connect IQ

- A Connect IQ app can download a course: `Communications.makeWebRequest` with `:responseType` `HTTP_RESPONSE_CONTENT_TYPE_FIT` or `_GPX` makes the system "download and parse a FIT or GPX file" and store its contents on the device (API level 2.2.0 and later). **[verified]** <https://developer.garmin.com/connect-iq/api-docs/Toybox/Communications.html>
- The result is a native course: it shows in the watch's own Courses list and `PersistedContent.getAppCourses()` / `toIntent()` lets the app launch it in the native activity. **[verified]** for the API, **[reported]** that it appears in the native list. <https://developer.garmin.com/connect-iq/api-docs/Toybox/PersistedContent.html> <https://forums.garmin.com/developer/connect-iq/f/discussion/293938/download-and-save-a-fit-file-with-makewebrequest>
- "Fitness and Edge devices will support .FIT format. Outdoor devices will support .GPX format", so watches need FIT. **[verified]**, PersistedContent page.
- A CIQ app cannot build a course in Monkey C; the only way to create one is to download a file. **[verified]** by the API surface (only `saveWaypoint` writes anything).
- The request goes over the phone's Bluetooth link or the watch's own Wi-Fi, so the phone and Connect app must be nearby and online unless the watch has Wi-Fi. **[verified]**, Communications page.
- No download size limit is documented; the error codes `NETWORK_RESPONSE_TOO_LARGE` (-402), `NETWORK_RESPONSE_OUT_OF_MEMORY` (-403) and `STORAGE_FULL` (-1000) exist. **[verified]**, same page.
- Komoot ("Send to Device"), dynamicWatch and gimporter are shipped examples. **[reported]** <https://support.komoot.com/hc/articles/5192720671130> <https://forums.garmin.com/developer/connect-iq/f/discussion/4946/open-source-course-fit-gpx-importer>
- Connect IQ is a separate programme from the Connect APIs and needs no partner approval, only store review. **[verified]** <https://developer.garmin.com/gc-developer-program/enterprise/program-faq/>
- Pros: no Garmin business approval; our FIT file reaches the watch byte for byte, so course point types survive; no computer; the watch could pull "today's stage" by itself.
- Cons: a Monkey C app to write and keep building for dozens of device targets; the hiker must find and install it from the Connect IQ store; pairing the watch app to a plan needs a short code or account; we must serve FIT from a public URL; memory limits on long files are untested; firmware updates have broken such apps before.

## 4. Device and Connect limits

### Course points (the waypoints a hiker sees in "Up Ahead")

- Older watches cap a course at 50 course points and drop the rest with "50 course point max exceeded" (fenix 5, Forerunner 245, Instinct 2 before late 2023). **[reported]** <https://forums.garmin.com/sports-fitness/running-multisport/f/forerunner-245-series/295162/50-course-point-max-exceeded-final-x-points-will-not-be-shown> <https://www.dcrainmaker.com/2023/10/garmin-removes-course-point-limitation.html>
- fenix 5 Plus, 6 and 7, Forerunner 945/955 and Edge units cap at 200 and discard the excess. **[reported]** <https://forums.garmin.com/outdoor-recreation/outdoor-recreation/f/fenix-5-plus-series/163730/200-course-point-max-exceeded-final-79-points-will-not-be-shown> <https://forums.garmin.com/outdoor-recreation/outdoor-recreation/f/fenix-7-series/292042/up-ahead-bug-fenix-7x-complains-about-exceeding-200-course-points-but-i-ve-added-only-10-course-points-to-a-course/1410275>
- Garmin removed the limit on the Instinct 2 in beta 14.05 (October 2023) and said the change would roll into fenix 7 and Epix firmware; commenters name fenix 7 beta 15.68. **[reported]** <https://www.dcrainmaker.com/2023/10/garmin-removes-course-point-limitation.html>
- What a fenix 8, Enduro 3, Instinct 3 or Forerunner 970 enforces today is not published. **[uncertain]**
- Turn prompts that Connect generates count toward the same cap, which is how a course with 10 hand-made points can exceed 200. **[reported]** <https://forums.garmin.com/outdoor-recreation/outdoor-recreation/f/fenix-7-series/292042/up-ahead-bug-fenix-7x-complains-about-exceeding-200-course-points-but-i-ve-added-only-10-course-points-to-a-course/1410275>
- Safe design figure for us: at most 50 course points per exported file by default, with 200 as an opt-in.

### Track points

- Garmin publishes no track-point limit for course files on current watches. **[uncertain]**
- Field reports: a 14,235-point course made ClimbPro freeze and the map lag on a fenix 7X after some hours; 9,338 points behaved; a 65,710-point file ran two days on a Forerunner 955 then froze; the old fenix 3 figure of 10,000 is the community rule of thumb. **[reported]**, about 2023. <https://forums.garmin.com/outdoor-recreation/outdoor-recreation/f/fenix-7-series/336254/fenix-7x-solar---navigation-file-size-or-number-of-track-points-for-ultra-marathon>
- Garmin Connect's uploader is said to cap files at 25 MB and 99,999 points; this surfaced in search summaries and I could not pin it to a page. **[uncertain]**
- Connect simplifies tracks on import (one user: about 6,000 points in, 1,532 out; another: 1,064 in, 1,042 on the watch), and Komoot warns long synced routes "may be simplified". **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/328885/importing-gpx-tracks-reduced-number-of-points>
- Users have reported long imports truncated (a 100 km course showing its first 8 km) or failing outright. **[reported]**, old. <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/228711/gpx-imports-incomplete>
- Whether Connect replaces our elevations with its own on import: not found. **[uncertain]**
- Safe design figure for us: simplify each exported file to at most about 10,000 points, which at a 10 m tolerance covers several hundred km.

### Names, counts

- Maximum course name length and the number of courses a watch can hold are not documented; a gimporter user reports names truncated differently per screen. **[uncertain]** <https://forums.garmin.com/developer/connect-iq/f/showcase/5150/gimporter-gexporter---import-fit-gpx-courses-from-your-android-phone/35224>
- Design around it: put the distinguishing part first ("D07 Tekapo–Twizel", not "Te Araroa … day 7"), and keep course point names short.

### GPX `<wpt>`, `<rte>`, `<trk>` on Connect import

- Connect turns GPX waypoints that lie within about 35 m of the track into course points. **[reported]** <https://docs.rs/crate/coursepointer/latest>
- Until about 13 July 2025 those points were saved with zero distance-along-course, so they vanished from Up Ahead once the activity started; the author of a tool built to work around it reports Connect "is fixed now". **[reported]**, one source for the fix date, same URL; the original bug: <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/331241/course-points-imported-from-gpx-are-saved-with-zero-distance-and-trigger-incorrectly/1689431>
- Waypoints off the track (a hut 300 m up a side trail, a town) are dropped or do not show in Up Ahead. **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/355963/garmin-connect-upload-gpx-route-with-waypoints-that-need-to-become-course-points/1729809>
- Which course point type Connect assigns to an imported `<wpt>` (always generic, or mapped from `<sym>`/`<type>`) is not documented. **[uncertain]**
- A GPX with several tracks imports only the first: The Hiking Club warns that with its combined multi-day file "only the first day will load". **[reported]** <https://parakeet-sawfish-9h3k.squarespace.com/how-to-load-map-files-into-garmin>
- So a file for Connect must hold exactly one `<trk>` (or one `<rte>`), which means our route breaks and alternates cannot share a file with the main line; how Connect treats several `<trkseg>` in one track is untested. **[uncertain]**
- `<rte>` and `<trk>` are both accepted as the course line by the tools that target Garmin; a `<trk>` is the safer choice because a sparse `<rte>` invites re-routing or straight lines. **[reported]** <https://docs.rs/crate/coursepointer/latest>
- ClimbPro works from the course's elevation profile and does not need course points; Up Ahead needs course points with a correct distance. **[reported]**, same sources.

### FIT `course_point` types

- From Garmin's FIT SDK profile (`fit-javascript-sdk` `src/profile.js`, profile 21.x, fetched 2026-12-13), the complete enum is: 0 generic, 1 summit, 2 valley, 3 water, 4 food, 5 danger, 6 left, 7 right, 8 straight, 9 first_aid, 10 fourth_category, 11 third_category, 12 second_category, 13 first_category, 14 hors_category, 15 sprint, 16 left_fork, 17 right_fork, 18 middle_fork, 19 slight_left, 20 sharp_left, 21 slight_right, 22 sharp_right, 23 u_turn, 24 segment_start, 25 segment_end, 27 campsite, 28 aid_station, 29 rest_area, 30 general_distance, 31 service, 32 energy_gel, 33 sports_drink, 34 mile_marker, 35 checkpoint, 36 shelter, 37 meeting_spot, 38 overlook, 39 toilet, 40 shower, 41 gear, 42 sharp_curve, 43 steep_incline, 44 tunnel, 45 bridge, 46 obstacle, 47 crossing, 48 store, 49 transition, 50 navaid, 51 transport, 52 alert, 53 info. **[verified]** <https://github.com/garmin/fit-javascript-sdk/blob/main/src/profile.js>
- Values 27 to 53 were added for the fenix 7's Up Ahead and "are currently in use in the Garmin Connect course creator" (Garmin staff). **[verified]** <https://forums.garmin.com/developer/fit-sdk/f/discussion/284010/new-course_point-type-values-in-fenix-7-course-files>
- Value 26 appears in Explore-made files and is undocumented. **[reported]** <https://forums.garmin.com/developer/fit-sdk/f/discussion/372423/explore-app-courses---course-point-messages-with-type-value-26>
- Typed points give "a meaningful course point icon instead of a generic pin" in Up Ahead. **[reported]** <https://docs.rs/crate/coursepointer/latest>
- Which of the 50-odd types have their own icon on which watch, and what an older watch does with a type above 25, is not documented. **[uncertain]**
- A natural mapping for our taxonomy: hut → shelter (36), campsite → campsite (27), water → water (3), resupply town or shop → store (48) or food (4), road crossing → crossing (47), toilet → toilet (39), summit or pass → summit (1), hazard → danger (5), transport → transport (51), everything else → info (53) or generic (0).
- A `water-access` turn-off must not map to water (3), by the repo's hard rule; navaid (50) or generic fits.
- FIT course points carry a position, a distance along the course and a name, so an off-trail hut has to be represented by its turn-off point on the trail. **[reported]**: "the course points in a FIT course file are specifically points on the course". <https://docs.rs/crate/coursepointer/latest>
- FIT files go to the watch intact by USB or Connect IQ; through Connect's importer they are re-encoded from Connect's own course object, which is where the July 2026 bug lives. **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/439629/bug-report-garmin-connect-fit-course-import-creates-corrupt-courses-invalid-course-on-device>

## 5. How others split a long trail

- The Hiking Club (multi-day hikes) offers "a GPX track file for each day of your itinerary" and tells users to import each day as its own course, precisely because a combined file loads only its first day. **[reported]** <https://parakeet-sawfish-9h3k.squarespace.com/how-to-load-map-files-into-garmin>
- HiiKER sends a multi-day hike "as one course, with your hike highlights as course points", and also lets the user send a single day or stage from that day's menu. **[reported]** <https://support.hiiker.app/article/sending-routes-to-your-garmin-from-the-hiiker-website/>
- HiiKER also ships a separate "GPX (Garmin Compatible)" export and a "Garmin GPX fixer" tool, which says ordinary GPX exports trip Garmin's importer often enough to need one. **[reported]**, same URL.
- Komoot has no automatic split of a planned route into stages; its multi-day planner (Premium) creates the stages as separate tours, each syncing as its own course. **[reported]**, from search excerpts. <https://support.komoot.com/hc/articles/360041441552>
- Bikemap splits a route into daily stages and sends the stages to Garmin. **[reported]** <https://www.bikemap.net/tour/>
- Ultra runners' own practice for 300 km-plus events is to simplify to under about 10,000 points or split into sections and load the next one mid-event. **[reported]** <https://forums.garmin.com/outdoor-recreation/outdoor-recreation/f/fenix-7-series/336254/fenix-7x-solar---navigation-file-size-or-number-of-track-points-for-ultra-marathon>
- FarOut does not document any GPX export or Garmin link; thru-hikers load a trail association's track separately. **[uncertain]**, one low-authority source. <https://www.fdaytalk.com/alltrails-alternatives-for-garmin-users/>
- AllTrails now charges for GPX export of verified trails, which leaves room for a free, well-made export. **[reported]** <https://androidauthority.com/alltrails-gpx-export-paywall-garmin-users-3743634>
- Nobody found sends a 3000 km trail as one course; per-day and per-section (resupply to resupply) are the two shapes in use, and both fall out of our plan and section data.

## 6. Deep links and URL schemes

- `gcm-ciq://` opens the Garmin Connect app's start page on iOS; no path for courses or import is known, and the forum questions asking for one went unanswered. **[reported]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-mobile-ios/404610/url-scheme> <https://forums.garmin.com/developer/connect-iq/f/discussion/216653/how-to-launch-gcm-app-from-my-own-ios-app>
- Garmin documents no deep link, universal link or intent that hands Connect a file URL to import. **[uncertain]** (absence of evidence).
- The only supported hand-offs are the OS file hand-off (section 1b) and the Courses API (section 2).
- We can link to the web importer (`https://connect.garmin.com/modern/courses`, then Import), but whether that link opens the app instead of the browser on a phone is untested. **[uncertain]** <https://forums.garmin.com/apps-software/mobile-apps-web/f/garmin-connect-web/150959/url-links-for-courses-launch-the-app-on-ios-or-andriod>
- On Android the mobile app can target Connect directly with an `ACTION_VIEW` intent on a GPX content URI (package `com.garmin.android.apps.connectmobile`), skipping the chooser; on iOS only the share sheet is available. **[uncertain]**, inferred from the "Open with" reports, not documented.

## Recommendation for Tracknotes

Ranked by what each buys for the effort.
The web trail page already writes a GPX of the view on screen (`src/web/trails/trail-export.ts`, `buildGpx`), so step 1 is an extension, not a new subsystem.

1. **Garmin-ready GPX per day and per section, with instructions (low effort, medium friction).**
   One file per plan day or per section, each holding exactly one `<trk>` with one `<trkseg>`, split at route breaks, alternates as their own files.
   Simplify to at most about 10,000 points per file.
   Include as `<wpt>` only waypoints on that stretch, snapped onto the track (the turn-off point for anything further than about 35 m away), at most 50 by default, chosen by type priority (water, huts, camps, resupply, road crossings).
   Short names with the day or section first.
   On mobile, hand the file to the share sheet / "Open with" so Garmin Connect can take it; on web, download plus a three-step "Import in Garmin Connect" note that links to the web importer as the fallback, which is the reliable path on iOS.
   The 50 and 10,000 are export settings the hiker can see and change, not hidden constants.
2. **A FIT course writer in `src/lib` (medium effort, same friction, better result).**
   A small pure-TypeScript encoder (no `crypto`, no DOM, so RN-safe) that writes `file_id`, `course`, `lap`, `record` and `course_point` messages with the type mapping in section 4.
   This is the only way to get typed icons and exact distances, it is what USB, a Connect IQ app and (probably) the Courses API all want, and it is testable against Garmin's own SDK decoder.
   Offer it beside the GPX, labelled for USB copy to `GARMIN/NewFiles`, and for Connect import only once the July 2026 FIT import bug is confirmed fixed on a watch.
3. **Apply for Courses API Starter access now, build when approved (low effort to apply, high to build, lowest friction).**
   The application costs an afternoon and the wait is Garmin's; ask for the Courses API only.
   If approved: a Garmin OAuth route pair on the existing comments-API Worker (or a small separate Worker), token storage with a privacy-policy update, and a "Send to Garmin" button that pushes a day, a section, or the next N days.
   This is the Komoot/AllTrails/HiiKER experience and the only one-tap path, and the 1,000-user Starter cap is reportedly well above our need.
   Risks: eligibility of a non-commercial project, undisclosed rate and point limits, and a programme Garmin paused for seven months this year and will start charging larger partners for in April 2027.
4. **A Connect IQ app (high effort, medium friction) only if the API is refused.**
   It needs step 2's FIT writer, a public per-plan FIT URL, and a Monkey C app maintained across device families.
   It avoids Garmin's business gate and Connect's importer, but asks the hiker to install a watch app and pair it.

Do 1 first, 2 next (it also de-risks 3 and 4), and send the application for 3 in parallel.

## Open questions that only a real device can settle

- Does Garmin Connect on iOS (current version) offer itself for a `.gpx` from the share sheet and from Files, and does it need a particular MIME type or UTI from our app?
- Does Connect on Android accept our GPX by `ACTION_VIEW` and by `ACTION_SEND`, and with which MIME type (`application/gpx+xml`, `application/octet-stream`)?
- Does a GPX without timestamps import as a course in the mobile app, as it does on the web?
- After a Connect GPX import today, do our `<wpt>` show in Up Ahead with correct distances, and with what icon; does `<sym>` or `<type>` change it?
- How close must a waypoint be to the track to be kept, and what happens to one the route passes twice?
- How does Connect treat two `<trkseg>` (a route break) in one track: joined with a straight line, or truncated?
- What do current watches (fenix 8, Forerunner 965/970, Instinct 3, Enduro 3) do with 200-plus course points and with 10,000, 25,000 and 50,000 track points: load time, map lag, ClimbPro?
- How much does Connect simplify a long import, and does it replace our elevations?
- Is the July 2026 FIT import regression fixed, and did it ever affect watches or only Edge units?
- Does a FIT course in `GARMIN/NewFiles` ingest on each watch family, and do types 27 to 53 show distinct icons or fall back to a generic pin on older firmware?
- How many characters of a course name and a course point name does each watch show, and how many courses can it hold?
- Does a Connect IQ `makeWebRequest` FIT download of a few hundred kB succeed over Bluetooth, or hit -402/-403?
