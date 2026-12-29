// Workspaces (organisations). "Everyone" on a document means everyone in its workspace.
//   single  one workspace; everyone who may sign in joins it. The default, for a company hosting its own server.
//   multi   each person starts with their own; they create others, invite by email, and may open one to their own domain. Invitations and domain offers join only once accepted.
// People removed from a workspace stay recorded as removed, so that automatic joining does not bring them back.
import { isEmail } from './emails.js';

export const DEFAULT_WORKSPACE = 'w1';
export const ROLES = ['admin', 'member'];
/** Domains anyone can get an address on: they never identify a company. */
const PUBLIC_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'hotmail.fr', 'live.com', 'msn.com', 'yahoo.com', 'yahoo.fr', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'gmx.de', 'web.de', 'mail.com', 'yandex.com', 'zoho.com', 'fastmail.com', 'hey.com', 'orange.fr', 'free.fr', 'laposte.net', 'wanadoo.fr', 'sfr.fr', 't-online.de', 'qq.com', '163.com', 'privaterelay.appleid.com', 'private.icloud.com']);

const domainOf = (email) => String(email ?? '').split('@')[1]?.toLowerCase() ?? '';
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const no = (reason, message) => ({ ok: false, reason, message });

/** How long after a removal an admin may take it back: the app's Undo lasts 5 s, the rest is for the round trip. */
const RESTORE_MS = 15000;
export class Workspaces {
  _removals = new Map();
  constructor(store, { mode = 'single', admins = [], maxOwned = 0, now = () => Date.now() } = {}) {
    if (!['single', 'multi'].includes(mode)) throw new Error('HERC_WORKSPACES must be "single" or "multi"');
    Object.assign(this, { store, mode, admins: new Set(admins), maxOwned, now });
  }
  _log(ws, actor, type, data = {}) { this.store.appendAudit(`ws:${ws}`, { at: this.now(), actor, type, data }); }
  _isAdmin(ws, user) { return this.store.workspaceRole(ws, user) === 'admin'; }

  /** Every time a person shows up: make sure they have somewhere to work. Invitations and domain offers wait for an explicit accept (see `pending`). */
  arrive({ id, email = null, name = 'me' }) {
    const s = this.store;
    const serverAdmin = !!email && this.admins.has(email);
    const held = s.workspaceRole(DEFAULT_WORKSPACE, id, { removed: true });
    const needsDefault = !held && (this.mode === 'single' || !email);
    // Every newcomer gets a workspace of their own: an invitation or a domain never stands in for it, so nobody ends up in another's workspace by signing in first.
    const needsOwn = this.mode === 'multi' && !!email && !s.workspacesOf(id).length;
    const promote = serverAdmin && held === 'member';
    if (!needsDefault && !needsOwn && !promote) return;
    s.tx(() => {
      if (needsDefault) {
        // Whoever runs the server from its own machine ("me") administers it until someone signs in and takes over.
        const first = !this.admins.size && (!!email || id === 'me') && !s.workspaceMembers(DEFAULT_WORKSPACE).some((m) => m.role === 'admin');
        s.putWorkspaceMember(DEFAULT_WORKSPACE, id, serverAdmin || first ? 'admin' : 'member', this.now());
        this._log(DEFAULT_WORKSPACE, id, 'workspace.join', { user: id, via: 'sign-in' });
      }
      if (needsOwn) this._create(`${clean(name).slice(0, 60) || 'My'}'s space`, id);
      if (promote) s.putWorkspaceMember(DEFAULT_WORKSPACE, id, 'admin', this.now());
    });
  }

