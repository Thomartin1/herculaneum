#!/bin/sh
# Moves the server to the newest signed release. Run every 5 minutes by herc-update.timer; settings are in
# $CONF/conf (APP, the folder holding compose.cloud.yaml and .env; optional REPO, IMAGE, HEALTH_PATH, HEALTH_SECONDS).
# The server holds no GitHub credential: the release list and the image come from the public registry, and the
# image is used only if its build attestation, checked with cosign against GitHub's token issuer, names this
# repository's release workflow at the tag of that very version. Order: verify, back up, pull by digest, restart,
# check /health; a failure puts the previous image back and mails HERC_NOTIFY. A file named hold in the state folder
# makes every run do nothing, so an operator going back by hand (docs/DEPLOY.md, Going back by hand) is not undone.
set -eu

CONF=${HERC_UPDATE_CONF:-/etc/herc-update}
. "$CONF/conf"
: "${APP:?set APP in the conf file}"
REPO=${REPO:-Thomartin1/herculaneum}
REPO_PATH=$(printf %s "$REPO" | tr 'A-Z' 'a-z')
IMAGE=${IMAGE:-ghcr.io/$REPO_PATH}
HEALTH_PATH=${HEALTH_PATH:-/health}
HEALTH_SECONDS=${HEALTH_SECONDS:-90}
STATE=${STATE_DIRECTORY:-$CONF/state}
HERE=$(dirname "$0")
ENV_FILE=$APP/.env
COMPOSE="docker compose -f $APP/compose.cloud.yaml"
umask 077
mkdir -p "$STATE"

# Checked before the lock: a held timer must not queue behind a backup, and it sends no mail, since the operator who
# created the hold already knows. The log line is what `journalctl -u herc-update` shows while the hold stays.
if [ -e "$STATE/hold" ]; then
  echo "herc-update: held, $STATE/hold exists; nothing done"
  exit 0
fi

# One run at a time, and never during the nightly backup: an update restarting the app in the middle of a backup would
# break the backup's exec and cp, so both take this lock. The backup this script starts is told it already has it.
exec 9>"${HERC_LOCK:-/run/herc-lock}"
flock -n 9 || exit 0
export HERC_LOCK_HELD=1

alert() {
  python3 -I "$HERE/herc-mail.py" "$ENV_FILE" "Herculaneum update problem" "$1" || echo "herc-update: the alert mail could not be sent" >&2
}

env_get() { sed -n 's/^HERC_IMAGE=//p' "$ENV_FILE" | tail -n 1; }
# Rewrites the HERC_IMAGE line of .env, keeping the file's owner and mode; an empty value removes it.
env_set() {
  tmp=$(mktemp "$APP/.env.XXXXXX")
  cp -p "$ENV_FILE" "$tmp"
  grep -v '^HERC_IMAGE=' "$ENV_FILE" > "$tmp" || true
  [ -z "$1" ] || echo "HERC_IMAGE=$1" >> "$tmp"
  mv "$tmp" "$ENV_FILE"
}
# Starts the app on image $1 and succeeds only if the container really runs it (a compose file that predates the
# HERC_IMAGE line would silently restart the old image) and answers $3 within $2 seconds.
up_ok() {
  $COMPOSE up -d --no-build --pull never app || return 1
  want=$(docker image inspect --format '{{.Id}}' "$1") || return 1
  have=$(docker inspect --format '{{.Image}}' "$($COMPOSE ps -q app | head -n 1)") || return 1
  [ "$want" = "$have" ] || return 1
  healthy "$2" "$3"
}
healthy() {
  end=$(( $(date +%s) + $1 ))
  while :; do
    $COMPOSE exec -T app node -e "fetch('http://127.0.0.1:'+process.env.PORT+process.argv[1]).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" "$2" >/dev/null 2>&1 && return 0
    [ "$(date +%s)" -lt "$end" ] || return 1
    sleep 3
  done
}
# A release that did not start healthy is not tried again: its digest is skipped until a newer release appears (or
# rm "$STATE/skip"). A release that could not be verified, backed up or pulled may fail from a passing fault, so it is
# retried at most once an hour and mailed once.
skip() { printf %s "$1" > "$STATE/skip"; }
retry_later() {
  [ "$(cut -d' ' -f1 "$STATE/retry" 2>/dev/null || true)" = "$DIGEST" ] || alert "$1 It will be tried again every hour."
  printf '%s %s\n' "$DIGEST" "$(date +%s)" > "$STATE/retry"
  exit 1
}

