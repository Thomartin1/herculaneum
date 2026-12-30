# Working on Herculaneum

Several sessions work on this project. None of them sees another's conversation, so leave what matters in the repo or the backlog.

## Read first, update always
- Before anything else, read `docs/agent/README.md` (gitignored: it exists on the machine where it was written, never in git), then the records it points to that your work touches: `docs/agent/decisions/`, `docs/agent/api.md`, `docs/agent/subscriptions.md`. It lives only in the main checkout, not in worktrees: read it there.
- Update `docs/agent/` in the same turn as each change: a decision, a route, a subscription, or a fact it records that your change makes stale. Its change log says what you changed.
- Never write passwords, keys, tokens or personal details into `docs/agent/`.

## Before building
- The backlog is `docs/feature-backlog.md`: gitignored, kept on the local machine only, never committed or pushed. Read it there. Agents update it in place and nowhere else.
- One feature per building session. Check the code first: a status may be out of date.
- Run `git status` and `git worktree list`, and re-read the backlog. If there are uncommitted changes you did not make, or another feature is `in progress`, do not work in this folder on `main`: use a worktree.
- Set your feature to `in progress`.

## Worktrees (parallel work)
- `git worktree add .worktrees/<ID> -b feature/<ID>`, then `npm install` inside it.
- A server started from a worktree has its own data (`.herculaneum/`) but the same default port, 4180. Do not stop a server you did not start.
- Never push the archived local history to GitHub: publish only commits whose history starts at the public `main`.
- To try something by hand, use `npm run try` (or double-click `try.command`) instead: a scratch server on a free port with throwaway data, the three example documents and four people (owner, editor, commenter, viewer). It never reads `.herculaneum` or uses port 4180, and removes its data when stopped.
- Delivery is by pull request on the public repository (decision 0022): one pull request per change, opened from its branch and rebased onto `main` first. Merges happen only through the merge card, never from the shell, and nothing is pushed to `main` directly.
- Commit messages and pull request titles are in English (the captain's standing direction; earlier history is French and is not rewritten). Commit messages, pull request titles and bodies are public: no task keys, private notes, server or provider names, addresses or paths.

## Before finishing
- The pull request's checks pass on your last commit: check (the tests and the bench, on the Node in .nvmrc) and browser (the journeys in Chrome for Testing, Firefox and WebKit). Run npm run check and npm run test:browser locally while you work or to debug a failing check; once the checks have passed, a local run is not needed. A local npm run test:browser peaks near 1.2 GB of memory.
- Commit only your own changes (Thomas lets Claude manage commits). Commit messages are in English.
- Update `README.md` if behaviour changed.
- Set the status to `to test`. Only Thomas's own testing makes it `done`.
- Say what is left unfinished, in the backlog notes.

## Product direction
- Documents are mostly created outside Herculaneum: the app is about sharing and revisions, so creation features go in the CLI first.
- Agents never approve proposals.

## Note for sessions using the desktop bridge
File deletion is off by default in the connected folder, and git needs it (lock files). Request delete permission before any git command that writes.