  /** What this person may accept: invitations to their address, and workspaces open to their domain. Neither makes anyone a member before they accept. */
  pending(user, email) {
    if (!email) return [];
    const s = this.store;
    const out = [];
    const seen = new Set();
    for (const i of s.workspaceInvitesFor(String(email).toLowerCase())) {
      if (!s.getWorkspace(i.workspaceId)) continue;
      seen.add(i.workspaceId); // a current member is offered it too: accepting applies the role, so an invitation never lingers unresolved
      out.push({ workspace: i.workspaceId, name: s.getWorkspace(i.workspaceId).name, role: i.role, by: i.by, via: 'invite', member: !!s.workspaceRole(i.workspaceId, user) });
    }
    const domain = domainOf(email);
    if (domain && this.mode === 'multi') {
      for (const ws of s.workspacesJoinableBy(domain, user)) {
        if (!seen.has(ws)) out.push({ workspace: ws, name: s.getWorkspace(ws).name, role: 'member', by: null, via: 'domain' });
      }
    }
    return out;
  }
  accept(user, email, ws) {
    const o = this.pending(user, email).find((x) => x.workspace === ws);
    if (!o) return no('invalid', 'no such invitation');
    if (o.member && o.role !== 'admin' && this._lastAdmin(ws, user)) return no('last-owner', 'a workspace needs at least one admin');
    this.store.tx(() => {
      this.store.putWorkspaceMember(ws, user, o.role, this.now());
      this._log(ws, user, 'workspace.join', { user, via: o.via });
      for (const i of this.store.workspaceInvitesFor(String(email).toLowerCase())) if (i.workspaceId === ws) this.store.deleteWorkspaceInvite(i.id);
    });
    return { ok: true, id: ws };
  }
  /** Recorded as removed, so that neither the invitation nor the domain offers it again. */
  decline(user, email, ws) {
    const o = this.pending(user, email).find((x) => x.workspace === ws);
    if (!o) return no('invalid', 'no such invitation');
    this.store.tx(() => {
      if (!o.member) this.store.putWorkspaceMember(ws, user, 'removed', this.now()); // a current member stays one
      this._log(ws, user, 'workspace.decline', { user });
      for (const i of this.store.workspaceInvitesFor(String(email).toLowerCase())) if (i.workspaceId === ws) this.store.deleteWorkspaceInvite(i.id);
    });
    return { ok: true };
  }

  list(user) { return this.store.workspacesOf(user); }
  /** Where a new document goes when nothing is said. */
  home(user) { return this.store.workspacesOf(user)[0]?.id ?? DEFAULT_WORKSPACE; }

  _create(name, by) {
    const id = `w${this.store.nextCounter('workspace')}`;
    this.store.putWorkspace({ id, name, createdBy: by, at: this.now() });
    this.store.putWorkspaceMember(id, by, 'admin', this.now());
    this._log(id, by, 'workspace.create'); // no name: the log is permanent, and a person's own workspace is named after them
    return id;
  }
  create(name, by) {
    if (this.mode !== 'multi') return no('forbidden', 'this server has a single workspace');
    const n = clean(name);
    if (!n || n.length > 80) return no('invalid', 'a workspace name has 1 to 80 characters');
    if (this.maxOwned && this.store.countWorkspacesCreatedBy(by) >= this.maxOwned) return no('quota', `you can create at most ${this.maxOwned} workspaces`);
    return { ok: true, id: this.store.tx(() => this._create(n, by)) };
  }

  view(ws, user) {
    const role = this.store.workspaceRole(ws, user);
    if (!role) return null;
    const w = this.store.getWorkspace(ws);
    return {
      id: w.id, name: w.name, role, mode: this.mode, joinDomain: w.joinDomain,
      members: this.store.workspaceMembers(ws), invites: role === 'admin' ? this.store.workspaceInvites(ws) : [],
    };
  }

  /** `adminEmail` is the address of the admin doing it: a workspace can only open itself to its admin's own domain. */
  update(ws, { name, joinDomain }, by, adminEmail) {
    if (!this._isAdmin(ws, by)) return no('forbidden');
    const w = this.store.getWorkspace(ws);
    const next = { name: w.name, joinDomain: w.joinDomain };
    if (name !== undefined) {
      next.name = clean(name);
      if (!next.name || next.name.length > 80) return no('invalid', 'a workspace name has 1 to 80 characters');
    }
    if (joinDomain !== undefined) {
      const d = clean(joinDomain).toLowerCase().replace(/^@/, '') || null;
      if (d) {
        if (this.mode !== 'multi') return no('invalid', 'everyone who signs in already joins this workspace');
        if (PUBLIC_DOMAINS.has(d)) return no('invalid', `anyone can get an address at ${d}, so it cannot open a workspace`);
        if (d !== domainOf(adminEmail)) return no('invalid', 'you can only open the workspace to the domain of your own address');
      }
      next.joinDomain = d;
    }
    this.store.tx(() => { this.store.updateWorkspace(ws, next); this._log(ws, by, 'workspace.update', { renamed: name !== undefined, ...(joinDomain !== undefined ? { joinDomain: next.joinDomain } : {}) }); });
    return { ok: true, ...next };
  }

