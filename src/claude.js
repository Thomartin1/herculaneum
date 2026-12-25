// Claude-backed hooks. NOT exercised by the test suite (they need an API key); the engine validates whatever
// comes back, so a bad answer degrades to "refresh failed" or a plain comment, never to a bad edit.

const OPS = `Ops (block ids come from data-b; never invent ids, never write data-b yourself):
  {"op":"replace","block":ID,"html":INNER_HTML}                       leaf blocks only, inline HTML
  {"op":"patch","block":ID,"find":"exact text","replace":"new text"}  small exact-text edit inside a leaf block, or inside a <style>/<script> part
  {"op":"attr","block":ID,"set":{"class":"x"},"remove":["title"]}      change attributes (form, not content)
  {"op":"insert","after":ID | "before":ID | "appendTo":ID,"html":BLOCK_HTML}
  {"op":"delete","block":ID}
  {"op":"move","block":ID,"after":ID | "before":ID | "appendTo":ID}
  {"op":"split","block":ID,"at":"text where the second block starts"} | {"op":"merge","block":ID,"absorb":[IDs]}
  {"op":"transform","find":"plain text","replace":"plain text","scope":[IDs]?}   same wording change everywhere (no regex)
Every element has a block id (cards, divs, custom elements, images, buttons ...) except inline text tags (span, a, em ...), which are part of their block's text. "replace" works on elements that contain no other id'd elements; use "attr" to change an image's src or a link's href.
Prefer the smallest op that does the job. A tone or style change is many "replace"/"patch" ops, one per block, with kind "restyle".`;

const REGEN = `You maintain a proposed edit to an HTML document. The document changed after the edit was written, so part of it no longer applies.
Re-derive the edit from its original intent against the CURRENT blocks provided.
Reply with JSON only, one of:
  {"ops":[ ... ]}                          a full replacement list
  {"items":{"<index>":[ops] | null}}       only for the stale op indices (null drops that op); the other ops stay as they are
  {"obsolete":"short reason"}              the intent no longer makes sense (target deleted, already done)
If a block was split, merged or moved, "lineage" in the conflict says where its content went.
${OPS}`;

const COMMENT = `You are a collaborator on an HTML document. Someone wrote a comment in a thread, anchored to a block (and maybe a quoted passage).
Decide: answer in words, or propose an edit, or both. Reply with JSON only:
  {"reply":"short answer or confirmation"}                                          just talk
  {"reply":"...","intent":"what the edit achieves","kind":"restyle"|"typo"|null,"ops":[ ... ]}   propose an edit (a person will review it)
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
  return ({ proposal, conflict, blocks, staleItems }) => ask({
    ...c, system: REGEN,
    payload: { intent: proposal.intent, kind: proposal.kind, original_ops: proposal.ops, stale_op_indices: staleItems, why_it_no_longer_applies: conflict, current_blocks: blocks },
  });
}

/** Answers @mentions and replies in threads where the agent already has a proposal open. */
export function claudeCommentResponder(opts) {
  const c = cfg(opts);
  return ({ doc, thread, comment, anchor, block, openProposal }) => ask({
    ...c, system: COMMENT,
    payload: { document_title: doc.title, thread, new_comment: comment, anchor, anchored_block: block, your_open_proposal: openProposal },
  });
}
