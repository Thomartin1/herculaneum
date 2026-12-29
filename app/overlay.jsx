// In-page dialogs and short notices in place of the browser's alert, confirm and prompt. They run on Motion itself, with no library on top.
// A dialog asks through a promise, so a caller reads `if (!(await confirm('…'))) return;` where it used to read `if (!confirm('…')) return;`.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { enter, leave, REST, reduced } from './motion.js';

const Ctx = createContext(null);
export const useOverlays = () => useContext(Ctx);

const FOCUSABLE = 'button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),a[href]';

function Dialog({ d, close }) {
  const box = useRef(null), field = useRef(null), from = useRef(document.activeElement);
  const [text, setText] = useState('');
  useEffect(() => {
    (field.current || box.current.querySelector('.primary, button')).focus();
    const opener = from.current;
    return () => { if (opener && opener.isConnected) opener.focus(); };
  }, []);
  const answer = (ok) => close(d.kind === 'ask' ? (ok ? text : null) : ok);
  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') { ev.stopPropagation(); answer(false); return; }
    if (ev.key !== 'Tab') return;
    const f = [...box.current.querySelectorAll(FOCUSABLE)]; if (!f.length) return;
    // Moved by hand on every press: Safari's Tab skips buttons, so waiting for the last element would let focus walk out of the page's dialog.
    ev.preventDefault();
    const at = f.indexOf(document.activeElement);
    f[(at + (ev.shiftKey ? -1 : 1) + f.length) % f.length].focus();
  };
  return (
    <m.div className="scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(ev) => { if (ev.target === ev.currentTarget) answer(false); }}>
      <m.div role="dialog" aria-modal="true" aria-label={d.title} className="dialog" ref={box} onKeyDown={onKeyDown} initial={{ ...enter(0, 1), scale: 0.97 }} animate={{ ...REST, scale: 1 }} exit={{ ...leave(0, 1), scale: 0.98 }}>
        <p className="dmsg">{d.message}</p>
        {d.kind === 'ask' ? <p><input ref={field} aria-label={d.title} value={text} onChange={(ev) => setText(ev.target.value)} onKeyDown={(ev) => { if (ev.key === 'Enter' && !ev.nativeEvent.isComposing) { ev.preventDefault(); answer(true); } }} /></p> : null}
        <p className="dbtn">{d.kind === 'notice' ? null : <button onClick={() => answer(false)}>Cancel</button>}<button className={d.danger ? 'danger' : 'primary'} onClick={() => answer(true)}>{d.ok}</button></p>
      </m.div>
    </m.div>
  );
}

/** The bar drains over the time left to undo. With reduced motion there is no bar: the time left is said in words instead, once a second. */
function Drain({ ms }) {
  const calm = reduced();
  const [left, setLeft] = useState(Math.ceil(ms / 1000));
  useEffect(() => { if (!calm) return; const t = setInterval(() => setLeft((n) => Math.max(0, n - 1)), 1000); return () => clearInterval(t); }, [calm]);
  return calm ? <small className="count">{`${left} s left`}</small> : <m.i className="drain" aria-hidden="true" initial={{ scaleX: 1 }} animate={{ scaleX: 0 }} transition={{ duration: ms / 1000, ease: 'linear' }} />;
}

function Notices({ list, drop }) {
  return (
    <div className="notices" role="region" aria-label="Notices">
      <AnimatePresence initial={false}>{list.map((n) => (
        <m.div key={n.id} layout role={n.bad ? 'alert' : 'status'} className={n.bad ? 'notice bad' : 'notice'} initial={enter(1, 0)} animate={REST} exit={leave(1, 0)}>
          <span>{n.text}</span>
          {n.undo ? <><button className="undo" onClick={() => { drop(n.id); n.undo.run(); }}>Undo</button><Drain ms={n.undo.ms} /></> : <button aria-label="Dismiss" onClick={() => drop(n.id)}>×</button>}</m.div>
      ))}</AnimatePresence>
    </div>
  );
}

export function Overlays({ children }) {
  const [dialogs, setDialogs] = useState([]);
  const [notices, setNotices] = useState([]);
  const n = useRef(0);
  const ask = useCallback((d) => new Promise((resolve) => setDialogs((l) => [...l, { ...d, id: ++n.current, resolve }])), []);
  const close = (d, v) => { setDialogs((l) => l.filter((x) => x.id !== d.id)); d.resolve(v); };
  const drop = useCallback((id) => setNotices((l) => l.filter((x) => x.id !== id)), []);
  const api = useMemo(() => ({
    notify: (text, { bad = false } = {}) => { const id = ++n.current; setNotices((l) => [...l.slice(-3), { id, text, bad }]); setTimeout(() => drop(id), 7000); },
    /** The thing is already done; `run` takes it back if the person presses Undo within `ms`. */
    undo: (text, run, ms = 5000) => { const id = ++n.current; setNotices((l) => [...l.slice(-3), { id, text, undo: { run, ms } }]); setTimeout(() => drop(id), ms); },
    confirm: (message, { ok = 'OK', danger = false } = {}) => ask({ kind: 'confirm', title: 'Confirm', message, ok, danger }),
    prompt: (message, { ok = 'Send' } = {}) => ask({ kind: 'ask', title: message, message, ok }),
  }), [ask, drop]);
  const top = dialogs[dialogs.length - 1];
  return (
    <Ctx.Provider value={api}>
      {children}
      <Notices list={notices} drop={drop} />
      <AnimatePresence>{top ? <Dialog key={top.id} d={top} close={(v) => close(top, v)} /> : null}</AnimatePresence>
    </Ctx.Provider>
  );
}
