# pherc

The command-line client for Herculaneum: shared HTML pages with comments, reviewed edits and a full history. It signs in to a Herculaneum server, pushes your pages and pulls them back. It contains no server.

Needs Node 22.13 or later.

## Sign in

```
npx pherc login https://<the address you were given>
```

`pherc` prints a link and a short code. Open the link in your browser, check that the code matches, and approve. The terminal then keeps a personal token for that server in `~/.config/herculaneum/credentials.json` (readable by you only). The token ends on a fixed date (30 days after you approve it): `pherc whoami` shows its kind and end, and `pherc` warns on stderr when fewer than 7 days remain; run `pherc login` again to get a new one. You can see and revoke every token under Account in the browser. Later commands use the last server you signed in to; `pherc logout` revokes the token on the server and forgets it. Install once with `npm install -g pherc` to drop the `npx`.

### Sign in an agent

```
pherc login https://<the address you were given> --agent Varro
```

The person the agent works for approves the code in the browser; the approval page names the agent and lists what it may do. The agent may read, comment, reply, propose (`push --propose` included) and create pages. `pherc push` to an existing page applies directly only while nobody else can see that page; otherwise it becomes a proposal and prints its number. An agent cannot accept or reject proposals, resolve comments, share, delete or approve other sign-ins. This terminal then acts as the agent, with an agent token, until it ends or `pherc logout` revokes it.

## Approving is done in the browser

`pherc accept <proposal>` does not accept: it prints the address of the page, where a person reviews and accepts. `pherc reject` withdraws a proposal you opened yourself, and `pherc resolve` points to the browser too.

## Push and pull a page

```
pherc push report.html          # creates the page, prints its address
pherc push report.html          # same file again: updates it, comments are kept
pherc pull report.html          # gets the current version (never overwrites local changes without --force)
pherc docs                      # lists your pages; add words to search
pherc whoami
```

`pherc push` remembers which file is which page in a `.pherc.json` beside the file, and refuses to overwrite changes made on the server since your last push. `--propose "why"` suggests your version for review instead. `pherc help` lists every command.

## Propose changes, one revision per part of the page

A reviewer approves a revision one comment at a time. Write **one revision per part of the page** (the unit: "the simulation", "the pricing table") and **one item per comment** it answers. An items file is a list:

```json
[
  { "threadId": "c1", "title": "Yellow and green orbits", "summary": "The near-circle orbit turns yellow and the long ellipse green.", "ops": [ ... ] },
  { "threadId": "c2", "title": "A button for a comet", "summary": "A third orbit joins the two defaults.", "ops": [ ... ] }
]
```

```
pherc comments <doc>                                          # the comments and their thread ids
pherc propose <doc> items.json "Answer the review" --unit "The simulation"
```

`title` and `summary` are for the reader of the page: what changes on it, in plain words, never block ids or code. An item holds every edit that has to land together; items must also work alone (the server checks every combination applies, and refuses more than 6 items: split it into several revisions). A comment can have one open item: sending it again replaces that item, and a new comment on the same unit is added to your open revision. The reviewer ticks the comments to accept; each accepted comment is marked "Addressed · revision N" ("AI-addressed" when you signed in with `pherc login --agent`) and a person resolves it. A plain `ops` file with `--thread` still works and reads as one item.

## Settings

`HERC_URL` and `HERC_TOKEN` override the saved server and token (`HERC_TOKEN` takes a `herc_…` token made under Account or by `pherc login`). `HERC_CONFIG` moves the folder holding `credentials.json`.
