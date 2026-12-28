#!/bin/sh
# Prints the Caddy configuration for compose.cloud.yaml: the main address reverse-proxies to the app, and
# HERC_WWW_HOST, when set, gets its own site (so its own certificate) that redirects permanently to the main
# address. An empty site address is a syntax error in Caddy, so the www site is written only when it is set.
set -eu
printf '%s {\n\treverse_proxy 127.0.0.1:4180\n}\n' "$HERC_DOMAIN"
if [ -n "${HERC_WWW_HOST:-}" ]; then
	printf '%s {\n\tredir https://%s{uri} permanent\n}\n' "$HERC_WWW_HOST" "$HERC_DOMAIN"
fi
