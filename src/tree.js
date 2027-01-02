// Walks over a parse5 tree. A page is untrusted text of up to 5 MB, and its elements may nest far deeper than the call stack reaches (a page of
// `<i>` nests about 1.7 million levels), so no walk here recurses: each keeps its own stack, and reads every node once.

/** `root` and every node under it in document order; a template's content follows its element's own children. */
export function* nodes(root) {
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    yield n;
    if (n.content) stack.push(n.content);
    const kids = n.childNodes;
    if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
}

/** The text nodes under `node` joined in document order; a template's content is not entered. */
export function textIn(node) {
  let out = '';
  const stack = [...(node.childNodes ?? [])].reverse();
  while (stack.length) {
    const n = stack.pop();
    if (n.nodeName === '#text') { out += n.value; continue; }
    const kids = n.childNodes;
    if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  return out;
}
