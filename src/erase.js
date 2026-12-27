// Erasing a person's account (F59): used by Account > Delete my account and by `admin erase-user`, so both do the same.
// What goes: their sign-in data, their place in every workspace and document, their notifications and invitations,
// and the documents nobody else owns (hidden like any deleted document, or erased for good with `purge`).
// The deletion log keeps a keyed fingerprint of the address beside those documents until they are erased, so that a later
// erasure request (`admin erase-user <email> --purge`) can still find them.
// What stays: documents another person owns, and the history, where their name is replaced by a made-up one.
import { cleanEmail } from './emails.js';

/** People who can manage the document: owners that are neither agents nor erased accounts. */
const humanOwners = (store, doc) => Object.entries(doc.members).filter(([id, m]) => m.role === 'owner' && !m.agent && !store.getUser(id)?.erased_at).map(([id]) => id);

export async function eraseAccount({ engine, store, auth, user, email, purge = false }) {
  const fingerprint = email ? auth.fingerprint(email) : null;
  const hidden = []; const left = [];
  const at = engine.now();
  // Documents hidden when an earlier account at this address was erased belong to no account any more, so they are not among the ones
  // this account owns; the fingerprint is how an erasure request reaches them.
  const earlier = fingerprint ? store.docsHiddenFor(fingerprint) : [];
  for (const id of store.docIdsOf(user)) {
    const doc = engine.doc(id);
    if (!doc) { // already deleted, perhaps by the person themselves: it still needs to be findable by their address
      const gone = store.loadDoc(id);
      if (gone && humanOwners(store, gone).join() === user) { if (fingerprint) store.setOwnerFp(id, fingerprint); hidden.push(id); }
      continue;
    }
    const owners = humanOwners(store, doc);
    if (owners.length === 1 && owners[0] === user) { engine._hide(doc, user, fingerprint); hidden.push(id); }
    else { engine.removeMember(id, user, user); left.push(id); }
  }
  store.tx(() => {
    for (const w of store.workspacesOf(user)) store.putWorkspaceMember(w.id, user, 'removed', at);
    if (email) {
      for (const i of store.workspaceInvitesFor(cleanEmail(email))) store.deleteWorkspaceInvite(i.id);
      for (const i of store.invitesFor(cleanEmail(email))) store.deleteInvite(i.id);
    }
    store.deleteNotificationsOf(user);
    store.unsuspend(user);
    store.renameOwnSpaces(user, store.eraseUser(user, at));
  });
  await auth.deleteAccount(user);
  const pending = [...new Set([...hidden, ...earlier])];
  if (purge) for (const id of pending) engine.purgeDoc(id, `system:erase-user`);
  return { hidden, left, earlier: earlier.filter((id) => !hidden.includes(id)), purged: purge ? pending : [] };
}
