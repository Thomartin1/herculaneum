import { useState } from 'react';
import { Header, ThemeMenu, postJson } from './shell.jsx';

export function Account({ who, theme, password = false, hasPassword = false, link = false, deletable = false }) {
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
        <h3>Theme</h3><p><label>Look of the pages in this browser <ThemeMenu theme={theme} /></label></p>
        {password ? <><h3>{hasPassword ? 'Change your password' : 'Set a password'}</h3>
          {!hasPassword && link
            ? <><p>You have no password yet. We email you a link that opens a page where you choose one.</p><p><button className="primary" onClick={mail}>Email me the link</button></p></>
            : <><form onSubmit={save}>
              {hasPassword ? <p><label>Current password <input id="current" type="password" autoComplete="current-password" required value={current} onChange={(ev) => setCurrent(ev.target.value)} /></label></p> : null}
              <p><label>New password (15 to 128 characters) <input id="password" type="password" autoComplete="new-password" minLength={15} maxLength={128} required value={next} onChange={(ev) => setNext(ev.target.value)} /></label></p>
              <p><button className="primary">Save</button></p></form>
              {hasPassword && link ? <p><small>Your other browser sessions end. Forgot it? <button type="button" onClick={mail}>Email me a link</button> to choose a new one.</small></p> : null}</>}</> : null}
        {deletable ? <><h3>Delete my account</h3>
          <form onSubmit={erase}><p><small>{`This signs you out everywhere and removes you from every shared document. Documents only you own are deleted: they disappear for everyone, though whoever runs this server can still bring them back until they are erased for good, on request or to free space. A coded form of your address is kept beside them until then, so that a request to erase them can be answered. Your name in other people's history is replaced by a made-up one. Type ${who.email ?? who.name} to confirm.`}</small></p>
            <p><input id="confirm" autoComplete="off" aria-label="Your email address" required value={confirm} onChange={(ev) => setConfirm(ev.target.value)} /></p>
            <p><button className="danger">Delete my account</button></p></form></> : null}
        <p id="err" className="bad" role="alert">{err}</p><p id="ok" role="status">{ok}</p></main>
    </>
  );
}
