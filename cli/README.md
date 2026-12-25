# pherc

The command-line client for Herculaneum: shared HTML pages with comments, reviewed edits and a full history. It signs in to a Herculaneum server, pushes your pages and pulls them back. It contains no server.

Needs Node 22.13 or later.

## Sign in

```
npx pherc login https://<the address you were given>
```

`pherc` prints a link and a short code. Open the link in your browser, check that the code matches, and approve. The terminal then keeps a token for that server in `~/.config/herculaneum/credentials.json` (readable by you only). Later commands use the last server you signed in to; `pherc logout` forgets it. Install once with `npm install -g pherc` to drop the `npx`.

## Push and pull a page

```
pherc push report.html          # creates the page, prints its address
pherc push report.html          # same file again: updates it, comments are kept
pherc pull report.html          # gets the current version (never overwrites local changes without --force)
pherc docs                      # lists your pages; add words to search
pherc whoami
```

`pherc push` remembers which file is which page in a `.pherc.json` beside the file, and refuses to overwrite changes made on the server since your last push. `--propose "why"` suggests your version for review instead. `pherc help` lists every command.

## Settings

`HERC_URL` and `HERC_TOKEN` override the saved server and token. `HERC_CONFIG` moves the folder holding `credentials.json`.
