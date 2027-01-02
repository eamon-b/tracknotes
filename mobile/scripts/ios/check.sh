# shellcheck shell=bash
# How smoke.sh judges a screen, and when it gives one a second chance. Sourced, and
# apart from the walk, so that Jest can run it on stand-in screens. Needs sim(),
# leave_and_return(), ID, HERE, OUT and WORK.

FAILED=0
LAST_PID=
REOPENED=0
# Each costs up to two and a half minutes of a 45-minute job that takes 15 without.
MAX_REOPENED=6

fail() { echo "FAIL $1"; echo "- FAIL $1" >> "$OUT/summary.md"; FAILED=1; }
# awk reads to the end: stopping early kills launchctl with SIGPIPE, and this script with it.
app_pid() { sim spawn launchctl list | awk -v id="$ID" 'index($3, id) && $1 != "-" {pid = $1} END {print pid}'; }
stop_app() { sim terminate "$ID" 2> /dev/null || true; LAST_PID=; }
link() { sim openurl "tracknotes://$1"; }
# A link that starts the app, which is how most links arrive.
cold() { stop_app; sleep 1; link "$1"; }

# check <screen> [text...]: waits for the screen to look as screen-rules.js says
# it should (and to have the texts), keeps the screenshot, and checks the process
# is the one the last check saw.
#
# A screen stuck waiting for the network (screen-rules.js, `stalledLink`) is opened
# again, at most twice: now and then a simulator takes minutes to check a server's
# certificate. Never after a crash or a restart, and every time is in the summary.
check() {
  local name=$1 png=$OUT/screens/$1.png again=0 wrong reopen pid
  shift
  while :; do
    settle "$name" "$@"
    pid=$(app_pid)
    if [ -z "$pid" ]; then wrong='the app is not running' reopen=
    elif [ -n "$LAST_PID" ] && [ "$pid" != "$LAST_PID" ]; then
      wrong="the app restarted ($LAST_PID to $pid)" reopen=
    fi
    LAST_PID=$pid
    if [ -z "$reopen" ] || [ $again -ge 2 ] || [ $REOPENED -ge $MAX_REOPENED ]; then break; fi
    again=$((again + 1)) REOPENED=$((REOPENED + 1))
    echo "::warning title=Screen reopened::$name: $wrong"
    echo "- RETRY $name: $wrong; reopened ($again of 2)" >> "$OUT/summary.md"
    cp "$png" "$OUT/screens/$name-stalled-$again.png"
    stop_app
    sleep 30
    link "$reopen"
    case $name in
      27-*)
        sleep 20
        # So that an app that dies here, or while away, is not taken for the one that comes back
        LAST_PID=$(app_pid)
        LAST_PID=${LAST_PID:-none}
        leave_and_return ;;
    esac
  done
  if [ -n "$wrong" ]; then fail "$name: $wrong"
  else echo "ok   $name"; echo "- ok $name" >> "$OUT/summary.md"; fi
}
# Sets check's `wrong` and `reopen` once the screen is right or has had its time.
settle() {
  local name=$1
  wrong='no screenshot' reopen=
  for _ in $(seq 1 12); do
    sleep 3
    look "$@" || continue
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
          wrong='no final screenshot' reopen=
          look "$@" || continue
          [ -n "$wrong" ] || break
        done
      fi ;;
  esac
  cp "$WORK/text" "$OUT/screens/$name.txt"
}
# False if there was no picture to judge.
look() {
  local judged
  sim io screenshot "$png" > /dev/null 2>&1 || return 1
  "$WORK/screen-text" "$png" "$WORK/grid" > "$WORK/text" || return 1
  judged=$(node "$HERE/screen-rules.js" "$1" "$WORK/text" "$WORK/grid" "${@:2}") || exit 1
  # What is wrong, then on a second line the link to reopen, if that may help
  wrong=${judged%%$'\n'*} reopen=
  case $judged in *$'\n'*) reopen=${judged#*$'\n'} ;; esac
}
