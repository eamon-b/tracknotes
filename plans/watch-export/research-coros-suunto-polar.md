# Watch export research: COROS, Suunto, Polar

Researched 2026-12-13, web sources only, no device in hand.
Priority order is COROS, then Suunto, then Polar.
Each claim is tagged **[V]** (verified: official documentation or a reputable, dated source that I read), **[V-excerpt]** (official page that refused my fetch, read only as a search-engine excerpt), or **[U]** (uncertain: forum report, third-party blog, old source, or my inference).
`support.coros.com` returned HTTP 403 to every direct fetch, so every COROS help-centre claim is **[V-excerpt]** at best and should be re-read in a browser before we build on it.
Nothing here was tested on a watch; the last section lists what only a device can settle.

## Summary

All three brands take a plain GPX file; none documents FIT, KML or TCX import in the phone app (Polar web also takes TCX; the COROS partner API also takes KML).
COROS and Suunto import GPX in the phone app; Polar imports only on the Flow website.
COROS and Suunto have partner APIs that can push a route into the user's account; both need an application, and neither pushes all the way to the watch without the user tapping in the brand app.
Polar AccessLink is read-only: there is no route upload.
No brand documents a URL scheme or universal link that opens its app on a route.
Device limits are poorly documented and small: 10 to 30 routes on a watch, a few hundred waypoints at most, and Polar resamples every route to 500 or 1500 points.
A 3000 km trail cannot be one route on any of them; per-day or per-section files are the right unit.

## COROS

### Transfer paths, least friction first

