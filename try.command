#!/bin/bash
# Double-click to try Herculaneum on throwaway data: a scratch server on its own port, with example documents and four people.
# It never touches your own documents or port 4180, and removes its data when you close this window.
cd "$(dirname "$0")" || exit 1
# Loading nvm selects its default Node, which can be older than the project needs: switch to the version .nvmrc pins.
if [ -s "${NVM_DIR:-$HOME/.nvm}/nvm.sh" ]; then
  . "${NVM_DIR:-$HOME/.nvm}/nvm.sh" >/dev/null 2>&1
  nvm use >/dev/null 2>&1 || echo "nvm could not switch to Node $(cat .nvmrc), the version .nvmrc pins. If it is not installed, run: nvm install $(cat .nvmrc), then double-click this file again."
fi
if ! command -v node >/dev/null; then echo "node not found on PATH"; read -n1 -p "Press any key to close"; exit 1; fi
node scripts/guard.js || { read -n1 -p "Press any key to close"; exit 1; }
npm ls >/dev/null 2>&1 || npm install --no-audit --no-fund || { echo "npm install failed"; read -n1 -p "Press any key to close"; exit 1; }
node scripts/build.js || { read -n1 -p "Build failed. Press any key to close"; exit 1; }
# Print the address, then open it once the server is listening.
node scripts/try.js | while IFS= read -r line; do
  printf '%s\n' "$line"
  case "$line" in "Scratch Herculaneum: "*) open "${line#Scratch Herculaneum: }" ;; esac
done
read -n1 -p "Press any key to close this window."
