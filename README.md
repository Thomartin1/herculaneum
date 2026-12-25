# Herculaneum

Shared HTML documents with comments, reviewed edits and a full history. Edits never conflict: no branches, no merges.

```
npm install
npm test                                   # the tests; npm run check = tests + bench, on the pinned Node
npm run try                                # a scratch server to try things by hand: own port, throwaway data (try.command: double-click)
npm run test:browser                       # the viewer's journeys in Google Chrome, against a scratch server
npm link                                   # once: makes `pherc` available in any folder (adds `pherc up`, `down`, `status`, `logs` for the server in this checkout)
pherc up                        # start the server on 127.0.0.1:4180 (background)
pherc push examples/review.html
pherc down
```
On macOS, double-click `start.command` / `stop.command`. Needs Node 22.13 or later (`.nvmrc` pins 22: `nvm use`). `npm test`, `npm run check`, `npm run bench` and `start.command` print the Node they run on and refuse one older than 22.13; `npm run check` also refuses a major other than 22. It runs the tests and the bench (about 20 s) and ends with one line naming the Node, the tests passed and the bench checks.

`npm run try` (or `try.command`) starts a separate scratch server in local mode on a free port with a fresh data folder under the system temp folder, the three documents of `examples/` and four people (`owner@bench.test`, `editor@bench.test`, `commenter@bench.test`, `viewer@bench.test`, no password). It prints the address and the emails, never touches `.herculaneum` or port 4180, and removes its data when you stop it. `npm run test:browser` drives the installed Google Chrome (a fresh temporary profile, headless, never yours) through journeys of the viewer against such a server, among them commenting on a block, previewing and accepting a proposal, viewing an old revision and verifying the history, a document's script being kept from the app and from outside images, and a document's script failing to send anything out through WebRTC, dns-prefetch or preconnect in the viewer, on its read-only link and at its own address (that journey uses a temporary normal profile, because Chrome skips resource hints in incognito contexts, and checks that the same document opened outside Herculaneum does reach the outside). Without Chrome it says so and exits non-zero. Run it when `src/ui.js` or what the server serves to the viewer changes, and before a release.

`cli/` is the command-line client alone, published to npm as `pherc` (`npx pherc login <server address>`; see [cli/README.md](cli/README.md)). It holds `cli/bin/pherc.js` and no server or admin code; `bin/pherc.js` in the repository starts and stops the server and hands every other command to it. `test/package.test.js` packs it, installs the tarball in a scratch folder, signs in to a local server, and pushes and pulls a page. The client is licensed Apache-2.0 (`cli/LICENSE`, with `cli/NOTICE` naming the author). Publishing, in order: (1) scan the whole git history for secrets and personal details, list what making the repository public exposes, and choose the full history or a fresh single-commit snapshot; (2) create the public repository and add `"repository": {"type": "git", "url": "git+https://github.com/<owner>/<repo>.git", "directory": "cli"}` to `cli/package.json` (npm checks it against the repository that built the package, case-sensitive); (3) publish version 0.1.0, which npm's trusted publishing cannot do because the package must already exist: either from CI with `--provenance` and a short-lived granular token kept as the secret `NPM_TOKEN` of the `npm` environment, deleted right after, or once from a computer with two-factor sign-in as a version without provenance; (4) set the package's trusted publisher to the repository, `publish-cli.yml` and the `npm` environment, require two-factor and disallow tokens; (5) later versions: raise the version in `cli/package.json` and push a tag `pherc-v<version>`, and `.github/workflows/publish-cli.yml` publishes with provenance. A new trusted-publisher setup expires if its first publish does not succeed within two days.

With Docker instead, or to run it on a server for others: [docs/DEPLOY.md](docs/DEPLOY.md).

`examples/` holds test documents (`test-card.html` and `herculaneum-graph.html` are the demanding ones), `templates/` the starting points offered in the app (any `.html` file added there appears after a restart, titled by its `<title>`).

## Benchmark

`npm run bench` plays simulated review sessions on thirty-one very different documents (plain notes, tables, an animation, a slide deck, an invoice, a recipe, a physics simulation, a single-page app, React and Vue pages, hostile input) and compares the outcome with `bench/baseline.json`. It needs no network and takes about fifteen seconds. See [bench/README.md](bench/README.md); what the first run found is in [bench/FINDINGS.md](bench/FINDINGS.md).

## Sign-in and access

