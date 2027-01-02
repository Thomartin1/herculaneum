// Deleting a page, asked the same way wherever an owner finds it: the viewer's Manage tab, the header's page menu and a Home tile's menu.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m } from 'motion/react';
import { enter, leave, REST } from './motion.js';

/** Sends the delete. Answers an error message, or goes Home, where the page is gone from every list. */
export async function deleteDocument(id, title) {
  const r = await fetch(`/api/docs/${id}/delete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) });
  const b = await r.json().catch(() => ({}));
  if (r.status === 401) { location.href = '/login'; return ''; }
  if (r.status !== 200) return b.message || b.error || 'That did not work.';
  location.href = '/';
  return '';
}

export function DeleteCard({ title, onDelete }) {
  const [t, setT] = useState(''), [err, setErr] = useState('');
  // The button fills with the share of the title typed so far and arms at all of it; the server still checks the title.
  let hit = 0; while (hit < t.length && hit < title.length && t[hit] === title[hit]) hit++;
  const armed = t === title && title !== '', share = armed ? 1 : Math.min(hit / Math.max(1, title.length), 0.98);
  return (
    <div className="card"><b>Delete this document</b><p><small>It disappears for everyone and its read-only link stops working. Whoever runs this server can bring it back until it is erased for good, on request or to free space. To confirm, type its title:</small></p>
      <form onSubmit={async (ev) => { ev.preventDefault(); setErr(await onDelete(t)); }}><p><input id="dt" autoComplete="off" aria-label="Document title" placeholder={title} value={t} onChange={(ev) => setT(ev.target.value)} /></p><p><button className={armed ? 'danger delete armed' : 'danger delete'}><m.i className="fill" aria-hidden="true" initial={false} animate={{ scaleX: share }} /><span>Delete document</span></button><span className="sr" role="status">{armed ? 'Delete is ready' : ''}</span></p><p id="dterr" className="bad" role="alert">{err}</p></form></div>
  );
}

const FOCUSABLE = 'button:not([disabled]),input:not([disabled])';

/** The Delete card in a dialog. Escape, Cancel and a press on the backdrop close it. */
export function DeleteDialog({ id, title, close }) {
  const box = useRef(null), from = useRef(document.activeElement);
  useEffect(() => {
    box.current.querySelector('#dt').focus();
    const opener = from.current;
    return () => { if (opener && opener.isConnected) opener.focus(); };
  }, []);
  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') { ev.stopPropagation(); close(); return; }
    if (ev.key !== 'Tab') return;
    const f = [...box.current.querySelectorAll(FOCUSABLE)]; ev.preventDefault();
    const at = f.indexOf(document.activeElement);
    f[(at + (ev.shiftKey ? -1 : 1) + f.length) % f.length].focus();
  };
  return (
    <m.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(ev) => { if (ev.target === ev.currentTarget) close(); }}>
      <m.div role="dialog" aria-modal="true" aria-label="Delete this document" className="dialog" ref={box} onKeyDown={onKeyDown} initial={{ ...enter(0, 1), scale: 0.97 }} animate={{ ...REST, scale: 1 }} exit={{ ...leave(0, 1), scale: 0.98 }}>
        <DeleteCard title={title} onDelete={(t) => deleteDocument(id, t)} />
        <p className="dbtn"><button onClick={close}>Cancel</button></p>
      </m.div>
    </m.div>
  );
}

/** A ⋯ button and its one-item menu, for the header and for a Home tile. Choosing the item opens the dialog. */
export function DeleteMenu({ id, title, label, item, className }) {
  const [menu, setMenu] = useState(false), [dlg, setDlg] = useState(false);
  const wrap = useRef(null), btn = useRef(null);
  useEffect(() => {
    if (!menu) return;
    const away = (ev) => { if (wrap.current && !wrap.current.contains(ev.target)) setMenu(false); };
    document.addEventListener('pointerdown', away); wrap.current.querySelector('[role=menuitem]').focus();
    return () => document.removeEventListener('pointerdown', away);
  }, [menu]);
  const onKey = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); setMenu(false); btn.current.focus(); } else if (ev.key === 'Tab') setMenu(false); };
  return (
    <span className={`thmwrap pgmenu ${className || ''}`} ref={wrap}>
      <button ref={btn} className="pgbtn" aria-haspopup="menu" aria-expanded={menu} aria-label={label} title={label} onClick={() => setMenu((v) => !v)}>⋯</button>
      {menu ? <div className="thmmenu" role="menu" onKeyDown={onKey}><button role="menuitem" onClick={() => { setMenu(false); setDlg(true); }}>{item}</button></div> : null}
      {/* In the body: a tile's layout transform would make a fixed backdrop fill the tile instead of the screen. */}
      {typeof document !== 'undefined' ? createPortal(<AnimatePresence>{dlg ? <DeleteDialog id={id} title={title} close={() => setDlg(false)} /> : null}</AnimatePresence>, document.body) : null}
    </span>
  );
}
