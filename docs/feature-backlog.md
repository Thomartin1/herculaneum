# Herculaneum feature backlog

> Copy exported on 24 December 2026 (doc last updated 23 December, 22:58 UTC). The source of truth is still `claude/feature-backlog.md` in the claude.ai Project "Herculaneum"; this file does not update itself.

The list of features still to develop. Features are collected in one session and built in separate ones.

Code: `~/Code/herculaneum` (git, `main`). Sharing, finding and CLI were built on 22 Dec 2026 (commits `801e44b` and `96c557e`). The other statuses come from earlier sessions, not re-checked against the code. F34 to F49 come from comparing the Inkwell and Herculaneum code on 22 Dec 2026 (read, not run).

**Guiding principle (Thomas, 22 Dec 2026):** documents will overwhelmingly be created outside Herculaneum. The app mainly takes care of sharing and revisions, so creation features belong in the CLI first.

**Picking one up:** check the code first, set the status to `in progress`, then `to test` once it is committed, and `done` once Thomas has tested it. IDs are never reused.

**Status:** `open` · `in progress` · `to test` · `done` · `dropped`

**Status board:** the live view of this doc. This doc stays the source of truth. Whenever you change it, update the board in the same turn with `db_write`: one document per feature at `features/<ID>` (`section`, `status`, `source`, `title`, `notes`), and `meta/project` (`updated`, `commit`, `tests`, `works`, `gaps`, `decisions`). Read a document first to get its version. No republish is needed. If you cannot write to it, tell Thomas it is out of date.

**Source:** `Thomas` = he asked for it · `Port` = existed in the Inkwell prototype, port approved by Thomas · `Approved` = proposed by Claude, added with Thomas's agreement · `Suggested` = proposed by Claude, not confirmed by Thomas

## Claude and agents

| ID | Feature | Status | Source | Notes |
|---|---|---|---|---|
| F01 | Local agent: Claude Code on the Mac answers comments (`agent --watch`) | open | Port | No server API key needed. Never tested with the real Claude Code. |
| F02 | Claude replies and proposal refresh through the API | open | Thomas | Coded, only tested with stubs. Needs an API key. |
| F03 | Claude asks a question when a request is unclear | open | Port | Answering the question must restart the agent. Today a reply only does so if it tags the agent again, or if the agent already has an open proposal in that thread. |
| F04 | Background note for Claude attached to a document (`push --context`) | open | Port | |
| F25 | Call the agent with `@varro` instead of `@claude` | open | Thomas | Name chosen by Thomas on 22 Dec 2026, so that the agent can later run on any model. Suggested by Claude, not confirmed: same tag for F01 and F02; show the model used on each reply and proposal; reserve the handle so no user can take it (F23); let self-hosted companies rename it. |
| F26 | Let users connect any LLM source, not just Anthropic | open | Thomas | Asked for on 22 Dec 2026. Affects F01 and F02, which are built around Claude today. Suggested by Claude, not confirmed: cover other providers' API keys, company cloud accounts and local models; store keys encrypted; check that each model returns valid proposals before offering it. |
| F34 | Let the agent pull the full document when the block is not enough | open | Thomas | Middle ground chosen by Thomas: comments stay tied to their block, and the full file can be pulled when needed. Matters mostly for the local agent (F01). Someone working from their own CLI usually has the context already, and `pherc pull` gives the full file. Today F02 sends only the title, the thread and the commented block, so a comment on the whole document arrives with no content. Suggested by Claude, not confirmed: start with the block, the thread and an outline of the document; let the agent request the full page and the other open comments; send the full page at once when a comment has no block; same rule for F01 and F02. |
| F35 | "Ask the agent" button next to "Comment" | open | Port | Adds the agent's tag (F25) for you. Inkwell also reacted to comments starting with "Claude, …". |
| F36 | Show that the agent is working on a comment, or waiting for a local agent | open | Port | |
| F37 | Apply the agent's edits without review, set per document | open | Port | Off by default. The engine can already auto-accept chosen kinds of edit, but nothing in the app or CLI turns it on. To reconcile with F27, where agents never approve. |

