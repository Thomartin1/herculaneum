# What the first run found

23 December 2026, on commit `a8286e5`, scripted agent. First pass (documents 01 to 20): 1,191 of 1,192 checks pass; none of the 26 wishes is met. A second pass the same evening added six heavier documents: see the section near the end. This file is for whoever reviews the benchmark or picks up one of these. Nothing here has been fixed, and none of it is in the backlog yet: Thomas decides what becomes a feature.

Each item names the scenario that shows it. "Seen" means the run shows it. "Read" means it comes from reading the code and was not run.

## Things that do not work as a reader of the docs would expect

1. **Text that sits beside a block cannot be edited in place.** (Seen: 02, 08, 12.) `patch` and `replace` refuse a block that contains other blocks, and `transform` skips it without a word. So these cannot be reworded: a list item that has a sub-list, a label next to its checkbox, a paragraph with an image in it. The only ways are deleting and re-inserting the whole container (structural, new ids, comments lose their place, a commenter can no longer approve) or pushing the file again. This is the most common shape in real pages of everything found here.

2. **An edit that can never apply is still opened as a proposal.** (Seen: 08, and 02 and 12 through item 1.) Writing text into an `<input>`, or patching a block that holds other blocks, is only refused when someone clicks Accept. Until then the agent has said "Proposed" and the reviewer sees an open proposal. Accept then answers 409 "stale", which is the wrong word: it was never valid. A dry run when the proposal is created would let the agent say "I couldn't" at once.

3. **Block ids written in the file are kept.** (Seen: 13, the one failing check; also 20.) docs/how-it-works.md says ids supplied by the caller are discarded. A file that arrives with `data-b="hello"` keeps it for good; of two blocks claiming `b3`, one keeps it.

4. **Nothing can be moved into a block that the same proposal creates.** (Seen: 07.) "Move these four bullets to a new slide" has to be delete and retype, because the new slide has no id until the proposal is accepted. Comments on the bullets are orphaned.

5. **A proposal can break a script or a data block, and nothing notices.** (Seen: 05, 09.) One bracket too many in a patched script, or a trailing comma in a JSON block, is accepted like any other edit and the page is dead for every reader. The benchmark's own `scripts_ok` check (compile each script, parse each JSON block) is twenty lines; the same test could run when a proposal is created.

6. **A proposal stays "fresh" when what it was computed from changes.** (Seen: 15, 17.) Freshness looks at the blocks a proposal writes. A proposal that sets a total to 1,671.66 stays applicable after someone changes a line amount by hand, and is accepted with a sum that is now wrong. Same for a column count on a board. Related (15): a reviewer can accept two of five ops that are only correct together, and the invoice stops adding up.

7. **A pushed file loses a comment when the paragraph was reworded.** (Seen: 09.) A paragraph that keeps its place, its tag and its HTML `id` but gets new wording is treated as one block deleted and another inserted. Small rewordings are matched fine (04, 11, 13, 14).

8. **Quotes are compared too literally.** (Seen: 11.) A comment quoting `l'essentiel` with a straight apostrophe is refused when the page has a curly one, and so is a quote whose accents are typed as letter plus combining mark. Spaces of every kind are handled.

9. **Accepting a whole proposal answers `remaining: 1`.** (Seen: 01, in the transcript.) The count of ops left is only reduced for partial accepts.

## Questions of policy the scenarios raise

10. **"The person who asked may approve their own small edit"** also covers a one-line change to a script (09) and the liability cap of a contract, changed by the other side's commenter (19). The limit is three blocks and no structural ops; it could be a per-document choice. Since 24 Dec 2026, a change to a script or style element, or to a handler, `href`, `src`, `action` or `formaction` attribute, needs an editor or the owner (the 09 case); the contract case (19) is unchanged.

11. **A viewer can read the full history** (19), including the amounts that were proposed and rejected during a negotiation. Intended?

12. **Search does not see** text written by scripts (documented), nor JSON data blocks (09), alternative text of images (12), or labels held in attributes of custom elements (13). On a dashboard, that is every word a reader sees.

## For the agent (F01, F02), read from `src/claude.js`, not run

13. **The prompt describes ops the engine refuses.** `insert` with `"before"`, `split` with `"at"`, `merge` without `html`, and `transform` with `"scope": [ids]` are all rejected by `validateShape`. `prependTo` exists and is not mentioned. A model that follows the prompt will fail on these.

