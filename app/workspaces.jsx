import { useState } from 'react';
import { Header, postJson } from './shell.jsx';
import { useOverlays } from './overlay.jsx';

/** A workspace's offer to this person: they are not a member until they accept. */
export function Invitations({ invitations, setErr }) {
  if (!invitations.length) return null;
  async function answer(o, verb) {
    setErr('');
    const r = await postJson(`/api/workspaces/invitations/${verb}`, { workspace: o.workspace });
    if (!r.ok) return setErr(r.b.message || r.b.error || 'That did not work.');
    if (verb === 'accept') location.href = `/workspaces?w=${encodeURIComponent(o.workspace)}`; else location.reload();
  }
  return (
    <section id="invitations"><h2>Invitations</h2>
      <ul className="list">{invitations.map((o) => (
        <li key={o.workspace}><b>{o.name}</b>{' '}<span className="badge">{`as ${o.role}`}</span>{' '}
          <small>{o.via === 'domain' ? 'open to everyone at your email domain' : o.byName ? `invited by ${o.byName}` : 'invited'}</small>{' '}
          <button className="primary" onClick={() => answer(o, 'accept')}>Accept</button>{' '}<button onClick={() => answer(o, 'decline')}>Decline</button></li>
      ))}</ul></section>
  );
}

export function Workspaces({ who, theme, list = [], current = null, mode = 'single', invitations = [] }) {
  const { confirm, undo } = useOverlays();
  const [err, setErr] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('member');
  const [name, setName] = useState(current?.name ?? '');
  const [domain, setDomain] = useState(current?.joinDomain ?? '');
  const [nw, setNw] = useState('');
  const [members, setMembers] = useState(current?.members ?? []);
  const admin = current?.role === 'admin';
  const W = current?.id ?? '';
  async function done(p, b) {
    setErr('');
    const r = await postJson(p, b);
    if (r.ok) location.reload(); else setErr(r.b.message || r.b.error || 'That did not work.');
  }
  // Leaving yourself keeps its confirmation: an admin cannot take it back, since you are no longer one. Removing someone else is done at once, and Undo puts them back with the same role for 5 s.
  const leave = async (m) => { if (await confirm('Leave this workspace? Documents shared with you by name stay shared.', { ok: 'Leave', danger: true })) done(`/api/workspaces/${W}/members/remove`, { user: m.id }); };
  const remove = async (m) => {
    setErr('');
    const r = await postJson(`/api/workspaces/${W}/members/remove`, { user: m.id });
    if (!r.ok) return setErr(r.b.message || r.b.error || 'That did not work.');
    const at = members.findIndex((x) => x.id === m.id);
    setMembers((l) => l.filter((x) => x.id !== m.id));
    undo(`${m.name} removed from the workspace`, async () => {
      const back = await postJson(`/api/workspaces/${W}/members/restore`, { user: m.id, role: m.role });
      if (!back.ok) return setErr(back.b.message || back.b.error || 'That did not work.');
      setMembers((l) => (l.some((x) => x.id === m.id) ? l : [...l.slice(0, at), m, ...l.slice(at)]));
    });
  };
  const person = (m) => (
    <li key={m.id}><b>{m.name}</b>{m.id === who.id ? <>{' '}<small>(you)</small></> : null}{' '}<span className="badge">{m.role}</span>
      {admin || m.id === who.id ? <>{' '}<button onClick={() => (m.id === who.id ? leave(m) : remove(m))}>{m.id === who.id ? 'Leave' : 'Remove'}</button></> : null}
      {admin && m.id !== who.id ? <>{' '}<button onClick={() => done(`/api/workspaces/${W}/members`, { user: m.id, role: m.role === 'admin' ? 'member' : 'admin' })}>{`Make ${m.role === 'admin' ? 'member' : 'admin'}`}</button></> : null}</li>
  );
  return (
    <>
      <Header who={who} theme={theme} />
      <main><p id="err" className="bad" role="alert">{err}</p>
        <Invitations invitations={invitations} setErr={setErr} />
        {!current ? <p>You are not in a workspace.</p> : <>
          {list.length > 1 ? <p className="row">{list.map((w, i) => <span key={w.id}>{i ? ' · ' : ''}<a href={`/workspaces?w=${encodeURIComponent(w.id)}`}>{current.id === w.id ? <b>{w.name}</b> : w.name}</a></span>)}</p> : null}
          <h2>{current.name}</h2>
          <ul className="list">{members.map(person)}{current.invites.map((i) => <li key={`i${i.id}`}>{i.email}{' '}<span className="badge">{`invited as ${i.role}`}</span>{' '}<button onClick={() => done(`/api/workspaces/${W}/members/remove`, { invite: Number(i.id) })}>Cancel</button></li>)}</ul>
          {admin ? <><h3>Add someone</h3>
            <form className="row" onSubmit={(ev) => { ev.preventDefault(); done(`/api/workspaces/${W}/members`, { user: email, role }); }}><input id="email" type="email" required placeholder="Email address" aria-label="Email address" value={email} onChange={(ev) => setEmail(ev.target.value)} /><select id="role" aria-label="Role" value={role} onChange={(ev) => setRole(ev.target.value)}><option>member</option><option>admin</option></select><button className="primary">Add</button></form>
            <p><small>{mode === 'multi' ? 'No email is sent. They see the invitation in the app when they sign in with this address, and join once they accept.' : 'No email is sent. They see the invitation in the app, and the role applies once they accept.'}</small></p>
            <h3>Settings</h3>
            <form onSubmit={(ev) => { ev.preventDefault(); done(`/api/workspaces/${W}`, { name, ...(mode === 'multi' ? { joinDomain: domain } : {}) }); }}>
              <p><label>Name <input id="name" maxLength={80} required value={name} onChange={(ev) => setName(ev.target.value)} /></label></p>
              {mode === 'multi' ? <p><label>Anyone with an address at this domain may accept an invitation to join (empty: invitation only) <input id="domain" placeholder="acme.com" value={domain} onChange={(ev) => setDomain(ev.target.value)} /></label></p> : null}
              <p><button>Save</button></p></form></> : null}</>}
        {mode === 'multi' ? <><h3>New workspace</h3>
          <form className="row" onSubmit={async (ev) => { ev.preventDefault(); const r = await postJson('/api/workspaces', { name: nw }); if (r.ok) location.href = `/workspaces?w=${r.b.id}`; else setErr(r.b.message || r.b.error || 'That did not work.'); }}><input id="nw" maxLength={80} required placeholder="Name" aria-label="Workspace name" value={nw} onChange={(ev) => setNw(ev.target.value)} /><button>Create</button></form></> : null}
      </main>
    </>
  );
}