Sign-in uses [Better Auth](https://better-auth.com) (`src/auth.js`). Settings are listed in `.env.example`.

- **On your own machine** nothing needs configuring: sign in with any email, no password. The server then refuses to listen anywhere but loopback. The first person to sign in takes over the documents pushed earlier from the terminal. Do not put a proxy in front of this mode.
- **For others**: configure one or more of passwords (`HERC_PASSWORD=1`), emailed sign-in links (a mail server), Google, Claude, or a company provider (OIDC). Local mode is then off. Every account has a proven address: confirmed by the provider, by the emailed link, or typed by whoever runs the server (`src/admin.js add-user`). Nobody can sign up with a password alone. `ALLOWED_DOMAINS` limits who may enter.
- **Open sign-up (alpha):** with a mail server, no `ALLOWED_DOMAINS` and `HERC_WORKSPACES=multi`, anyone who confirms their address with the emailed link gets an account. A signed-out visitor at `/` sees a public front page (what Herculaneum is, the sign-up form, links to terms, privacy and legal notice); it is the only page search engines may index. The sign-up and sign-in forms carry Cloudflare Turnstile (`HERC_TURNSTILE_SITE_KEY`, `HERC_TURNSTILE_SECRET`). Emailed links, new accounts, document creation and uploaded text are limited per caller address and per account; `HERC_MAX_ACCOUNTS` caps the accounts and `HERC_NOTIFY` gets one mail per new account. The first sign-in records the version of the terms accepted.  The operator reviews accounts with `admin users`, `admin suspend <email>`, `admin unsuspend <email>` and `admin deny <email>` (erases the account); a suspended person is refused on every page, API route, bearer token and device-flow step, and their share links stop answering.
- **Passwords** set under Account are refused when they appear in known breaches (Have I Been Pwned, which receives only the first five characters of the hash). This applies on every server with passwords; when api.pwnedpasswords.com cannot be reached new passwords are refused, and `HERC_PWNED=0` turns the check off for a server without outbound access.
- **Claude**: "Sign in with Claude" only says who someone is. It does not pay for, or connect, any model use. ChatGPT sign-in is not offered: it is limited to selected partners.
- **Terminal**: `pherc login <url>` shows a code you approve in the browser. Against the local server no login is needed: the CLI uses `.herculaneum/local.key`.

A document is private to its members (viewer, commenter, editor, owner), managed in the People tab. Someone without access gets the same answer as for a document that does not exist. Inviting an address without an account keeps the invitation until that person signs in; no invitation email is sent. Member ids are opaque and addresses never enter the permanent audit log.

Claude only answers in documents where it is a member: `pherc add-member <doc> claude commenter --agent`.

## Sharing and finding

- **Workspaces:** every document belongs to one. By default there is a single workspace that everyone joins. With `HERC_WORKSPACES=multi`, each person starts with their own, creates others, invites by email and may let their own email domain join by itself. Managed on the Workspaces page or with `pherc workspaces`.
- **People:** named on the document with a role (People tab, or `pherc share <doc> a@x.com:editor`). This works across workspaces.
- **Everyone in the workspace:** one role for all its members (viewer, commenter or editor). It never lowers a personal role and never applies to agents. Refused on a single workspace that any stranger can join.
- **Link:** a secret address that shows the document read-only, without an account. Comments, history and names are not shown. Turning it off kills the address for good. Viewers can report it. In local mode it only opens on this computer.
- **Search:** titles, collections and visible text. Ignores accents and case; every word must match. Text that a page's script generates is not found.
- **Collections:** a document is in at most one; the collection exists as long as a document you can read is in it.
- **Tags and notifications:** `@Name` in a comment tags someone who has access. People are told in the app (home page, `pherc inbox`) about tags, replies in their threads, documents shared with them, and comments or proposals on documents they own. No notification email is sent. Opening a document marks its notifications read.
- **Files:** `pherc push` remembers which file is which document in a `.pherc.json` beside the file, and refuses to overwrite changes made since your last push.

Accounts and sessions are in `.herculaneum/auth.db`, documents in `.herculaneum/herculaneum.db`: back up with `node src/admin.js backup <folder>`.

## Model

- Every element except inline text tags carries a stable id in `data-b`. Ids are assigned by the engine; caller-supplied ids are discarded.
- A change is a small list of ops addressed by block id (listed under "Ops" below).
- Each block has two counters: `v` (own content) and `sv` (anything in its subtree). Editing a paragraph bumps its `v` and its ancestors' `sv`. Two edits to sibling paragraphs never conflict; deleting a section conflicts with an edit inside it.
- One canonical head, one linear revision log. Every revision keeps its ops.

## Workflow

1. **Direct edit** (editor role, humans): applied immediately, checked against block versions, blocked by another person's soft lock.
2. **Proposal** (anyone with comment rights, including Claude): ops + intent. One open proposal per comment thread: a follow-up revises it instead of forking. Overlap with other open proposals is reported when the proposal is created.
3. **Staleness**: after any new revision, open proposals that no longer apply are regenerated from their intent against the new head (`refresh`, compare-and-set with retry). The regenerator can also declare an intent obsolete.
4. **Approval**: `accept(id, user, { seenVersion })` applies exactly what the reviewer saw. A refreshed proposal bumps its version, so an approval of the old diff is refused (`changed`). Agents never approve. Requesters approve their own small in-place edits; structural changes need an editor or owner, and so does any change to a `<script>` or `<style>` element or to an `on*`, `href`, `src`, `action`, `formaction`, `xlink:href`, `srcset` or `srcdoc` attribute, whoever asks for it.

## Not done yet

- Email notifications and invitation emails.
- Deleting or renaming a document.
- Editing in the viewer (direct edits go through the CLI or API) and live co-typing (planned: per-block Yjs text).
- `src/claude.js` has only been tested with stubs; it needs a real API key.

## Persistence, history and audit (v2)

Storage is SQLite (`node:sqlite`, Node >= 22.5), file `.herculaneum/herculaneum.db` (override `HERC_DB`). The schema is plain SQL, but the engine calls the database synchronously, so moving to Postgres means changing the engine too. An existing `.herculaneum/state.json` is imported automatically the first time the database is created.

- **Cost.** Each change is one transaction that writes the revision (ops + changes, about the size of the edit), the head, and one audit event. Embedded files (base64 `data:` URIs) are stored once, however many versions and documents hold them (`src/assets.js`), and large revisions are compressed. History keeps a full gzip snapshot (a *keyframe*, content-addressed) only at revision 1, every 20th revision, after rewrites/restores and after very large changes. Any revision is rebuilt from the nearest keyframe plus replayed ops and checked against its stored hash.
- **Audit.** Per-document append-only log, hash-chained; database triggers refuse UPDATE/DELETE on audit and revisions. `pherc verify <doc>` checks the chain and replays every revision. Erasing a person (`store.eraseUser`) pseudonymizes the name; ids and hashes stay valid.
- **Reversion.** `pherc revert <doc> <rev>` builds a proposal of inverse ops (parts that changed again are reported and left alone); `pherc restore <doc> <rev>` (owner) makes an old version current as a new revision. Nothing is ever erased.
- **Block identity.** Ids are never reused. Deleted blocks leave tombstones; split/merge/move leave lineage. `pherc push file --doc <id>` re-matches blocks by id, text, similarity and children, so comments survive a rewrite.
- **Comments.** Anchored to block id + optional quote. They follow splits/merges, are marked `edited` when the quoted text changes and `orphaned` (never deleted) when the block is deleted. `@agent` mentions, or a reply in a thread where an agent has an open proposal, trigger the agent (needs `ANTHROPIC_API_KEY`); agents never trigger agents and never approve.
- **Ops.** replace, patch (exact text inside a block, `<style>`, `<script>`), attr, insert, delete, move, split, merge, transform (plain find/replace expanded at apply time), rewrite. Text, format and subtree have separate version counters, so a colour change does not stale a wording proposal. A proposal may carry a `kind` (`restyle`, `typo`) that restricts it to in-place ops, and a reviewer can accept only some of its items.
- **Viewer.** The document runs in `<iframe sandbox="allow-scripts">` (no `allow-same-origin`) with a CSP that blocks network access, so animations and charts work but cannot reach the app. The document is served from its own address (`/frame/<id>`, `/s/<token>/frame` for a read-only link) with its own policy header (no network, no frames, no forms, sandboxed even when opened directly as a page), and only this app may frame it, so its scripts and handlers work as written. Every HTML page the server sends carries a Content-Security-Policy header (per-response nonce for scripts, `frame-ancestors 'none'`, no inline handler attributes); the pages that show a document allow framing only `'self'`, which also stops a document's script or link from navigating its frame to an outside address: the frame then shows a short notice instead. CSP does not cover WebRTC, dns-prefetch or preconnect, so the document's own response also carries `Connection-Allowlist: ()`: in Chrome 152 and later a document's script cannot open any connection, WebRTC included, in the viewer, on a read-only link or opened directly. Limits: Firefox and Safari do not implement that header, and Firefox and WebKit are not yet checked: assume a document's WebRTC and DNS prefetch still reach the outside there. Click a block to comment on it; proposals can be previewed rendered before accepting; History shows view/revert/restore/verify.
- **Limits.** Interactive documents (animation code, embedded data) are addressed as parts (`<style>`, `<script>`) and edited with `patch`; fine-grained conflict avoidance inside a script is not attempted, and a conflicting edit to the same script is regenerated from intent.

## Addressing and approval defaults (Dec 21)

- **Any element is addressable** (cards, divs, custom elements, images, buttons, tables, svg). Not addressable: inline text tags (span, a, em, ...), which belong to their block's text, and anything inside svg, math, head or template. `<style>` and `<script>` stay addressable parts.
- Change an image's `src` or a link's `href` with `attr`; `replace` on an element with no content (img, hr, input) is refused.
- **Editors can approve structural changes by default.** Set `editorsCanStructure: false` per document with `setPolicy` to go back to owner-only. A document that already has a stored policy keeps it; only new documents get the new default.
- **Existing documents are reindexed on startup**: elements that are addressable now but have no id get one, as a single audited revision (`system:reindex`) with a keyframe. History still verifies. Restart the app (stop.command, then start.command) to pick this up.
