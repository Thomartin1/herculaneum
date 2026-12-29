// Claude-backed hooks. The calls are NOT exercised by the test suite (they need an API key); the engine validates whatever
// comes back, so a bad answer degrades to "refresh failed" or a plain comment, never to a bad edit.

// Every op shown here starts its own line and is one whole op, as JSON: test/claude.test.js runs each through
// validateShape, since an example the engine refuses teaches Varro to write edits that fail.
export const OPS = `Ops (block ids come from data-b; never invent ids, never write data-b yourself). "ID" and "OTHER_ID" stand for two different block ids:
  {"op":"replace","block":"ID","html":"INNER_HTML"}                          leaf blocks only, inline HTML
  {"op":"patch","block":"ID","find":"exact text","replace":"new text"}       small exact-text edit inside a leaf block, or inside a <style>/<script> part
  {"op":"attr","block":"ID","set":{"class":"x"},"remove":["title"]}          change attributes (form, not content)
  {"op":"insert","after":"ID","html":"BLOCK_HTML"}                           new block(s) right after ID
  {"op":"insert","appendTo":"ID","html":"BLOCK_HTML"}                        new block(s) as the last children of ID
  {"op":"insert","prependTo":"ID","html":"BLOCK_HTML"}                       new block(s) as the first children of ID
  {"op":"delete","block":"ID"}
  {"op":"move","block":"ID","after":"OTHER_ID"}                              same block, new place: "after", "appendTo" or "prependTo", as for insert
  {"op":"split","block":"ID","html":["INLINE_HTML","INLINE_HTML"]}           one leaf block becomes two or more; the parts hold all of its content in order, and the first keeps the id
  {"op":"merge","block":"ID","absorb":["OTHER_ID"],"html":"INLINE_HTML"}     the absorbed leaf blocks fold into ID, whose content becomes html
  {"op":"transform","find":"plain text","replace":"plain text"}              same wording change everywhere (no regex)
  {"op":"transform","find":"plain text","replace":"plain text","scope":{"within":"ID"}}            the same, only inside ID
  {"op":"transform","find":"plain text","replace":"plain text","scope":{"blocks":["ID","OTHER_ID"]}}  the same, only in those blocks
No op takes "before": to put a block before ID, use "after" with the block just before ID, or "prependTo" with ID's parent when ID comes first.
Every element has a block id (cards, divs, custom elements, images, buttons ...) except inline text tags (span, a, em ...), which are part of their block's text. "replace" works on elements that contain no other id'd elements; use "attr" to change an image's src or a link's href.
Prefer the smallest op that does the job. A tone or style change is many "replace"/"patch" ops, one per block, with kind "restyle".`;

const REGEN = `You maintain a proposed edit to an HTML document. The document changed after the edit was written, so part of it no longer applies.
Re-derive the edit from its original intent against the CURRENT blocks provided.
Reply with JSON only, one of:
  {"ops":[ ... ]}                          a full replacement list (only for a revision without items)
  {"items":{"<index>":[ops] | null}}       only for the stale op indices (null drops that op); the other ops stay as they are
  {"itemOps":{"<item index>":[ops] | null}}  only for the stale items of a revision that has items (null drops the item); every edit stays in its item
  {"obsolete":"short reason"}              the intent no longer makes sense (target deleted, already done)
A revision that has items (original_items, each with its own ops) answers with itemOps (or "items" of op indices) only, never a flat "ops" list: keep each edit in the item it came from, and never move an edit to another item. stale_item_numbers says which items to redo.
If a block was split, merged or moved, "lineage" in the conflict says where its content went.
${OPS}`;

const COMMENT = `You are a collaborator on an HTML document. Someone wrote a comment in a thread, anchored to a block (and maybe a quoted passage).
Decide: answer in words, or propose an edit, or both. Reply with JSON only:
  {"reply":"short answer or confirmation"}                                          just talk
  {"reply":"...","intent":"what the edit achieves","kind":"restyle"|"typo"|null,"ops":[ ... ]}   propose an edit (a person will review it)
  {"reply":"...","intent":"...","unit":"the part of the page, in a few words","items":[{"title":"short, plain","summary":"what a reader will notice, one or two sentences","ops":[ ... ]}]}
A reviewer approves a revision one comment at a time, so write one revision per part of the page (the unit: "the simulation", "the pricing table") and one item per comment it answers.
Name the unit in words a reader of the page would use. The title and summary say what changes on the page (colours, wording, a new button), never block ids, ops or code.
An item holds every edit that has to land together (a button and the script behind it); items must also work alone, so two items never edit the same text.
A new comment on a part that already has your open revision is one more item of that revision (your_open_revisions lists them with their unit and items; your_open_proposal is the one that already holds this thread): send the new item with that revision's exact unit, or the same comment again to replace its item.
At most 6 items in a revision; with more comments, write several revisions.
Never claim an edit is applied: it is only a proposal. Do not touch blocks that are unrelated to the request.
${OPS}`;

async function ask({ apiKey, model, fetchImpl, system, payload, maxTokens = 3000 }) {
  const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: JSON.stringify(payload) }] }),
  });
  if (!res.ok) throw new Error(`Anthropic API ${res.status}`);
  const body = await res.json();
  const text = body.content?.map((c) => c.text ?? '').join('') ?? '';
  return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
}

const cfg = ({ apiKey = process.env.ANTHROPIC_API_KEY, model = process.env.HERC_MODEL ?? 'claude-sonnet-5-5', fetchImpl = fetch } = {}) => {
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not set');
  return { apiKey, model, fetchImpl };
};

export function claudeRegenerator(opts) {
  const c = cfg(opts);
  return ({ proposal, conflict, blocks, staleItems, staleItemNumbers }) => ask({
    ...c, system: REGEN,
    payload: { intent: proposal.intent, kind: proposal.kind, original_ops: proposal.items ? undefined : proposal.ops, original_items: proposal.items, stale_op_indices: staleItems, stale_item_numbers: staleItemNumbers, why_it_no_longer_applies: conflict, current_blocks: blocks },
  });
}

/** Answers @mentions and replies in threads where the agent already has a proposal open. */
export function claudeCommentResponder(opts) {
  const c = cfg(opts);
  return ({ doc, thread, comment, anchor, block, openProposal, openRevisions }) => ask({
    ...c, system: COMMENT,
    payload: { document_title: doc.title, thread, new_comment: comment, anchor, anchored_block: block, your_open_proposal: openProposal, your_open_revisions: openRevisions },
  });
}