## Connecting any agent

Goal: someone pastes one sentence into their agent and it can use Herculaneum. Build F27 first; the others depend on it.

| ID | Feature | Status | Source | Notes |
|---|---|---|---|---|
| F27 | Agent identity: an agent acts for a person, but is not that person | open | Approved | Actions show as "agent, for Thomas". It can read, comment and propose, never approve. Today an agent using a signed-in `pherc` has the person's full rights, including approving. F01 needs this too. To settle: may it still create documents, update them directly (`push`) and share them? |
| F28 | Publish the CLI as a small npm package | in progress | Approved | Client commands only, split from the server code. `pherc`, `herculaneum` and `@herculaneum/cli` looked unused on npm on 22 Dec 2026. Publishing is public: trademark check first. Needs Node on the user's machine. Built in `cli/` (name `pherc`, free on npm and cleared by the name check); packed-tarball test in `test/package.test.js`. Licence Apache-2.0 with a NOTICE. Provenance needs a public source repository and CI: `.github/workflows/publish-cli.yml` is ready. Left, in order: scan the full git history before going public and choose full history or a fresh snapshot; create the public repository and add `repository` to `cli/package.json`; publish 0.1.0 (CI with a short-lived token, or once from a computer with two-factor), then set the npm trusted publisher and drop tokens; later versions by tag `pherc-v<version>`. Details in README.md. The npm account needs two-factor sign-in |
| F29 | Skill file that teaches an agent to use Herculaneum | open | Approved | One `SKILL.md` in the open Agent Skills format, for Claude Code, Codex, Gemini CLI, Copilot, Cursor and others. Covers templates (F42), push, comments and proposals, and says never to approve. |
| F30 | `pherc setup <server address>` | open | Approved | Opens the browser sign-in, then installs the skill (F29) for the agents it finds. Run with `npx pherc setup <address>`. Needs F28 and F29. |
| F31 | "Connect your agent" panel in the app | open | Approved | Shows the sentence to paste, with this server's address filled in, and the MCP address once F33 exists. Needs F30. |
| F32 | Local MCP server (`pherc mcp`) | open | Thomas | For agents on the user's own machine. Built on the server's API, not as a wrapper around the CLI. Six tools: search, read a document, read comments, comment, propose, create a document. Does not answer `@varro` tags; that stays with F01 and F02. |
| F33 | Remote MCP address | open | Thomas | For agents without a terminal, such as Claude and ChatGPT on the web: paste a URL, then sign in. Same tools as F32. Better Auth has an MCP plugin for the sign-in. Needs a hosted server (F18 or F19). |

## Reviewing

| ID | Feature | Status | Source | Notes |
|---|---|---|---|---|
| F38 | Accepting a proposal resolves its comment thread; replying to a resolved thread reopens it | open | Port | Both are manual today. |
| F39 | List past proposals in the app (accepted, rejected) | open | Port | The app only shows open ones. The API can already return the others. |
| F40 | Source code diff of a proposal | open | Port | Today: rendered preview and a before/after of each changed block. |
| F41 | Highlight commented passages in the page, and click one to open its thread | open | Port | Today a block is only highlighted once you click it, or "Show" in its thread. |

## Sharing and finding

