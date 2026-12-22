# Importing your own GPX

Tracknotes (the web upload page and the mobile "＋" button) turns a GPX file
into a trail guide: a map, an elevation profile, a waypoint list and a plan
calculator. This page explains exactly what the importer does with your file,
so you can prepare GPX that works well and understand the "Worth knowing"
notes it shows after an upload.

The same code runs in the browser, on the phone and in the project's own build,
so a file imports identically everywhere.

## What goes in

- A `.gpx` file (GPX 1.0 or 1.1). Up to 50 MB on the web, 20 MB on mobile,
  at most 100,000 track points in total and at most 20,000 waypoints.
- `.tracknotes.json` files exported from the web "Export for Tracknotes"
  button are also accepted on mobile; they skip the pipeline below and load
  as already-built trails. See [The web-to-phone file](#the-web-to-phone-file).
- On the web, a file is read as UTF-8 when it is valid UTF-8, and otherwise in
  the encoding its first line declares (`encoding="ISO-8859-1"`, say), so
  accented names survive. Any other kind of file (KML, FIT, a zip, a web page)
  is refused with a sentence saying what it is.

Nothing is uploaded to a server unless you choose to
[share the route with the community](#sharing-with-the-community). The file is
processed on your device and the result is stored locally (IndexedDB in the
browser, the app's documents directory on mobile). The other optional network
calls are elevation backfill and the points-of-interest search (below).

## Step by step

### 1. Tracks and waypoints are read

- Every `<trk>` becomes a track; its `<trkseg>`s are joined end to end.
- If the file has no `<trk>` with points in it, all `<rte>` points are used as a single
  track called "Route".
- Every `<wpt>` becomes a waypoint. Its `<name>`, `<desc>` and `<type>` are
  kept.
- Names, types, elevations and times are read from the element's own
  children only: the `<type>` inside a waypoint's `<link>` (a MIME type) is
  not its type, the `<name>` of the `<metadata><author>` is not the trail's
  name, and a `<trk>` without a `<name>` stays unnamed rather than taking the
  name of its first point.
- Coordinates are parsed strictly: a point whose `lat`/`lon` is not a plain
  decimal number (`-37.1abc`, `Infinity`), or is out of range (latitude beyond
  ±90°, longitude beyond ±180°), makes the import fail rather than plotting
  somewhere it is not.

### 2. The trail is named

In order of preference: the name you type on the import screen, then
`<metadata><name>`, then the first track's `<name>`, then "Imported trail".

### 3. Tracks are classified by name

Each track's name is matched (case-insensitively) against these patterns:

| Name contains… | Becomes |
| --- | --- |
| `Alt` (as a word), `Alternative`, `Detour`, `Reroute` | an **alternate route** |
| `ST:` (at the start), `Spur`, `Side Trip` | a **side trip** |
| `Terminus:` (at the start), or `Terminus` as a word | an **alternative trail end** |
| anything else | part of the **main route** |

The first pattern that matches wins, in the order of the table: a track already
named as an alternate stays an alternate even if the word "terminus" appears in
it too.

So a file with `Day 1`, `Day 2`, `Day 3`, `Side trip: Summit`,
`Alt: High route` and `Terminus: Chief Mountain` produces a three-leg main
route, one side trip, one alternate and one alternative trail end.

Alternates and side trips are drawn on the map and listed as variants. They
are matched to the main route at both ends (within 500 m) so the guide can
show where they leave and rejoin; waypoints within 200 m of a variant are
attributed to it. One that reaches the route at one end only is read from
that end, whichever way it was drawn, so its waypoints are numbered from the
place it leaves the trail.

An **alternative trail end** is a different way of starting or finishing the
walk — a second border monument, a different trailhead — where the far end is
deliberately nowhere near the route. It is matched at one end only: whichever
end of the track is nearer the main route becomes the junction (so the track
works drawn either way round), the other end is left where it is, and no rejoin
is looked for. Put a waypoint of `<type>endpoint</type>` at the far end and the
guide names the place the route ends at. It is listed with the side trips and
marked *Terminus*, and it adds nothing to the trail's distance.

### 4. Main-route tracks are chained into one line

If more than one track is classified as main route, they are joined by
geography, not file order: starting from the first track in the file, in the
direction it is drawn, the importer repeatedly adds whichever remaining track
has an end closest to either end of the route so far, reversing tracks where
that closes the gap. A track that fits before the first one is put in front
of it, so the first track is never turned round. A gap of more than
100 m between two legs is reported ("…m gap between "Day 2" and "Day 3"") —
the route is still built, with a straight line across the gap. A jump of more
than 100 m between two `<trkseg>` pieces of one track is reported the same way.

**Gotcha:** two tracks that overlap or run parallel (say a recorded track
*and* a planned one) will both be treated as main route and chained into a
route that walks the trail twice. Delete one, or name it as a side trip or
alternate.

### 5. Big tracks are thinned

A long recording has more points than a map needs, so a track over 20,000
points (on the website) or 5,000 (on the phone) is simplified (Douglas–Peucker,
keeping the shape) down to about that many. This happens last, once steps 6 to
9 are done: the length, the climb and every waypoint's kilometre are measured
on all the points in your file, and the points that stay keep those figures. A
waypoint's own point always stays. A second, lighter copy of around 3,000
points is made for drawing the map. The report says "simplified" when this
happened.

### 6. Elevation is cleaned

- If no point has a usable `<ele>`, the profile is flat and day estimates are
  distance-only. The import screen offers to **fetch elevation** from
  [Open-Elevation](https://open-elevation.com/); only the track's coordinates
  (up to 2,000 samples, interpolated between) are sent. A sample the service
  has no ground for — a hole in its terrain data, which comes back as
  −32,768 m — is skipped and interpolated over from the samples either side.
- If only some points have a usable `<ele>` (a stretch drawn by hand in a
  recorded track, or a hole marked −9999 or −32768), the others are given a
  height between the known points either side, and the report says how many.
- If elevation is present, single-point spikes of more than 50 m are removed,
  a 7-point moving average is applied, and ascent and descent ignore any rise
  or fall of less than 3 m: a change only counts once the track has gone
  3 m above or below the last height that counted, and then all of it counts.
  Small ups and downs inside that band are left out however many there are,
  while a long gentle climb is counted in full however small each step of it
  is. The trail's totals and each waypoint's climb from the one before are
  measured the same way, so they add up, and every track point keeps that
  running count, so a planned day (or any stretch) climbs exactly its share of
  the totals rather than every metre of noise in between. Alternates and side
  trips are cleaned and counted the same way, so an alternate's climb can be
  set beside the main route's. Fetched elevation is
  counted the same way. Barometric recordings routinely
  inflate ascent 2–3× without this; if the raw total was more than 1.5× the
  cleaned one the report says the elevation "looks noisy".

### 7. The route is checked for doubling back

The importer looks for stretches where the main route retraces itself for
2 km or more and reports them: "The route doubles back on itself for 5.2 km
at the end of the route". This is **advice, not a problem** — a walk into town
and back out is a legitimate part of many trails, so nothing is changed
automatically. Those kilometres do count twice in the trail length, and any
waypoint on the retraced stretch appears twice in the list (the second copy
gets a distinct id).

If the section is really a side trip, move those points into their own
`<trk>` named `Side trip: …` and re-import; step 3 will then lift it off the
main route.

A loop that finishes where it started is not doubling back: meeting your own
start again is how a circuit ends, so it is not reported unless you also walk
part of the way out and back (an access track to the loop, say).

### 8. Waypoints are placed on the route

Each waypoint is snapped to the nearest point of the main route. Where a leg
runs straight for 100 m or more between two points of the file, that includes
the places along it. Waypoints
within 500 m of the route get a km position and show in the list and on the
profile; anything further away is kept as "off-trail" (on the map, not in the
distance list). The report gives both counts. On a loop, a waypoint at the
trailhead is listed once, at km 0, not again at the finish.

### 9. Waypoints are given a type

A waypoint's **type** is the whole reason the guide can plan: it decides the
icon, whether the point counts as water, and whether it counts as a place to
buy food. The types the guide understands are `campsite`, `hut`, `water`,
`water-tank`, `town`, `resupply`, `food`, `accommodation`, `caravan-park`,
`teahouse`, `trailhead`, `road-crossing`, `inlet-crossing`, `side-trip`, `mountain`,
`beach`, `endpoint`, `poi`, and `waypoint` for "not categorised".

The type is decided by the first of these that produces an answer:

1. **The GPX `<type>` element**, never overridden. If your file says
   `<type>campsite</type>`, that is the type. Capitals, spaces and underscores
   do not matter for a word the guide knows (`Water Tank` is `water-tank`,
   `Drinking Water` is `water`); a word of your own it has never heard of is
   kept verbatim and shown with a tidied-up label. `user`, `waypoint` and
   `wpt` say nothing about the place (Garmin BaseCamp writes `user` on every
   waypoint), so the next steps decide instead.
2. **A prefix on the name**, which is then *stripped from the name*:

   | Prefix | Type | Prefix | Type |
   | --- | --- | --- | --- |
   | `C:` | campsite | `TH:` | trailhead |
   | `W:` | water | `CP:` | caravan park |
   | `WT:` | water tank | `IC:` | inlet crossing |
   | `H:` | hut | `ST:` | side trip |
   | `T:` | town | `M:` | mountain |
   | `F:` | food | `S:` / `E:` | start / end point |

   A space works instead of the colon (`C Long Gully`), and road crossings
   are the space form only: `R Bogong High Plains Rd`. The delimiter is
   required, which is why `Campsite Area` and `Eastern Access` are left
   alone rather than being read as `C`- and `E`-prefixed.
3. **A built-in list of Australian trail towns** (Alice Springs, Walhalla,
   Pemberton, Quorn and about two dozen others) → `town`. This outranks
   prefixes, so `Mt Hotham` is a town rather than a mountain.
4. **The GPX `<sym>` element**, when it is one of these Garmin symbols:
   Drinking Water or Water Source (water), Campground (campsite), RV Park
   (caravan park), Lodging (accommodation), Shopping Center (resupply),
   Restaurant (food), Trail Head, Summit (mountain), Beach, Scenic Area (point
   of interest), Mile Marker. Any other symbol is ignored. *Imported files only.*
5. **Words anywhere in the name** — see below. *Imported files only.*
6. Otherwise the waypoint is left **not categorised**, rather than guessed at.

#### Types guessed from the name

Most GPX files in the wild use none of the conventions above: they just have
names like `Wallaby Creek Campsite` or `Coles Supermarket`. So for a file you
import, the guide reads the name for these words. (Trails built into the app
skip this step — their waypoints are already categorised by hand, and guessing
would only add noise.)

| Words in the name | Type |
| --- | --- |
| caravan park, holiday park, tourist park | caravan park |
| road crossing, highway crossing, hwy crossing | road crossing |
| side trip | side trip |
| inlet crossing | inlet crossing |
| water tank, rainwater, tank water | water tank |
| drinking water, potable water, water source, water point, water tap, water pump, water trough, waterhole, soak, bore, trough, tap | water |
| campsite, camp site, campground, camping area, camping ground, tentsite, tent site, bush camp, free camp | campsite |
| hut, shelter, refuge | hut |
| hotel, motel, hostel, lodge, B&B, bed and breakfast, guesthouse, backpackers, cabin, resort, pub, tavern | accommodation |
| general store, corner store, village store, store, post office, food drop, food cache, food parcel, supermarket, grocery, roadhouse, bakery, takeaway, kiosk, cafe, deli, IGA, Foodland, Coles, Woolworths | food |
| resupply | resupply |
| trailhead, trail head, track head, car park, carpark, parking | trailhead |
| summit, trig point, trig, peak, Mt, Mount | mountain |
| lookout, viewpoint, waterfall, rest area, picnic area, picnic table, toilet | point of interest |
| beach | beach |
| trail start, trail end, route end, end point, terminus, start, finish | start / end point |

Whole words only, plurals included, so `Huts` matches and `Hutchinson` does
not; earlier rows win, so `Caravan Park` is not read as parking and
`Side trip: Mt Ossa` is a side trip rather than a mountain. **The name itself
is never changed** by this step — only a prefix is ever stripped.

Some words are deliberately *not* used, because in Australian place names they
mean the wrong thing far too often: bare `creek`, `river`, `spring`, `dam` and
`well` are not read as water (Falls Creek is a town, Spring Gully is a road),
bare `camp` is not read as a campsite (Camp Road), and a town is never guessed
from its name, because inventing a resupply would quietly shorten how much
food the plan tells you to carry. A `pub` is filed as accommodation rather
than food for the same reason: accommodation never counts towards resupply, so
a guess can never make a food carry look shorter than it is.

The import report tells you how many waypoints were typed this way and how
many are still uncategorised.

#### Fixing a category

Guessing from words is never going to be right every time, so on an imported
trail's page you can set the category yourself: open a waypoint's row in the
waypoint list and choose from the **Category** menu. The change is saved with
the trail and is picked up by the plan calculator, the map icon and the
water/food filters. Trails built into the app are read-only.

#### What the types are used for

- **Town, food and resupply points** are the resupply stops: the plan
  calculator measures food carries between them, and the waypoint list can be
  filtered down to just these to read the leg distances off directly.
- **Water and water tank** points drive the water-carry distances and the
  water filter.
- **Campsites and huts** are the candidate overnight stops when the plan
  splits the walk into days.
- **Accommodation and caravan parks** are shown but deliberately *not*
  counted as resupply — a bed is not a shop.
- **Teahouses** — lodges on a teahouse trek such as the Everest Three Passes,
  where every lodge village sells meals and boiled, filtered or bottled water —
  count as all three: a water source, a resupply stop and a place to spend the
  night. A `teahouse-access` turn-off counts as resupply, like `town-access`,
  but never as water: the water is at the end of the side track, not on the
  route. A teahouse is never guessed from a name (`lodge` stays accommodation);
  give it `<type>teahouse</type>`.

Common words other people's files use are understood as aliases here even
though the guide never writes them itself: a waypoint typed `spring`,
`creek`, `tap` or `bore` counts as water, and one typed `supermarket`,
`store`, `roadhouse` or `post-office` counts as resupply.

#### Places you leave the trail to reach

A town is often nowhere near the route: you leave at a road crossing and
hitch, walk or catch a shuttle the rest of the way. A file can say so, by
hanging a few extra fields off the waypoint that marks the turn-off:

```xml
<gpx xmlns="http://www.topografix.com/GPX/1/1"
     xmlns:tn="https://tracknotes.info/xmlschemas/gpx-waypoint/1">
  <wpt lat="38.4967" lon="-106.3244">
    <name>Salida</name>
    <type>town-access</type>
    <extensions>
      <tn:offTrailKm>35.4</tn:offTrailKm>
      <tn:accessMode>hitch</tn:accessMode>
      <tn:acceptsBoxes>true</tn:acceptsBoxes>
      <tn:store>full</tn:store>
      <tn:accessName>Monarch Pass (US 50)</tn:accessName>
    </extensions>
  </wpt>
</gpx>
```

The namespace URL opens a short page describing these fields
(`public/xmlschemas/gpx-waypoint/1/index.html`); keep it in step with this
section.

- `offTrailKm` is how far the place is from the route, one way, in kilometres.
- `accessMode` is how you cover that distance: `foot`, `hitch`, `shuttle`,
  `boat`, or `on-trail` for somewhere the route runs straight through.
- `acceptsBoxes` says whether the place will hold a resupply box you post
  ahead.
- `store` says what the place sells: `full` (a supermarket or grocery — a
  whole carry), `limited` (a general, convenience or camp store — a top-up),
  `meals` (a cafe, pub or lodge: food to eat there, perhaps a parcel to
  collect, nothing to carry out) or `none` (no shop). The planner shows it as
  "Full resupply", "Small store", "Meals / parcel only" or "No shop" — "Box
  only" for a `none` place that takes boxes. Any other value is ignored, and
  a place without one shows nothing.
- `accessName` names the turn-off itself, which is what a list of options at
  one road end is grouped under.
- `offTrailAscentM` and `offTrailDescentM` are the metres climbed and descended
  walking *in*, from the route to the place; walking back out climbs the
  descent and descends the climb.

A place you walk to (`foot`, or no mode and 5 km or less) is counted wherever
the guide measures a walk:

- in the day planner, a night there adds the walk in, with its climb, to the
  day that reaches it, and the walk back to the day after;
- a water carry that starts or ends at a water source off the route includes
  the walk out of it or in to it;
- a resupply leg counts the walk to the town and back, with its climb both
  ways, in its time and food — all of it on the leg that reaches the town;
- on the phone, the "From your location" card on a place's page adds the
  walk's climb and time to the trip there.

A place you ride to is not walked, so it adds nothing to any of them: the ride
is reported, never timed.

All six are optional and all six are read on import, so a hand-made file
can describe a turn-off exactly the way the built-in trails do. They have to
be direct children of `<extensions>`; anything the guide cannot read — an
`accessMode` that is not one of the five words, an `offTrailKm` that is not a
number — is left off rather than guessed at, and another program's
`<extensions>` block is ignored. Nothing here changes the route: a turn-off
is a point on the trail at the kilometre where you leave it, not the place
itself.

There is no field for the way itself. The built-in trails also carry the line
of each walk in, found over OpenStreetMap when the trail is built, so the map
can draw it dotted from the route to the place. An imported GPX file has no
such line, and none is made for it: the map shows the place where it is, without
the dotted way in, and every distance and climb above still counts. The same
goes for a route shared with the community, which keeps these six fields but
never a line: the server rebuilds every shared route from its own
coordinates, and a line it was handed is not something it can check. A
`.tracknotes.json` file exported from the website is a copy of a trail already
built, so it keeps any line the trail has.

### 10. Identity

- The trail id is `u_` followed by a hash of the file's contents, so
  importing the same file twice updates the existing guide instead of adding
  a duplicate. In the app the review screen says so, starts from the name you
  gave the guide, and keeps the places found with "Find places along this
  route". Changing anything in the file makes a new guide (the plan a
  web export carries does not count: see
  [The web-to-phone file](#the-web-to-phone-file)).
- On the web, importing a file you have already saved says so, and saving it
  again keeps the name, the categories you changed, the points of interest,
  fetched elevation and your plan. **Rename** on the trail's page changes the
  name without importing again.
- Waypoint ids are minted locally (`uw_…`) and never sent to the comments
  service; imported trails have no shared comments.

An imported trail has no off-track sections (`offTrackSections`): only a
bundled trail's hand-written `off-track.json` produces them.

## The web-to-phone file

**Export for Tracknotes** on an imported trail's page (and on a community
route's page) downloads `<name>.tracknotes.json`: the trail exactly as the site
shows it. Open it with the Tracknotes app (share it to the phone, or pick it
from the import button) and the phone shows the same review screen a GPX gets.

- **Include my plan.** When you have made a plan for the trail on this site,
  a ticked **Include my plan** box appears beside the button, and the file then
  carries the plan too: its stops, nights, notes, bookings, start date,
  direction, alternates and resupply choices. Your pace, hours per day and
  planning thresholds are not in it — they are kept per device, so the phone
  uses its own. For a community route, the plan offered is the one made on the
  copy **Save to my trails** keeps.
- **On the phone**, the review screen shows the plan with an **Import this
  plan** switch (on). Save stores the trail and then the plan. If the phone
  already has a plan for that trail (you imported it before), the file's plan
  is added beside it as another named plan.
- A plan the app cannot read (a hand-edited or damaged file) is left out and
  the review screen says so; the trail still imports.
- A plan whose stops the trail does not explain — a km past the end of the
  trail, a place the trail no longer has, an alternate it does not offer (a
  hand-edited file, or one exported from an older version of the trail) — is
  imported whole: the review screen names those stops, and the planner keeps
  and lists them, so you move or remove them yourself. A stop with a negative
  km makes the plan unreadable, as above.
- A file with a plan needs an up-to-date app. An older one says the file was
  "exported by a newer version of Tracknotes" rather than importing the trail
  and quietly losing the plan; untick **Include my plan** to make a file any
  version opens.
- Exporting the same trail again — with or without the plan, or after editing
  the plan — imports as the same guide, not a second one.
- The file is checked as it is read, as a GPX is. A malformed number,
  coordinate or point list refuses the file. Lesser oddities are dropped or
  put right quietly: a waypoint never arrives marked as another hiker's
  report, merged-duplicate ids are kept only when they are the file's own,
  a point of interest keeps only its text tags, direction labels and the
  climate block are kept only when well formed, and a waypoint's point on the
  track that is past the end of it is re-read from its km.

## Points of interest (optional)

Waypoints come from your file. **Points of interest** come from
[OpenStreetMap](https://www.openstreetmap.org/), and they are opt-in: on an
imported trail's page, **Find points of interest** searches a 2 km-wide corridor
along the whole route — the main line plus every alternate and side trip — for
water, campsites, shops and other resupply, transport, and emergency services.

- The search runs **from your browser straight to OpenStreetMap's Overpass API**.
  Nothing is uploaded to us, but the shape of your route does leave your device:
  the query is the route corridor. This is the only step besides elevation
  backfill that touches the network.
- A long trail is split into several queries, sent one at a time a couple of
  seconds apart because that is what the free Overpass servers ask for. A route
  of a few hundred kilometres takes a minute or two. Progress shows which area
  is being fetched, and **Cancel** stops it — nothing is saved until it finishes.
- If some areas fail (a busy server, a dropped connection) the results from the
  rest are still kept, and a note tells you the coverage is partial. Searching
  again retries.
- Results are **stored with the trail in this browser**, like everything else
  about an import, and are included when you export the trail for the mobile
  app, where they appear on the map, in the list and on the elevation profile.

**On the phone**, a GPX imported in Tracknotes can search for its own: open the
guide's map, tap the layers button (◫) and choose **Find places along this
route**. The screen says how many requests the search makes, roughly how much
data it will download and whether you are on Wi-Fi or mobile data before
anything is sent; the search starts only when you tap **Search OpenStreetMap**.
It runs the same corridor queries as the trail build, tries a second and third
public Overpass server for any query the first one refuses, and cleans the
results the way the bundled trails are cleaned (noise such as ordinary bus
stops dropped, places that duplicate one of your waypoints folded into it, city
stretches thinned, and a place OpenStreetMap lists twice shown once). **Cancel** leaves the guide unchanged; if some areas get no
answer the rest are saved and **Retry the missed areas** asks again for just
those. The results are saved into the guide, so they work offline afterwards,
and **Remove points of interest** on the same screen takes them out again.

Points of interest are kept **separate from your waypoints**. They are shown on
the map, never merged into the waypoint list, and never counted by the plan
calculator — an OSM tap is not a water source you have checked. Nothing about
your file is changed by the search, and **Remove points of interest** deletes
them again in a click. If a point turns out to matter, add it to your GPX as a
proper waypoint and re-import.

Point-of-interest data is © OpenStreetMap contributors and is used under the
[Open Database License](https://opendatacommons.org/licenses/odbl/); the
attribution is shown on the trail page whenever POIs are loaded.

## Offline maps on the phone

A GPX imported in Tracknotes (or a community route downloaded to the phone) has
no ready-made offline map. If it lies inside one of the bundled trails' offline
packs it uses that pack — **Offline maps** says which. Otherwise the phone
builds one for it: open the guide's **Offline maps** screen, choose how far
either side of the route to cover (2, 5, 10 or 20 km; 5 km is selected to
start), and the screen shows how many map tiles that comes to before anything
is fetched. **Download** then fetches the basemap and contour tiles along the
route — the main line, split at any ferry or other break, plus every alternate
and side trip — from two tile servers (the basemap from Tracknotes' own, `tiles.tracknotes.info`,
the contours from the public world-contours dataset's,
`tiles.contour-map-tiles.net`), so the servers see which tiles
you ask for, which is the shape of your route. Tiles are fetched at no more than
30 a second, so a large corridor takes a while (40,000 tiles, the most one map
may have, is about 22 minutes); a corridor over that is refused — choose a
narrower one. **Cancel** keeps what has arrived, and the next
download of the same corridor picks up where it stopped. The map is kept on the
phone with the guide and deleted with it. If you re-import a changed route, the
screen says the route has changed since the map was built and offers
**Rebuild**.

## Sharing with the community

Once a trail is saved, the upload page offers **Share with the community**
(when the site is connected to the Tracknotes service). A shared route is listed
for everyone on the website and in the app, grouped by country and region.

- **It needs your app identity.** Sharing is tied to the Tracknotes app on your
  phone: if this browser is not linked yet, the page asks for the code from
  Settings → Linked browsers. That is what lets you edit or delete the route
  later.
- **You describe it.** A name, a description (at least 20 characters), an
  optional credit or source line, and the country and state or region it is in.
- **It is checked before it goes up.** The same automatic checks run in your
  browser while you fill in the form and again on the server: the route must
  be a valid trail between 1 and 5,000 km with at least 20 points, its distances
  must add up, and the text must be the right length. Warnings — no elevation,
  a large jump between points, speeds that look like a drive (read from the
  GPX file's timestamps, so only when the file is included) — don't stop you,
  but are shown to reviewers. Any failure does, and the list says which.
- **It is public domain.** You confirm that you recorded the track yourself or
  that it is openly licensed, and you release it under
  [CC0](https://creativecommons.org/publicdomain/zero/1.0/). The route, its text
  and your display name are public; recording times are not (they are dropped
  from the processed route). The original GPX file is sent too unless you
  untick **Include the original GPX file** — a raw file can carry your name,
  device and recording times — and is kept privately for re-processing, never
  published. A file over 5 MB is always left out.
- **It is listed straight away as Unverified.** An automated review (Anthropic's
  Claude) reads the text and a summary of the route in the background, and a
  person marks it **Verified** after checking it. Until then the route carries an
  Unverified label. Anyone with a linked browser (or the app) can **Report** a
  route, except its owner; one that collects several reports is hidden until
  an admin looks.
- **You stay in charge of it.** The route's page lets you edit its name,
  description, credit and region (an edit to a Verified route returns it to
  Unverified), or delete it. To replace the track itself, share the new file and
  delete the old route.

Anyone can open a community route's page, see it on the map and profile, and
**Save to my trails** to plan with it like one of their own imports.

## Reading the "Worth knowing" notes

| Note | Meaning | What you can do |
| --- | --- | --- |
| *…m gap between "A" and "B"* | Two main-route legs don't meet | Fine if the gap is a ferry/road transfer; otherwise fix the recording or add the missing leg |
| *No elevation data in this file* | No `<ele>` values | Use **Fetch elevation**, or export the file with elevation |
| *"A" stops and starts again somewhere else* | One track has pieces that don't meet (a drive, a ferry, a lost signal) | The straight line counts in the length; fill in the missing stretch, or put a drive's two sides in files of their own |
| *N of M points have no elevation* | Part of the file has no heights | Fine for a short stretch; for a long one, export the file with elevation |
| *Elevation looks noisy* | Ascent was cleaned (see step 6) | Nothing needed; the cleaned figure is the one shown |
| *The route doubles back on itself* | An out-and-back inside the main route | Leave it if it's the walk; otherwise make it a `Side trip:` track |
| *N waypoints off trail* | Further than 500 m from the route | Move them closer, or accept they're map-only |

Alongside these notes the report counts **categorised from their names** and
**not categorised** — how many waypoints were typed from their words in
[step 9](#9-waypoints-are-given-a-type), and how many are still uncategorised
and worth [setting by hand](#fixing-a-category).

## Preparing a good file

- One `<trk>` for the whole walk, or one per day/leg — both work.
- Name side trips and alternates so they are recognised (`Side trip: …`,
  `Alt: …`), and an alternative start or finish as `Terminus: …` with an
  `endpoint` waypoint at its far end.
- Put useful waypoints in the file, and give each one a category the importer
  can see, so the plan calculator can use it. Any of these works: a `<type>`
  element, a prefix on the name (`C:`, `W:`, `T:`…), or simply a descriptive
  name — `Wallaby Creek Campsite` and `Water tank at the shelter` are both
  categorised correctly on their words alone. Water sources and food stops are
  the two that change the plan, so they are the two worth getting right.
- Anything the importer could not categorise is listed in the report, and you
  can set its category from the trail page afterwards — no need to edit the
  file and import again.
- Keep the route walking in the direction you want km 0 to be; the guide can
  be reversed on screen, but the file's first point is the start.
- Include `<ele>`, preferably from a DEM-corrected export rather than a
  barometer, for the best ascent figures.