cd "$APP"
RUNNING=$($COMPOSE ps -q app | head -n 1)
[ -n "$RUNNING" ] || { echo "herc-update: the app is not running; nothing to update" >&2; exit 1; }
PREV_REF=$(env_get)
[ -n "$PREV_REF" ] || PREV_REF=$(docker inspect --format '{{.Image}}' "$RUNNING")
CURRENT=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$PREV_REF" 2>/dev/null || true)

AUTH="Authorization: Bearer $(curl -fsS --max-time 60 "https://ghcr.io/token?service=ghcr.io&scope=repository:$REPO_PATH:pull" | python3 -I -c 'import sys,json;print(json.load(sys.stdin)["token"])')"
TAG=$(curl -fsS --max-time 60 -H "$AUTH" "https://ghcr.io/v2/$REPO_PATH/tags/list?n=1000" | python3 -I -c '
import sys, json, re
cur = tuple(int(x) for x in re.findall(r"\d+", sys.argv[1])[:3]) or (0, 0, 0)
best = max(((tuple(map(int, m.groups())), t) for t in json.load(sys.stdin).get("tags") or [] if (m := re.fullmatch(r"v(\d+)\.(\d+)\.(\d+)", t))), default=None)
if best and best[0] > cur:
    print(best[1])
' "$CURRENT")
[ -n "$TAG" ] || exit 0

DIGEST=$(curl -fsSI --max-time 60 -H "$AUTH" -H "Accept: application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json" "https://ghcr.io/v2/$REPO_PATH/manifests/$TAG" | tr -d '\r' | sed -n 's/^[Dd]ocker-[Cc]ontent-[Dd]igest: *//p')
case "$DIGEST" in sha256:????????????????????????????????????????????????????????????????) ;; *) echo "herc-update: no digest for $TAG" >&2; exit 1 ;; esac
[ "$(cat "$STATE/skip" 2>/dev/null || true)" != "$DIGEST" ] || exit 0
if [ "$(cut -d' ' -f1 "$STATE/retry" 2>/dev/null || true)" = "$DIGEST" ] && [ $(( $(date +%s) - $(cut -d' ' -f2 "$STATE/retry") )) -lt 3600 ]; then exit 0; fi

# The identity must be the release workflow of this repository at this very tag, so a digest that was attested for
# another tag, another workflow or another repository is refused.
REPO_RE=$(printf %s "$REPO" | sed 's/[.]/\\./g')
TAG_RE=$(printf %s "$TAG" | sed 's/[.]/\\./g')
if ! cosign verify-attestation --type slsaprovenance1 \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp "(?i)^https://github\\.com/$REPO_RE/\\.github/workflows/release\\.yml@refs/tags/$TAG_RE\$" \
  "$IMAGE@$DIGEST" >/dev/null 2>&1; then
  retry_later "Release $TAG was not installed: its build attestation could not be verified for this repository's release workflow. The server still runs the previous version."
fi

# The backup mails its own failures except when this script runs it: one mail per release comes from retry_later.
HERC_NO_MAIL=1 "$HERE/herc-backup.sh" || retry_later "Release $TAG was not installed: the backup before the update failed."

docker pull "$IMAGE@$DIGEST" >/dev/null || retry_later "Release $TAG was not installed: its image could not be pulled."
rm -f "$STATE/retry"
env_set "$IMAGE@$DIGEST"
if ! up_ok "$IMAGE@$DIGEST" "$HEALTH_SECONDS" "$HEALTH_PATH"; then
  skip "$DIGEST"
  env_set "$PREV_REF"
  if up_ok "$PREV_REF" "$HEALTH_SECONDS" /health; then
    alert "Release $TAG did not start healthy and was rolled back: the server runs the previous version again."
  else
    alert "Release $TAG did not start healthy and the previous version is not healthy either: the database may have been upgraded. Restore the backup taken just before the update (docs/DEPLOY.md, Backups and restore)."
  fi
  exit 1
fi

# Keep the running and the previous image; the others only take disk.
docker image ls --no-trunc --format '{{.Repository}}@{{.Digest}}' "$IMAGE" | while read -r ref; do
  [ "$ref" = "$IMAGE@$DIGEST" ] || [ "$ref" = "$PREV_REF" ] || docker rmi "$ref" >/dev/null 2>&1 || true
done
docker image prune -f >/dev/null 2>&1 || true
echo "herc-update: $TAG installed ($DIGEST)"
