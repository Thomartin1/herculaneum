import { Fragment, ViewTransition, useEffect, useRef, useState } from 'react';
import { m } from 'motion/react';
import { Header, post } from './shell.jsx';
import { Invitations } from './workspaces.jsx';
import { useNav } from './nav.js';
import { prepare } from './prefetch.js';
import { tileKey, tileRules } from './colour.js';
import { Roll } from './small.jsx';
import { DeleteMenu } from './delete.jsx';

const commentLink = (n) => `/d/${encodeURIComponent(n.docId)}${n.ref && ['mention', 'reply', 'comment'].includes(n.kind) ? `?c=${encodeURIComponent(n.ref)}` : ''}`;
const NOTE = {
  mention: (a, t) => `${a} tagged you in ${t}`, reply: (a, t) => `${a} replied in ${t}`, comment: (a, t) => `${a} commented on ${t}`,
  proposal: (a, t) => `${a} proposed an edit to ${t}`, share: (a, t) => `${a} shared ${t} with you`,
};
const day = (at) => (at ? new Date(at).toISOString().slice(0, 10) : '');
const MAXB = 5 * 1024 * 1024, MAXN = 20;
const KIND = { script: 'script', style: 'stylesheet', image: 'image', other: 'other resource' };

/** A document as a tile in its own colour. Hovering or focusing it prepares the viewer; pressing it grows the tile into the viewer (React's ViewTransition), and a modified click or a failure falls back to the plain link. */
function Tile({ d, wsName }) {
  const { openDoc } = useNav();
  const go = (ev) => { if (!openDoc || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return; ev.preventDefault(); openDoc(d.id); };
  return (
    <m.li layout="position" layoutId={`tile-${d.id}`} initial={false}><ViewTransition name={`doc-${d.id}`} default="none" share="herc-morph">
      <a className="tile" href={`/d/${d.id}`} data-tile={tileKey(d.bg) || undefined} onClick={go} onPointerEnter={() => prepare(d.id)} onFocus={() => prepare(d.id)}>
        <b>{d.title}</b>{d.via === 'company' ? <span className="badge">shared with everyone</span> : null}
        <small>{`${wsName.size > 1 && wsName.has(d.workspace) ? `${wsName.get(d.workspace)} · ` : ''}${d.role} · rev ${d.rev}${d.updatedAt ? ` · updated ${day(d.updatedAt)}` : ''}`}</small>
        {d.snippet ? <small className="snip">{d.snippet}</small> : null}</a></ViewTransition>
      {d.role === 'owner' ? <DeleteMenu id={d.id} title={d.title} label={`Menu for ${d.title}`} item="Delete…" className="tilemenu" /> : null}</m.li>
  );
}

function Documents({ docs, q, wsName }) {
  const list = (ds) => <ul className="tiles">{ds.map((d) => <Tile key={d.id} d={d} wsName={wsName} />)}</ul>;
  if (q) {
    return <><h2>{`${docs.length} ${docs.length === 1 ? 'result' : 'results'} for “${q}”`}</h2><p><a href="/">Show all documents</a></p>{docs.length ? list(docs) : <p>Nothing matches. Search looks at titles and at the text of documents you can open.</p>}</>;
  }
  if (!docs.length) return <><h2>Documents</h2><p>No documents yet. Upload a page below, start from a template, push one with <code>pherc push file.html</code>, or ask someone to share theirs with you.</p></>;
  const groups = new Map();
  for (const d of docs) { const k = d.collection || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(d); }
  const named = [...groups.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
  return <><h2>Documents</h2>{named.map((k) => <Fragment key={k}><h3>{k}</h3>{list(groups.get(k))}</Fragment>)}{groups.has('') ? <>{named.length ? <h3>Not in a collection</h3> : null}{list(groups.get(''))}</> : null}</>;
}

function Inbox({ notifications, setErr }) {
  const allRead = async () => { const r = await post('/api/notifications/read', {}); if (r.ok) location.reload(); else setErr('Could not mark them as read.'); };
  return (
    <section><div className="row"><h2 className="grow">For you</h2><button id="allread" onClick={allRead}>Mark all read</button></div>
      <ul className="list">{notifications.map((n, i) => <li key={i}><a href={commentLink(n)}>{(NOTE[n.kind] ?? ((a, t) => `${a}: ${t}`))(n.actorName, n.title)}</a>{' '}<small>{day(n.at)}</small></li>)}</ul></section>
  );
}

function Upload({ workspaces }) {
  const [results, setResults] = useState([]);
  const [over, setOver] = useState(false);
  const [batch, setBatch] = useState(null);
  const [ws, setWs] = useState(workspaces[0]?.id ?? '');
  const input = useRef(null);
  let n = 0;
  const patch = (key, v) => setResults((r) => r.map((x) => (x.key === key ? { ...x, ...v } : x)));
  async function add(f, wsId) {
    const key = `${Date.now()}-${n++}-${Math.random()}`;
    setResults((r) => [...r, { key, cls: '', text: '' }]);
    const bad = (text) => patch(key, { cls: 'bad', text });
    if (!/\.html?$/i.test(f.name)) return bad(`${f.name} was not added: only .html and .htm files can be added.`);
    if (f.size > MAXB) return bad(`${f.name} was not added: it is larger than 5 MB.`);
    patch(key, { text: `Adding ${f.name}…` });
    let r, b = {};
    try { r = await post('/api/docs/upload', { filename: f.name, html: await f.text(), ...(wsId ? { workspace: wsId } : {}) }); b = await r.json().catch(() => ({})); } catch { r = null; }
    if (!r || !r.ok || !b.id) return bad(r ? (b.error || `${f.name} could not be added.`) : `${f.name} could not be sent. If it is close to 5 MB, it is too large.`);
    patch(key, { cls: '', text: '', done: { id: b.id, title: b.title, name: f.name, external: b.external, more: b.more } });
  }
  async function take(list) {
    const files = [...list];
    const some = files.slice(0, MAXN); setBatch({ done: 0, total: some.length });
    for (const f of some) { await add(f, workspaces.length > 1 ? ws : undefined); setBatch((b) => ({ ...b, done: b.done + 1 })); }
    if (files.length > MAXN) setResults((r) => [...r, { key: `more-${Date.now()}`, cls: 'bad', text: `${files.length - MAXN} more files were not added: at most ${MAXN} at a time.` }]);
  }
  return (
    <section id="upload"><h2>Upload a page</h2>
      <div id="drop" className={over ? 'drop over' : 'drop'} onDragOver={(ev) => { ev.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={async (ev) => { ev.preventDefault(); setOver(false); await take(ev.dataTransfer.files); }}>
        <p>Drop HTML files here, or <button type="button" id="pick" onClick={() => input.current.click()}>choose files</button></p><small>One or several .html files, up to 5 MB each. Each becomes a private document.</small>
        {workspaces.length > 1 ? <p><label>Add to <select id="upws" aria-label="Workspace for uploads" value={ws} onChange={(ev) => setWs(ev.target.value)}>{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label></p> : null}
        <input id="files" type="file" multiple accept=".html,.htm,text/html" hidden aria-label="HTML files to upload" ref={input} onChange={async (ev) => { const l = [...ev.target.files]; ev.target.value = ''; await take(l); }} />
      </div>
      {batch && batch.total > 1 ? <p id="upcount" role="status"><Roll value={batch.done} />{' of '}<Roll value={batch.total} />{' uploaded'}</p> : null}
      <ul id="upres" className="list" aria-live="polite">{results.map((x) => (
        <li key={x.key} className={x.cls}>{x.done ? <><a href={`/d/${x.done.id}`}>{x.done.title}</a>{` added from ${x.done.name}`}<Warning done={x.done} /></> : x.text}</li>
      ))}</ul></section>
  );
}

function Warning({ done }) {
  const kinds = Object.keys(KIND).filter((k) => done.external && done.external[k] && done.external[k].length);
  if (!kinds.length) return null;
  return (
    <div className="warn">This page loads files from outside, which will not run in the viewer. It shows what it does without them:
      <ul>{kinds.flatMap((k) => done.external[k].map((u) => <li key={`${k}${u}`}>{`${KIND[k]}: ${u}`}</li>))}{done.more ? <li>{`and ${done.more} more`}</li> : null}</ul></div>
  );
}

function Create({ templates, workspaces, setErr }) {
  const [title, setTitle] = useState('');
  const [tpl, setTpl] = useState(templates[0]?.id ?? '');
  const [ws, setWs] = useState(workspaces[0]?.id ?? '');
  async function submit(ev) {
    ev.preventDefault();
    const r = await post('/api/docs', { ...(workspaces.length > 1 ? { workspace: ws } : {}), template: tpl, title: title.trim() || 'Untitled' });
    const b = await r.json().catch(() => ({}));
    if (r.ok && b.id) location.href = `/d/${b.id}`; else setErr(b.error || 'Could not create the document.');
  }
  return (
    <section><h2>New from template</h2>
      <form id="new" className="row" onSubmit={submit}><input id="nt" required maxLength={200} placeholder="Title" aria-label="Title" value={title} onChange={(ev) => setTitle(ev.target.value)} />
        <select id="tpl" aria-label="Template" value={tpl} onChange={(ev) => setTpl(ev.target.value)}>{templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</select>
        {workspaces.length > 1 ? <select id="ws" aria-label="Workspace" value={ws} onChange={(ev) => setWs(ev.target.value)}>{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select> : null}
        <button className="primary">Create</button></form></section>
  );
}

const LegalLinks = () => <p><small><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/legal">Legal notice</a></small></p>;

export function Home({ docs: first = [], q: askedFirst = '', templates = [], notifications = [], workspaces = [], invitations = [], who, theme, legal = false }) {
  const [err, setErr] = useState('');
  const [found, setFound] = useState({ docs: first, q: askedFirst });
  const [pending, setPending] = useState(false);
  const [text, setText] = useState(askedFirst);
  const seq = useRef(0), later = useRef(0);
  const { docs, q } = found;
  // Search runs in the page: the results already shown dim while the server works, then the new ones take their places. The server's own page answers, so what a
  // tile shows is what the form would have shown. If anything fails, the form is sent the old way.
  const search = async (value) => {
    const n = ++seq.current; setPending(true);
    try {
      const r = await fetch(`/?q=${encodeURIComponent(value)}`, { headers: { accept: 'text/html' }, credentials: 'same-origin' });
      const props = /<script type="application\/json" id="herc-props">([^]*?)<\/script>/.exec(await r.text());
      if (!r.ok || !props) throw new Error('no page');
      const got = JSON.parse(props[1]);
      if (n !== seq.current) return;
      setFound({ docs: got.docs || [], q: got.q || '' }); // not a transition: React would pair each tile's view-transition name and morph it on top of Motion's slide
      history.replaceState(history.state, '', value ? `/?q=${encodeURIComponent(value)}` : '/');
    } catch { if (n === seq.current) location.href = `/?q=${encodeURIComponent(value)}`; }
    finally { if (n === seq.current) setPending(false); }
  };
  useEffect(() => () => { clearTimeout(later.current); seq.current++; }, []);
  const wsName = new Map(workspaces.map((w) => [w.id, w.name]));
  return (
    <>
      <Header who={who} theme={theme} back={false} />
      <main>
        <form action="/" method="get" role="search" className="row" onSubmit={(ev) => { ev.preventDefault(); clearTimeout(later.current); search(text.trim()); }}><input type="search" name="q" value={text} onChange={(ev) => { setText(ev.target.value); clearTimeout(later.current); later.current = setTimeout(() => search(ev.target.value.trim()), 350); }} placeholder="Search documents" aria-label="Search documents" /><button>Search</button></form>
        <p id="err" className="bad" role="alert">{err}</p>
        {!q ? <Invitations invitations={invitations} setErr={setErr} /> : null}
        {!q && notifications.length ? <Inbox notifications={notifications} setErr={setErr} /> : null}
        <style>{tileRules(docs.map((d) => d.bg))}</style>
        <m.div id="results" aria-busy={pending} animate={{ opacity: pending ? 0.45 : 1 }}><Documents docs={docs} q={q} wsName={wsName} /></m.div>
        {!q ? <Upload workspaces={workspaces} /> : null}
        {!q && templates.length ? <Create templates={templates} workspaces={workspaces} setErr={setErr} /> : null}
        {legal ? <LegalLinks /> : null}
      </main>
    </>
  );
}
