# Tracknotes Privacy Policy

<!--
Maintainers: the public copy ships with the web app at `public/privacy.html`,
published at https://tracknotes.info/privacy.html (the Vercel deploy).
Keep the two in sync: change one and change the other.

The mobile app links that same URL from Settings → About (`PRIVACY_POLICY_URL`,
defined in `src/lib/contribution-licence.ts` and imported by
`mobile/src/features/settings/AboutSection.tsx`), and from the line under every
form that posts something publicly (`contributionPrivacyLine`). Still
outstanding before store submission: link the URL from the App Store / Play
Store listings (issue #31). Reviewed by the owner (2026-10-31); it has had no
legal read.

Where Cloudflare actually holds the data, and how that is checked, is in
`docs/data-residency.md`.
-->

**Last updated: 2027-01-02**

Tracknotes is a hiking guide app for long-distance trails, mostly in
Australia, with built-in guides for New Zealand, the United States, Japan and
Nepal, and the option to import routes from anywhere. It is designed to work
offline-first and to collect as little personal information as possible.

In the app you can share information with other users, such as adding new
waypoints or commenting on waypoints. Our principle for anything you choose to
share publicly is that it is in the public domain, but you still control what
is available in our app: you can delete anything you have shared, edit shared
waypoints and community routes, and download community routes. Because shared
content is in the public domain, copies others have already made may remain.
The details are below.

## What we collect

**No account, no email, no password.** Tracknotes has no sign-up. The first
time you post a comment, share something or report something, the app
registers an anonymous device identity: a random device ID and the display name you choose. The
display name is the only identity shown to other users.

**Content you post.** Comments, water reports, and photos you attach to
waypoints, or to OpenStreetMap points of interest (shops, cafés, campgrounds
and the like) shown in the app, are stored on our servers and published: every
user of the app sees them, and anyone can read them through our public API,
not only users of the app. What is published is the text, the water status,
the photos, your display name, and the time of posting to the millisecond (for a
water report, also the day you say you saw the water: we keep and show only
the date, never the time of day). Taken together, a display name's comments
show where and when its hiker was on a trail, so choose a display name you are
comfortable having linked to that. You can delete a comment at any time: that
takes it off the app and the public API, and deletes its photos, but our copy
of the text is kept, marked deleted, and our admins can still see it for
moderation. Copies others have already made through the public API may remain.

**Photo location.** The app re-encodes photos at a reduced quality, and may
shrink a very large one, to make them smaller. It does not set out to remove
their location, time or camera details, or a caption, artist or copyright tag,
but some phones remove the location before the app receives the photo. A photo
may therefore keep its EXIF data, including the GPS location where it was taken
if your camera recorded one, and anyone who views or downloads the photo can
read it. This is deliberate, so other hikers can see exactly where a photo was
taken, as this is often useful information. If you do not want a photo's
location published, turn off location tagging in your camera app before taking
it, or do not attach it.

**Waypoints you share (optional).** You can add your own waypoints to a trail
on the phone. A waypoint you keep to yourself ("Only me") stays on your device
and is never sent to us. A waypoint you share with everyone is stored on our
servers and published: every user of the app sees it on that trail, and anyone
can read it through our public API. What is published is its position, name,
type and note, your display name, and when it was added and last edited. You
can edit it, make it private again, or delete it at any time; either of the
last two takes it off the app and the public API, but our copy is kept, marked
deleted, and our admins can still see it for moderation. A private waypoint can
still reach us inside a plan, if you choose it as a stop (see **Plans**).

**Location.** Your GPS position is used on-device to show where you are on the
trail and estimate arrival times. It is **never sent to our servers** on its
own. Places you have been or plan to be do reach us when you choose to send
them: a shared waypoint placed with "Use my location" is stored at that
position; a community route you share is a track you may have walked and
recorded, and its original GPX file, if you include it, can hold the times you
walked it; and a synced plan names the places you plan to stop at and how far
along the trail they are. Check-in sharing composes a message with your
position that is sent only through apps *you* choose in the system share sheet.

**Background location and breadcrumb tracks (phone app, optional).** A
breadcrumb is a track of where you have walked, recorded on your phone so you
can retrace your steps. The app uses your location in the background (with the
screen locked or another app open) **only while a breadcrumb recording is
armed**, and a recording is armed in exactly these three ways:

1. You tap "Record from here" on a guide's map: until the recording stops at
   the trail distance you chose, after you have been back on the trail for the
   number of minutes you set, or when you tap Stop.
2. On a trail where you have turned on "Record when I leave this trail": while
   that trail's guide has your location on, to notice when you go more than
   50 m from the trail, and then while that recording runs.
3. On a trail where you have turned on "Record in marked off-track sections"
   (and its trail data marks such sections): while that trail's guide has your
   location on, to notice when you enter one, and then while that recording
   runs.

At no other time. Both automatic switches are off on every trail until you turn
them on for that trail, and turning one on for a trail does not turn it on for
any other; on a trail where they are off, nothing runs in the background. Background use needs a permission you grant ("Always" on
iPhone, "Allow all the time" on Android), which the app asks for only when you
first start a recording or turn one of these on for a trail, after explaining
the above;
without it, a breadcrumb records only while the app is open on screen. While
the app uses your location in the background, Android shows a notification
saying so and iPhone shows its location indicator. If the app is closed, the
recording ends there.

A breadcrumb track (its positions, heights and the times you were there) is
stored **on your device only** and is never sent to us. It leaves the phone only
if you export it as a GPX file to an app you choose in the share sheet, or save
it as a guide and then share that guide as a community route (see **Community
routes**). To stop recording, tap Stop on the Recording banner; to stop the
automatic recordings, turn a trail's switches off from the record button on its
map or in Settings → Breadcrumb tracks, where you can also delete any track. You can withdraw the background permission
in your phone's settings at any time.

**Off-route alerts (phone app, optional, off by default).** If you turn them
on and set an alert distance (it starts at 100 m), the
app compares your position with the trail on your device and buzzes and shows a
notification when you are further from it than that distance. With the app open
it does this whenever your location is on; with the screen locked, only while a
breadcrumb is recording. The notification is created on the phone; nothing is
sent to us.

**Plans.** Once the app has a device identity (however it was created,
including by filing a report), the day plans you make for the built-in trails
and for community routes are copied to our servers so they survive a reinstall and can
be opened in a linked browser. A plan holds its name, direction, start date
(and any zero days you plan before setting off), the stops you chose with their nights, notes and "booked" ticks, the resupply
points you picked (and any zero days you plan at them), the alternate routes
you picked, and when it was last changed. A stop
carries the place's name and its distance along the trail, and that includes a
private waypoint of your own if you choose it as a stop. A plan is private to
your account unless you share it (below). Your walking pace and hours per day are not part of
it and stay on the device. Plans for trails you imported yourself stay on your
device.

**Shared plan links (optional).** If you share a plan, we create a link with a
long random address. Anyone who has the link can see the plan and your display
name; it is not listed or searchable anywhere. You can stop sharing at any
time, after which the link no longer works.

**Linked browsers (optional).** You can link a web browser to your phone's
identity by typing a short code the phone shows (Settings → Linked browsers),
so the website can sync your plans and share routes. For each linked browser
we keep a sign-in token (stored on our side only as a one-way hash), the label
it was linked under (prefilled from the browser and operating system, such as
"Chrome on macOS", and editable), and when it was linked and last used. A
linked browser stays signed in for 180 days after it was last used, and you can
unlink it from the phone or from the browser at any time. An unlinked or lapsed
browser can no longer sign in, but its record (the label and those times) is
kept, marked revoked. On the website, the
sign-in token, your plans and any trails you import are kept in that browser's
own storage.

**Network addresses.** When the app registers a new device identity, and when a
browser enters a link code, we record the network address the request came from
(an IPv4 address, or for IPv6 the network prefix, the first half of the
address) with the time, so that one network cannot register accounts or guess
link codes without limit. These records hold no account ID and are deleted soon
after they are 24 hours old.

**No analytics, no advertising.** The app contains no analytics SDKs, ad
networks, or third-party trackers.

**Community routes (optional).** If you choose to share an imported route
with the community, we store the processed route (track, waypoints, distances
and elevation), the name, description, credit line and country/region you
enter, your display name at the time, and, if you include it, the original GPX
file you imported (on the website, untick "Include the original GPX file" to
leave it out). The route, its text and your display name are published publicly under
[CC0](https://creativecommons.org/publicdomain/zero/1.0/) (public domain) on
the website and in the app. The points of interest we add to a shared route
from OpenStreetMap (see **Searching OpenStreetMap** below) are not part of that
release: they are © OpenStreetMap contributors, under the Open Database
Licence, and the published route credits them as such. The original GPX file is kept privately, for
re-processing only, under an unguessable address that is never linked or
shown publicly. If a route is hidden by moderation, its published copy is
taken down until it is restored; our admins can still see the stored route,
its track included, to decide whether to restore it. Sharing is opt-in: an import
you do not share never leaves your device. The published route carries no
recording times: timestamps are dropped from the processed route before it is
stored or published. A raw GPX file can still hold them, along with your name
or device, which is why it is kept only privately and is yours to leave out.

**Automated review of community routes.** Each shared route is checked
automatically, and its text, region, summary statistics, waypoint names, a
sample of its waypoint descriptions, the names of its alternate routes and side
trips, and a sample of its coordinates are sent to Anthropic's API (the Claude model) for an
automated review that helps our admins spot spam, abuse or routes that are not
walking routes. Anthropic processes this data to return the review; it is not
used to identify you. The review's result is visible to you and to our admins,
not to the public.

**Automated review of comments and shared waypoints.** The text of every new
comment, and the name and description of every new or edited shared waypoint,
is checked by an automated safety filter (the Llama Guard model, run by
Cloudflare, which already stores our data). When that filter flags a post, or
when an established user reports it, the post is sent to Anthropic's API (the
Claude model) for a review: for a comment, its text, its water status and the
day you say you saw the water, how many photos it has and the place it is on;
for a shared waypoint, its name, type, description and position; and, for
either, the reasons and notes of the reports filed against it. Your display
name, your account and your photos are not sent. A post the review finds
clearly abusive, spam or otherwise harmful is hidden at once until an admin
looks at it. The review's result is visible only to our admins. Anthropic
processes this data to return the review; it is not used to identify you.

**Searching OpenStreetMap (points of interest).** To find the shops, water,
campsites and other places near a route, three features send the route's
outline (a line of coordinates along it, never your name, device or account)
to public OpenStreetMap search servers (the Overpass API), which are run by
third parties under their own terms and see the outline and the network
address it came from:

- *Shared community routes.* Our server sends the outline of each published community route, after it is published, to these
  servers, one after another if one does not answer: overpass-api.de (run by
  FOSSGIS e.V., Germany), overpass.private.coffee (Private.coffee, Austria) and
  overpass.kumi.systems (Kumi Systems, Austria). The places found are added to
  the published route. Only routes that are already public are sent.
- *"Find places along this route" in the app.* When you ask for it on a guide
  you imported, your phone sends that guide's outline directly to the same
  three servers, tried in that order. Nothing goes through our server.
- *Points of interest for a trail imported on the website.* When you ask for
  them, your browser sends the outline directly to overpass-api.de, or to
  overpass.kumi.systems if that does not answer. Nothing goes through our
  server.

**Filling in missing elevation (optional).** When you import a GPX file
without elevation and choose to fill it in (on the app's import screen, or the
website's "Fetch elevation" button), your device sends the track's coordinates
directly to the public Open-Elevation service (api.open-elevation.com), which
returns the terrain height at each. Nothing goes through our server.

**Offline maps for a route you imported.** A trail we publish has a
ready-made offline map. A route you imported, or a community route, does not,
so when you download offline maps for one, your phone builds it: it asks our
map tile servers (tiles.tracknotes.info for the map and its tree-canopy shading,
and tiles.contour-map-tiles.net for the contours, both run on Cloudflare) for the
tiles along the route, out to the width you choose. Those requests carry
the tiles' map coordinates, the network address they came from and the
technical details every request from an app carries (such as the app
and operating-system version). Nothing else in them identifies you, and they
never include the route file, its name or your account, but taken together
they outline where the route goes. We do not log or keep them
beyond Cloudflare's own request handling.

**Online maps.** When you are online, the app and the website load the background map, with its tree-canopy shading, from our own map tile server (tiles.tracknotes.info, run on Cloudflare) and its contour lines from our contour tile server (tiles.contour-map-tiles.net, run on Cloudflare), so those servers see the tiles' map coordinates, the network address the request came from and, for the app, its technical details, but not your account, your route or your plan.
We do not log or keep them beyond Cloudflare's own request handling.
When you draw a route along mapped paths in the app, it finds the way on your phone, from your downloaded offline map or, for places that does not cover, from the same map tiles, requested the same way.
To draw that map the app and the website also load hill shading from Mapterhorn (tiles.mapterhorn.com) and the fonts for its labels from OpenFreeMap (tiles.openfreemap.org), which are third parties.
If you choose another map in the map's layer switcher, the website loads it instead from OpenTopoMap (tile.opentopomap.org).
The website and the app also offer a LiDAR relief view, which loads more detailed hill shading from Mapterhorn, and, on an Australian trail, a vegetation view, which loads vegetation cover from Geoscience Australia's Digital Earth Australia service (ows.dea.ga.gov.au), if you choose them.
On a New Zealand trail the website and the app can instead load NZ Topo50 from the Toitū Te Whenua LINZ Data Service (data-cdn.linz.govt.nz), if you choose it.
The app asks LINZ for NZ Topo50 tiles whenever you have chosen it and are online, even when you have downloaded the trail's offline map, which it shows instead while you have no signal.
The same goes for an optional NZ Topo50 offline map you have downloaded: that map comes from the same place as the trail's offline maps, and the app draws it from the phone, but it covers only the land near the trail, so while you are online the app still asks LINZ for the tiles of whatever you look at and draws the downloaded map over them.
With no signal the app asks LINZ for nothing, and shows only the maps on the phone.
The website loads its map software from unpkg.com and, on the climate pages, its
chart software from cdnjs.cloudflare.com.
As with any website, each of these third parties sees the network address the
request came from and, for the map, which area you are looking at.
We send them nothing else: not your account, your route or your plan.

## Where data is stored

- **On your device:** downloaded maps, trail guides, your settings, favorites,
  routes, plans, your waypoints (private and shared), breadcrumb tracks, and a
  cached copy of comments and shared waypoints (so the app works offline).
- **On our servers:** posted comments, water reports, photos, shared
  waypoints, plans and their share links, display names, linked-browser
  records, moderation reports, the short-lived network-address records above,
  and any community routes you share (with their original GPX file, when you
  include it). These are stored with Cloudflare (D1 database and R2
  object storage). We request Oceania placement and it is where our storage
  currently runs, but Cloudflare treats placement as best-effort, so data may
  be stored or replicated in other regions.

## Moderation and reporting

Every comment, every shared waypoint and every community route has a
**Report** action. Reports are reviewed and content that is abusive, unsafe, or
spam is removed. A comment or shared waypoint that an established user reports
is sent to the automated review above, and hidden at once if the review finds
it clearly abusive, spam or harmful; one that several established users report
is hidden whatever the review found, as is an unverified community route that
several established users report. Hidden content stays hidden until an admin
looks at it. Repeat abuse may result in a device being blocked from posting, sharing,
reporting, saving or deleting plans, changing its display name and linking
browsers on our servers.

To tell our admins when reported or flagged posts are waiting, a daily
scheduled job on GitHub Actions (build servers run by GitHub, Inc., in the
United States) asks our server how many there are. It receives only the
numbers of comments and shared waypoints waiting, never their text, authors
or reports.

## Getting a copy of your comments

Settings → **Your comments** → **Export my comments** (on the phone)
downloads every comment and water report you have posted, including ones you
or a moderator have since deleted, as a JSON file you can save or send. It
holds, for each: the trail and waypoint or place, the text, water
status, times, photo links, and whether and by whom it was deleted. It does
not include your display name. If you want a copy, export it and save the file
somewhere outside the app (Files, a cloud drive, an email to yourself) before
you delete your account: deleting the account also removes the export file the
app prepared, and once the account is deleted there is nothing left to export.

## Deleting your data

Settings → **Delete account** (on the phone) anonymises your device
identity on our servers: your display name is replaced with "Deleted user", and
the phone and every linked browser are signed out for good. It also deletes
every comment you posted, every waypoint you shared and every plan you saved
(they disappear from all devices on their next sync), including ones that were
already deleted or hidden:

- **Comments:** the text, water status and observation date are erased, and
  your uploaded photos are deleted.
- **Plans:** the plan's contents are erased and any shared plan link is
  removed, so it stops working.
- **Shared waypoints:** the name, note and position are erased, and the
  waypoint is unshared for good (moderation cannot restore it). On your phone
  they are kept as private waypoints.

On the phone itself, deleting your account removes your own comments, your
synced plans and any comment or plan export file the app prepared for sharing.
A copy you already saved or sent elsewhere is outside the app, and yours to
delete. Local data on your own device (favorites, routes, breadcrumb tracks,
downloaded maps) stays on your device until you clear it or uninstall.

What stays in our database for each is an empty record: its ID, the trail (and
waypoint or place) it belonged to, a waypoint's type, and when it was created,
changed and deleted, so that devices which synced it know to drop it. If the
automated review looked at one, its verdict (keep, remove or ask an admin, how
sure it was and the kind of problem) stays with it, but its one-line summary of
your post is erased. Reports you filed are kept as a moderation record (the
reason you chose and when), but any text you wrote in them is erased. This is
immediate and irreversible.

A community route you shared can be deleted from its page (**Delete**) until it
becomes established: shared for 30 days, with comments or shared waypoints
from at least 3 other people.
Deleting a route that is not established removes it from the public list and
deletes the stored route and GPX file. We keep a record of the route, marked removed: its name,
description, credit line and country/region, the display name it was shared
under, its summary statistics, its bounding box and exact start and end points,
the results of its automated checks and review, and a fingerprint of its track,
which lets moderation stop a removed route from being shared again.
Comments and shared waypoints other people posted on a removed route stay
readable for 30 days after it is removed, for hikers out on a copy they had
downloaded, and are then no longer shown in the app or on the website (the
author still finds their own comments in their export, and a photo already
posted stays at its web address until its comment is deleted).
Once a route is established, other hikers rely on it, so **Delete** releases it
instead of removing it: it stays public, without your name.
The stored route is rewritten without your display name, the earlier copies
that named you and the original GPX file are deleted, and the route is no longer
yours to edit or delete. The description and credit line you wrote stay
published. We keep a record that you shared and released it, for moderation.
If a route needs to come down (it is unsafe, shows somewhere private, or was
shared by mistake), report it or email us and a moderator will look at it.
Because shared routes are released as CC0, copies others have
already downloaded or saved may remain on their devices. Deleting your account
leaves the routes you shared public but removes your display name from them:
the stored route is rewritten without it and the earlier copies that named you
are deleted. The original GPX file, if you included one, is deleted too. The
description and credit line you wrote stay published. Delete the routes that
are not yet established first if you want them gone.

## Children

Tracknotes is not directed at children under 13 and does not knowingly
collect personal information from them.

## Contact

[privacy@tracknotes.info](mailto:privacy@tracknotes.info) is our one address
for everything: questions, takedown and removal requests (the
[terms of service](https://tracknotes.info/terms.html) cover takedowns), privacy
requests and complaints. If you email us, we use your address only to deal with
your message.

**Access and correction.** Ask us what we hold about you, or ask us to correct
it, and we will respond within 30 days. You can do much of this yourself: see
**Getting a copy of your comments** above, change your display name in Settings
(on the phone), and edit your shared waypoints and community routes. Comments
cannot be edited: to correct one, delete it and post it again. We can change
only our own copy, not copies others have already made.

We hold no name or email for you, and display names are not unique, so tell us
the display name you use and expect us to ask you to show the account is yours,
for example by posting a short code from it. We will not hand over or change
anything until you have. If we cannot tie you to an account, we will tell you.

**Complaints.** Email us what went wrong with how we handled your information.
We will look into it and reply within 30 days with what we found and what we
will do about it. If you are not happy with our reply, or do not get one within
30 days, you can complain to the Office of the Australian Information
Commissioner (OAIC):
[oaic.gov.au/privacy/privacy-complaints](https://www.oaic.gov.au/privacy/privacy-complaints).

## Changes

We will update this page and the "Last updated" date when the policy changes.