| ID | Feature | Status | Source | Notes |
|---|---|---|---|---|
| F05 | Share with the whole company or by link | to test | Port | The link is view-only and needs no account. Company access is refused when strangers can create accounts. |
| F06 | Search across documents | to test | Port | Titles, collections and visible text. Text generated by a page's script is not found. |
| F07 | Templates offered in the app | to test | Port | Any `.html` file in `templates/` is offered after a restart. Secondary: templates go mainly through the CLI (F42, F43). |
| F08 | Collections (folders) | to test | Suggested | One collection per document. |
| F09 | Notifications inside the app | to test | Suggested | Tags, replies, shares, and comments or proposals on documents you own. |
| F23 | Tag people the document is shared with (`@name`) | to test | Thomas | In comments, with suggestions limited to people who have access. |
| F24 | Email notifications and invitation emails | open | Suggested | Split from F09. Needs a mail provider. |
| F44 | Rename a document | open | Port | In the app and the CLI. Not possible anywhere today. |
| F45 | Delete a document | open | Port | Not possible anywhere today. See the open decision on what deleting means. |
| F46 | Add your own HTML in the browser (paste or upload) | open | Port | Suggested by Claude: low priority, given the guiding principle. `pherc push` covers the main case. |
| F47 | Home page filters (mine, shared with me) and open comment counts | open | Port | |

## Editing

| ID | Feature | Status | Source | Notes |
|---|---|---|---|---|
| F10 | Edit text directly in the page | open | Suggested | Direct edits currently go through the CLI or API. |
| F11 | Live co-editing | open | Thomas | Decided: comes after the proposals workflow. |
| F12 | Connect the 30 s soft lock to the server and viewer | open | Thomas | Exists in the engine only. Stopgap until F11. |
| F13 | Create a document from a prompt | open | Suggested | Suggested by Claude: low priority or drop, given the guiding principle. |

## CLI

| ID | Feature | Status | Source | Notes |
|---|---|---|---|---|
| F14 | Install as a normal command and rename `herc` to `pherc` | to test | Suggested | Run `npm link` once in the project folder. The old `bin/herc.js` was removed with the packaging cleanup (22 Dec). |
| F15 | Remember which file belongs to which document | to test | Port | `.pherc.json` beside the file. Also adds `pherc pull`. A push that would undo newer edits is refused. |
| F16 | Propose a whole file (`push --propose`) | to test | Port | One single change: it can't be accepted in part, and any later edit makes it out of date. |
| F17 | Share while pushing (`push --share`) | to test | Port | Also `--company`, `--link` and `--collection`. |
| F42 | Get a template as a local file through the CLI | open | Thomas | The main way to use templates: an agent fetches one, fills it in locally, then pushes the result. Today `pherc templates` lists them, but `pherc new` creates the document on the server straight away and saves no local file. |
| F43 | Add or update a template through the CLI | open | Port | Inkwell let the owner mark any document as a template in the app; moved to the CLI to follow Thomas's direction. Today someone must put a file in the server's `templates/` folder and restart. To settle: who may add templates for the whole company? |
| F48 | Note on each pushed version (`push -m "new numbers"`) | open | Port | Shown in the history. Today only proposals carry a reason. |
| F49 | List and revoke terminal access | open | Port | A page in the app. Today `pherc logout` only signs out the terminal it runs in. |

## Cloud and self-hosting

