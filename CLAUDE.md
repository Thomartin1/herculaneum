# Working on Herculaneum

Several sessions work on this project. None of them sees another's conversation, so leave what matters in the repo or the backlog.

## Before building
- The backlog is `claude/feature-backlog.md`, a doc in the claude.ai Project "Herculaneum" (not a file in this repo). Read it. If you cannot reach it, tell Thomas.
- One feature per building session. Check the code first: a status may be out of date.
- Run `git status` and `git worktree list`, and re-read the backlog. If there are uncommitted changes you did not make, or another feature is `in progress`, do not work in this folder on `main`: use a worktree.
- Set your feature to `in progress`.

## Status board
- The status board shows the state of the project. The backlog stays the source of truth.
- Every time you change the backlog, or what works today, update the board in the same turn with `db_write` (`features/<ID>` and `meta/project`; the format is at the top of the backlog). If you cannot, tell Thomas it is out of date.

## Worktrees (parallel work)
- `git worktree add .worktrees/<ID> -b feature/<ID>`, then `npm install` inside it.
- A server started from a worktree has its own data (`.herculaneum/`) but the same default port, 4180. Do not stop a server you did not start.
- To try something by hand, use `npm run try` (or double-click `try.command`) instead: a scratch server on a free port with throwaway data, the three example documents and four people (owner, editor, commenter, viewer). It never reads `.herculaneum` or uses port 4180, and removes its data when stopped.
- When the feature is committed and tested, merge one branch at a time into `main` and run `npm run check` again.

## Before finishing
- `npm run check` passes: the tests and the bench, on the Node the project pins (`.nvmrc`; run `nvm use`).
- Commit only your own changes (Thomas lets Claude manage commits). Commit messages are in French, like the history.
- If `src/ui.js` or what the server serves to the viewer changed, also run `npm run test:browser` (needs Google Chrome); run it too before a release.
- Update `README.md` if behaviour changed.
- Set the status to `to test`. Only Thomas's own testing makes it `done`.
- Say what is left unfinished, in the backlog notes.

## Product direction
- Documents are mostly created outside Herculaneum: the app is about sharing and revisions, so creation features go in the CLI first.
- Agents never approve proposals.

## Note for sessions using the desktop bridge
File deletion is off by default in the connected folder, and git needs it (lock files). Request delete permission before any git command that writes.