1. **Phone app, "open with" a GPX file.**
   The COROS app imports route files in GPX format; the user downloads the file, picks the COROS app when asked which app should open it, and presses Save. **[V]** https://faq.coros.com/help/manual/62de08d7344aa62b60a3553d and **[V-excerpt]** https://support.coros.com/hc/en-us/articles/24181489692436-Downloading-and-Using-Routes
   On iOS the share-sheet entry is "Copy to COROS" (may be behind "More"); on Android it is "Open with… COROS". **[V]** (Footpath's user guide, a third-party app that does exactly this) https://footpathapp.com/user-guide/exporting-routes/exporting-to-coros
   The route then sits in the app's Route Library and needs a second, manual step to reach the watch: Watch tab > Route > Import from Library, or "Sync with your watch" on the route. **[V]** same Footpath page, and https://support.strava.com/en-us/articles/15401719-syncing-strava-routes-to-your-coros-device (dated 2026-10-27)
   Only GPX is documented for import; FIT, TCX and KML appear only as activity export formats. **[V]** for "GPX is the only one named", **[U]** for whether the app silently accepts KML.
   Known problem: on iOS a GPX received in iMessage does not offer COROS; COROS suggests AirDrop or email instead. **[V-excerpt]** https://support.coros.com/hc/en-us/articles/8525385040148-Unable-to-Import-GPX-Files-on-iOS-COROS-App
   COROS warns that "non-standard" GPX may give data issues, and that a GPX without elevation gives no elevation profile. **[V-excerpt]** https://support.coros.com/hc/en-us/articles/360040243352-Troubleshooting-GPX-Route-Imports-for-Breadcrumb-Navigation and https://support.coros.com/hc/en-us/articles/15405567227028-No-Elevation-Data-After-Importing-GPX-Route
   The exact UTIs and Android intent filters the app registers are not published; I could not inspect the app bundle. **[U]**
2. **Third-party sync into the Route Library.**
   Strava starred routes, Komoot (paid Komoot plan), Ride with GPS and, since June 2026, AllTrails (Plus or Peak) sync into the COROS Route Library. **[V]** https://support.strava.com/en-us/articles/15401719-syncing-strava-routes-to-your-coros-device , **[V-excerpt]** https://support.coros.com/hc/en-us/articles/4411007119636-Syncing-Routes-from-Komoot , **[V]** https://the5krunner.com/2026/06/12/coros-alltrails-integration/ (updated 2026-10-03)
   None of them reaches the watch in the background: the user still taps "Sync with your device" per route. **[V]** the5krunner article above, which says COROS supports background route sync from no third-party partner; consistent with the Strava help page.
   So going via Strava or Komoot adds an account, usually a subscription, and saves no taps over a direct GPX.
3. **Web (Training Hub).**
   I found no documentation that COROS Training Hub imports route files; every official page sends route import through the phone app. **[U]** (absence of evidence; check in a logged-in Training Hub session)
4. **USB.**
   No documented way to copy a route file to a COROS watch over USB; USB is documented for offline maps only. **[U]**

### Partner API

COROS has a Partner API whose endpoint table includes `route/push`, accepting GPX or KML files up to 50 MB, alongside workout upload, training plans and OAuth. **[V-excerpt]** https://support.coros.com/hc/en-us/articles/53181766856724
Access is by application: email api@coros.com and submit the form; after identity and security checks COROS issues a client ID and secret, and the reference documentation is private until then. **[V-excerpt]** same article and https://support.coros.com/hc/en-us/articles/17085887816340-Submit-an-API-Application
It is described as being for "established platforms"; a third-party integrator says it is not meant for individual developers. **[U]** https://tryterra.co/blog/how-does-the-coros-api-work (dated 2026-11-25)
COROS says its access process is standard and non-discriminatory, citing GDPR and the EU Data Act, which is an argument a small app can lean on. **[U]** (reported by the same Terra article, not read at source)
Auth is OAuth 2.0 with client ID and secret; redirect-URI rules, token lifetime and cost are not public. **[U]**
A reported rate limit of 1000 calls per minute is third-party only. **[U]** same Terra article
A pushed route is processed on the device; deleting it through the API does not remove it from the watch. **[U]** https://tryterra.co/blog/routes-api (dated 2026-09-06)
Terra describes COROS as "focused on the track rather than course points", which hints that waypoints pushed through the API may not arrive as checkpoints. **[U]** same page
A pushed route most likely lands in the Route Library and still needs the manual sync tap, as the AllTrails integration does. **[U]** (inference from the AllTrails behaviour)
Terra (a paid aggregator) resells COROS route push, which is a way in without our own partner approval, at a cost and with a third party holding user tokens. **[V]** https://tryterra.co/blog/routes-api
The **COROS MCP** (https://mcp.coros.com/mcp, launched 2026-05-05) needs no approval and uses OAuth 2.0, but its write access covers training plans and workouts only: no route tools. **[V]** https://www.coros.com/stories/coros-metrics/c/mcp-testing and **[V-excerpt]** https://support.coros.com/hc/en-us/articles/53181619102996
A static site cannot hold the client secret, so the OAuth callback and token exchange would live in a Cloudflare Worker, which is technically straightforward; whether COROS accepts a Worker URL as a redirect is unknown until we have the docs. **[U]**

### Device limits

Routes stored on a watch: 10 on older models; 30 on VERTIX 2, APEX 2 and APEX 2 Pro since the spring 2023 firmware. **[V]** https://www.dcrainmaker.com/2023/04/massive-spring-navigation.html (2023, old) and https://footpathapp.com/user-guide/exporting-routes/exporting-to-coros (says 10, undated)
A COROS help article gives "up to 100 routes locally", apparently for the DURA bike computer. **[V-excerpt]** https://support.coros.com/hc/en-us/articles/26912023890324-Deleting-Routes-on-DURA
For DURA, COROS recommends routes of at most 2000 km, 100 MB and fewer than 200 waypoints, and says to split longer ones. **[V-excerpt]** https://support.coros.com/hc/en-us/articles/26895703330196-Downloading-and-Syncing-Routes-to-DURA
No equivalent figures are published for the watches; treat 200 waypoints and far less than 2000 km as an upper bound, not a promise. **[U]**
Maximum track points, checkpoint-name length and whether the app simplifies a dense track are undocumented. **[U]**
GPX `<wpt>` elements become "checkpoints": shown on the map, the elevation profile and a Sections list, with distance and climb to the next one and an arrival notice. **[V]** https://www.dcrainmaker.com/2021/01/update-waypoint-navigation.html (2021, old)
Readers of that article reported the arrival notice as a generic "Reached check point N" instead of the waypoint's name, and stray straight lines on some routes. **[U]** (comments, 2021)
Since 2023 the app can also add waypoints with an icon and label in its own route builder; which GPX field (`<sym>` or `<type>`), if any, maps to those icons on import is undocumented. **[V]** for the builder (DC Rainmaker 2023), **[U]** for the GPX mapping
Whether `<rte>` is accepted as well as `<trk>`, and what happens to a multi-segment or multi-track file, is undocumented. **[U]**
Elevation in the file drives the elevation profile; without `<ele>` there is none. **[V-excerpt]** COROS "No Elevation Data" article above

### Deep links

No documented URL scheme or universal link for importing a route. **[U]**
The OS file hand-off ("Copy to COROS" / "Open with") is the only entry point. **[V]**

### Navigation notes

COROS adds turn arrows itself to any saved route, imported or not, and overwrites turn directions already in the file. **[V-excerpt]** https://support.coros.com/hc/en-us/articles/28574297513620-Adding-Turn-by-Turn-Directions-to-a-Route
Turn-by-turn is available in Run and Trail Run modes on watches (and Bike on DURA), which may exclude Hike mode. **[V-excerpt]** same article; **[U]** for Hike
Watches give off-course alerts and a breadcrumb line; VERTIX, APEX 2 and PACE Pro class watches add offline maps, PACE 2/3 are breadcrumb only. **[V]** DC Rainmaker 2023 and Footpath pages above

## Suunto

### Transfer paths, least friction first

1. **Phone app, in-app file picker.**
   Suunto app > Map > "+" > "Import route (.gpx)" (or Library > Route Import), then pick the file from Files, iCloud, Drive or Downloads, name it and save. **[V]** https://www.suunto.com/en-us/Support/faq-articles/suunto-app/how-do-i-import-a-.gpx-file-in-suunto-app-for-ios and https://www.suunto.com/en-us/Support/faq-articles/suunto-app/how-do-i-import-a-.gpx-file-in-suunto-app-for-android
   GPX is the only importable format; workout files cannot be imported. **[V]** https://www.suunto.com/en-au/Support/faq-articles/suunto-app/what-files-can-i-import-to-the-suunto-app/
   The official steps require the file to be saved to the phone first and do not mention the share sheet. **[V]**
   One forum user reports sharing a GPX to "Suunto App" from the iOS share sheet and it importing; another says importing from another app works on Android but not iPhone. **[U]** https://forum.suunto.com/topic/14659/gpx-turn-by-turn and https://forum.suunto.com/topic/10185/komoot-one-way-syncing (old, conflicting)
   So "save to Files, then import inside the Suunto app" is the only path we can document with confidence; share-sheet support needs a device test.
   The route reaches the watch at the next sync if "Use in watch" is on for it. **[V]** https://support.strava.com/hc/en-us/articles/8094368639245-Syncing-Strava-Routes-to-Your-Suunto-Device (dated 2026-10-30) and https://www.suunto.com/en-us/Support/Product-support/suunto_race/suunto_race/navigation/routes/
2. **Web route planner.**
   A browser planner at routeplanner.suunto.com signs in with the Suunto account, imports and exports GPX, and has "Upload Route to Suunto". **[U]** https://forum.suunto.com/topic/14564/suunto-routeplanner/52 (forum reports from 2026; no official page found, and users ask whether it is still developed)
   Users report waypoints lost or not round-tripping between the planner and the app. **[U]** same thread
3. **Third-party sync.**
   Strava starred routes sync to the Suunto app and on to the watch; Suunto's article says a Strava subscription is required. **[V]** https://www.suunto.com/en-gb/sports/News-Articles-container-page/how-to-sync-strava-routes-with-suunto-gps-watches (2022, old) and the Strava help page above
   Komoot planned routes sync to Suunto watches with turn-by-turn; forum users say Komoot Premium is needed and that Komoot drops waypoints from an imported GPX. **[V]** https://www.suunto.com/en-nz/News/find-your-route-to-adventure-with-suunto-and-komoot (2021, old); **[U]** for Premium and waypoint loss https://forum.suunto.com/topic/14659/gpx-turn-by-turn
4. **USB.**
   No documented USB route transfer on current watches. **[U]**

### Partner API (Suunto Cloud API, "API Zone")

The Cloud API has a Route API that imports GPX into the user's account; pushed routes appear in the Suunto app and can be synced to the watch. **[V]** https://apizone.suunto.com/route-description and https://apizone.suunto.com/faq
It also lists routes (`GET https://cloudapi.suunto.com/v2/route`), exports one as GPX (`GET /v2/route/{id}/export`), and calls a webhook when a user creates or changes a route. **[V]** route-description page
The import is a POST with an `activities` query parameter (comma-separated Suunto activity ids, default 1 = running); the public page does not give the import path, which is in the gated API reference. **[V]** for the parameter, **[U]** for the path
The route listing has a `watchEnabled` field; whether a partner can set it on import, so the route syncs without the user toggling "Use in watch", is not stated. **[U]**
Access requires acceptance into the Suunto Partner Program: apply at https://www.suunto.com/welcomepartners , select "Suunto Cloud API", sign the API agreement; a reply is expected within two weeks. **[V]** https://apizone.suunto.com/faq
Eligibility is companies and organisations, commercial or non-commercial; personal use is not supported. **[V]** same FAQ
Tracknotes as a public app plausibly qualifies as a non-commercial organisation, but the review criteria are unpublished. **[U]**
No price is published for the API. **[V]** (FAQ is silent); treat cost as unknown. **[U]**
There is a Development API with the same endpoints and lower limits, then a Production subscription that Suunto approves, after which the app is listed in the Suunto app's partner services. **[V]** FAQ
A third-party integration guide gives the Development tier as 10 calls per minute and 200 per week. **[U]** https://openwearables.io/docs/providers/suunto-api-integration
OAuth 2.0 authorisation-code flow: authorise at `https://cloudapi-oauth.suunto.com/oauth/authorize`, token at `https://cloudapi-oauth.suunto.com/oauth/token` with HTTP Basic client credentials, returning a JWT; API calls carry the bearer token and an `Ocp-Apim-Subscription-Key` header. **[V]** FAQ for the flow, **[U]** openwearables page for the exact URLs
The `redirect_uri` is registered in the API Zone profile and must be publicly reachable, so a Cloudflare Worker route can host the callback and keep the client secret and subscription key. **[V]** for the registration rule, **[U]** (inference) for the Worker
Points of interest are not supported by the Cloud API; only route waypoints are. **[V]** FAQ and route-description

### GPX handling (documented for the Route API)

`<rte>`, `<trk>`, `<wpt>` and `<metadata>` are read; each `<trk>` or `<rte>` in a file becomes a separate route. **[V]** https://apizone.suunto.com/route-description
Latitude, longitude and elevation of each point are imported, plus name and type where present. **[V]**
Route name is taken from the trk/rte name, then its description, then metadata name, then metadata description, else "Unnamed route"; the watch may truncate it and strip characters. **[V]**
A single `<link>` in `<metadata>` becomes a back link to the partner in the Suunto app. **[V]**
Waypoints come from `<wpt>` elements whose coordinates match a route or track point, or from route/track points that carry a name or type. **[V]**
A `<wpt>` that does not sit exactly on a track point is the usual reason waypoints go missing. **[U]** https://forum.suunto.com/topic/4714/gpx-import-limitations (forum, undated)
The waypoint icon comes from `<type>` (case-insensitive), not `<sym>`; unknown types fall back to `Waypoint`. **[V]** route-description; **[U]** for `<sym>` being ignored https://forum.suunto.com/topic/4682/import-gpx-to-sa-with-waypoints?page=2 (2020, old)
Recognised types: Aid_station, Avalanche, Beach, Bedding, Begin, Big_fish, Biggame, Bird, Building, Cafe, Camp, Campfire, Camping, Car, Cave, Cliff, Coast, Coral_reef, Crossroads, Danger, Emergency, End, Fish, Fishing_spot, Food, Forest, Geocache, Hill, Home, Hostel, Hotel, Info, Kelp_forest, Lagoon, Lake, Left_at_fork_turn, Left_turn, Lodging, Marine_mammals, Marine_reserve, Meadow, Mountain, Mushrooms, Parking, Peak, Prints, Restaurant, Right_at_fork_turn, Right_turn, River, Road, Rock, Roundabout_exit_1_turn to Roundabout_exit_5_turn, Roundabout_exit_n_turn, Rub, Scrape, Sharp_left_turn, Sharp_right_turn, Shot, Sight, Slight_left_turn, Slight_right_turn, Smallgame, Stand, Straight_turn, Trail, Trailcam, U_turn, Valley, Water, Water_point, Waterfall, Waypoint, Wreck. **[V]** route-description
Useful matches for our taxonomy: hut to Lodging or Hostel, campsite to Camping or Camp, water to Water_point or Water, resupply town to Food or Building, road crossing to Road or Crossroads, trailhead parking to Parking. (my mapping, not Suunto's)
The in-app file import "might be implemented differently" from the Route API, and one 2020 user got no waypoints from a direct app import. **[U]** forum thread 4682 above (old)
A file mixing "route" and "waypoint" entries was once reported as not importable. **[U]** (search excerpt of a 2023-era forum post, not read at source)
Suunto ships three example GPX files with the route-description page; they are the reference to copy. **[V]**

### Device limits

Routes on the watch: Strava's help page says no more than 15 can be synced; the Suunto 7 guide says 15; a moderator says 15 for the 9 Peak Pro; a 2025 forum post cites a 10-route limit on newer watches. **[V]** Strava page above and https://www.suunto.com/en-us/Support/Product-support/suunto_7/suunto_7/sports-by-suunto/route-navigation/ ; **[U]** https://forum.suunto.com/topic/10728/only-15-routes-to-synch-to-watch and https://forum.suunto.com/topic/13165/serious-problems-with-navigation-with-gpx-routes/16?page=2
Maximum points per route and waypoints per route are not published for Race, Vertical, Run or 9-series watches. **[U]**
Forum excerpts mention the app refusing to edit an imported route of more than 500 points, and a "Simplify" action in the route editor. **[U]** (search excerpts only)
A Suunto forum moderator splits routes longer than about 40 km, especially for altitude navigation. **[U]** https://forum.suunto.com/topic/4714/gpx-import-limitations
Sync is said to fail on very complex routes or when too many are stored. **[U]** (third-party guide)
Waypoints have no distance-along-route, so on a route that passes the same place twice a waypoint can fire on the wrong pass. **[U]** https://forum.suunto.com/topic/14564/suunto-routeplanner/52

### Deep links

No documented URL scheme or universal link for route import. **[U]**
With partner API access the hand-off is server-side, and the app shows our back link from the GPX metadata. **[V]**

### Navigation notes

The watch shows distance to the next waypoint and pops up on approach to each waypoint. **[V]** https://www.suunto.com/en-us/Support/Product-support/suunto_race/suunto_race/navigation/routes/
Off-route alert at more than 100 m, and again when back on route. **[V]** same page
Turn-by-turn is optional and enabled when the route is created in the Suunto app; an imported GPX gets it only if turn waypoints are present or added (the `*_turn` types above). **[V]** for the option, **[U]** for imported files https://forum.suunto.com/topic/10869/turn-by-turn-notifications-not-working-on-imported-tracks/23
Elevation in the route feeds the altitude profile and climb guidance. **[V]** for the profile (route-description), **[U]** for climb guidance on imported routes
"Navigate only" follows a route without recording. **[V]** Race guide

## Polar

### Transfer paths, least friction first

1. **Polar Flow website, "Import route".**
   flow.polar.com > Favorites > Import route; GPX or TCX only, 25 MB maximum; if the file holds several routes the user picks one; the route is saved as a favorite and synced to the watch. **[V]** https://support.polar.com/en/how-to-import-route
   This is the only file import: I found no evidence that the Polar Flow phone app imports a file or appears in the share sheet. **[U]** (absence of evidence across Polar support and 2026 third-party guides, e.g. https://gpxviewer.app/open-gpx-in/polar reviewed 2026-09-28)
   Whether the Flow website's import works in a phone browser is untested. **[U]**
   Grit X2, Grit X2 Pro, Street X, Vantage M3 and Vantage V3 sync routes through the Flow app only; FlowSync on a computer does not sync routes to them. **[V]** https://support.polar.com/en/komoot
   Favorites to carry on the watch are chosen in the Flow app (Devices > Add/remove) or on the website. **[V]** https://support.strava.com/en-us/articles/15401638-syncing-strava-routes-to-your-polar-device (dated 2026-10-30)
2. **Third-party sync.**
   Komoot: connect in Flow; planned tours sync to Flow favorites and, on the X2/V3 generation, onto the watch at the next sync; needs Komoot Premium; at most 150 Komoot routes in Flow. **[V]** https://support.polar.com/en/komoot
   Strava: up to 100 starred routes, with a Strava subscription. **[V]** Strava help page above
   Both integrations are built by Polar with those partners; there is no open equivalent for us. **[U]**
3. **USB.**
   FlowSync over USB syncs favorites to the older models (Grit X, Grit X Pro, Pacer Pro, Vantage V2) but there is no file copy. **[V]** how-to-import-route page

### Partner API (AccessLink v3)

AccessLink is open to anyone with a Flow account: register a client at admin.polaraccesslink.com, no approval and no stated cost. **[V]** https://www.polar.com/accesslink-api/
It is read-only for our purposes: exercises, daily activity, sleep, heart rate, cardio load and similar, plus webhook management; the only scope is `accesslink.read_all`. **[V]** same page (I read the first 200 000 of about 350 000 characters, which covered the endpoint index and found no route, favorite or training-target endpoint)
There is no route upload, so no API path puts a Tracknotes route in a Polar account. **[V]** within that limit
OAuth 2.0: authorise at `https://flow.polar.com/oauth2/authorization`, token at `https://polarremote.com/v2/oauth2/token` with Basic client credentials; redirect URIs are registered per client; tokens do not expire. **[V]**
A Worker could host that callback, but there is nothing useful to do with the token for route export. **[U]** (inference)

### Device limits

A long route is compressed to 500 points on Grit X, Grit X Pro, Pacer Pro, V650, Vantage and Vantage V2, and to 1500 on Grit X2, Grit X2 Pro, Street X, Vantage M3 and Vantage V3. **[V]** https://support.polar.com/en/how-to-import-route
At 1500 points a 30 km day keeps a point about every 20 m, while a 300 km section keeps one every 200 m, so day-sized files matter most on Polar. (arithmetic)
The watch holds at most 100 favorites, shared between routes and training targets. **[V]** https://support.polar.com/en/komoot
Polar's pages say nothing about GPX `<wpt>` on import; assume waypoints are dropped and the watch shows the line only. **[U]**
Route-name length and handling of multi-segment tracks are undocumented. **[U]**

### Deep links

None documented. **[U]**
The best we can do is link to https://flow.polar.com/ and give the file.

### Navigation notes

Route guidance shows the line, remaining distance, and an elevation profile with ascent and descent remaining for a planned route. **[V]** https://support.polar.com/en/route-guidance-grit-x-pro-vantage-v2
The hiker can start from the start, the end (reversed) or the nearest point mid-route, in either direction, which suits section hikers and SOBO walkers. **[V]** same page
Turn-by-turn is described for Komoot routes; nothing says an imported GPX gets it. **[V]** for Komoot, **[U]** for imported files
Komoot routes need 1-second GPS recording. **[V]** Komoot page

## Recommendation for Tracknotes

Ranked by value for effort.

1. **A watch-ready GPX export per day and per section, with brand-specific instructions.** (Low effort, covers all three brands, no approvals.)
   One `<trk>` with one `<trkseg>` per file, so a route break or an alternate becomes its own file instead of a gap the watch draws a straight line across.
   Always include `<ele>`; COROS and Polar draw no profile without it.
   Snap every `<wpt>` onto an exact track-point coordinate and write `<type>` from the Suunto list (and the same word in `<sym>` for other readers); this is what Suunto requires and costs nothing elsewhere.
   Keep waypoints per file well under 200 and names short, with the important word first, since watches truncate.
   Simplify the track to a point budget per file (a few thousand at most; 1500 as a "Polar" preset) rather than trusting each app's own compression.
   Put a `<link>` to the Tracknotes trail page in `<metadata>`.
   On mobile, hand the file to the share sheet with the GPX type so "Copy to COROS" appears; on web, offer a download.
   Show the remaining taps per brand: COROS "Save, then Sync with your watch"; Suunto "save to Files, Map > + > Import route, turn on Use in watch"; Polar "flow.polar.com > Favorites > Import route, then add it in the Flow app".
   The whole-trail file should stay available but be labelled as unsuitable for watches.
2. **Apply to the Suunto Partner Program for the Cloud API.** (Medium effort, two-week wait, best documented API.)
   It gives one-tap "Send to Suunto" with typed waypoints and a back link, needs a Worker for OAuth and token storage, and would be the first watch tokens we hold, so read `docs/privacy-policy.md` and `docs/data-residency.md` first.
   Apply early because approval is the long pole; the GPX from step 1 is the payload either way.
3. **Apply for the COROS Partner API.** (Medium effort, uncertain eligibility, docs private.)
   COROS is the priority brand but its API saves only one step (the user still taps sync in the COROS app), and the file path is already one share-sheet tap, so the gain is smaller than Suunto's.
   Apply anyway, since it is an email and a form, and ask whether pushed waypoints become checkpoints.
4. **Polar: stop at step 1.**
   There is no API and no app import; a clear web-import walkthrough is all that can be done.
5. **Not recommended:** routing users through Strava or Komoot (subscriptions, lost waypoints, no saved taps), or an aggregator such as Terra (cost, third party holding tokens, COROS only).

## Open questions that need a real device

- COROS: does a GPX with several hundred `<wpt>` import, and does the watch show the waypoint name or "Check point N" on arrival?
- COROS: which GPX field, if any, selects a checkpoint icon, and is `<rte>` accepted?
- COROS: how many track points and how many km before the app or watch refuses, truncates or simplifies (PACE 3, APEX 2 Pro, VERTIX 2S)?
- COROS: how does a multi-segment track draw, with a gap or a straight line?
- COROS: does turn-by-turn or the off-course alert work in Hike mode?
- COROS and Suunto: does our Expo share sheet actually list the app on iOS and Android, and for which MIME type or UTI (`application/gpx+xml`, `com.topografix.gpx`, `application/octet-stream`)?
- Suunto: does the in-app file import keep `<wpt>` and `<type>` icons the way the Route API documents?
- Suunto: point and waypoint limits per route on Race, Race S, Vertical and Run, and the real route-count limit (10 or 15).
- Suunto: can a partner-pushed route arrive with "Use in watch" already on?
- Polar: are `<wpt>` elements dropped on import, does the phone browser import work, and how good is the 500 or 1500 point compression on a winding track?
- All: longest waypoint and route names shown without truncation.
