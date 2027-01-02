#!/usr/bin/env bash
# Opens a Release simulator build of the app on every screen a deep link
# reaches, and fails if the app dies, logs a fatal error, or a screen does not
# look as it should (screen-rules.js). Run on a Mac by .github/workflows/ios-simulator.yml;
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

# check <screen> [text...]: waits for the screen to look as screen-rules.js says
# it should (and to have the texts), keeps the screenshot, and checks the process
# is the one the last check saw.
check() {
  local name=$1; shift
  local png=$OUT/screens/$name.png wrong='no screenshot' pid
  for _ in $(seq 1 12); do
    sleep 3
    look "$name" "$@" || continue
    [ -n "$wrong" ] || break
  done
  # Let the last map tiles in, and judge the picture that is kept: three tries, as
  # a misread word or a map caught redrawing is not a broken screen.
  case $name in
    02-* | 2[12467]-*)
      if [ -z "$wrong" ]; then
        sleep 9
        for _ in 1 2 3; do
          sleep 3
          wrong='no final screenshot'
          look "$name" "$@" || continue
          [ -n "$wrong" ] || break
        done
      fi ;;
  esac
  cp "$WORK/text" "$OUT/screens/$name.txt"
  pid=$(app_pid)
  if [ -z "$pid" ]; then fail "$name: the app is not running"
  elif [ -n "$LAST_PID" ] && [ "$pid" != "$LAST_PID" ]; then fail "$name: the app restarted ($LAST_PID to $pid)"
  elif [ -n "$wrong" ]; then fail "$name: $wrong"
  else echo "ok   $name"; echo "- ok $name" >> "$OUT/summary.md"; fi
  LAST_PID=$pid
}
# Sets check's `wrong`; false if there was no picture to judge.
look() {
  sim io screenshot "$png" > /dev/null 2>&1 || return 1
  "$WORK/screen-text" "$png" "$WORK/grid" > "$WORK/text" || return 1
  wrong=$(node "$HERE/screen-rules.js" "$1" "$WORK/text" "$WORK/grid" "${@:2}") || exit 1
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
check 01-guide-list
cold 'guide/larapinta'
check 02-guide-map-cold-link
cold 'guide/larapinta?pane=elevation'
check 03-guide-elevation
cold 'guide/larapinta?pane=list'
check 04-guide-list-pane

# --- The rest of the guide, in the running app
link 'guide/larapinta/plan';      check 05-plan
link 'guide/larapinta/resupply';  check 06-resupply
link 'guide/larapinta/routes';    check 07-routes
link 'guide/larapinta/downloads'; check 08-offline-maps
link 'guide/larapinta/watch-export'; check 09-watch-export
link 'guide/larapinta/today';     check 10-today
link "guide/larapinta/waypoint/$waypoint"; check 11-waypoint "$waypoint_name"
link "guide/larapinta/poi/$poi";  check 12-poi
link 'guide/larapinta/waypoint-edit'; check 13-waypoint-edit

# --- App-wide screens
cold 'settings';         check 14-settings
link 'breadcrumbs';      check 15-breadcrumbs
link 'my-shared-routes'; check 16-my-shared-routes
# A file opened while the app runs, which reaches it another way than one that starts it
cp "$HERE/sample.gpx" "$WORK/opened.gpx"
if sim openurl "file://$WORK/opened.gpx"; then
  check 16b-open-gpx-while-running
else fail '16b-open-gpx-while-running: the system has no app for a .gpx file'; fi
cold 'plan/no-such-plan'; check 17-shared-plan-missing
cold 'no/such/screen';   check 18-unknown-link

# --- Import: a GPX and a .tracknotes.json the system hands to the app
cp "$HERE/sample.gpx" "$DATA/tmp/sample.gpx"
encoded=$(jq -rn --arg p "file://$DATA/tmp/sample.gpx" '$p | @uri')
cold "import?uri=$encoded&fileName=sample.gpx"
check 19-import-gpx
stop_app
if sim openurl "file://$WORK/opened.gpx"; then
  check 20-open-gpx-file
else fail '20-open-gpx-file: the system has no app for a .gpx file'; fi
stop_app
jq -c '{format: "tracknotes-trail", version: 1, trail: .}' "$TRAILS/cape_brett.json" > "$WORK/cape.tracknotes.json"
if sim openurl "file://$WORK/cape.tracknotes.json"; then
  check 20b-open-tracknotes-json
else fail '20b-open-tracknotes-json: the system has no app for a .tracknotes.json file'; fi

# --- GPS: allowed, a fix on the trail, then walking along it
stop_app
sim privacy grant location "$ID"
settings '{"gpsOnGuideOpen": true}'
sim location set "$fix"
link 'guide/larapinta'
check 21-map-with-gps
jq -r '.track.displayPoints[300:330][] | "\(.lat),\(.lon)"' "$TRAILS/larapinta.json" |
  sim location start --speed=20 - || true
sleep 20
check 22-map-walking
cold 'guide/larapinta?pane=list'
check 23-list-with-gps

# --- An offline pack, put where a download would put it
stop_app
pack=$DATA/Documents/tiles/cape_brett
mkdir -p "$pack"
curl -fsS --retry 3 -o "$pack/manifest.json" "$TILES/cape_brett/manifest.json"
jq -r '.files[] | "\(.key) \(.name)"' "$pack/manifest.json" | while read -r key name; do
  curl -fsS --retry 3 -o "$pack/$name" "$TILES/cape_brett/$key"
done
link 'guide/cape_brett'
check 24-offline-map
cold 'guide/cape_brett/downloads'
check 25-offline-maps-downloaded

# --- Dark theme, and leaving the app and coming back
stop_app
sim ui appearance dark
link 'guide/larapinta'
check 26-map-dark
sim launch com.apple.Preferences > /dev/null
sleep 10
sim launch "$ID" > /dev/null
check 27-back-from-background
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
