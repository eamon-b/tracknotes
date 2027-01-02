#!/usr/bin/env bash
# Opens a Release simulator build of the app on every screen a deep link
# reaches, and fails if the app dies, logs a fatal error, or a screen does not
# show the text it should. Run on a Mac by .github/workflows/ios-simulator.yml;
# what it covers: docs/mobile-test-build.md, "iOS: simulator check".
#
#   scripts/ios/smoke.sh <Tracknotes.app> <simulator name> <output dir>
#
# It only reads from the servers the build talks to: no screen it opens posts
# anything, and the app registers a device only when a hiker first posts.
set -euo pipefail

APP=$1 DEVICE_NAME=$2 OUT=$3
ID=com.tracknotes.app
HERE=$(cd "$(dirname "$0")" && pwd)
TRAILS=$HERE/../../assets/trails
TILES=${EXPO_PUBLIC_TILE_BASE_URL:-https://data.tracknotes.info}
mkdir -p "$OUT/screens"
WORK=$(mktemp -d)

swiftc -O -o "$WORK/screen-text" "$HERE/screen-text.swift"

UDID=$(xcrun simctl list devices available --json |
  jq -r --arg n "$DEVICE_NAME" '[.devices | to_entries[] | .key as $r | .value[] | select(.name == $n) | {udid, r: $r}] | last | .udid // empty')
[ -n "$UDID" ] || { echo "No available simulator named $DEVICE_NAME"; exit 1; }
sim() { local cmd=$1; shift; xcrun simctl "$cmd" "$UDID" "$@"; }

sim bootstatus -b > /dev/null
xcrun simctl list devices | grep "$UDID" | tee "$OUT/device.txt"
sim spawn sw_vers -productVersion 2> /dev/null | tee -a "$OUT/device.txt" || true
sim status_bar override --time 9:41 --batteryState charged --batteryLevel 100 || true
# Without this, a tracknotes:// link from simctl waits behind "Open in Tracknotes?"
sim spawn defaults write com.apple.launchservices.schemeapproval \
  'com.apple.CoreSimulator.CoreSimulatorBridge-->tracknotes' -string "$ID"

sim spawn log stream --style compact --predicate 'process == "Tracknotes"' > "$OUT/app.log" 2>&1 &
LOG_PID=$!
trap 'kill $LOG_PID 2> /dev/null || true; rm -rf "$WORK"' EXIT

sim install "$APP"
DATA=$(sim get_app_container "$ID" data)

FAILED=0
LAST_PID=
fail() { echo "FAIL $1"; echo "- FAIL $1" >> "$OUT/summary.md"; FAILED=1; }
# awk reads to the end: stopping early kills launchctl with SIGPIPE, and this script with it.
app_pid() { sim spawn launchctl list | awk -v id="$ID" 'index($3, id) && $1 != "-" {pid = $1} END {print pid}'; }
stop_app() { sim terminate "$ID" 2> /dev/null || true; LAST_PID=; }

# check <name> <min colours> [text...]: waits for every text to be on screen,
# keeps the screenshot, and checks the process is the one the last check saw.
# Texts are matched ignoring case; "a|b" is either. "Loading map" is never done.
check() {
  local name=$1 min=$2; shift 2
  local png=$OUT/screens/$name.png missing colours pid text
  for _ in $(seq 1 12); do
    sleep 3
    sim io screenshot "$png" > /dev/null 2>&1 || continue
    "$WORK/screen-text" "$png" > "$WORK/text" || continue
    missing=
    for text in "$@"; do grep -qiE -- "$text" "$WORK/text" || missing="$missing [$text]"; done
    colours=$(sed -n 's/^colours=//p' "$WORK/text")
    [ "$colours" -ge "$min" ] || missing="$missing [only $colours colours, wanted $min]"
    if grep -qi 'Loading map' "$WORK/text"; then missing="$missing [the map, still loading]"; fi
    [ -n "$missing" ] || break
  done
  # Only maps ask for many colours: keep a picture with the tiles drawn.
  if [ "$min" -gt 1 ] && [ -z "$missing" ]; then
    sleep 12
    sim io screenshot "$png" > /dev/null 2>&1 || true
  fi
  cp "$WORK/text" "$OUT/screens/$name.txt"
  pid=$(app_pid)
  if [ -z "$pid" ]; then fail "$name: the app is not running"
  elif [ -n "$LAST_PID" ] && [ "$pid" != "$LAST_PID" ]; then fail "$name: the app restarted ($LAST_PID to $pid)"
  elif [ -n "$missing" ]; then fail "$name: not on screen:$missing"
  else echo "ok   $name ($colours colours)"; echo "- ok $name" >> "$OUT/summary.md"; fi
  LAST_PID=$pid
}
link() { sim openurl "tracknotes://$1"; }
# A link that starts the app, which is how most links arrive.
cold() { stop_app; sleep 1; link "$1"; }

# The app's persisted settings (AsyncStorage's manifest, state/settings-store).
settings() {
  local dir="$DATA/Library/Application Support/$ID/RCTAsyncLocalStorage_V1"
  mkdir -p "$dir"
  jq -n --argjson s "$1" '{"tracknotes:settings": ({state: $s, version: 0} | tojson)}' > "$dir/manifest.json"
}

waypoint=$(jq -r '.waypoints[2].id' "$TRAILS/larapinta.json")
waypoint_name=$(jq -r '.waypoints[2].name' "$TRAILS/larapinta.json")
poi=$(jq -r '.pois[0] | "\(.type)-\(.id)"' "$TRAILS/larapinta.json")
fix=$(jq -r '.track.displayPoints[300] | "\(.lat),\(.lon)"' "$TRAILS/larapinta.json")

# --- Launch and the guide, no location permission yet
sim launch "$ID"
check 01-guide-list 1 'Tracknotes' ' km'
cold 'guide/larapinta'
check 02-guide-map-cold-link 25 'Larapinta' 'Elevation'
cold 'guide/larapinta?pane=elevation'
check 03-guide-elevation 1 'Larapinta' 'Elevation'
cold 'guide/larapinta?pane=list'
check 04-guide-list-pane 1 'Trailhead' 'Water tank'

# --- The rest of the guide, in the running app
link 'guide/larapinta/plan';      check 05-plan 1 'Plan'
link 'guide/larapinta/resupply';  check 06-resupply 1 'Resupply'
link 'guide/larapinta/routes';    check 07-routes 1 'Routes'
link 'guide/larapinta/downloads'; check 08-offline-maps 1 'Offline maps' 'Download'
link 'guide/larapinta/watch-export'; check 09-watch-export 1 'watch'
link 'guide/larapinta/today';     check 10-today 1 'Today'
link "guide/larapinta/waypoint/$waypoint"; check 11-waypoint 1 "$waypoint_name"
link "guide/larapinta/poi/$poi";  check 12-poi 1 'OpenStreetMap'
link 'guide/larapinta/waypoint-edit'; check 13-waypoint-edit 1 'waypoint'

# --- App-wide screens
cold 'settings';         check 14-settings 1 'Settings'
link 'breadcrumbs';      check 15-breadcrumbs 1 'Breadcrumb'
link 'my-shared-routes'; check 16-my-shared-routes 1 'shared routes'
cold 'plan/no-such-plan'; check 17-shared-plan-missing 1 'Shared plan'
cold 'no/such/screen';   check 18-unknown-link 1 'open anything'

# --- Import: a GPX and a .tracknotes.json the system hands to the app
cp "$HERE/sample.gpx" "$DATA/tmp/sample.gpx"
encoded=$(jq -rn --arg p "file://$DATA/tmp/sample.gpx" '$p | @uri')
cold "import?uri=$encoded&fileName=sample.gpx"
check 19-import-gpx 1 'Simulator sample walk' 'Save guide'
stop_app
# simctl needs the file where the simulator can read it, and may delete nothing of ours
cp "$HERE/sample.gpx" "$WORK/opened.gpx"
if sim openurl "file://$WORK/opened.gpx"; then
  check 20-open-gpx-file 1 'Simulator sample walk' 'Save guide'
else fail '20-open-gpx-file: the system has no app for a .gpx file'; fi
stop_app
jq -c '{format: "tracknotes-trail", version: 1, trail: .}' "$TRAILS/cape_brett.json" > "$WORK/cape.tracknotes.json"
if sim openurl "file://$WORK/cape.tracknotes.json"; then
  check 20b-open-tracknotes-json 1 'Cape Brett' 'Save guide'
else fail '20b-open-tracknotes-json: the system has no app for a .tracknotes.json file'; fi

# --- GPS: allowed, a fix on the trail, then walking along it
stop_app
sim privacy grant location "$ID"
settings '{"gpsOnGuideOpen": true}'
sim location set "$fix"
link 'guide/larapinta'
check 21-map-with-gps 25 'Larapinta' 'Elevation'
jq -r '.track.displayPoints[300:330][] | "\(.lat),\(.lon)"' "$TRAILS/larapinta.json" |
  sim location start --speed=20 - || true
sleep 20
check 22-map-walking 25 'Larapinta'
cold 'guide/larapinta?pane=list'
check 23-list-with-gps 1 ' km'

# --- An offline pack, put where a download would put it
stop_app
pack=$DATA/Documents/tiles/cape_brett
mkdir -p "$pack"
curl -fsS --retry 3 -o "$pack/manifest.json" "$TILES/cape_brett/manifest.json"
jq -r '.files[] | "\(.key) \(.name)"' "$pack/manifest.json" | while read -r key name; do
  curl -fsS --retry 3 -o "$pack/$name" "$TILES/cape_brett/$key"
done
link 'guide/cape_brett'
check 24-offline-map 12 'Cape Brett'
cold 'guide/cape_brett/downloads'
check 25-offline-maps-downloaded 1 'Offline maps' 'Delete'

# --- Dark theme, and leaving the app and coming back
stop_app
sim ui appearance dark
link 'guide/larapinta'
check 26-map-dark 12 'Larapinta'
sim launch com.apple.Preferences > /dev/null
sleep 10
sim launch "$ID" > /dev/null
check 27-back-from-background 12 'Larapinta'
sim ui appearance light

sleep 2
kill $LOG_PID 2> /dev/null || true
wait $LOG_PID 2> /dev/null || true
grep -nE 'Unhandled JS Exception|RCTFatal|Terminating app due to|Fatal error:|JavaScript Error' \
  "$OUT/app.log" > "$OUT/fatal.txt" || true
if [ -s "$OUT/fatal.txt" ]; then fail 'the log has a fatal error (fatal.txt)'; fi
mkdir -p "$OUT/crashes"
find ~/Library/Logs/DiagnosticReports -name 'Tracknotes*.ips' -exec cp {} "$OUT/crashes/" \; 2> /dev/null || true
if [ -n "$(ls "$OUT/crashes")" ]; then fail 'there are crash reports'; fi
exit $FAILED