  /**
   * Adding an address, with or without an account, only records an invitation the address accepts in the app: until then it is not a member.
   * `user` is a current member whose role changes; the answer never depends on whether the address has an account.
   */
  add(ws, { email, user = null, role = 'member' }, by) {
    if (!this._isAdmin(ws, by)) return no('forbidden');
    if (!ROLES.includes(role)) return no('invalid', 'a role is admin or member');
    const address = String(email ?? '').trim().toLowerCase();
    if (!user && !isEmail(address)) return no('invalid', 'a valid email address is required');
    if (user && !this.store.workspaceRole(ws, user)) return no('invalid', 'not a member');
    if (user && role !== 'admin' && this._lastAdmin(ws, user)) return no('last-owner', 'a workspace needs at least one admin');
    return this.store.tx(() => {
      if (user) {
        this.store.putWorkspaceMember(ws, user, role, this.now());
        this._log(ws, by, 'workspace.member', { user, role });
        return { ok: true };
      }
      const id = this.store.putWorkspaceInvite({ workspaceId: ws, email: address, role, by, at: this.now() });
      this._log(ws, by, 'workspace.invite', { invite: id, role });
      return { ok: true };
    });
  }
  _lastAdmin(ws, user) {
    const admins = this.store.workspaceMembers(ws).filter((m) => m.role === 'admin');
    return admins.length === 1 && admins[0].id === user;
  }
  /** An admin takes back their own removal of someone else, made less than `RESTORE_MS` ago (the app's Undo), at the role the person had. Leaving, declining an offer and erasing an account are never undone here: those people must be invited and accept. */
  restore(ws, { user }, by) {
    if (!this._isAdmin(ws, by)) return no('forbidden');
    const key = `${ws}\n${user}`, made = this._removals.get(key);
    const u = this.store.getUser(String(user ?? ''));
    if (!made || made.by !== by || this.now() - made.at > RESTORE_MS || this.store.workspaceRemovedAt(ws, user) !== made.at || !u || u.erased_at) return no('invalid', 'too late to undo: invite them again');
    this._removals.delete(key);
    this.store.tx(() => { this.store.putWorkspaceMember(ws, user, made.role, this.now()); this._log(ws, by, 'workspace.restore', { user, role: made.role }); });
    return { ok: true };
  }
  /** Admins remove anyone; anyone can leave. */
  remove(ws, { user = null, invite = null }, by) {
    if (invite !== null) {
      if (!this._isAdmin(ws, by)) return no('forbidden');
      if (!this.store.workspaceInvites(ws).some((i) => i.id === invite)) return no('invalid', 'no such invitation');
      this.store.tx(() => { this.store.deleteWorkspaceInvite(invite); this._log(ws, by, 'workspace.uninvite', { invite }); });
      return { ok: true };
    }
    if (!this._isAdmin(ws, by) && user !== by) return no('forbidden');
    if (!this.store.workspaceRole(ws, user)) return no('invalid', 'not a member');
    if (this._lastAdmin(ws, user)) return no('last-owner', 'a workspace needs at least one admin');
    const role = this.store.workspaceRole(ws, user), at = this.now();
    this.store.tx(() => { this.store.putWorkspaceMember(ws, user, 'removed', at); this._log(ws, by, 'workspace.remove', { user }); });
    // Only an admin's removal of someone else can be undone, and only from this process's memory: a restart ends the window.
    if (user !== by) this._removals.set(`${ws}\n${user}`, { by, role, at }); else this._removals.delete(`${ws}\n${user}`);
    return { ok: true };
  }
}
