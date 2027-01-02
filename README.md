# Herculaneum

**Share an HTML page. Review every change to it.**

Herculaneum keeps pages written as HTML (a report, a plan, a prototype, a page your AI assistant made) for the people you invite. They read it, comment on any part of it and propose changes. You accept the changes you want, one comment at a time, and every version is kept.

![A page open in Herculaneum: an orbit simulation on the left, and on the right a revision proposed by Claude Code with one checkbox per comment and an Accept 2 of 2 button](docs/images/viewer.png)

> [!IMPORTANT]
> **You don't edit pages in the browser.** The browser is where people read, comment and accept changes. To change a page, you edit its HTML file on your computer, yourself or with a coding agent such as Claude Code, Codex or Gemini CLI, and send it with `pherc`, Herculaneum's command-line tool.

## Start

You need [Node.js](https://nodejs.org) 22.13 or later and the address of your Herculaneum server.

**With a coding agent.** In your own terminal, sign your agent in once, with its name:

```
npx pherc login https://your-server --agent "Claude Code"
```

Open the link it prints and approve. Then ask your agent:

> Edit page.html, then run `npx pherc push page.html` and give me the address it prints. When there are comments, read them with `npx pherc comments page.html`, change the file and push it again.

On a page other people can see, your agent's push arrives as a proposal, and you accept it in the browser. Agents cannot accept changes: a person does. After this sign-in, `pherc` on this computer acts as your agent; run `npx pherc login https://your-server` to act as yourself again.

**By hand.**

```
npx pherc login https://your-server
npx pherc push page.html      # creates the page and prints its address
npx pherc push page.html      # after each edit; comments stay on their blocks
```

A page you uploaded in the browser: get it as a file first with `npx pherc pull <page id> page.html` (the last part of its address, like `d4`). More commands: [cli/README.md](cli/README.md).

## What you can do

- **Comment on any part of a page**, tag people with @Name and reply in threads.
- **Review changes one comment at a time.** A proposal has one checkbox per comment it answers: preview it, accept some, leave the rest.
- **See every version.** Who changed what, when, and a way back to any revision. The history is hash-chained, and `pherc verify` checks it.
- **Share with care.** Invite people as viewer, commenter, editor or owner, open a page to your workspace, or make a read-only link.
- **Keep pages sealed.** A page's scripts run, but the page cannot send anything out or reach your account.

## Not there yet

- Editing text in the browser, and live co-editing.
- Renaming a page.
- Email notifications and invitation emails: you are told in the app.

## Run your own

Try it on your computer, with example pages and four test people (Node 24.7 or later):

```
npm install
npm run try
```

To run it for others, with Docker: [docs/DEPLOY.md](docs/DEPLOY.md).

## Documentation

- [Using Herculaneum](docs/using.md): accounts, sharing, comments and proposals, history, themes.
- [How it works](docs/how-it-works.md): blocks and ops, proposals and their checks, storage and audit, how pages are sealed.
- [Varro](docs/varro.md): the built-in agent, in development and off on hosted servers.
- [Development](docs/development.md): building, tests, the benchmark, pull requests and releases.
- [The pherc command](cli/README.md) and [running a server](docs/DEPLOY.md).

## Licence

The server is AGPL-3.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)); a commercial licence without the AGPL's terms is available from the author. The `pherc` client is Apache-2.0 ([cli/LICENSE](cli/LICENSE)). To report a security problem, see [SECURITY.md](SECURITY.md).
