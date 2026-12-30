import { useEffect, useState } from 'react';
import { dayText } from '../src/shared.js';
import { Header, ThemeMenu, postJson } from './shell.jsx';

const when = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'never');
const KIND = { read: 'read only', agent: 'agent', full: 'full (pherc)' };

/** The terminals and tokens this person holds: each row can be revoked, and a read-only or agent token can be made here. A full one comes only from pherc login. */
function Tokens({ onError }) {
  const [list, setList] = useState(null);
  const [fresh, setFresh] = useState(true);
  const [name, setName] = useState('');
  const [kind, setKind] = useState('read');
  const [days, setDays] = useState(30);
  const [password, setPassword] = useState('');
  const [secret, setSecret] = useState(null);
  const [max, setMax] = useState(90);
  const load = async () => {
    // Firefox and WebKit reject this read when the person leaves the page before it answers (Chrome drops it with the page): the list then stays as it was.
    const r = await fetch('/api/tokens').catch(() => null); if (!r) return;
    const b = await r.json().catch(() => ({}));
    if (r.ok) { setList(b.tokens); setFresh(b.fresh || !b.hasPassword); setMax(b.days?.max ?? 90); }
  };
  useEffect(() => { load(); }, []);
  async function make(ev) {
    ev.preventDefault(); onError(''); setSecret(null);
    const r = await postJson('/api/tokens', { name, kind, days: Number(days), ...(password ? { password } : {}) });
    if (!r.ok) { if (r.b.needPassword) setFresh(false); return onError(r.b.message || r.b.error || 'Could not make the token.'); }
    setSecret({ value: r.b.secret, name: r.b.token.name, ends: r.b.token.ends }); setName(''); setPassword(''); load();
  }
  async function revoke(id) { onError(''); const r = await postJson(`/api/tokens/${id}/revoke`, {}); if (!r.ok) onError(r.b.error || 'Could not revoke it.'); load(); }
  async function revokeAll() { onError(''); await postJson('/api/tokens/revoke-all', {}); setSecret(null); load(); }
  return (
    <section id="tokens"><h3>Terminals and tokens</h3>
      <p><small>A token lets pherc or an agent act for you until its end date. It is not renewed by use. Revoke one and it stops at once.</small></p>
      {list === null ? <p>Loading…</p> : list.length === 0 ? <p id="no-tokens">You hold no tokens.</p> : <>
        <table className="tokens" style={{ width: '100%', fontSize: '0.85em' }}><thead><tr><th>Name</th><th>Kind</th><th>Ends</th><th>Last used</th><th /></tr></thead><tbody>
          {list.map((t) => <tr key={t.id} data-token={t.name}><td>{t.name} <small>…{t.last4}</small><br /><small title={`made ${when(t.created)}`}>{t.madeBy}</small></td><td>{KIND[t.kind]}</td><td style={{ whiteSpace: 'nowrap' }}>{dayText(t.ends)}</td>
            <td>{t.lastUsed ? <>{when(t.lastUsed)}<br /><small>{t.lastAddress}</small></> : 'never'}</td>
            <td><button onClick={() => revoke(t.id)} aria-label={`Revoke ${t.name}`}>Revoke</button></td></tr>)}</tbody></table>
        <p><button className="danger" onClick={revokeAll}>Revoke all</button></p></>}
      {secret ? <div id="new-token" role="status"><p>Copy this token now: it is shown once and cannot be read again. It ends on {dayText(secret.ends)}.</p><p><code id="secret">{secret.value}</code></p></div> : null}
      <h4>Make a token</h4>
      <form onSubmit={make}>
        <p><label>Name <input id="token-name" required maxLength={40} value={name} onChange={(ev) => setName(ev.target.value)} /></label>{' '}
          <label>Kind <select id="token-kind" value={kind} onChange={(ev) => setKind(ev.target.value)}><option value="read">Read only</option><option value="agent">Agent (the name is the agent's)</option></select></label>{' '}
          <label>Days <input id="token-days" type="number" min="1" max={max} value={days} onChange={(ev) => setDays(ev.target.value)} /></label></p>
        {!fresh ? <p><label>Your password <input id="token-password" type="password" autoComplete="current-password" required value={password} onChange={(ev) => setPassword(ev.target.value)} /></label> <small>You signed in over an hour ago.</small></p> : null}
        <p><button className="primary">Make token</button> <small>A full token comes only from <code>pherc login</code>.</small></p>
      </form></section>
  );
}

const SHOWS = [['first', 'First name'], ['full', 'Full name (first, then last)'], ['username', 'Username']];

/** How others read this person everywhere: header, comments, history, proposals, people lists and notices. Nothing changes until it is saved. */
function YourName({ fields }) {
  const [first, setFirst] = useState(fields.first ?? '');
  const [last, setLast] = useState(fields.last ?? '');
  const [username, setUsername] = useState(fields.username ?? '');
  const [show, setShow] = useState(fields.show ?? '');
  const [bad, setBad] = useState('');
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  useEffect(() => { if (sessionStorage.getItem('name-saved')) { sessionStorage.removeItem('name-saved'); setOk('Your name is saved.'); } }, []);
  async function save(ev) {
    ev.preventDefault(); setErr(''); setOk(''); setBad('');
    const r = await postJson('/api/account/name', { first, last, username, show });
    if (!r.ok) { setBad(r.b.field ?? ''); return setErr(r.b.message || r.b.error || 'Could not save your name.'); }
    // The header reads the name from the server's copy of the session, so the page loads again to show the saved one.
    sessionStorage.setItem('name-saved', '1'); location.reload();
  }
  const flag = (f) => (bad === f ? { 'aria-invalid': true } : {});
  return (
    <section id="your-name"><h3>Your name</h3>
      <p><small>Other people see only the form you pick below, never the other two. Your email address stays hidden from them, except from the owner of a document you are in.</small></p>
      <form onSubmit={save}>
        <p><label>First name <input id="first-name" autoComplete="given-name" maxLength={40} value={first} onChange={(ev) => setFirst(ev.target.value)} {...flag('first')} /></label></p>
        <p><label>Last name <input id="last-name" autoComplete="family-name" maxLength={40} value={last} onChange={(ev) => setLast(ev.target.value)} {...flag('last')} /></label></p>
        <p><label>Username <input id="username" autoComplete="username" maxLength={30} spellCheck={false} autoCapitalize="none" value={username} onChange={(ev) => setUsername(ev.target.value)} {...flag('username')} /></label><br />
          <small>3 to 30 of a to z, 0 to 9, dot, dash and underscore. It is not used to sign in.</small></p>
        <fieldset><legend>Show my name as</legend>
          {SHOWS.map(([v, label]) => <label key={v} className="choice"><input type="radio" name="show" value={v} checked={show === v} onChange={() => setShow(v)} />{label}</label>)}
        </fieldset>
        <p><button className="primary" id="save-name">Save my name</button></p>
        <p id="name-err" className="bad" role="alert">{err}</p><p id="name-ok" role="status">{ok}</p>
      </form></section>
  );
}

export function Account({ who, theme, nameFields = null, password = false, hasPassword = false, link = false, deletable = false, tokens = false }) {
  const [err, setErr] = useState('');
  const [ok, setOk] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  async function save(ev) {
    ev.preventDefault(); setErr('');
    const r = await postJson('/api/account/password', { password: next, current: hasPassword ? current : '' });
    if (!r.ok) return setErr(r.b.message || r.b.error || 'Could not save it.');
    setOk('Saved.'); setCurrent(''); setNext('');
  }
  async function mail() {
    setErr('');
    const r = await postJson('/api/account/password-link', {});
    if (r.ok) setOk('Check your mail: the link works once, for 30 minutes.'); else setErr(r.b.message || r.b.error || 'Could not send the link.');
  }
  async function erase(ev) {
    ev.preventDefault(); setErr('');
    const r = await postJson('/api/account/delete', { confirm });
    if (r.ok) location.href = '/login'; else setErr(r.b.error || 'Could not delete the account.');
  }
  return (
    <>
      <Header who={who} theme={theme} />
      <main className="mid"><h2>Your account</h2><p>{who.name}<br /><small>{who.email ?? ''}</small></p>
        {nameFields ? <YourName fields={nameFields} /> : null}
        <h3>Theme</h3><p><label>Look of the pages in this browser <ThemeMenu theme={theme} /></label></p>
        {password ? <><h3>{hasPassword ? 'Change your password' : 'Set a password'}</h3>
          {!hasPassword && link
            ? <><p>You have no password yet. We email you a link that opens a page where you choose one.</p><p><button className="primary" onClick={mail}>Email me the link</button></p></>
            : <><form onSubmit={save}>
              {hasPassword ? <p><label>Current password <input id="current" type="password" autoComplete="current-password" required value={current} onChange={(ev) => setCurrent(ev.target.value)} /></label></p> : null}
              <p><label>New password (15 to 128 characters) <input id="password" type="password" autoComplete="new-password" minLength={15} maxLength={128} required value={next} onChange={(ev) => setNext(ev.target.value)} /></label></p>
              <p><button className="primary">Save</button></p></form>
              {hasPassword && link ? <p><small>Your other browser sessions end. Forgot it? <button type="button" onClick={mail}>Email me a link</button> to choose a new one.</small></p> : null}</>}</> : null}
        {tokens ? <Tokens onError={setErr} /> : null}
        {deletable ? <><h3>Delete my account</h3>
          <form onSubmit={erase}><p><small>{`This signs you out everywhere and removes you from every shared document. Documents only you own are deleted: they disappear for everyone, though whoever runs this server can still bring them back until they are erased for good, on request or to free space. A coded form of your address is kept beside them until then, so that a request to erase them can be answered. Your name in other people's history is replaced by a made-up one. Type ${who.email ?? who.name} to confirm.`}</small></p>
            <p><input id="confirm" autoComplete="off" aria-label="Your email address" required value={confirm} onChange={(ev) => setConfirm(ev.target.value)} /></p>
            <p><button className="danger">Delete my account</button></p></form></> : null}
        <p id="err" className="bad" role="alert">{err}</p><p id="ok" role="status">{ok}</p></main>
    </>
  );
}
