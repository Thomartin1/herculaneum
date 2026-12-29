#!/bin/sh
# Outside check of the alpha, run by .github/workflows/monitor.yml: reads <address>/health and fails when two reads a
# minute apart both miss, so one dropped packet raises no alarm while a real outage does. HERC_MONITOR_URL is the
# repository variable of that name; the address is never written in the repository (decision 0022).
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
  # --proto and --proto-redir keep a redirect from leaving https; the address stays out of the log (-sS, no -v).
  if curl -fsS -o /dev/null --max-time 20 --proto '=https' --proto-redir '=https' "$URL/health" 2>/dev/null; then
    echo "monitor: /health answered (read $try)"
    exit 0
  fi
  echo "monitor: /health did not answer (read $try of 2)" >&2
  [ "$try" = 2 ] || sleep "$WAIT"
done
echo "monitor: the alpha missed two reads a minute apart" >&2
exit 1
