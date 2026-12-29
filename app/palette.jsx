// The command palette, on Cmd+K (Ctrl+K elsewhere): documents, the open page's own commands (a viewer's tabs and focus mode), pages and themes.
// Built on Motion alone. Pages add their commands with useCommands; the palette reads them when it opens.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, m } from 'motion/react';
import { THEMES, THEME_NAMES } from '../src/shared.js';
import { enter, leave, REST } from './motion.js';
import { setTheme } from './reveal.js';

const Ctx = createContext({ open: () => {}, registry: { current: new Map() } });
export const usePalette = () => useContext(Ctx);

/** A page's commands: [{ id, label, hint?, run }]. They leave with the page. */
export function useCommands(name, items) {
  const { registry } = usePalette();
  useLayoutEffect(() => { registry.current.set(name, items); });
  useLayoutEffect(() => () => { registry.current.delete(name); }, [name, registry]);
}

const fold = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const rank = (label, q) => { const l = fold(label); if (!q) return 1; if (l.startsWith(q)) return 3; if (l.split(/\s+/).some((w) => w.startsWith(q))) return 2; return l.includes(q) ? 1 : 0; };

function Sheet({ close, registry }) {
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const [docs, setDocs] = useState(null);
  const input = useRef(null), from = useRef(document.activeElement), list = useRef(null);
  useEffect(() => {
    input.current.focus();
    const ctl = new AbortController();
    fetch('/api/docs', { signal: ctl.signal }).then((r) => (r.ok ? r.json() : [])).then((d) => setDocs(Array.isArray(d) ? d : [])).catch(() => {});
    const opener = from.current;
    return () => { ctl.abort(); if (opener && opener.isConnected) opener.focus(); };
  }, []);
  const items = useMemo(() => {
    const own = [...registry.current.values()].flat().map((c) => ({ group: 'This page', ...c }));
    const pages = [['Home', '/'], ['Account', '/account'], ['Workspaces', '/workspaces']].map(([label, href]) => ({ id: href, group: 'Go to', label, run: () => { location.href = href; } }));
    const themes = THEMES.map((t) => ({ id: `theme-${t}`, group: 'Theme', label: `Theme: ${THEME_NAMES[t]}`, run: () => setTheme(t, { x: innerWidth / 2, y: innerHeight / 3 }) }));
    const documents = (docs || []).map((d) => ({ id: `doc-${d.id}`, group: 'Documents', label: d.title, hint: d.id, run: () => { location.href = `/d/${d.id}`; } }));
    const query = fold(q.trim());
    return [...documents, ...own, ...pages, ...themes].map((x) => ({ ...x, score: rank(x.label, query) })).filter((x) => x.score).sort((a, b) => b.score - a.score).slice(0, 12);
  }, [q, docs, registry]);
  const run = (x) => { close(); x.run(); };
  const onKeyDown = (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); close(); }
    else if (ev.key === 'ArrowDown') { ev.preventDefault(); setAt((i) => (items.length ? (i + 1) % items.length : 0)); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); setAt((i) => (items.length ? (i - 1 + items.length) % items.length : 0)); }
    else if (ev.key === 'Enter' && items[at] && !ev.nativeEvent.isComposing) { ev.preventDefault(); run(items[at]); }
  };
  useEffect(() => { const x = list.current && list.current.children[at]; if (x && x.scrollIntoView) x.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <m.div className="scrim top" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(ev) => { if (ev.target === ev.currentTarget) close(); }}>
      <m.div role="dialog" aria-modal="true" aria-label="Command palette" className="palette" onKeyDown={onKeyDown} initial={{ ...enter(0, -1), scale: 0.98 }} animate={{ ...REST, scale: 1 }} exit={{ ...leave(0, -1), scale: 0.99 }}>
        {/* The box is not controlled (no value={q}): WebKit can hand the palette its document list inside the box's own input event, after the
            text has gone in; a controlled box would then be redrawn with the old empty search before React reads the event, and the text would be lost. */}
        <input ref={input} role="combobox" aria-expanded="true" aria-controls="pal-list" aria-activedescendant={items[at] ? `pal-${at}` : undefined} aria-label="Search documents and commands" placeholder="Open a document, or run a command" autoComplete="off" onChange={(ev) => { setQ(ev.target.value); setAt(0); }} />
        <div id="pal-list" role="listbox" ref={list} aria-label="Results">
          {items.map((x, i) => (
            <div key={x.id} id={`pal-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => run(x)} className="opt-row">
              {i === at ? <m.span layoutId="pal-mark" className="pal-mark" /> : null}
              <span className="pal-label">{x.label}</span><small>{x.hint || x.group}</small></div>
          ))}
          {items.length ? null : <p className="pal-none"><small>{docs ? 'Nothing matches.' : 'Looking…'}</small></p>}
        </div>
      </m.div>
    </m.div>
  );
}

export function Palette({ children }) {
  const [on, setOn] = useState(false);
  const registry = useRef(new Map());
  const open = useCallback(() => setOn(true), []);
  useEffect(() => {
    const f = (ev) => { if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && ev.key.toLowerCase() === 'k') { ev.preventDefault(); setOn((v) => !v); } };
    addEventListener('keydown', f); return () => removeEventListener('keydown', f);
  }, []);
  const value = useMemo(() => ({ open, registry }), [open]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <AnimatePresence>{on ? <Sheet key="palette" close={() => setOn(false)} registry={registry} /> : null}</AnimatePresence>
    </Ctx.Provider>
  );
}
