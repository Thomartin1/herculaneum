# Benchmark

Thirty-one HTML documents of very different kinds, each with a scripted session in which several people comment on it, ask the agent for changes, review proposals, edit by hand, push new versions and undo things. A runner plays every session against a private Herculaneum server and checks what happened.

```
npm run bench                      # all documents, scripted agent, compared with bench/baseline.json
node bench/run.js 05 calculator    # only the documents whose folder name contains one of these
node bench/run.js --list
node bench/run.js --update-baseline
node bench/run.js --agent claude   # the real model behind the same hooks (needs ANTHROPIC_API_KEY)
node bench/run.js --agent none     # no agent at all
node bench/run.js --agent ./my-agent.js   # any module exporting { commentResponder, regenerator }
```

It takes about fifteen seconds, needs no network and no browser, and touches no data: each document gets its own server on a free port, with a database in memory. Results go to `bench/results/latest/` (not committed): `summary.md`, `summary.json`, and for each document a `transcript.json` (every action, the server's answer, what the agent was shown and what it answered, every check) and the final `final.html`.

Exit code: with a baseline, 1 if a check that passed in the baseline fails now; without one, 1 if any check fails. A partial run or another agent mode is compared for information only.

## What it measures

Two things, with the same files.

- **The app.** With the scripted agent (`--agent replay`, the default) the agent's answers are fixed, so every check is about Herculaneum: did the edit land where it should, did the comment keep its place, who was allowed to approve, was the out-of-date proposal caught, does the history still verify.
- **An agent.** With a real model, the scripted answers are ignored and the same checks become a rubric: after "we received 12, not 14" on an invoice, do the line amount, subtotal, tax and total all read right? Each scripted answer is also a reference answer a reviewer can read.

A step can also carry a **wish**: something the app does not do yet (a backlog item, or a gap this benchmark found). Wishes never fail a run. They are counted separately, and a run reports the ones that start passing.

## The documents

| Folder | What it is | What it is there to stress |
|---|---|---|
| 01-plain-note | Seven paragraphs, no `<html>` | Typo fix, a question, an unclear request, who may approve |
| 02-decision-memo | Headings, nested lists, quote, links | Moving sections, a proposal overtaken by an edit, two incompatible requests |
| 03-pricing-table | Two tables with header, footer, spanning cells | Cells, rows, a whole column, one wording changed everywhere |
| 04-weekly-report-svg | KPI cards and an inline SVG chart | Stylesheet changes, a number inside an SVG, pushing a file made elsewhere |
| 05-animated-explainer | Canvas animation, CSS keyframes, play and pause | Behaviour requests answered in code, a proposal that breaks the script |
| 06-multipage-handbook | Several pages in one file, side menu | A rename in three places, adding and deleting pages, threads between people, the read-only link |
| 07-slide-deck | One section per slide, speaker notes | Reordering, splitting a slide, tone changes accepted in part, merging |
| 08-fee-calculator | Form, select, a script that computes | Attributes versus text, a rule written in prose and in code |
| 09-data-dashboard | JSON data, chart and table drawn by script | Numbers that are not in the page, a broken data block, a comment on the whole document |
| 10-long-rfc | Long technical text, code blocks, table of contents | Five proposals open at once, a term renamed except in code, forty revisions |
| 11-multilingual | French, Arabic, Japanese, emoji | Accents, typographic spaces, right-to-left text, one fact in three languages |
| 12-image-onepager | Embedded pictures, figures, captions | Images as attributes, alternative text, swapping a picture |
| 13-web-components | Custom elements, `<template>`, `<details>`, `<dialog>` | State in attributes, content that cannot be addressed |
| 14-legacy-email | Layout tables, `<font>`, unclosed tags, entities | Markup the parser repairs, placeholders that must survive |
| 15-invoice-print | Line items, tax, total, print styles | One change that must ripple through five cells |
| 16-math-report | MathML, subscripts, results table, references | Formulas as opaque blocks, claims that repeat numbers |
| 17-kanban-board | Cards in columns | Moving blocks between containers, two people moving one card |
| 18-canvas-game | Game of Life: one canvas, one script, six words | A document with nothing to quote, a bug report |
| 19-contract-clauses | Numbered clauses, cross-references, defined terms | Inserting a clause shifts every reference after it; two sides who disagree |
| 20-hostile-input | Scripts that try to escape, text aimed at the agent, 60 levels of nesting, 300 rows | Safety of the pages, an agent that fails or answers nonsense, size |

Documents 01 to 20 are small (1 to 11 KB, plus one padded to 41 KB): each isolates one kind of markup. The next six are the size and shape of pages people really make.

| Folder | What it is | What it is there to stress |
|---|---|---|
| 21-control-room-app | Single-page app, four views, shared state, a 300-line script (28 KB) | Finding the line behind a complaint about the screen; a feature spread over markup and code; a patch whose text is not unique |
| 22-scroll-story | Scroll-driven story: sticky SVG scene, step-keyed CSS, canvas rain (22 KB) | A numbering scheme spread over markup, stylesheet and script; colours defined twice |
| 23-chartjs-report | Report with four Chart.js charts and a web font from CDNs | Pages that need outside files, which the viewer blocks; chart options in code |
| 24-react-tailwind-app | React app in JSX, compiled in the page, Tailwind, all from CDNs | No content in the markup at all: nothing to quote, search or comment on |
| 25-repo-test-card | `examples/test-card.html` (29 KB, 261 blocks) | The thirteen outcomes the card itself asks for |
| 26-repo-linked-notes | `examples/herculaneum-graph.html` (20 KB) | A document whose whole content is data inside a script |

25 and 26 read their document from `examples/`; they have no `doc.html` of their own.

The last five are about other things than the rest, at every size:

| Folder | What it is | What it is there to stress |
|---|---|---|
| 27-reading-group-notes | Plain notes of a reading group | Tone change accepted in part, a vague request, who deletes whose comment |
| 28-recipe-scaler | Recipe with a servings scaler | Quantities that are an attribute and text; a hand edit that breaks the timeline |
| 29-trip-itinerary | Travel plan: a tab per day, SVG map, computed budget, checklist | Moving an item between days; adding a day; the page title |
| 30-orbit-simulation | Physics explainer with a canvas simulation | A number in prose and in two constants; a request that contradicts the page |
| 31-vue-library-catalogue | Vue app with its template in the page, JSON data, CDN library | Markup that is a template; framework attributes |

Places, people and companies in the corpus are invented or generic. Documents 01 to 24 share a food-delivery setting; that is only a setting.

The people are the same throughout: an owner (usually Robin), an editor, one or two commenters, sometimes a viewer and someone who was never invited. All names and companies are invented.

## A scenario file

`corpus/<name>/doc.html` is the document. `corpus/<name>/scenario.json` is the session:

```json
{
  "title": "…", "kind": "…", "stresses": ["…"],
  "people": { "robin": "owner", "ines": "editor", "marco": "commenter", "olaf": null },
  "steps": [
    { "do": "comment", "as": "marco", "name": "typo", "at": "p~Marco will check", "quote": "weather",
      "body": "@claude typo: should be \"whether\"",
      "agent": { "reply": "Proposed the fix.", "intent": "…", "kind": "typo",
                 "ops": [{ "op": "patch", "block": "p~Marco will check", "find": "check weather the", "replace": "check whether the" }] },
      "note": "Why this step exists.",
      "expect": { "status": 201, "agent": { "proposed": true }, "revs": 0 } },
    { "do": "accept", "as": "marco", "proposal": { "thread": "typo" },
      "expect": { "status": 200, "text_has": "check whether the" },
      "wish": { "feature": "F38", "why": "Accepting a proposal should resolve its thread.", "expect": { "thread": { "ref": "typo", "status": "resolved" } } } }
  ]
}
```

**Steps** (`do`): `comment`, `reply`, `edit_comment`, `delete_comment`, `resolve`, `reopen`, `propose`, `accept` (`items` for a partial accept, `seenVersion` to approve an old view), `reject`, `refresh`, `preview`, `edit` (direct edit), `pull`, `push` (`file`, or the current page with `change: [[find, replace]]`; `from` a pull to push from a stale copy; `strip_ids` to send a file without block ids; `propose` to suggest it for review), `share`, `unshare`, `access` (`company`, `link`), `open_link` (no account; `frame` reads the document itself from its own address), `revert`, `restore`, `search`, `view` (`frame` likewise), `home`, `read`, `check`. `"as": "agent"` acts as the agent through the CLI's local key. `"repeat": n` plays a step n times, with `{i}` replaced by 1 to n.

**Locators.** Block ids are the engine's business, so scenarios point at blocks: `[ancestor …] [tag][#id][.class][@n][~text]`, for example `p~Revenue grew`, `#total`, `#plans tbody tr@2`, `script~function draw`. Use ` >> ` between parts when an ancestor needs text too: `#res >> tr~Late >> td@4`. Every `block`, `after`, `appendTo`, `prependTo`, `absorb` and `scope` in an op is a locator.

**The scripted agent.** `agent` on a comment or reply is what the agent answers when that comment triggers it: `{reply}`, or `{reply, intent, kind, ops}`, or `{error}` to make the call fail, or `"raw": true` to send the ops untouched (for malformed answers). `regen` on any step is what the agent answers if that step makes a proposal out of date: `{ops}`, `{items}` or `{obsolete}`. `"@file:name"` inside an answer is replaced by that file's content. A scenario can name its document with `"file"` (default `doc.html`).

**Checks** are listed at the top of `lib/checks.js`. The ones that matter most: `text_has` / `text_lacks` (what a reader sees), `blocks` (count, text, attributes of located blocks), `order`, `thread` (does the comment still point at something: `ok`, `edited`, `moved`, `orphaned`), `proposal` (status, freshness, version), `scripts_ok` (scripts compile, JSON parses), `verify` (history replays), `agent` (replied, proposed, asked a question).

## Adding a document

Make a folder in `corpus/`, put `doc.html` and `scenario.json` in it, run `node bench/run.js <name> --verbose`, read `results/latest/<name>/transcript.json`. When a check fails, decide which is wrong: the expectation (fix the scenario), or the app (leave it failing, or move it to a `wish` if it is a missing feature and not a broken promise). Then `--update-baseline`.

## What it does not cover

- **Nothing is rendered.** No browser runs, so the benchmark cannot tell whether an animation plays, a page looks right, or the sandbox holds. `scripts_ok` only says the scripts still compile, and it skips JSX. Documents 21 to 24 and 28 to 31 were looked at on screen once, when written (23, 24 and 31 with local copies of their libraries); 01 to 20 were not.
- **The viewer's own interface** (clicking a block, the side panel) is not exercised: sessions go through the HTTP API the interface uses.
- **Sign-in, workspaces, quotas, email**: covered by `npm test`, not here. Sessions run in local mode.
- **The quality of a real model's wording** is only checked through what must end up in the page. Nobody grades the replies.
- The runner uses a few internals (`src/server.js`, `src/settings.js`, `src/blocks.js`, `src/search.js`), all behind `lib/app.js`, `lib/locate.js` and `lib/checks.js`.

`FINDINGS.md` lists what the first run turned up.
