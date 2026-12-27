#!/bin/sh
# Nightly backup of the alpha server: a consistent copy taken inside the app container, packed, encrypted with age
# (the public key on the server, so nothing readable leaves it) and uploaded to the off-site object store named in
# /etc/herc-backup/target. The store keeps 7 daily copies and 4 weekly copies (weekly = the Sunday copy). A failure,
# or a disk above 80 %, is mailed to HERC_NOTIFY. Run by herc-backup.timer; settings come from /opt/herculaneum.
set -eu

APP=/opt/herculaneum
ENV_FILE=$APP/.env
CONF=/etc/herc-backup
. "$CONF/target"
STAMP=$(date -u +%Y%m%d-%H%M)
DAY=$(date -u +%Y%m%d)
STAGE=/var/backups/herc-staging/$STAMP
COMPOSE="docker compose -f $APP/compose.cloud.yaml"

# Clear-text copies (every document and the session secret) must not outlive the run, failed or not.
# dash skips the EXIT trap when a signal ends the shell, so signals are turned into a normal exit first.
cleanup() {
  rm -rf "$STAGE" "$STAGE.tar.gz.age"
  if [ -n "${COMPOSE_STARTED:-}" ]; then
    $COMPOSE exec -T app rm -rf "/data/backups/$STAMP" >/dev/null 2>&1 || true
  fi
}
# herc-update.sh holds this lock while it runs and exports HERC_LOCK_HELD, so its own backup does not wait for itself.
if [ -z "${HERC_LOCK_HELD:-}" ]; then
  exec 9>"${HERC_LOCK:-/run/herc-lock}"
  flock 9
fi
trap cleanup EXIT
trap 'exit 1' INT TERM HUP
# A power cut or SIGKILL skips every trap, so staging copies left by an earlier run are removed here; the app
# container's leftovers are removed before this run's backup starts, below.
rm -rf /var/backups/herc-staging

mail_alert() {
  # Sends one plain mail through the mailbox in SMTP_URL; the text carries no secret.
  python3 -I - "$ENV_FILE" "$1" <<'PY'
import smtplib, sys, urllib.parse
from email.message import EmailMessage
# Values keep no trailing newline or quotes, and an empty line counts as unset.
env = {}
for l in open(sys.argv[1]):
    l = l.strip()
    if not l or l.startswith("#") or "=" not in l:
        continue
    k, v = l.split("=", 1)
    env[k.strip()] = v.strip().strip("\"'")
env = {k: v for k, v in env.items() if v}
u = urllib.parse.urlsplit(env["SMTP_URL"])
msg = EmailMessage()
msg["From"] = env.get("MAIL_FROM") or urllib.parse.unquote(u.username)
msg["To"] = env.get("HERC_NOTIFY") or env.get("HERC_CONTACT", "")
msg["Subject"] = "Herculaneum backup problem"
msg.set_content(sys.argv[2] + "\n")
with smtplib.SMTP_SSL(u.hostname, u.port or 465) as s:
    s.login(urllib.parse.unquote(u.username), urllib.parse.unquote(u.password))
    s.send_message(msg)
PY
}

fail() {
  echo "herc-backup: $1" >&2
  mail_alert "$1" || echo "herc-backup: the alert mail could not be sent" >&2
  exit 1
}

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

echo "herc-backup: $DAY copy uploaded"
