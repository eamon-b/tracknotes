# Off-track sections: what is tagged, what is not, and Te Araroa

The mechanism is in `docs/architecture/trail-data.md` (`off-track.json`) and `docs/architecture/core-library.md` (`@lib/off-track`).
This note is the data side: what shipped, the candidates left for the maintainer to confirm, and the proposal for `te-araroa-data`.

## Tagged (from material in this repo)

Every section's `source` names where it comes from; ends on a coordinate were placed from the bundled track's elevation profile and say so in their `note`.

- **Three Passes** (`data/trails/three_passes/off-track.json`):
  glacier, Gokyo → Thagnak (km 135.0–138.5), the Ngozumpa crossing, from the Thagnak waypoint and the trail description;
  glacier, Cho La → about 0.8 km east (km 143.0–143.8), from the Cho La waypoint, the lower end where the profile steepens;
  glacier, Lobuche (second pass) → about 2.2 km east (km 162.4–164.6), the Khumbu crossing, from the Kongma La waypoint, the east end where the profile starts to climb;
  scree, that point → Kongma La (km 164.6–166.5), the boulder slopes, from the Kongma La waypoint.
- **Larapinta** (`data/trails/larapinta/off-track.json`):
  rock-hop, Hugh Gorge Junction → Hugh Gorge Trailhead (km 92.7–96.2), from the Hugh Gorge Junction description.
- **Thorsborne** (`data/trails/thorsborne/off-track.json`):
  rock-hop, Nina Bay → Little Ramsay Bay (km 3.8–6.4), from the Little Ramsay Bay description (the stretch includes Nina Bay's beach);
  beach, Mulligan Bay → George Point (km 24.4–28.8), from the George Point description ("a 5 km beach"), the start where the track reaches sea level (4.3 km on this line).

## Candidates for the maintainer to confirm

Each needs an extent the repo does not give, or rests on general knowledge rather than a source here.

- **Three Passes**: the loose boulders on the west side of the Cho La (Thagnak → Cho La); the Cho La waypoint describes them but not where they start.
- **Larapinta**: the Finke River's sandy bed near the Finke River camp (km ~190); the description says the trail follows it in places, not where.
- **Thorsborne**: the Ramsay Bay beach at the start, Zoe Bay and Banksia Bay; how much of each the route walks is not in the data.
- **South Coast Track**: the beach at Cox Bight after Point Eric (the Point Eric description says the next stretch "starts along the beach"), Prion Beach before the New River Lagoon crossing, Granite Beach (described as sand mixed with large stones: rock-hop), and the last day's beaches past Lion Rock (described as "beach walking and mud");
  all real, none with an extent in the repo.
  A coordinate end where the track reaches sea level (as for Mulligan Bay) would do once someone who knows the track confirms each.
- **CDT**: nothing on the main route is described as cross-country in the waypoint notes.
  The cross-country is on alternates (Wind River High Route, Gros Ventre Range cross-country, Lake Solitude cross-country, Northern Teton alternate, the Gila River alternate's river walking), and sections are main-route only for now;
  tagging those needs sections in an alternate's own km, a follow-up.
- **AAWT**: no descriptions here mention trackless ground.
  Well-known trackless or faint stretches (the Cobberas from Cowombat Flat, parts of the Jagungal Wilderness, the Bimberi Wilderness in the ACT) need a source and ends before tagging.
- **Overland**: none on the main route; the boulder summits (Cradle Mountain, Barn Bluff, Mount Ossa, Mount Pelion East) are side trips.

## Te Araroa: proposal for `te-araroa-data`

Te Araroa is not curated here, so this repo has no `off-track.json` for it (a test refuses one).
Proposal for upstream: publish the sections beside the GPX, in this repo's file shape (`{ sections: [{ from, to, kind, note, source }] }`, ends as waypoint names or coordinates rather than this repo's waypoint ids, which upstream does not know), and `sync:te-araroa` copies the file into `data/trails/te_araroa/` with the GPX, where the build reads it like any other trail's.
A coordinate end is the least coupled: it survives upstream renames and this repo's id registry.

Candidate sections, in this repo's SOBO km (km 0 at Cape Reinga), for upstream to confirm against its own sources:

- **Te Paki Stream** (river): the walk down the stream bed to Ninety Mile Beach, before km ~20.
- **Ninety Mile Beach** (beach, tide-dependent): from the Te Paki Stream mouth to Ahipara (km 102.9), past The Bluff (km 40.8) and Hukatere (km 70.0).
- **Mangawhai Heads to Pākiri** (beach): the Mangawhai cliffs walkway and the beaches south to Pākiri (km ~457–487), parts at low tide only.
- **Richmond Range** (scree): the scree on Mt Rintoul around Mt Rintoul Hut (km 1910.9).
- **Nelson Lakes** (scree): the Travers Saddle descent beyond Upper Travers Hut (km 2011.7) and the Waiau Pass scree.
- **Deception River** (river): travel in the Deception's bed below Upper Deception Hut (km 2200.8), with many crossings.
- **Two Thumb Range / Stag Saddle and the Ahuriri** (unmarked or poled tops): only if upstream judges them unformed; poled routes may not count.
- **Mavora to Telford** (unmarked or poled tussock): around Telford Campsite (km 2858.4), on the same condition.
- **Oreti Beach** (beach): the milestones at km 2993.7, 3004.2 and 3013.9 are named "Oreti Beach Track", so roughly km 2993–3015 south of Riverton (km 2991.3).

The Whanganui River (km ~1280–1390) is paddled, not walked, and is not an off-track kind as defined;
the Rakaia and Rangitata are already route breaks.