| ID | Feature | Status | Source | Notes |
|---|---|---|---|---|
| F18 | Docker packaging for companies to self-host | to test | Thomas | `compose.yaml` (own machine), `compose.cloud.yaml` (HTTPS with Caddy), backup, restore, upgrade: `docs/DEPLOY.md`. Built and run in a sandbox on a stand-in for the `node:22-slim` image (Docker Hub was blocked). Unfinished: build with the real image, try the HTTPS setup on a real domain. |
| F19 | Hosted version with public sign-up | to test | Thomas | Ready to deploy, not live. Quotas, rate limits, link reports, takedown, suspension, erasure, metrics, draft legal pages. Unfinished: domain, server, mail provider, legal review, no cap on the number of accounts. |
| F20 | More sign-in methods: direct sign-in, possibly Claude / ChatGPT | to test | Thomas | Password, emailed link, Google, Sign in with Claude, OIDC. Unfinished: Claude, Google and real mail never tried live (Claude is beta: client from the Claude Console, review before outside users). ChatGPT left out: limited to selected partners. |
| F21 | Workspaces / organisations | to test | Approved | `HERC_WORKSPACES=single` (default) or `multi`. Invitations and optional email domain. Unfinished: a workspace cannot be deleted; no invitation email. |
| F22 | Load documents on demand instead of all at startup | to test | Approved | Also: versioned schema, large revisions compressed, indexed lists. Measured at 5,000 documents of about 1.4 MB each (`docs/DEPLOY.md`). Fixed on 24 Dec 2026 (F53): lists and search failed on Node before 22.20 (the home page and search returned 500) until `readable()` and `matchText()` switched to named parameters. |
| F50 | Store embedded images once, across versions and documents | to test | Approved | Base64 `data:` URIs of 1.5 KB or more (`src/assets.js`). A version of an image-heavy page went from about 0.77 MB to 0.005 MB. Unfinished: history saved before this keeps its copies; not re-measured at 5,000 documents or in Docker. |
| F51 | Real search index | open | Suggested | Search takes about 650 ms at 5,000 documents and the server does nothing else meanwhile. SQLite FTS5 is a candidate. |

## Quality

