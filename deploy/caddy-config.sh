#!/bin/sh
# Prints the Caddy configuration for compose.cloud.yaml: the main address reverse-proxies to the app, and
# HERC_WWW_HOST, when set, gets its own site (so its own certificate) that redirects permanently to the main
# address. HERC_FRAME_DOMAIN, when set, gets its own site (its own certificate) that proxies to the same app, which answers on it only the documents' frames and the script runner
# (decision 0036). Caddy keeps the Host header, which is how the app tells the two names apart. An empty site address is a syntax error in Caddy, so the www site is written only when it is set.
# The global block turns off Caddy's admin API (localhost:2019, no authentication) and its config persistence:
# the old `caddy reverse-proxy` command ran with both off, and with the host network any process on the server
# could otherwise rewrite the proxy.
set -eu
printf '{\n\tadmin off\n\tpersist_config off\n}\n'
# The body limit sits above the app's own 5 MB (alpha review F75): a body between the two reaches the app, which answers 413 with
# its message. At or under 5 MB the proxy would answer with its own bare 413 instead.
printf '%s {\n\trequest_body {\n\t\tmax_size 8MB\n\t}\n\treverse_proxy 127.0.0.1:4180\n}\n' "$HERC_DOMAIN"
if [ -n "${HERC_WWW_HOST:-}" ]; then
	printf '%s {\n\tredir https://%s{uri} permanent\n}\n' "$HERC_WWW_HOST" "$HERC_DOMAIN"
fi
if [ -n "${HERC_FRAME_DOMAIN:-}" ]; then
	printf '%s {\n\treverse_proxy 127.0.0.1:4180\n}\n' "$HERC_FRAME_DOMAIN"
fi
