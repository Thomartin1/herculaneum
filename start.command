#!/bin/bash
# Double-click to start Herculaneum (installs dependencies on first run) and open it in your browser.
cd "$(dirname "$0")" || exit 1
export HERC_URL="http://127.0.0.1:${PORT:-4180}"
# Loading nvm selects its default Node, which can be older than the project needs: switch to the version .nvmrc pins.
if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1
  nvm use >/dev/null 2>&1 || echo "nvm could not switch to Node $(cat .nvmrc), the version .nvmrc pins. If it is not installed, run: nvm install $(cat .nvmrc), then double-click this file again."
fi
if ! command -v node >/dev/null; then echo "node not found on PATH"; read -n1 -p "Press any key to close"; exit 1; fi
node scripts/guard.js || { read -n1 -p "Press any key to close"; exit 1; }
npm ls >/dev/null 2>&1 || npm install --no-audit --no-fund || { echo "npm install failed"; read -n1 -p "Press any key to close"; exit 1; }
node scripts/build.js || { read -n1 -p "Build failed. Press any key to close"; exit 1; }
node bin/pherc.js up || { read -n1 -p "Press any key to close"; exit 1; }
# Push the example only when the list was read successfully and holds no document; a failed read must not add another copy.
if docs=$(node bin/pherc.js docs) && [ "$(printf '%s' "$docs" | grep -c '"id"')" = "0" ]; then
  node bin/pherc.js push examples/review.html --new --title "Herculaneum revision workflow: implementation review"
fi
open "http://127.0.0.1:${PORT:-4180}/"
echo; read -n1 -p "Running in the background. Press any key to close this window."