14. **The agent is given the commented block and nothing else** (F34 already says so). The transcripts show how often that is not enough: in 05, 08, 09 and 18 the comment is on a canvas, a table or a button and the edit is in a script; in 06 and 19 it is in other sections; in 09 one comment is on the whole document. The engine already passes the full page to the hook; `claude.js` drops it.

15. Confirmed absent, as the backlog says: accepting a proposal does not resolve its thread, a reply does not reopen a resolved one (F38); answering the agent's question does not restart it (F03).

## To check in a browser (the benchmark cannot)

16. **The sandbox may let a document navigate its own frame.** The frame's policy blocks fetches, images, forms and nested frames. It cannot block the frame from going elsewhere: `location = 'https://…?' + data` in a script, a `<meta http-equiv="refresh">`, or a link the reader clicks. The top page is protected (no `allow-top-navigation`), but a page could send out what it contains or show an outside page inside Herculaneum. `20-hostile-input` has all three; open it in the viewer with the network panel open.

17. Documents 01 to 20 have not been looked at in a browser, apart from 05 and 09 which Thomas opened. They parse, their scripts compile, and they were written to work, but an animation that does not play would not have been caught. Documents 21 to 24 were checked on screen when written, outside Herculaneum's viewer.

## Second pass: heavier documents, and other subjects (same day)

Added after Thomas found the first twenty too small: six heavier documents (21 to 26), then five on other subjects (27 to 31). 572 more checks, all passing; 15 more wishes, none met.

18. **A page that loads a library from a CDN shows only its fallback in the viewer.** (Seen in the viewer's policy: 23, 24. Not seen in a browser.) The frame allows inline scripts only. A Chart.js report draws no chart; a React app stays on its loading message for ever. This is the shape of most pages made by AI tools today. Options: an allowlist of library hosts, or inlining libraries when a file is pushed.

19. **On a page drawn by script, a reader can comment on almost nothing.** (Seen: 24, 26, and partly 21, 09.) The React app has seven blocks: five script tags, the root element and a loading message. Every comment lands on the root or on the script, no sentence a reader sees can be quoted (400), and search finds only the title. The linked-notes example in the repo is the same: twelve notes, none of them a block.

20. **An ambiguous patch is refused, but only on Accept.** (Seen: 21, 24.) A patch whose text occurs two or three times in a long script is correctly refused ("ambiguous, 3 matches"), reported as "stale". This is item 2 again: the proposal was opened and announced first.

21. **One logical change can span markup, stylesheet and script.** (Seen: 22, 21.) Adding a step to the scroll story is one insertion, three attributes, a ten-line stylesheet block and a script line; accepting part of it puts the rain on the wrong step. Item 6 (ops that belong together) matters more as documents grow.

22. **The repo's own test card.** (Seen: 25.) Of its thirteen trials, the session plays ten. Two of the outcomes it asks for are not met: merging does not resolve the thread (01, F38), and an untagged reply to the agent's question does not restart it (07, F03). Trial 08 needs the context note (F04), which the scripted agent is assumed to have. Trials 05, 06, 10 and 13 need a browser and are not played.

23. **The page title cannot be edited.** (Seen: 29.) `<title>` is not a block, so after "add a fifth day" the heading says five and the browser tab says four until the file is pushed again.

24. **Half a proposal can leave a blank page that still compiles.** (Seen: 30.) Accepting the code for a new button without the button makes the script stop at its first line that looks for it. No check can see this without running the page. Item 6 again.

25. **Attributes whose names start with @ or # cannot be changed.** (Seen: 31.) Vue's `@click` is kept on ingestion and shown in the page, but an `attr` op on it is refused as an invalid name.

26. **A template in the markup is commentable but not quotable as readers see it.** (Seen: 31.) One table row stands for every book: a reader who clicks a title and quotes it is refused, because the cell holds `{{ b.title }}`.

What held on the heavy documents: two people's patches on different lines of one 12 KB script both stay applicable; a pushed file with a renamed function, a new constant and a reworded label keeps every comment attached; a seven-op proposal across three kinds of block applies cleanly; planted instructions in the test card change nothing.

## What worked and is now pinned by checks

Comments following a split, a merge, a move, a revert and a push without ids; out-of-date proposals caught when their block is replaced, deleted or moved by someone else; approval refused from an old view and after a find-and-replace rule would touch new text; agents and viewers never approving; structural changes needing an editor; partial accepts; undo refusing when the text changed again; sixty levels of nesting, 1,287 blocks and forty revisions verifying; a failing or nonsensical agent degrading to a plain comment; markup in titles and comments shown as text; nothing lost from broken or old-style HTML, three scripts, MathML or emoji.