| ID | Feature | Status | Source | Notes |
|---|---|---|---|---|
| F52 | Benchmark: a corpus of varied documents with simulated user sessions, run automatically | to test | Thomas | Asked for on 23 Dec 2026, commit `d2adf87`. `npm run bench`: 31 documents, 599 simulated actions, 1,764 checks, about 15 s, compared with `bench/baseline.json`. Documents 01 to 20 are small (one kind of markup each); 21 to 26 are heavier (a 28 KB single-page app, a scroll-driven animated story, a Chart.js report, a React + Tailwind app, and the two repo examples); 27 to 31 are on other subjects (reading-group notes, a recipe, a travel plan, a physics simulation, a Vue catalogue). Thomas's rule for the corpus (23 Dec): nothing that could be associated with his work: invented places and people, no employer vocabulary, and new documents should not be about delivery. Format in `bench/README.md`. To be reviewed by other agents. Unfinished: the runner renders nothing; only 21 to 24 and 28 to 31 were looked at on screen, outside Herculaneum's viewer; never run with a real model (`--agent claude`); the agent's answers are scripted by Claude. **Read `bench/FINDINGS.md`**: 26 items that are not backlog items yet. The largest: text beside a block (a list item with a sub-list) cannot be edited in place; pages that load a library from a CDN show only their fallback in the viewer; on pages drawn by script a reader can quote, comment on and search almost nothing. Also 2 problems in the agent prompt and a possible gap in the viewer's sandbox to check in a browser. |
| F53 | Same results on every Node: one check command and a pinned Node | to test | Thomas | Asked for on 24 Dec 2026 ("improve the setup for local testing"). Named parameters in `readable()` and `matchText()`, which `node:sqlite` read wrongly before Node 22.20 (nodejs/node#59350): on Node 22.18, 18 of 102 tests failed. `.nvmrc` pins Node 22; `npm test`, `npm run check`, `npm run bench` and `start.command` print their Node and refuse one below 22.13. `npm run check` runs the tests and the bench (about 20 s) and ends with one line. Tests use a private temp folder, removed afterwards. `start.command` pushes the example only when `pherc docs` succeeded and listed nothing. The scratch server and browser checks were built separately (F54). |
| F54 | Scratch server for hand testing and browser checks of the viewer | to test | Thomas | Asked for on 24 Dec 2026 ("improve the setup for local testing"). `npm run try` and `try.command` start a local-mode server on a free port (never 4180) with a fresh data folder under the system temp folder, the three documents of `examples/` and four people (`owner@bench.test`, `editor@`, `commenter@`, `viewer@`), and remove the data on stop. `npm run test:browser` drives the installed Google Chrome (headless, fresh profile, `playwright-core` pinned) against a scratch server through four journeys: comment on a clicked block, proposal preview then accept, History view and Verify, a document's script blocked from the app and from outside images. It says so and fails without Chrome. Run it when `src/ui.js` or what it serves changes, and before a release. Unfinished: the frame-navigation gap (a document's script can navigate its frame to an outside address) and test-card trials 05, 06, 10 and 13 are not covered. |
| F55 | Viewer containment: a document cannot send anything out or show an outside page | to test | Thomas | Each document is served from its own address (`/frame/<id>`, `/s/<token>/frame`) with its own sealing policy header; every HTML page carries a Content-Security-Policy header (per-response nonce); the viewer and link pages allow framing only `'self'`, which stops a document's script or link from navigating its frame outside, and the frame shows a notice. A requester's own approval no longer covers a script, style, handler or link change (an editor or the owner approves). Checked in Chrome only (`npm run test:browser`). Unfinished: Firefox and WebKit unchecked; WebRTC, DNS prefetch and preconnect are covered by F57; the goal asked for `frame-src 'none'` on every page, the viewer and link pages use `'self'` by Thomas's choice.
| F56 | Open sign-up for the alpha: public front page, Turnstile, limits, account cap, operator review | to test | Thomas | Asked for on 24 Dec 2026 (Thomas: captcha, rate limits per user, anyone with a confirmed address, with review). Signed-out `/` is a front page (the only indexable page; `/robots.txt`); `/legal-notice` added beside terms and privacy. Sign-up is the emailed link: Cloudflare Turnstile on the link and password forms (Better Auth captcha plugin), limits per caller address and per address on links, new accounts, document creation and uploaded text, `HERC_MAX_ACCOUNTS`, one mail per new account to `HERC_NOTIFY`, an unconfirmed address holds no access, the first sign-in records the terms version and date. `admin users`, `suspend` (sessions, bearer tokens, device flow, links), `unsuspend`, `deny` (erase, links dead). Passwords under Account go through Better Auth's haveIBeenPwned plugin (every server with passwords). Checked in Chrome with a Turnstile stand-in (`browser/signup.test.js`). Unfinished: not run against the live Cloudflare widget or a real mail server; a denied address can sign up again; the alpha numbers are settings (`.env.example`), not defaults; browser upload (its own part) must count against the upload limits; legal texts are drafts.
| F57 | No WebRTC, DNS prefetch or preconnect out of a document | to test | Approved | Probe proposed during viewer containment (F55) and started on 24 Dec 2026. In Chrome 159, a document's script in the sandboxed frame sent STUN packets to an address and to a host name, and Chrome looked up and connected to host names from `dns-prefetch` and `preconnect` links, in the markup or added by script. Chrome has no CSP directive for these (`webrtc 'block'` is unrecognized); `X-DNS-Prefetch-Control: off` and the iframe `connectionallowlist` attribute changed nothing. The document's own response (`/frame/<id>`, `/s/<token>/frame`) now carries `Connection-Allowlist: ()`, and a browser journey checks the viewer, the read-only link and the document opened at its own address against the same document opened outside Herculaneum. The header also stops the document's own navigations outside; in Chrome 159 the page's frame-src notice still shows. Unfinished: Firefox and Safari ignore the header and are unchecked; Chrome skips resource hints in Playwright's default incognito contexts, so a browser check that relies on them must use a normal profile. |

## Open decisions

- What does deleting a document mean, when the history is designed never to be erased: hide it, or really erase it? (F45)
- Who pays for the agent's edits in the hosted version? Users connecting their own LLM source is one possible answer. (F02, F19, F26)
- Who connects the LLM source: each user, the company's admin, or both? (F26)
- Self-hosting before public sign-up, or the reverse? (F18, F19)
- Open source, source-available or closed? (F18)
- Trademark check on "Herculaneum" before buying the domain or publishing to npm, and on "Varro" as the agent's name. (F19, F25, F28)
