#!/bin/sh
# Outside check of the alpha, run by .github/workflows/monitor.yml: reads <address>/health and fails when two reads a
# minute apart both miss, so one dropped packet raises no alarm while a real outage does. HERC_MONITOR_URL is the
# repository variable of that name; the address is never written in the repository (decision 0022). It does appear in
# the workflow run's own log, which is public: the script's output names none.
# A missing or non-https value fails too: a monitor that silently checks nothing is worse than none.
set -u

URL=${HERC_MONITOR_URL:-}
case "$URL" in
  https://?*) ;;
  *) echo "monitor: the repository variable HERC_MONITOR_URL is not set to an https address" >&2; exit 1 ;;
esac
URL=${URL%/}
WAIT=${HERC_MONITOR_WAIT:-60}

for try in 1 2; do
  # No -L: a redirect (the www host, a parked domain) is a miss, because only the app's own answer proves it is up.
  # The run's log prints the address anyway (repository variables are not masked), so only curl's exit code and the
  # status are logged here, never a body.
  out=$(curl -sS --max-time 20 --proto '=https' -w '\n%{http_code}' "$URL/health" 2>/dev/null)
  rc=$?
  code=$(printf %s "$out" | tail -n 1)
  body=$(printf %s "$out" | sed '$d')
  if [ "$rc" = 0 ] && [ "$code" = 200 ]; then
    case "$body" in
      *'"ok":true'*) echo "monitor: /health answered (read $try)"; exit 0 ;;
    esac
  fi
  echo "monitor: /health did not answer correctly (read $try of 2, curl exit $rc, status ${code:-none})" >&2
  [ "$try" = 2 ] || sleep "$WAIT"
done
echo "monitor: the alpha missed two reads a minute apart" >&2
exit 1
