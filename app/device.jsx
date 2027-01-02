import { Answer } from './small.jsx';
import { useEffect, useState } from 'react';
import { Header } from './shell.jsx';
import { dayText } from '../src/shared.js';

const ORDINARY = (me) => <p>An ordinary terminal will act as <b>{me}</b>. It may do what you may do, except accepting or rejecting proposals, resolving comments, approving a sign-in, making tokens, setting a password, deleting a page and deleting your account: those stay in the browser.</p>;

/** Approve a terminal that ran `pherc login`. */
export function Device({ who, theme, ends = 0 }) {
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  const [agent, setAgent] = useState(null);
  const me = who.name;
  async function look(c = code) {
    c = c.trim(); if (!c) return;
    const a = await fetch(`/api/auth/device?user_code=${encodeURIComponent(c)}`);
    const b = await a.json().catch(() => ({}));
    if (!a.ok) { setMsg(b.error_description || b.message || 'That code did not work.'); return; }
    setMsg(''); const m = /^agent:(.+)$/.exec(b.scope || '');
    setAgent(m ? m[1] : null);
  }
  async function go(what) {
    const c = code.trim(); if (!c) return false;
    const a = await fetch(`/api/auth/device?user_code=${encodeURIComponent(c)}`);
    let b = await a.json().catch(() => ({}));
    if (a.ok) {
      const r = await fetch(`/api/auth/device/${what}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userCode: c }) });
      b = await r.json().catch(() => ({}));
      if (r.ok) { setMsg(what === 'approve' ? 'Connected. You can go back to the terminal.' : 'Denied.'); return true; }
    }
    setMsg(b.error_description || b.message || 'That code did not work.');
    return false;
  }
  useEffect(() => { const c = new URLSearchParams(location.search).get('user_code') || ''; if (c) { setCode(c); look(c); } }, []);
  return (
    <>
      <Header who={who} theme={theme} />
      <main className="mid"><h2>Connect a terminal</h2>
        <p>Enter the code shown by <code>pherc login</code>.</p>
        <p><input id="code" className="code" autoComplete="off" value={code} onChange={(ev) => setCode(ev.target.value)} onBlur={() => look()} onKeyDown={(ev) => { if (ev.key === 'Enter') look(); }} /></p>
        <div id="what" data-me={me}>{agent
          ? <><p><b>{agent}</b> is an agent. It will act for <b>{me}</b> and show as <b>{`${agent} (agent), for ${me}`}</b>.</p><p>It may read what you can read, comment and reply, propose changes, create pages, and change a page directly only while nobody else can see it.</p><p>It may never accept or reject proposals, resolve comments, share a page, change who has access, delete anything, manage a workspace or approve another sign-in.</p></>
          : ORDINARY(me)}</div>
        <p id="ends">{`This sign-in is a token that ends on ${dayText(ends)} and is not renewed by use. You can see it, and revoke it at any time, under Account.`}</p>
        <p className="warn">Only approve a code you requested yourself.</p>
        <p><Answer className="primary" answer="Approved" onPress={() => go('approve')}>Approve</Answer>{' '}<button onClick={() => go('deny')}>Deny</button></p><p id="msg" role="status">{msg}</p></main>
    </>
  );
}
