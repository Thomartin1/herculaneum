// Who Varro is, and whether it may touch a page (design 3.1.1, questions 6 and 14).

/** The built-in identity. It is not a member row of any page; the engine reads the switch each time (engine._role). */
export const VARRO_ID = 'varro';
export const isVarroName = (n) => typeof n === 'string' && n.trim().toLowerCase() === VARRO_ID;

/**
 * I12. The one function that says whether Varro may touch a page: its workspace has Varro on (off by default) and the page's owner has not
 * kept the page out. The gate uses it for who may call Varro; the research step will use it to keep such a page out of the sources.
 */
export function varroAllowed(store, doc) {
  if (!doc) return false;
  return store.varroWorkspace(doc.workspaceId ?? 'w1').enabled && !doc.policy?.varroOff;
}
