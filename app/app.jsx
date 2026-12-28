// The page that is showing. Opening a document from Home swaps Home for the viewer in the same page, inside a React transition, so React's ViewTransition
// can grow the tile into the viewer. Every other move between pages is an ordinary navigation, and Back after this one reloads, so Home is never stale.
import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Nav } from './nav.js';
import { Home } from './home.jsx';
import { Account } from './account.jsx';
import { Workspaces } from './workspaces.jsx';
import { Device } from './device.jsx';
import { Viewer } from './viewer.jsx';
import { look } from './prefetch.js';

const PAGES = { home: Home, account: Account, workspaces: Workspaces, device: Device, viewer: Viewer };

export function App({ page, ...props }) {
  const [route, setRoute] = useState({ page, props });
  const moved = useRef(false), busy = useRef(false);
  const openDoc = useCallback(async (id) => {
    if (busy.current) return; busy.current = true;
    try {
      let l; try { l = await look(id); } catch { l = null; }
      if (!l || l.status !== 200 || typeof l.body.title !== 'string') { location.href = `/d/${id}`; return; }
      const note = props.notifications || [];
      fetch('/api/notifications/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ doc: id }) }).catch(() => {});
      startTransition(() => {
        history.pushState({ herc: 1 }, '', `/d/${id}`); moved.current = true;
        setRoute({ page: 'viewer', props: { doc: { id, title: l.body.title, rev: l.body.rev }, who: props.who, theme: document.documentElement.dataset.theme || props.theme, unread: note.filter((n) => n.docId !== id).length, scriptNote: !!l.body.scripts, bg: l.body.bg } });
      });
    } finally { busy.current = false; }
  }, [props.who, props.theme, props.notifications]);
  useEffect(() => { const f = () => { if (moved.current) location.reload(); }; addEventListener('popstate', f); return () => removeEventListener('popstate', f); }, []);
  const nav = useMemo(() => ({ openDoc: route.page === 'home' ? openDoc : null }), [route.page, openDoc]);
  const Page = PAGES[route.page];
  return <Nav.Provider value={nav}><Page {...route.props} /></Nav.Provider>;
}
