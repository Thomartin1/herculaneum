#!/bin/sh
# Nightly backup of the alpha server: a consistent copy taken inside the app container, packed, encrypted with age
# (the public key on the server, so nothing readable leaves it) and uploaded to the off-site object store named in
# /etc/herc-backup/target. The store keeps 7 daily copies and 4 weekly copies (weekly = the Sunday copy). A failure,
# or a disk above 80 %, is mailed to HERC_NOTIFY. Run by herc-backup.timer; settings come from /opt/herculaneum.
set -eu

APP=${HERC_APP:-/opt/herculaneum}
ENV_FILE=$APP/.env
CONF=${HERC_BACKUP_CONF:-/etc/herc-backup}
STAGING=${HERC_STAGING:-/var/backups/herc-staging}
. "$CONF/target"
COMPOSE="docker compose -f $APP/compose.cloud.yaml"
# The time of the last success, read by herc-heartbeat.sh; the update's own backup counts, it is a good copy too.
STATE=${HERC_BACKUP_STATE:-/var/lib/herc-backup}

mail_alert() {
  python3 -I "$(dirname "$0")/herc-mail.py" "$ENV_FILE" "Herculaneum backup problem" "$1"
}

fail() {
  echo "herc-backup: $1" >&2
  [ -n "${HERC_NO_MAIL:-}" ] || mail_alert "$1" || echo "herc-backup: the alert mail could not be sent" >&2
  exit 1
}

# herc-update.sh holds this lock while it runs and exports HERC_LOCK_HELD, so its own backup does not wait for itself.
# An update that holds it for more than 15 minutes is a failure worth a mail, not a reason to skip the night's copy silently.
if [ -z "${HERC_LOCK_HELD:-}" ]; then
  exec 9>"${HERC_LOCK:-/run/herc-lock}"
  flock -w 900 9 || fail "the backup waited 15 minutes for an update to finish"
fi
# The copy is named once the lock is held, to the second. Named at start, a run that waited for an update took the
# minute of the copy the update had just made, the copy a failed rollback restores, and its upload replaced it.
STAMP=$(date -u +%Y%m%d-%H%M%S)
DAY=$(date -u +%Y%m%d)
STAGE=$STAGING/$STAMP

# Clear-text copies (every document and the session secret) must not outlive the run, failed or not.
# dash skips the EXIT trap when a signal ends the shell, so signals are turned into a normal exit first.
cleanup() {
  rm -rf "$STAGE" "$STAGE.tar.gz.age"
  if [ -n "${COMPOSE_STARTED:-}" ]; then
    $COMPOSE exec -T app rm -rf "/data/backups/$STAMP" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

# A power cut or SIGKILL skips every trap, so staging copies left by an earlier run are removed here; the app
# container's leftovers are removed before this run's backup starts, below.
rm -rf "$STAGING"

USE=$(df --output=pcent / | tail -n 1 | tr -dc '0-9')
[ "$USE" -gt 80 ] && mail_alert "The server disk is ${USE} % full." || true

cd "$APP"
$COMPOSE exec -T app sh -c 'rm -rf /data/backups/*' >/dev/null 2>&1 || true
COMPOSE_STARTED=1
$COMPOSE exec -T app node src/admin.js backup "/data/backups/$STAMP" || fail "the app's backup command failed"
mkdir -p "$STAGE"
$COMPOSE cp "app:/data/backups/$STAMP" "$STAGE/" || fail "copying the backup out of the container failed"
$COMPOSE exec -T app rm -rf "/data/backups/$STAMP"

tar -C "$STAGE" -czf - "$STAMP" | age -R "$CONF/age.pub" -o "$STAGE.tar.gz.age" \
  || fail "encrypting the backup failed"

RCLONE="rclone --config $CONF/rclone.conf"
$RCLONE copyto "$STAGE.tar.gz.age" "$REMOTE/daily/$STAMP.tar.gz.age" || fail "uploading the backup failed"
if [ "$(date -u +%u)" = 7 ]; then
  $RCLONE copyto "$STAGE.tar.gz.age" "$REMOTE/weekly/$STAMP.tar.gz.age" || fail "uploading the weekly copy failed"
fi

$RCLONE delete "$REMOTE/daily" --min-age 7d || fail "pruning the daily copies failed"
$RCLONE delete "$REMOTE/weekly" --min-age 28d || fail "pruning the weekly copies failed"

mkdir -p "$STATE"
date +%s > "$STATE/last-success.tmp" && mv "$STATE/last-success.tmp" "$STATE/last-success"
echo "herc-backup: $DAY copy uploaded"
