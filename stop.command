#!/bin/bash
# Double-click to stop Herculaneum. Your data stays in ./.herculaneum.
cd "$(dirname "$0")" || exit 1
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
node bin/pherc.js down
node bin/pherc.js status
echo; read -n1 -p "Press any key to close this window."
