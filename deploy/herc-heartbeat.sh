#!/bin/sh
# Mails HERC_NOTIFY once when the last successful backup is older than 26 hours (a night's copy plus a late run), and
# once when a backup succeeds again. Run hourly by herc-heartbeat.timer, apart from the update timer so that a broken
# update does not silence it. herc-backup.sh writes the epoch of each success to $STATE/last-success.
# A server that has never had a success is measured from the first run of this check, so installing it raises no alarm
# before the first night. $STATE/alerted marks that the mail went out; it is written only after the mail was sent, so a
# mail that failed is tried again the next hour.
set -eu

APP=${HERC_APP:-/opt/herculaneum}
ENV_FILE=$APP/.env
STATE=${HERC_BACKUP_STATE:-/var/lib/herc-backup}
HERE=$(dirname "$0")
LIMIT=$(( 26 * 3600 ))
umask 077
mkdir -p "$STATE"

NOW=$(date +%s)
LAST=$(cat "$STATE/last-success" 2>/dev/null || true)
case "$LAST" in
  ''|*[!0-9]*)
    [ -e "$STATE/first-seen" ] || printf %s "$NOW" > "$STATE/first-seen"
    LAST=$(cat "$STATE/first-seen")
    case "$LAST" in ''|*[!0-9]*) LAST=$NOW ;; esac
    ;;
esac
AGE=$(( NOW - LAST ))

mail() {
  python3 -I "$HERE/herc-mail.py" "$ENV_FILE" "$1" "$2"
}

if [ "$AGE" -gt "$LIMIT" ]; then
  [ ! -e "$STATE/alerted" ] || exit 0
  mail "Herculaneum backup is late" "No backup has succeeded for $(( AGE / 3600 )) hours (the limit is 26). Look at the nightly backup: systemctl status herc-backup.service and journalctl -u herc-backup.service. You get one mail until a backup succeeds again." \
    || { echo "herc-heartbeat: the alert mail could not be sent" >&2; exit 1; }
  : > "$STATE/alerted"
elif [ -e "$STATE/alerted" ]; then
  mail "Herculaneum backup is back" "A backup succeeded $(( AGE / 3600 )) hours ago; the nightly backup is running again." \
    || { echo "herc-heartbeat: the recovery mail could not be sent" >&2; exit 1; }
  rm -f "$STATE/alerted"
fi
