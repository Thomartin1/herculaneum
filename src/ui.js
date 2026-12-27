// Viewer. The document renders in an iframe with sandbox="allow-scripts" and NO allow-same-origin: in Chrome 152 and later its scripts
// (animations, charts) run, but in an opaque origin, so they cannot touch the app, its cookies or its API.
// The document's own policy header also blocks network access (connect/form/frame); WebRTC, dns-prefetch and preconnect are closed separately (below).
// The document is served from its own address (/frame/<id>, /s/<token>/frame) with its own policy header, so in Chrome 152 and later its inline scripts and
// handlers work as written (elsewhere they are refused). The app page that embeds it carries a policy whose frame-src is 'self': that is what stops a document's script or
// link from navigating its frame to an outside address, and the frame then shows a notice.
// The channels out of the frame are postMessage (which block was clicked, what text is selected) and, in Chrome 152 and later, nothing else once Connection-Allowlist is enforced.
// CSP does not govern WebRTC, dns-prefetch or preconnect; FRAME_CONNECTIONS below closes those in Chrome 152 and later. In every other
// browser the document's own scripts are turned off (sealedHeaderCsp) and its hint links removed.
import { parse, serializeOuter } from 'parse5';
import { assetUrl, THEMES } from './web.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const frameCsp = (scriptSrc) => `default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'`;
const FRAME_STYLE = '[data-b]:hover{outline:1px dashed #8a2f1d88;outline-offset:2px}.herc-hl{outline:2px solid #d97706!important;outline-offset:2px;background-image:linear-gradient(#fbbf2422,#fbbf2422)}';
// The only channel out of the frame: which block was clicked, and what to highlight.
const BRIDGE_JS = String.raw`(function(){function blk(n){while(n&&n.nodeType!==1)n=n.parentNode;return n&&n.closest&&n.closest("[data-b]")}
document.addEventListener("click",function(ev){var b=blk(ev.target);if(!b)return;var s=String(getSelection()||"").trim();parent.postMessage({herc:1,block:b.getAttribute("data-b"),quote:s.slice(0,300)},"*")},true);
addEventListener("message",function(ev){var d=ev.data||{};if(!d.herc)return;document.querySelectorAll(".herc-hl").forEach(function(x){x.classList.remove("herc-hl")});(d.mark||[]).forEach(function(id){var x=document.querySelector('[data-b="'+id+'"]');if(x){x.classList.add("herc-hl");if(d.scroll&&x.scrollIntoView)x.scrollIntoView({block:"center"})}})});})();`;

/** Chrome 152 and later enforce Connection-Allowlist, which is what closes WebRTC, dns-prefetch and preconnect for a document's own scripts.
 * Only a Chromium brand at that version in Sec-CH-UA counts; a request without the hint (plain HTTP away from localhost, any other browser) is sealed. */
export const chromeFamily = (headers) => Number(/(?:^|,)\s*"Chromium"\s*;\s*v="(\d+)/.exec(headers['sec-ch-ua'] || '')?.[1]) >= 152;
/** The Connection-Allowlist header of the document's own response: Chrome 152 and later then refuse every connection the document starts,
 * WebRTC (STUN/TURN), dns-prefetch and preconnect included, which CSP does not govern. Other browsers ignore it. */
export const FRAME_CONNECTIONS = '()';
// Elsewhere the document's own scripts do not run at all: script-src admits only the viewer's bridge, by a nonce chosen per response, so inline
// scripts, handler attributes and javascript: links are refused. A hash would also admit an external script whose integrity attribute carries it
// (CSP3), which would make every reader's browser contact the author's server. The read-only link frame has no bridge: script-src 'none'.
// sandbox allow-scripts stays for the bridge.
export const FRAME_CSP = frameCsp("'unsafe-inline'");
/** The policy header of the document's own response: sealed on every side, and framed only by this app. */
// sandbox gives the response an opaque origin even when it is opened as a page, not only inside the sandboxed iframe.
const frameHeader = (csp) => `${csp}; sandbox allow-scripts; frame-ancestors 'self'`;
export const FRAME_HEADER_CSP = frameHeader(FRAME_CSP);
export const sealedHeaderCsp = (nonce) => frameHeader(frameCsp(nonce ? `'nonce-${nonce}'` : "'none'"));
/** Every response of a document's own address depends on the browser: the policy differs. */
export const FRAME_VARY = 'Sec-CH-UA, User-Agent, Sec-Fetch-Dest';

const HINTS = new Set(['dns-prefetch', 'preconnect', 'prefetch', 'prerender', 'preload', 'modulepreload']);
const walk = (node, visit) => { for (const c of [...(node.childNodes || []), ...(node.content ? [node.content] : [])]) { if (visit(c) !== false) walk(c, visit); } };
/** The markup without the links that make a browser look up or connect to a host by itself, and without <noscript>: parse5 reads it as text
 * (scripting on, like the viewer's readers), while a reader with JavaScript off would parse that text as elements, so the two readings could differ. One filter per parent keeps it linear in the document. */
export function stripHintLinks(html) {
  const hint = (n) => n.tagName === 'noscript' || (n.tagName === 'link' && (n.attrs.find((a) => a.name === 'rel')?.value || '').toLowerCase().split(/\s+/).some((t) => HINTS.has(t)));
  const clean = (node) => {
    if (node.childNodes) { node.childNodes = node.childNodes.filter((c) => !hint(c)); node.childNodes.forEach(clean); }
    if (node.content) clean(node.content);
  };
  // The browser parses what we serialize, and parse5's serialize-then-parse is not stable for some form and math markup, which can turn style text
  // into a live link. Repeat until the output stops changing (a fixed point holds no hint link, since removing one always changes the text).
  let out = html;
  for (let round = 0; round < 5; round++) {
    const doc = parse(out);
    clean(doc);
    // parse5 writes a doctype as its name alone, which would turn a limited-quirks or quirks document into a standards-mode one: keep the text as written.
    const [from, to] = doctypeRange(out);
    const next = doc.childNodes.map((c) => (c.nodeName === '#documentType' && to ? out.slice(from, to) : serializeOuter(c))).join('');
    if (next === out) return out;
    out = next;
  }
  return '<p>This document could not be shown safely in this browser.</p>';
}
/** Whether a document carries anything that runs: a script element, an event handler attribute or a javascript: address. */
export function hasScripts(html) {
  if (!/<script|\son[a-z]+\s*=|javascript:/i.test(html)) return false;
  let found = false;
  walk(parse(html), (n) => {
    if (found) return false;
    if (n.tagName === 'script' || (n.attrs || []).some((a) => /^on/i.test(a.name) || /^\s*javascript:/i.test(a.value))) found = true;
  });
  return found;
}
const SCRIPT_NOTE = '<p class="scriptnote" id="scriptnote">This document has scripts. They run here only in Chrome-family browsers.</p>';

// A browser honours a doctype only before the first element: the frame's style goes after the document's doctype, or the document
// renders in quirks mode. Only whitespace and comments may come before a doctype. A plain scan, not a regular expression, so no input
// can make it slow. 0 when the document has no doctype: it then renders in quirks mode, as it does opened directly.
const afterDoctype = (html) => doctypeRange(html)[1];
function doctypeRange(html) {
  let i = 0;
  for (;;) {
    while (i < html.length && '\t\n\f\r '.includes(html[i])) i++;
    if (!html.startsWith('<!--', i)) break;
    // Searching from the comment's own dashes also ends the empty forms <!--> and <!--->, as the parser does.
    const end = html.indexOf('-->', i + 2);
    if (end < 0) return [0, 0];
    i = end + 3;
  }
  if (html.slice(i, i + 9).toLowerCase() !== '<!doctype') return [0, 0];
  // The first > ends a doctype, even inside its quoted identifiers.
  const end = html.indexOf('>', i + 9);
  return end < 0 ? [0, 0] : [i, end + 1];
}

/** The document as the frame shows it. `bridge` adds the viewer's click and highlight script (not on the read-only link page).
 * `sealed` is for browsers that do not enforce Connection-Allowlist: the hint links are taken out of the markup. */
export function renderFrame(html, { bridge = false, sealed = false, nonce = '' } = {}) {
  const doc = sealed ? stripHintLinks(html) : html;
  const at = afterDoctype(doc);
  return `${doc.slice(0, at)}<style>${FRAME_STYLE}</style>${doc.slice(at)}${bridge ? `<script${nonce ? ` nonce="${nonce}"` : ''}>${BRIDGE_JS}</script>` : ''}`;
}

/** The header every HTML page is sent with, with a nonce per response. Only a page that shows a document (`frames`) may frame our own address. */
const TURNSTILE = 'https://challenges.cloudflare.com';
export const pagePolicy = (nonce, { frames = false, captcha = false } = {}) => `default-src 'self'; script-src 'nonce-${nonce}'${captcha ? ` ${TURNSTILE}` : ''}; connect-src 'self'${captcha ? ` ${TURNSTILE}` : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-src ${[frames && "'self'", captcha && TURNSTILE].filter(Boolean).join(' ') || "'none'"}; child-src ${[frames && "'self'", captcha && TURNSTILE].filter(Boolean).join(' ') || "'none'"}; frame-ancestors 'none'`;

/** Handlers cannot be inline attributes under pagePolicy: an element names its handler (data-click, data-submit, data-change, data-focus, data-keydown) and one listener per event finds it in ACT. */
const on = (ev, name, ...args) => ` data-${ev}="${name}"${args.length ? ` data-args="${esc(JSON.stringify(args))}"` : ''}`;
const DISPATCH = String.raw`const ACT={};
for(const [t,d] of [['click','click'],['submit','submit'],['change','change'],['focus','focusin'],['keydown','keydown']])document.addEventListener(d,ev=>{const el=ev.target.closest&&ev.target.closest('[data-'+t+']');const f=el&&ACT[el.dataset[t]];if(f)f(el,ev,...JSON.parse(el.dataset.args||'[]'))});
`;

const SIGNOUT = "ACT.signout=()=>fetch('/api/auth/sign-out',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}).then(()=>location.href='/login');\n";

const THEME_NAMES = { auto: 'Automatic', 'fresco-light': 'Fresco light', 'fresco-dark': 'Fresco dark', minimal: 'Minimal' };
/** The scroll H: two rolls joined by a bar. The wordmark spells HERCULANEUM in Cinzel capitals with it as the H; a screen reader reads "Herculaneum" (Minimal shows plain text). */
const SCROLL_H = '<svg viewBox="0 -1.6 19 27.2" aria-hidden="true"><rect x="1" y="0" width="5" height="24" rx="2.5"/><rect x="13" y="0" width="5" height="24" rx="2.5"/><rect x="2.4" y="-1.6" width="2.2" height="2.6" rx=".6"/><rect x="14.4" y="-1.6" width="2.2" height="2.6" rx=".6"/><rect x="2.4" y="23" width="2.2" height="2.6" rx=".6"/><rect x="14.4" y="23" width="2.2" height="2.6" rx=".6"/><rect x="6" y="10.2" width="7" height="3.6"/></svg>';
const wordmark = (tag = 'b', cls = 'wordmark') => `<${tag} class="${cls}"><span class="lk" aria-hidden="true"><span class="lkh">${SCROLL_H}</span>erculaneum</span><span class="wt">Herculaneum</span></${tag}>`;
const themeMenu = (theme) => `<select class="thm" data-theme-menu aria-label="Theme">${THEMES.map((t) => `<option value="${t}"${t === theme ? ' selected' : ''}>${THEME_NAMES[t]}</option>`).join('')}</select>`;

const page = (title, body, script = '', nonce = '', tail = '', head = '', theme = 'auto') => `<!doctype html><html lang="en" data-theme="${THEMES.includes(theme) ? theme : 'auto'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>${head}<link rel="icon" type="image/svg+xml" href="${assetUrl('favicon.svg')}"><link rel="stylesheet" href="${assetUrl('herculaneum.css')}">
${body}<script src="${assetUrl('theme.js')}" nonce="${nonce}"></script><script nonce="${nonce}">${DISPATCH}${body.includes(on('click', 'signout')) ? SIGNOUT : ''}${script}</script>${tail}`;

const account = (who, theme) => `<span class="acct">${themeMenu(theme)}<a href="/workspaces"><small>Workspaces</small></a> <a href="/account"><small>Account</small></a> <small>${esc(who.name)}${who.email && who.email !== who.name ? ` · ${esc(who.email)}` : ''}</small> <button${on('click', 'signout')}>Sign out</button></span>`;
const brand = `<b class="brand">${wordmark('span')}</b>`;

const commentLink = (n) => `/d/${encodeURIComponent(n.docId)}${n.ref && ['mention', 'reply', 'comment'].includes(n.kind) ? `?c=${encodeURIComponent(n.ref)}` : ''}`;
const NOTE = {
  mention: (a, t) => `${a} tagged you in ${t}`, reply: (a, t) => `${a} replied in ${t}`, comment: (a, t) => `${a} commented on ${t}`,
  proposal: (a, t) => `${a} proposed an edit to ${t}`, share: (a, t) => `${a} shared ${t} with you`,
};
const day = (at) => (at ? new Date(at).toISOString().slice(0, 10) : '');

const legalLinks = '<p><small><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/legal">Legal notice</a></small></p>';

export function renderIndex({ docs = [], q = '', templates = [], notifications = [], workspaces = [] }, who, { legal = false, nonce = '', theme = 'auto' } = {}) {
  const wsName = new Map(workspaces.map((w) => [w.id, w.name]));
  const row = (d) => `<li><a href="/d/${esc(d.id)}">${esc(d.title)}</a>${d.via === 'company' ? ' <span class="badge">shared with everyone</span>' : ''} <small>${wsName.size > 1 && wsName.has(d.workspace) ? `${esc(wsName.get(d.workspace))} · ` : ''}${esc(d.role)} · rev ${esc(d.rev)}${d.updatedAt ? ` · updated ${day(d.updatedAt)}` : ''}</small>${d.snippet ? `<br><small>${esc(d.snippet)}</small>` : ''}</li>`;
  const list = (ds) => `<ul class="list">${ds.map(row).join('')}</ul>`;
  let body;
  if (q) {
    body = `<h2>${docs.length} ${docs.length === 1 ? 'result' : 'results'} for “${esc(q)}”</h2><p><a href="/">Show all documents</a></p>${docs.length ? list(docs) : '<p>Nothing matches. Search looks at titles and at the text of documents you can open.</p>'}`;
  } else if (!docs.length) {
    body = '<h2>Documents</h2><p>No documents yet. Upload a page below, start from a template, push one with <code>pherc push file.html</code>, or ask someone to share theirs with you.</p>';
  } else {
    const groups = new Map();
    for (const d of docs) { const k = d.collection || ''; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(d); }
    const named = [...groups.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
    body = `<h2>Documents</h2>${named.map((k) => `<h3>${esc(k)}</h3>${list(groups.get(k))}`).join('')}${groups.has('') ? `${named.length ? '<h3>Not in a collection</h3>' : ''}${list(groups.get(''))}` : ''}`;
  }
  const inbox = !q && notifications.length ? `<section><div class="row"><h2 class="grow">For you</h2><button id="allread">Mark all read</button></div><ul class="list">${notifications.map((n) => `<li><a href="${esc(commentLink(n))}">${esc((NOTE[n.kind] ?? ((a, t) => `${a}: ${t}`))(n.actorName, n.title))}</a> <small>${day(n.at)}</small></li>`).join('')}</ul></section>` : '';
  const upload = !q ? `<section id="upload"><h2>Upload a page</h2><div id="drop" class="drop"><p>Drop HTML files here, or <button type="button" id="pick"${on('click', 'pick')}>choose files</button></p><small>One or several .html files, up to 5 MB each. Each becomes a private document.</small>
${workspaces.length > 1 ? `<p><label>Add to <select id="upws" aria-label="Workspace for uploads">${workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('')}</select></label></p>` : ''}
<input id="files" type="file" multiple accept=".html,.htm,text/html" hidden aria-label="HTML files to upload"></div><ul id="upres" class="list" aria-live="polite"></ul></section>` : '';
  const create = !q && templates.length ? `<section><h2>New from template</h2><form id="new" class="row"><input id="nt" required maxlength="200" placeholder="Title" aria-label="Title"><select id="tpl" aria-label="Template">${templates.map((t) => `<option value="${esc(t.id)}">${esc(t.title)}</option>`).join('')}</select>${workspaces.length > 1 ? `<select id="ws" aria-label="Workspace">${workspaces.map((w) => `<option value="${esc(w.id)}">${esc(w.name)}</option>`).join('')}</select>` : ''}<button class="primary">Create</button></form></section>` : '';
  return page('Herculaneum', `<header>${brand}${account(who, theme)}</header><main>
<form action="/" method="get" role="search" class="row"><input type="search" name="q" value="${esc(q)}" placeholder="Search documents" aria-label="Search documents"><button>Search</button></form>
<p id="err" class="bad" role="alert"></p>${inbox}${body}${upload}${create}${legal ? legalLinks : ''}</main>`, `
const post=(p,b)=>fetch(p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});
const err=t=>document.getElementById('err').textContent=t;
const all=document.getElementById('allread');if(all)all.onclick=async()=>{const r=await post('/api/notifications/read',{});r.ok?location.reload():err('Could not mark them as read.')};
const fin=document.getElementById('files');
if(fin){const MAXB=5*1024*1024,MAXN=20,res=document.getElementById('upres'),drop=document.getElementById('drop'),KIND={script:'script',style:'stylesheet',image:'image',other:'other resource'};
ACT.pick=()=>fin.click();
const row=()=>res.appendChild(document.createElement('li'));
const note=(el,cls,t)=>{el.className=cls;el.textContent=t};
async function add(f,ws){const el=row();
 if(!/\.html?$/i.test(f.name))return note(el,'bad',f.name+' was not added: only .html and .htm files can be added.');
 if(f.size>MAXB)return note(el,'bad',f.name+' was not added: it is larger than 5 MB.');
 el.textContent='Adding '+f.name+'…';let r,b={};
 try{r=await post('/api/docs/upload',{filename:f.name,html:await f.text(),...(ws?{workspace:ws}:{})});b=await r.json().catch(()=>({}))}catch(x){r=null}
 if(!r||!r.ok||!b.id)return note(el,'bad',r?(b.error||f.name+' could not be added.'):f.name+' could not be sent. If it is close to 5 MB, it is too large.');
 el.className='';el.textContent='';const a=document.createElement('a');a.href='/d/'+b.id;a.textContent=b.title;el.append(a,' added from '+f.name);
 const kinds=Object.keys(KIND).filter(k=>b.external&&b.external[k]&&b.external[k].length);
 if(kinds.length){const w=document.createElement('div');w.className='warn';w.textContent='This page loads files from outside, which will not run in the viewer. It shows what it does without them:';const ul=document.createElement('ul');
  for(const k of kinds)for(const u of b.external[k]){const x=document.createElement('li');x.textContent=KIND[k]+': '+u;ul.append(x)}
  if(b.more){const x=document.createElement('li');x.textContent='and '+b.more+' more';ul.append(x)}
  w.append(ul);el.append(w)}}
async function take(list){const files=[...list];const w=document.getElementById('upws');
 for(const f of files.slice(0,MAXN))await add(f,w&&w.value);
 if(files.length>MAXN)note(row(),'bad',(files.length-MAXN)+' more files were not added: at most '+MAXN+' at a time.')}
fin.onchange=async()=>{const l=[...fin.files];fin.value='';await take(l)};
drop.ondragover=ev=>{ev.preventDefault();drop.classList.add('over')};
drop.ondragleave=()=>drop.classList.remove('over');
drop.ondrop=async ev=>{ev.preventDefault();drop.classList.remove('over');await take(ev.dataTransfer.files)}}
const nf=document.getElementById('new');if(nf)nf.onsubmit=async ev=>{ev.preventDefault();const w=document.getElementById('ws');const r=await post('/api/docs',{...(w?{workspace:w.value}:{}),template:document.getElementById('tpl').value,title:document.getElementById('nt').value.trim()||'Untitled'});const b=await r.json().catch(()=>({}));r.ok&&b.id?location.href='/d/'+b.id:err(b.error||'Could not create the document.')};`, nonce, '', '', theme);
}

/** What someone holding a share link sees: the document alone, read-only, without signing in. */
export function renderShared(d, { token = null, legal = false, nonce = '', theme = 'auto' } = {}) {
  return page(d.title, `<meta name="robots" content="noindex,nofollow"><header><b class="doctitle">${esc(d.title)}</b><small>Read-only</small><span class="acct">${themeMenu(theme)}</span></header>
<div class="stage shared">${hasScripts(d.html) ? SCRIPT_NOTE : ''}<iframe id="frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="document"${token ? ` src="/s/${esc(token)}/frame"` : ''}></iframe></div>
<footer class="sharedfoot"><span id="rmsg" role="status"></span> <a href="#" id="report">Report this page</a>${legal ? ' · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/legal">Legal notice</a>' : ''}</footer>`, `${FRAME_JS}watchLeaving(document.getElementById('frame'));
` + REPORT_JS(token ? 'location.pathname+\'/report\'' : null), nonce, '', '', theme);
}

/** The Report link's behaviour, shared by the share page and the document page: ask why, post it, say what happened. */
const REPORT_JS = (url) => url ? `
document.getElementById('report').onclick=async function(ev){ev.preventDefault();const reason=prompt('What is wrong with this page? (phishing, abuse, illegal content…)');if(!reason)return;
  const r=await fetch(${url},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reason})});const m=document.getElementById('rmsg');
  if(m)m.textContent=r.ok?'Thank you, the operator was told.':r.status===429?'Too many reports: try again later.':'Could not send the report.'};` : `document.getElementById('report').hidden=true;`;

/** Runs in the page. A frame navigation blocked by frame-src is reported to this page: put the notice in the frame instead of the browser's blocked page. */
const FRAME_JS = String.raw`const NOTICE='<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><body style="font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px;color:#444;background:#fff"><p><b>Herculaneum stopped this document from opening another page.</b></p><p>Documents shown here cannot send anything outside or show an outside page.</p>';
function watchLeaving(frame,then){document.addEventListener('securitypolicyviolation',ev=>{if(/^(frame|child)-src/.test(ev.violatedDirective)){frame.srcdoc=NOTICE;if(then)then()}})}
`;

const NEXT = `const q=new URLSearchParams(location.search);let next='/';try{const u=new URL(q.get('next')||'/',location.origin);if(u.origin===location.origin)next=u.pathname+u.search}catch(x){}`;

const POST = `const err=t=>document.getElementById('err').textContent=t;
async function post(p,b,h){const r=await fetch(p,{method:'POST',headers:{'content-type':'application/json',...h},body:JSON.stringify(b)});return {ok:r.ok,status:r.status,b:await r.json().catch(()=>({}))}}`;
const wide = (label) => `<p><button class="primary wide">${label}</button></p>`;

const jsString = (v) => JSON.stringify(v).replace(/</g, '\\u003c');
const TURNSTILE_API = `${TURNSTILE}/turnstile/v0/api.js?onload=onTS&render=explicit`;
/** Cloudflare Turnstile: the widget fills #ts, and each request sends its token in x-captcha-response (a token works once, so it is renewed after every try). */
const captchaScript = (siteKey) => (siteKey ? `let tsId=null,tsToken='';
window.onTS=()=>{tsId=turnstile.render('#ts',{sitekey:${jsString(siteKey)},callback:t=>{tsToken=t},'expired-callback':()=>{tsToken=''},'error-callback':()=>{tsToken=''}})};
const cap=()=>tsToken?{'x-captcha-response':tsToken}:{};
const recap=()=>{tsToken='';if(window.turnstile&&tsId!==null)turnstile.reset(tsId)};` : "const cap=()=>({});const recap=()=>{};");
const captchaTail = (siteKey, nonce) => (siteKey ? `<script src="${TURNSTILE_API}" async defer nonce="${nonce}"></script>` : '');
const captchaBox = (siteKey) => (siteKey ? '<p><div id="ts"></div></p>' : '');

/** What the sign-in and front pages do: ask for a link, sign in with a password or a provider. */
const signInScript = (siteKey) => `${NEXT}
${POST}
${captchaScript(siteKey)}
const WHY={email_not_verified:'Your identity provider did not confirm your email address.',domain_not_allowed:'This email domain is not allowed here.',account_not_linked:'This address already has an account that uses another sign-in method.',access_denied:'Sign-in was cancelled.',accounts_full:'No new accounts are accepted right now: this service is full.',rate_limited:'Too many accounts were created from your address. Try again tomorrow.',INVALID_TOKEN:'That link was already used or is not valid. Ask for a new one.',EXPIRED_TOKEN:'That link has expired. Ask for a new one.',ATTEMPTS_EXCEEDED:'That link was already used. Ask for a new one.'};
if(q.get('error'))err(WHY[q.get('error')]||'Sign-in did not work. Please try again.');
const v=id=>document.getElementById(id).value;
async function social(provider){const r=await post('/api/auth/sign-in/social',{provider,callbackURL:next,errorCallbackURL:'/login'});r.ok&&r.b.url?location.href=r.b.url:err(r.b.message||'Sign-in is not available right now.')}
async function local(ev){ev.preventDefault();const r=await post('/api/auth/sign-in/local',{email:v('email'),name:v('name')});r.ok?location.href=next:err(r.b.message||'Sign-in failed.')}
async function password(ev){ev.preventDefault();err('');const r=await post('/api/auth/sign-in/email',{email:v('email'),password:v('password')},cap());recap();r.ok?location.href=next:err(r.status===429?'Too many attempts. Wait a minute.':r.status===401?'Wrong email or password.':(r.b.message||'Sign-in did not work. Please try again.'))}
async function link(ev){ev.preventDefault();err('');if(!document.getElementById('email').reportValidity())return;const r=await post('/api/auth/sign-in/magic-link',{email:v('email'),callbackURL:next,errorCallbackURL:'/login'},cap());recap();r.ok?document.getElementById('ok').textContent='Check your mail: the link works once, for ten minutes. It confirms your address and opens your account.':err(r.b.message||'Could not send the link.')}
Object.assign(ACT,{social:(el,ev,id)=>social(id),local:(el,ev)=>local(ev),password:(el,ev)=>password(ev),link:(el,ev)=>link(ev)});`;

const emailField = (auto) => `<p><label>Email <input id="email" type="email" required autocomplete="email"${auto ? ' autofocus' : ''}></label></p>`;
const socialButtons = (methods) => {
  const social = (id, label) => `<p><button class="primary wide" ${on('click', 'social', id)}>${esc(label)}</button></p>`;
  return `${methods.oidc ? social('oidc', `Continue with ${methods.oidc}`) : ''}${methods.google ? social('google', 'Continue with Google') : ''}${methods.claude ? social('claude', 'Continue with Claude') : ''}`;
};

export function renderLogin(methods, { legal = false, terms = '', nonce = '', theme = 'auto' } = {}) {
  let form = '';
  if (methods.local) form = `<form${on('submit', 'local')}>${emailField(true)}<p><label>Name (first time only) <input id="name" autocomplete="name"></label></p>${wide('Continue')}</form><p><small>Local mode: no password is checked, and this server only answers on this computer.</small></p>`;
  else if (methods.password || methods.link) {
    form = `<form${on('submit', methods.password ? 'password' : 'link')}>${emailField(false)}
${methods.password ? `<p><label>Password <input id="password" type="password" autocomplete="current-password"${methods.link ? '' : ' required'}></label></p>${captchaBox(methods.captcha)}${wide('Sign in')}` : `${captchaBox(methods.captcha)}${wide('Email me a sign-in link')}`}
${methods.password && methods.link ? `<p><button type="button" class="wide"${on('click', 'link')}>Email me a sign-in link instead</button></p><p><small>No account yet, or forgot your password? Use the link, then set a password under Account.</small></p>` : ''}
${methods.password && !methods.link ? '<p><small>Accounts and password resets are handled by whoever runs this server.</small></p>' : ''}</form>`;
  }
  const body = `<main class="narrow">${wordmark('h1')}<p>Sign in to open your documents.</p>
${socialButtons(methods)}
${form}<p id="err" class="bad" role="alert"></p><p id="ok" role="status"></p>${legal ? `<p><small>By signing in you accept the <a href="/terms">terms</a> (version ${esc(terms)}); the version you accept at your first sign-in and the date are recorded with your account.</small></p>${legalLinks}` : ''}</main>`;
  return page('Sign in · Herculaneum', body, signInScript(methods.captcha), nonce, captchaTail(methods.captcha, nonce), '', theme);
}

/** What a signed-out visitor sees at /: the one page search engines may index. */
export function renderFront(methods, { legal = false, terms = '', nonce = '', theme = 'auto' } = {}) {
  const signup = methods.link
    ? `<form${on('submit', 'link')}>${emailField(false)}${captchaBox(methods.captcha)}${wide('Email me a confirmation link')}</form><p><small>Your account opens when you click the link we send: that confirms the address is yours. No password to invent.</small></p>`
    : '<p>Sign-up is not open on this server.</p>';
  const body = `<header>${brand}<span class="acct">${themeMenu(theme)}<a href="/login">Sign in</a></span></header>
<main class="front"><h1>Share an HTML page, and review every change to it</h1>
<p>Herculaneum hosts documents written as HTML: a report, a plan, a prototype, a page an AI assistant made for you. The people you invite read it, comment on any block and propose changes.</p>
<ul><li>Changes are proposals. Someone with the right to approve accepts them; programs and AI agents never approve their own.</li><li>Every version is kept, so you can see who changed what and go back.</li><li>A page runs in a sealed frame: it cannot send anything out or open another site.</li></ul>
<h2 id="signup">Get an account</h2><p>Herculaneum is in early alpha, with a limited number of accounts.</p>
${socialButtons(methods)}${signup}<p id="err" class="bad" role="alert"></p><p id="ok" role="status"></p>
${legal ? `<p><small>By signing in you accept the <a href="/terms">terms</a> (version ${esc(terms)}); the version you accept at your first sign-in and the date are recorded with your account.</small></p>${legalLinks}` : ''}</main>`;
  return page('Herculaneum: share HTML pages and review every change', body, signInScript(methods.captcha), nonce, captchaTail(methods.captcha, nonce), '<meta name="description" content="Herculaneum hosts HTML documents for you and the people you invite: comments on any block, reviewed edits and a full history. Early alpha.">', theme);
}

/** Where the emailed link lands. Signing in takes a click, so a mail scanner that opens links does not use it up. */
export function renderLinkConfirm({ nonce = '', theme = 'auto' } = {}) {
  return page('Sign in · Herculaneum', `<main class="narrow">${wordmark('h1')}<p><button class="primary wide" id="go">Sign in</button></p></main>`, `
document.getElementById('go').onclick=()=>{const t=new URLSearchParams(location.search).get('token')||'';location.href='/api/auth/magic-link/verify?token='+encodeURIComponent(t)+'&callbackURL=%2F&errorCallbackURL=%2Flogin'};`, nonce, '', '', theme);
}

export function renderAccount(who, { password = false, hasPassword = false, deletable = false, nonce = '', theme = 'auto' } = {}) {
  const form = password ? `<h3>${hasPassword ? 'Change your password' : 'Set a password'}</h3><form${on('submit', 'save')}>
${hasPassword ? '<p><label>Current password <input id="current" type="password" autocomplete="current-password" required></label></p>' : ''}<p><label>New password (12 characters or more) <input id="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label></p><p><button class="primary">Save</button></p></form>` : '';
  return page('Account · Herculaneum', `<header><a href="/">←</a>${brand}${account(who, theme)}</header><main class="mid"><h2>Your account</h2><p>${esc(who.name)}<br><small>${esc(who.email ?? '')}</small></p><h3>Theme</h3><p><label>Look of the pages in this browser ${themeMenu(theme)}</label></p>${form}${deletable ? `<h3>Delete my account</h3><form${on('submit', 'erase')}><p><small>This signs you out everywhere and removes you from every shared document. Documents only you own are deleted: they disappear for everyone, though whoever runs this server can still bring them back until they are erased for good, on request or to free space. A coded form of your address is kept beside them until then, so that a request to erase them can be answered. Your name in other people's history is replaced by a made-up one. Type ${esc(who.email ?? who.name)} to confirm.</small></p><p><input id="confirm" autocomplete="off" aria-label="Your email address" required></p><p><button class="danger">Delete my account</button></p></form>` : ''}<p id="err" class="bad" role="alert"></p><p id="ok" role="status"></p></main>`, `
${POST}
async function save(ev){ev.preventDefault();err('');const c=document.getElementById('current');const r=await post('/api/account/password',{password:document.getElementById('password').value,current:c?c.value:''});
  if(!r.ok)return err(r.b.message||r.b.error||'Could not save it.');document.getElementById('ok').textContent='Saved.';ev.target.reset()}
ACT.save=(el,ev)=>save(ev);
ACT.erase=async(el,ev)=>{ev.preventDefault();err('');const r=await post('/api/account/delete',{confirm:document.getElementById('confirm').value});if(r.ok)location.href='/login';else err(r.b.error||'Could not delete the account.')};`, nonce, '', '', theme);
}

export function renderWorkspaces({ list = [], current = null, mode = 'single' }, who, { nonce = '', theme = 'auto' } = {}) {
  const admin = current?.role === 'admin';
  const tabs = list.length > 1 ? `<p class="row">${list.map((w) => `<a href="/workspaces?w=${esc(w.id)}">${current?.id === w.id ? `<b>${esc(w.name)}</b>` : esc(w.name)}</a>`).join(' · ')}</p>` : '';
  const person = (m) => `<li><b>${esc(m.name)}</b>${m.id === who.id ? ' <small>(you)</small>' : ''} <span class="badge">${esc(m.role)}</span>${admin || m.id === who.id ? ` <button data-user="${esc(m.id)}"${on('click', 'leave')}>${m.id === who.id ? 'Leave' : 'Remove'}</button>` : ''}${admin && m.id !== who.id ? ` <button data-user="${esc(m.id)}" data-role="${m.role === 'admin' ? 'member' : 'admin'}"${on('click', 'role')}>Make ${m.role === 'admin' ? 'member' : 'admin'}</button>` : ''}</li>`;
  const body = !current ? '<p>You are not in a workspace.</p>' : `${tabs}<h2>${esc(current.name)}</h2>
<ul class="list">${current.members.map(person).join('')}${current.invites.map((i) => `<li>${esc(i.email)} <span class="badge">invited as ${esc(i.role)}</span> <button${on('click', 'uninvite', Number(i.id))}>Cancel</button></li>`).join('')}</ul>
${admin ? `<h3>Add someone</h3><form class="row"${on('submit', 'add')}><input id="email" type="email" required placeholder="Email address" aria-label="Email address"><select id="role" aria-label="Role"><option>member</option><option>admin</option></select><button class="primary">Add</button></form><p><small>No email is sent. Without an account yet, they join when they first sign in with this address.</small></p>
<h3>Settings</h3><form${on('submit', 'save')}><p><label>Name <input id="name" maxlength="80" required value="${esc(current.name)}"></label></p>${mode === 'multi' ? `<p><label>Anyone with an address at this domain joins automatically (empty: invitation only) <input id="domain" placeholder="acme.com" value="${esc(current.joinDomain ?? '')}"></label></p>` : ''}<p><button>Save</button></p></form>` : ''}`;
  return page('Workspaces · Herculaneum', `<header><a href="/">←</a>${brand}${account(who, theme)}</header><main><p id="err" class="bad" role="alert"></p>${body}
${mode === 'multi' ? `<h3>New workspace</h3><form class="row"${on('submit', 'create')}><input id="nw" maxlength="80" required placeholder="Name" aria-label="Workspace name"><button>Create</button></form>` : ''}</main>`, `
${POST}
const W=${JSON.stringify(current?.id ?? '').replace(/</g, '\\u003c')};
const v=id=>document.getElementById(id).value;
async function done(p,b){err('');const r=await post(p,b);if(r.ok)location.reload();else err(r.b.message||r.b.error||'That did not work.')}
function add(ev){ev.preventDefault();done('/api/workspaces/'+W+'/members',{user:v('email'),role:v('role')})}
function role(b){done('/api/workspaces/'+W+'/members',{user:b.dataset.user,role:b.dataset.role})}
function leave(b){if(confirm('Remove this person from the workspace? Documents shared with them by name stay shared.'))done('/api/workspaces/'+W+'/members/remove',{user:b.dataset.user})}
function uninvite(id){done('/api/workspaces/'+W+'/members/remove',{invite:id})}
function save(ev){ev.preventDefault();const d=document.getElementById('domain');done('/api/workspaces/'+W,{name:v('name'),...(d?{joinDomain:d.value}:{})})}
async function create(ev){ev.preventDefault();const r=await post('/api/workspaces',{name:v('nw')});r.ok?location.href='/workspaces?w='+r.b.id:err(r.b.message||r.b.error||'That did not work.')}
Object.assign(ACT,{add:(el,ev)=>add(ev),role:el=>role(el),leave:el=>leave(el),uninvite:(el,ev,id)=>uninvite(id),save:(el,ev)=>save(ev),create:(el,ev)=>create(ev)});`, nonce, '', '', theme);
}

/** Terms, privacy and the legal notice, from the files in legal/, with the operator's details filled in. */
export function renderLegal(body, { operator, contact, address = '', phone = '', registration = '', director = '', host = '', mailProvider = '', version = '', nonce = '', theme = 'auto' }) {
  const fill = { PHONE: phone || '(telephone not set)', REGISTRATION: registration, DIRECTOR: director, OPERATOR: operator, CONTACT: contact || '(no contact set)', ADDRESS: address || '(postal address not set)', HOST: host || '(hosting provider not set)', MAILPROVIDER: mailProvider || '(mail provider not set)', VERSION: version };
  // Section 5 DDG asks for a register entry, a VAT number and a representative only when they exist, and an individual
  // usually has none: a {{#KEY}}...{{/KEY}} block is left out when that detail is unset, instead of showing it as missing.
  const html = body.replace(/\{\{#(REGISTRATION|DIRECTOR)\}\}([^]*?)\{\{\/\1\}\}/g, (_, k, inner) => (fill[k] ? inner : ''))
    .replace(/\{\{(OPERATOR|CONTACT|ADDRESS|PHONE|REGISTRATION|DIRECTOR|HOST|MAILPROVIDER|VERSION)\}\}/g, (_, k) => esc(fill[k]));
  return page(`${operator} · Herculaneum`, `<header><a href="/">←</a>${brand}<span class="acct">${themeMenu(theme)}</span></header><main>${html}</main>`, '', nonce, '', '', theme);
}

/** Approve a terminal that ran `pherc login`. */
export function renderDevice(who, { nonce = '', theme = 'auto' } = {}) {
  return page('Connect a terminal · Herculaneum', `<header><a href="/">←</a>${brand}${account(who, theme)}</header><main class="mid"><h2>Connect a terminal</h2>
<p>Enter the code shown by <code>pherc login</code>.</p>
<p><input id="code" class="code" autocomplete="off"${on('change', 'look')}></p>
<div id="what" data-me="${esc(who.name)}"><p>An ordinary terminal will act as <b>${esc(who.name)}</b> for 30 days after its last use. It may do what you may do, except accepting or rejecting proposals, resolving comments, approving a sign-in, setting a password and deleting your account: those stay in the browser.</p></div>
<p class="warn">Only approve a code you requested yourself.</p>
<p><button class="primary"${on('click', 'go', 'approve')}>Approve</button> <button${on('click', 'go', 'deny')}>Deny</button></p><p id="msg" role="status"></p></main>`, `
const code=document.getElementById('code'),msg=document.getElementById('msg'),what=document.getElementById('what'),ME=what.dataset.me;
code.value=new URLSearchParams(location.search).get('user_code')||'';
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function look(){const c=code.value.trim();if(!c)return;const a=await fetch('/api/auth/device?user_code='+encodeURIComponent(c));const b=await a.json().catch(()=>({}));
  if(!a.ok){msg.textContent=b.error_description||b.message||'That code did not work.';return}
  msg.textContent='';const m=/^agent:(.+)$/.exec(b.scope||'');
  if(m)what.innerHTML='<p><b>'+esc(m[1])+'</b> is an agent. It will act for <b>'+esc(ME)+'</b> and show as <b>'+esc(m[1])+' (agent), for '+esc(ME)+'</b>.</p><p>It may read what you can read, comment and reply, propose changes, create pages, and change a page directly only while nobody else can see it.</p><p>It may never accept or reject proposals, resolve comments, share a page, change who has access, delete anything, manage a workspace or approve another sign-in.</p>';
  else what.innerHTML='<p>An ordinary terminal will act as <b>'+esc(ME)+'</b> for 30 days after its last use. It may do what you may do, except accepting or rejecting proposals, resolving comments, approving a sign-in, setting a password and deleting your account: those stay in the browser.</p>'}
async function go(what){const c=code.value.trim();if(!c)return;
  const a=await fetch('/api/auth/device?user_code='+encodeURIComponent(c));let b=await a.json().catch(()=>({}));
  if(a.ok){const r=await fetch('/api/auth/device/'+what,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({userCode:c})});b=await r.json().catch(()=>({}));
    if(r.ok){msg.textContent=what==='approve'?'Connected. You can go back to the terminal.':'Denied.';return}}
  msg.textContent=b.error_description||b.message||'That code did not work.'}
ACT.go=(el,ev,what)=>go(what);ACT.look=()=>look();if(code.value)look();`, nonce, '', '', theme);
}

const CLIENT = String.raw`
const DOC=document.body.dataset.doc;
const frame=document.getElementById('frame'),banner=document.getElementById('banner'),side=document.getElementById('side');
const H=()=>({'content-type':'application/json'});
const e=s=>String(s==null?'':s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function api(p,m,b){const r=await fetch(p,{method:m||'GET',headers:H(),body:b?JSON.stringify(b):undefined});if(r.status===401){location.href='/login?next='+encodeURIComponent(location.pathname);return new Promise(()=>{})}let j;try{j=await r.json()}catch(x){j={}}return {status:r.status,body:j}}
const A=(ev,name,...a)=>' data-'+ev+'="'+name+'"'+(a.length?' data-args="'+e(JSON.stringify(a))+'"':'');
let focusT=null,tab='proposals',mode={kind:'head'},sel=null,headRev=0,dirty=false;

// ---- the frame ----
watchLeaving(frame,()=>setBanner('Herculaneum stopped this document from opening another page.',true));
function setFrame(url,mark){frame.removeAttribute('srcdoc');frame.src=url;frame.onload=function(){markBlocks(mark||[])}}
function markBlocks(ids,scroll){try{frame.contentWindow.postMessage({herc:1,mark:ids,scroll:!!scroll},'*')}catch(x){}}
window.addEventListener('message',function(ev){if(ev.source!==frame.contentWindow)return;const d=ev.data;if(!d||d.herc!==1||typeof d.block!=='string')return;
  sel={id:d.block,quote:d.quote||''};markBlocks([d.block]);if(tab!=='comments')tab='comments';render()});
function setBanner(t,back){banner.classList.toggle('on',!!t);banner.innerHTML=t?('<span>'+t+'</span><button'+A('click','backToHead')+'>Back to current</button>'):''}
async function backToHead(){mode={kind:'head'};await loadHead();render()}
async function loadHead(){const d=(await api('/api/docs/'+DOC)).body;headRev=d.rev;document.getElementById('rev').textContent='rev '+d.rev;setBanner('');setFrame('/frame/'+DOC+'?head='+d.rev)}

// ---- data ----
let D={};
async function load(){
  const [ps,h,cs,mb,nm,pp]=await Promise.all([api('/api/docs/'+DOC+'/proposals'),api('/api/docs/'+DOC+'/history'),api('/api/docs/'+DOC+'/comments'),api('/api/docs/'+DOC+'/members'),api('/api/docs/'+DOC+'/names'),api('/api/docs/'+DOC+'/people')]);
  if(ps.status===404){location.href='/';return new Promise(()=>{})}
  D={ps:ps.body,h:h.body,cs:cs.body,mb:mb.body,nm:nm.body,pp:Array.isArray(pp.body)?pp.body:[]};
  const last=D.h.length?D.h[D.h.length-1].rev:0;
  if(mode.kind==='head'&&last!==headRev)await loadHead();
}
async function refresh(){await load();render()}
// Every few seconds: redraw only when something changed and nobody is in a field.
const busy=()=>!!document.activeElement&&/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
let drawn='';
async function poll(){if(busy())return;await load();if(!busy()&&JSON.stringify(D)!==drawn)render()}

// ---- rendering ----
const nm=id=>e((D.nm&&D.nm[id])||id);
const by=(id,ch)=>ch&&ch!=='browser'&&ch!=='pherc'?e(ch)+' (agent), for '+nm(id):nm(id)+(ch==='pherc'?' <small>via pherc</small>':'');
const clip=(t,n)=>{t=String(t==null?'':t);return t.length>n?t.slice(0,n-1)+'…':t};
// What each item of an open proposal is waiting on: a person's boxes and the code views they opened survive a redraw.
// Ticks are kept by the comment an item answers, never by its position, which shifts after a partial accept or a revise;
// the code is kept by proposal version so a refreshed revision never shows older code.
const itemKey=(p,v)=>p.id+':'+(v.threadId||'#'+v.index),codeKey=(p,v)=>itemKey(p,v)+'@'+p.version;
const unticked={},codeOpen=new Set(),codeCache={};
// A long block is shown around what differs, never from its start: the change can sit far into a script.
function around(before,after){
  before=String(before==null?'':before);after=String(after==null?'':after);
  let i=0;while(i<before.length&&i<after.length&&before[i]===after[i])i++;
  let j=0;while(j<before.length-i&&j<after.length-i&&before[before.length-1-j]===after[after.length-1-j])j++;
  const from=Math.max(0,i-120),cut=t=>(from?'…':'')+t.slice(from,t.length-j+120)+(j>120?'…':'');
  return [cut(before),cut(after)];
}
function codeLines(r){
  if(!r.ok)return '<div class="bad">'+e(r.message||r.code||'This item no longer applies.')+'</div>';
  const n=x=>Array.isArray(x)?x.length:Number(x)||0,sh=t=>e(t==null?'':t);
  return r.changes.map(c=>{
    if(c.op==='rewrite')return '<div>Whole page: '+n(c.changed)+' changed, '+n(c.added)+' added, '+n(c.removed)+' removed</div>';
    if(c.op==='replace'||c.op==='patch'||c.op==='split'||c.op==='merge'){const d=around(c.before,c.after);return '<div><code>'+e(c.block)+'</code> <del>'+sh(d[0])+'</del> <ins>'+sh(d[1])+'</ins></div>'}
    if(c.op==='delete')return '<div><code>'+e(c.block)+'</code> <del>'+sh(c.before)+'</del></div>';
    if(c.op==='insert')return '<div><code>insert</code> <ins>'+sh(c.after_html)+'</ins></div>';
    if(c.op==='attr')return '<div><code>'+e(c.block)+'</code> <del>'+sh(JSON.stringify(c.before))+'</del> <ins>'+sh(JSON.stringify(c.after))+'</ins></div>';
    return '<div><code>'+e(c.op)+' '+e(c.block||'')+'</code></div>';
  }).join('');
}
async function toggleCode(id,i,k){
  if(codeOpen.has(k)){codeOpen.delete(k);return}
  codeOpen.add(k);
  if(codeCache[k])return;
  const r=await api('/api/proposals/'+id+'/code?item='+i);if(!codeOpen.has(k))return;
  codeCache[k]=codeLines(r.body);render();
}
const chosenOf=id=>[...document.querySelectorAll('.it-'+id)].filter(x=>x.checked).map(x=>Number(x.value));
function tick(id){
  const boxes=[...document.querySelectorAll('.it-'+id)],chosen=chosenOf(id);
  unticked[id]=boxes.filter(x=>!x.checked).map(x=>x.dataset.k);
  const b=document.getElementById('acc-'+id);
  if(b){b.textContent=boxes.length>1?'Accept '+chosen.length+' of '+boxes.length:'Accept';b.disabled=!chosen.length}
  if(mode.kind==='preview'&&mode.id===id)preview(id);
}
function itemRow(p,v){
  const off=(unticked[p.id]||[]).includes(itemKey(p,v)),k=codeKey(p,v);
  return '<div class="item"><label class="opt"><input type="checkbox" class="it-'+p.id+'" value="'+v.index+'" data-k="'+e(itemKey(p,v))+'"'+(off||!v.clean?'':' checked')+(v.clean?'':' disabled')+A('change','tick',p.id)+'> '
   +(v.comment&&v.comment.body?'<b>“'+e(clip(v.comment.body,160))+'”</b> <small>'+nm(v.comment.author)+'</small>':'<b>'+(p.unit?e(v.title):'Apply this change')+'</b>')+'</label>'
   // A proposal without items is its own title: the card's heading already says it, so only what the heading leaves out is repeated.
   +(p.unit?'<div class="sum"><b>'+e(v.title)+'.</b> '+e(v.summary)+'</div>':String(p.intent||'').split('\n').slice(1).join(' ')?'<div class="sum">'+e(String(p.intent).split('\n').slice(1).join(' '))+'</div>':'')
   +(v.clean?'<small>Changes: '+e(v.changes)+'</small>':'<div class="bad">Out of date: '+e(v.message||'it no longer applies')+(p.refreshError?' · refresh failed: '+e(p.refreshError):'')+'</div>')
   +v.warn.map(w=>'<div class="warn">⚠ '+e(w)+'</div>').join('')
   +'<details'+(codeOpen.has(k)?' open':'')+'><summary'+A('click','code',p.id,v.index,k)+'>Show the code</summary><div class="codebox">'+(codeCache[k]||'Loading…')+'</div></details></div>';
}
function proposalCard(p){
  const vs=p.itemViews||[],on=vs.filter(v=>v.clean&&!(unticked[p.id]||[]).includes(itemKey(p,v))).length;
  return '<div class="card"><b>'+e(p.unit||String(p.intent||'(no description)').split('\n')[0])+'</b><br><small>Proposed revision · '+by(p.author,p.channel)+(p.fresh?'':' · <span class="bad">out of date</span>')+'</small>'
   +(p.overlaps.length?'<div class="warn">Also touches the same part as another proposal by '+p.overlaps.map(o=>nm(o.requester)).join(', ')+'</div>':'')
   +vs.map(v=>itemRow(p,v)).join('')
   +'<p><button'+A('click','preview',p.id)+'>Preview</button> <button class="primary" id="acc-'+p.id+'"'+(on?'':' disabled')+A('click','act',p.id,'accept',p.version,vs.length)+'>'+(vs.length>1?'Accept '+on+' of '+vs.length:'Accept')+'</button> <button'+A('click','act',p.id,'reject')+'>Reject</button></p></div>';
}
// Tagged people (and agents) are found in the raw text, then every piece is escaped on its own.
const WORD=/[\p{L}\p{N}_@]/u;
function commentBody(c){
  const ids=c.people||[],ag=(c.mentions||[]).map(m=>m.toLowerCase()),labels=[];
  (D.pp||[]).forEach(p=>{if(p.agent){if(ag.includes(p.id.toLowerCase()))labels.push(p.id)}else if(ids.includes(p.id))labels.push(p.name,p.name.split(/\s+/)[0])});
  ids.forEach(id=>{const n=D.nm&&D.nm[id];if(n)labels.push(n,n.split(/\s+/)[0])});
  labels.sort((a,b)=>b.length-a.length);
  const t=String(c.body||''),low=t.toLowerCase();let out='',from=0;
  for(let i=0;i<t.length;i++){
    if(t[i]!=='@'||(i&&!/[\s(]/.test(t[i-1])))continue;
    const l=labels.find(x=>x&&low.startsWith(x.toLowerCase(),i+1)&&!WORD.test(t[i+1+x.length]||''));
    if(!l)continue;
    out+=e(t.slice(from,i))+'<span class="at">'+e(t.slice(i,i+1+l.length))+'</span>';from=i+1+l.length;i=from-1;
  }
  return out+e(t.slice(from));
}
function commentHtml(c){return '<div><b>'+by(c.author,c.channel)+'</b> <small>'+new Date(c.createdAt).toLocaleString()+(c.edits&&c.edits.length?' · edited':'')+'</small><div>'+(c.deleted?'<i>deleted</i>':commentBody(c))+'</div></div>'}
function anchorBadge(t){const a=t.anchorState||{};
  if(!t.anchor)return '<span class="badge">document</span>';
  const cls=a.state==='orphaned'?'bad':a.state==='ok'?'ok':'warn';
  return '<span class="badge '+cls+'">'+e(a.state)+(a.blockId?' · '+e(a.blockId):'')+'</span>';}
const stateOf=t=>t.status==='resolved'?'resolved':t.addressed?'addressed':'open';
function addressedLabel(t){const a=t.addressed;return a?'<a href="#" class="badge ok"'+A('click','openRev',a.rev)+'>'+(a.agent?'AI-addressed':'Addressed')+' · revision '+a.rev+'</a>':''}
function threadCard(t){
  const orphan=t.anchorState&&t.anchorState.state==='orphaned',st=stateOf(t),proposed=st==='open'&&proposedThreads().has(t.id);
  return '<div class="card'+(t.id===focusT?' focus':'')+'" id="th-'+t.id+'"><div>'+anchorBadge(t)+(st==='resolved'?' <span class="badge ok">resolved</span>':'')+(st!=='open'&&t.addressed?' '+addressedLabel(t):'')+(proposed?' <span class="badge warn">answer proposed</span>':'')
   +(t.anchor&&t.anchor.quote?'<div><small>“'+e(t.anchor.quote)+'”</small></div>':'')
   +(orphan?'<div class="warn"><small>Its block was deleted in rev '+e(t.anchorState.deletedRev)+'.'+(t.anchorState.lastText?' It said: “'+e(String(t.anchorState.lastText).slice(0,120))+'”':'')+'</small></div>':'')+'</div>'
   +commentHtml(t)+t.replies.map(r=>'<div class="reply">'+commentHtml(r)+'</div>').join('')
   +'<div class="rrow"><div class="rline"><input id="rp-'+t.id+'" autocomplete="off" aria-autocomplete="list" aria-label="Reply" placeholder="Reply (@ to tag someone)"> <button'+A('click','reply',t.id)+'>Send</button></div>'
   +'<button'+(st==='addressed'?' class="primary"':'')+A('click','resolve',t.id,st!=='resolved')+'>'+(st==='resolved'?'Reopen':'Resolve')+'</button>'
   +(t.addressed&&st!=='open'?' <button'+A('click','openRev',t.addressed.rev)+'>View revision '+t.addressed.rev+'</button>':'')
   +(t.anchorState&&t.anchorState.blockId&&!orphan?' <button'+A('click','show',t.anchorState.blockId)+'>Show</button>':'')+'</div></div>';
}
const proposedThreads=()=>new Set((D.ps||[]).flatMap(p=>(p.itemViews||[]).map(v=>v.threadId).filter(Boolean)));
let resolvedOpen=false;
function commentsTab(){
  const by3={open:[],addressed:[],resolved:[]};D.cs.forEach(t=>by3[stateOf(t)].push(t));
  const sect=(name,list,empty)=>'<div class="sect">'+name+' · '+list.length+'</div>'+(list.map(threadCard).join('')||'<p><small>'+empty+'</small></p>');
  return '<div class="card"><b>New comment</b><div><small>'+(sel?'on <code>'+e(sel.id)+'</code>'+(sel.quote?' · “'+e(sel.quote)+'”':''):'Click a block in the document to anchor it, or leave it as a document comment.')+'</small></div>'
   +'<textarea id="nc" rows="2" aria-autocomplete="list" aria-label="New comment" placeholder="Write a comment… (@ to tag someone)"></textarea><p><button class="primary"'+A('click','addComment')+'>Comment</button>'+(sel?' <button'+A('click','clearAnchor')+'>Clear anchor</button>':'')+'</p></div>'
   +(D.cs.length?sect('Open',by3.open,'Nothing open.')+(by3.addressed.length?sect('Addressed',by3.addressed,''):'')
   +'<details id="resolved"'+(resolvedOpen?' open':'')+'><summary'+A('click','toggleResolved')+'>Resolved · '+by3.resolved.length+'</summary>'+(by3.resolved.map(threadCard).join('')||'<p><small>Nothing resolved yet.</small></p>')+'</details>':'<p>No comments yet.</p>');
}
function historyTab(){
  return '<p><button'+A('click','verify')+'>Verify trail</button> <button'+A('click','audit')+'>Audit log</button></p><div id="aux"></div>'
   +D.h.slice().reverse().map(x=>'<div class="card'+(mode.kind==='rev'&&mode.n===x.rev?' focus':'')+'" id="rv-'+x.rev+'"><b>rev '+x.rev+'</b> <small>'+e(x.source)+' · '+nm(x.author)+' · '+new Date(x.at).toLocaleString()+' · '+x.changes+' change(s)'+(x.keyframe?' · keyframe':'')+'</small><br>'
     +'<button'+A('click','viewRev',x.rev)+'>View</button> '+(x.rev>1&&x.rev<=D.h.length?'<button'+A('click','revert',x.rev)+'>Revert this change</button> ':'')+(x.rev<D.h.length?'<button'+A('click','restore',x.rev)+'>Restore this version</button>':'')+'</div>').join('');
}
const ROLES=['viewer','commenter','editor','owner'];
const SAY={viewer:'view it',commenter:'comment on it',editor:'edit it'};
function accessCard(own){
  const a=D.mb.access||{};
  const W=D.mb.workspace||{};
  if(!own)return '<div class="card"><b>General access</b><p>'+(a.company?'Everyone in '+e(W.name)+' can '+SAY[a.company]+'.':'Only the people listed here can open this document.')+'</p></div>';
  const opts=[['','No access'],['viewer','Can view'],['commenter','Can comment'],['editor','Can edit']];
  return '<div class="card"><b>General access</b><p><label>Everyone in '+e(W.name)+'<br><select'+A('change','setCompany')+''+(a.companyAllowed===false?' disabled':'')+'>'+opts.map(o=>'<option value="'+o[0]+'"'+((a.company||'')===o[0]?' selected':'')+'>'+o[1]+'</option>').join('')+'</select></label></p>'
   +(a.companyAllowed===false?'<p class="warn"><small>Unavailable: anyone can create an account on this server. Set ALLOWED_DOMAINS to restrict who signs in.</small></p>':'')
   +((D.mb.workspaces||[]).length>1?'<p><label>Workspace<br><select'+A('change','moveTo')+'>'+D.mb.workspaces.map(w=>'<option value="'+e(w.id)+'"'+(w.id===W.id?' selected':'')+'>'+e(w.name)+'</option>').join('')+'</select></label></p>':'')
   +(a.linksAllowed===false?'<p class="warn"><small>Read-only links are turned off.</small></p></div>':a.link?'<p><label>Read-only link<br><input id="lk" readonly value="'+e(a.link)+'"'+A('focus','selectAll')+'></label></p><p><button class="primary"'+A('click','copyLink')+'>Copy link</button> <button'+A('click','linkOff')+'>Turn off</button></p><small>Anyone holding this link can view the document without signing in. Turning it off kills this link for good.</small></div>'
     :'<p><button'+A('click','setAccess',{link:true})+'>Create a read-only link</button></p><small>Anyone holding the link will be able to view the document without signing in.</small></div>');
}
function collectionCard(){
  if(!['editor','owner'].includes(D.mb.role))return D.mb.collection?'<div class="card"><b>Collection</b><p>'+e(D.mb.collection)+'</p></div>':'';
  return '<div class="card"><label><b>Collection</b><input list="cols" maxlength="80" autocomplete="off" placeholder="None" value="'+e(D.mb.collection)+'"'+A('change','setCollection')+A('keydown','blurOnEnter')+'></label><datalist id="cols">'+(D.mb.collections||[]).map(c=>'<option value="'+e(c)+'"></option>').join('')+'</datalist><small>Groups documents on the home page. Clear it to take this document out.</small></div>';
}
function deleteCard(){
  return '<div class="card"><b>Delete this document</b><p><small>It disappears for everyone and its read-only link stops working. Whoever runs this server can bring it back until it is erased for good, on request or to free space. To confirm, type its title:</small></p><form'+A('submit','deleteDoc')+'><p><input id="dt" autocomplete="off" aria-label="Document title" placeholder="'+e(D.mb.title)+'"></p><p><button class="danger">Delete document</button></p><p id="dterr" class="bad" role="alert"></p></form></div>';
}
function peopleTab(){
  const own=D.mb.role==='owner';
  const pick=(r,i)=>'<select data-i="'+i+'"'+A('change','setRole')+'>'+ROLES.map(x=>'<option'+(x===r?' selected':'')+'>'+x+'</option>').join('')+'</select>';
  return accessCard(own)+collectionCard()+(own?'<div class="card"><b>Share with someone</b><p><input id="pe" type="email" placeholder="Email address"></p><p><select id="pr">'+ROLES.map(x=>'<option'+(x==='commenter'?' selected':'')+'>'+x+'</option>').join('')+'</select> <button class="primary"'+A('click','share')+'>Share</button></p><small>No email is sent. If they have no account yet, access starts when they first sign in with this address.</small></div>':'')
   +(own?deleteCard():'')
   +D.mb.members.map((m,i)=>'<div class="card"><b>'+e(m.name)+'</b>'+(m.you?' <small>(you)</small>':'')+(m.agent?' <span class="badge">agent</span>':'')+(m.email?'<br><small>'+e(m.email)+'</small>':'')+'<p>'+(own&&!m.you?pick(m.role,i):e(m.role))+(own&&!m.you?' <button data-i="'+i+'"'+A('click','unshare')+'>Remove</button>':'')+'</p></div>').join('')
   +D.mb.invites.map(v=>'<div class="card"><b>'+e(v.email)+'</b> <span class="badge">invited</span><p>'+e(v.role)+' <button'+A('click','uninvite',v.id)+'>Cancel</button></p></div>').join('');
}
function render(){
  closeSug();drawn=JSON.stringify(D);
  const ps=D.ps||[];
  side.innerHTML='<div class="tabs">'+['proposals','comments','history','people'].map(t=>{const n=t==='proposals'?ps.length:t==='comments'?D.cs.filter(c=>c.status!=='resolved').length:null;return '<button class="'+(tab===t?'on':'')+'"'+A('click','openTab',t)+'><span class="tl">'+t+'</span>'+(n===null?'':'<span class="cnt">'+n+'</span>')+'</button>'}).join('')+'</div>'
   +(tab==='proposals'?(ps.map(proposalCard).join('')||'<p>No open proposals.</p>'):tab==='comments'?commentsTab():tab==='people'?peopleTab():historyTab());
  for(const id in drafts){const x=document.getElementById(id);if(x)x.value=drafts[id]}
}

// ---- drafts and @ suggestions ----
// What is typed in a comment field survives redraws; picks remembers who was chosen from the list.
const drafts={},picks={};
const sent=id=>{delete drafts[id];delete picks[id]};
const isField=x=>x&&(x.id==='nc'||/^rp-/.test(x.id));
const fold=s=>String(s).normalize('NFD').replace(/[\u0300-\u036f'’]/g,'').toLowerCase();
const sug=document.getElementById('sug');let S=null,done=null;
function closeSug(){if(!S)return;S.el.removeAttribute('aria-activedescendant');S.el.removeAttribute('aria-controls');S=null;sug.style.display='none'}
function openSug(el){
  const m=/(?:^|[\s(])@([^\n@]{0,40})$/.exec(el.value.slice(0,el.selectionStart));
  if(!m)return closeSug();
  const at=el.selectionStart-m[1].length-1,q=fold(m[1]);
  if(done&&done.id===el.id&&done.at===at&&el.value.startsWith(done.text,at))return closeSug();
  const hits=D.pp.filter(p=>p.id!==D.mb.you&&(fold(p.name).startsWith(q)||fold(p.name).split(/\s+/).some(w=>w.startsWith(q))||(p.agent&&fold(p.id).startsWith(q)))).slice(0,8);
  if(!hits.length)return closeSug();
  S={el,at,hits,i:0};
  sug.innerHTML=hits.map((p,i)=>'<div role="option" id="sg-'+i+'" data-i="'+i+'">'+e(p.name)+(p.agent?' <span class="badge">agent</span>':'')+'</div>').join('');
  sug.style.display='block';el.setAttribute('aria-controls','sug');
  const b=el.getBoundingClientRect(),h=sug.offsetHeight;
  sug.style.left=Math.max(4,Math.min(b.left,innerWidth-sug.offsetWidth-4))+'px';
  sug.style.top=(b.bottom+h+4>innerHeight?Math.max(4,b.top-h-2):b.bottom+2)+'px';
  mark(0);
}
function mark(i){S.i=(i+S.hits.length)%S.hits.length;[...sug.children].forEach((x,k)=>{x.setAttribute('aria-selected',k===S.i);if(k===S.i)x.scrollIntoView({block:'nearest'})});S.el.setAttribute('aria-activedescendant','sg-'+S.i)}
function pick(i){
  const {el,at,hits}=S,p=hits[i],text='@'+(p.agent?p.id:p.name)+' ',end=el.selectionStart;
  el.value=el.value.slice(0,at)+text+el.value.slice(end);
  el.focus();el.setSelectionRange(at+text.length,at+text.length);
  drafts[el.id]=el.value;if(!p.agent)(picks[el.id]=picks[el.id]||[]).push(p.id);
  done={id:el.id,at,text};closeSug();
}
side.addEventListener('input',ev=>{if(!isField(ev.target))return;drafts[ev.target.id]=ev.target.value;openSug(ev.target)});
side.addEventListener('keydown',ev=>{
  if(!S||ev.target!==S.el||ev.isComposing)return;
  if(ev.key==='ArrowDown')mark(S.i+1);else if(ev.key==='ArrowUp')mark(S.i-1);
  else if(ev.key==='Enter'||ev.key==='Tab')pick(S.i);else if(ev.key==='Escape')closeSug();else return;
  ev.preventDefault()});
side.addEventListener('focusout',closeSug);side.addEventListener('scroll',closeSug);
sug.addEventListener('mousedown',ev=>{ev.preventDefault();const x=ev.target.closest('[data-i]');if(x&&S)pick(Number(x.dataset.i))});

// ---- actions ----
const people=(b,p)=>api('/api/docs/'+DOC+'/members'+(p||''),'POST',b);
async function share(){const u=document.getElementById('pe').value.trim();if(!u)return;const r=await people({user:u,role:document.getElementById('pr').value});if(r.status!==200)return alert(r.body.error||r.body.message||r.body.reason);document.activeElement.blur();await refresh()}
async function setRole(s){const m=D.mb.members[s.dataset.i];const r=await people({user:m.id,role:s.value,agent:m.agent});if(r.status!==200)alert(r.body.error||r.body.message||r.body.reason);s.blur();await refresh()}
async function unshare(b){const m=D.mb.members[b.dataset.i];if(!confirm('Remove '+m.name+' from this document?'))return;await people({user:m.id},'/remove');await refresh()}
async function deleteDoc(ev){ev.preventDefault();const r=await api('/api/docs/'+DOC+'/delete','POST',{title:document.getElementById('dt').value});if(r.status!==200){document.getElementById('dterr').textContent=r.body.message||r.body.error||'That did not work.';return}location.href='/'}
async function uninvite(id){await people({invite:id},'/remove');await refresh()}
async function setAccess(b){const r=await api('/api/docs/'+DOC+'/access','POST',b);if(r.status!==200)alert(r.body.error||r.body.message||r.body.reason);if(document.activeElement)document.activeElement.blur();await refresh()}
async function linkOff(){if(confirm('Turn off this link? It stops working at once, and turning link access on again makes a different link.'))await setAccess({link:false})}
async function copyLink(b){const x=document.getElementById('lk');try{await navigator.clipboard.writeText(x.value);b.textContent='Copied'}catch(err){x.focus();x.select()}}
async function moveTo(x){const r=await api('/api/docs/'+DOC+'/workspace','POST',{workspace:x.value});if(r.status!==200)alert(r.body.error||r.body.message||r.body.reason);x.blur();await refresh()}
async function setCollection(x){const r=await api('/api/docs/'+DOC+'/collection','POST',{name:x.value.trim()||null});if(r.status!==200)alert(r.body.error||r.body.message||r.body.reason);if(!busy())await refresh()}
function toast(r,what){if(!r.body.ok&&r.body.ok!==undefined)alert(what+' refused: '+(r.body.reason||r.body.error)+(r.body.message?' — '+r.body.message:''))}
async function preview(id){const all=document.querySelectorAll('.it-'+id),items=chosenOf(id);
  if(!items.length)return backToHead();
  if(items.length===all.length)items.length=0;
  const r=await api('/api/proposals/'+id+'/preview'+(items.length?'?items='+items.join(','):''));
  if(!r.body.ok)return alert('Cannot preview: '+(r.body.message||r.body.code));
  mode={kind:'preview',id};setBanner('Previewing <b>'+e(id)+'</b> (not applied). Changed blocks are outlined.');setFrame('/frame/'+DOC+'?preview='+id+(items.length?'&items='+items.join(','):''),r.body.changed);frame.onload=function(){markBlocks(r.body.changed,true)}}
async function act(id,what,v,n){let body={};
  if(what==='accept'){body={seenVersion:v};const chosen=chosenOf(id);if(!chosen.length)return;if(chosen.length<n)body.items=chosen}
  const r=await api('/api/proposals/'+id+'/'+what,'POST',body);toast(r,what);await backToHead();await refresh()}
async function addComment(){const t=document.getElementById('nc').value.trim();if(!t)return;
  const r=await api('/api/docs/'+DOC+'/comments','POST',{body:t,blockId:sel&&sel.id,quote:sel&&sel.quote||null,people:picks.nc||[]});toast(r,'comment');if(r.status!==201)return;sent('nc');sel=null;await refresh()}
async function reply(id){const i=document.getElementById('rp-'+id);if(!i.value.trim())return;const r=await api('/api/docs/'+DOC+'/comments','POST',{body:i.value,threadId:id,people:picks['rp-'+id]||[]});toast(r,'reply');if(r.status!==201)return;sent('rp-'+id);await refresh()}
async function resolve(id,on){await api('/api/docs/'+DOC+'/comments/'+id+'/'+(on?'resolve':'reopen'),'POST');await refresh()}
function show(id){markBlocks([id],true)}
async function viewRev(n){const r=await api('/api/docs/'+DOC+'/revision/'+n);if(r.status!==200)return alert('no such revision');
  const ids=(r.body.changes||[]).flatMap(c=>[c.block].concat(c.added||[],(c.absorbed||[]).map(a=>a.id))).filter(Boolean);
  mode={kind:'rev',n};setBanner('Viewing <b>rev '+n+'</b> (read-only). Changed parts are outlined.');setFrame('/frame/'+DOC+'?rev='+n,ids);frame.onload=function(){markBlocks(ids,true)}}
// The label on an addressed comment: History at the revision that answered it, its changed parts outlined.
async function openRev(n){tab='history';await viewRev(n);render();const c=document.getElementById('rv-'+n);if(c)c.scrollIntoView({block:'center'})}
async function revert(n){const r=await api('/api/docs/'+DOC+'/revert','POST',{rev:n});
  if(!r.body.ok)return alert('Cannot revert: '+(r.body.message||r.body.reason));
  alert('Revert proposed as '+r.body.proposal.id+(r.body.skipped.length?' — '+r.body.skipped.length+' part(s) changed since and were left out':'')+'. Review it under proposals.');tab='proposals';await refresh()}
async function restore(n){if(!confirm('Make rev '+n+' the current version? This adds a new revision; nothing is erased.'))return;const r=await api('/api/docs/'+DOC+'/restore','POST',{rev:n});toast(r,'restore');await backToHead();await refresh()}
async function verify(){const r=await api('/api/docs/'+DOC+'/verify');document.getElementById('aux').innerHTML='<div class="card '+(r.body.ok?'ok':'bad')+'">'+(r.body.ok?'Trail intact':'PROBLEMS')+' · '+r.body.revisions+' revisions, '+r.body.keyframes+' keyframes, '+r.body.auditEvents+' audit events'+(r.body.problems||[]).map(p=>'<div>'+e(p.kind)+': '+e(p.message)+'</div>').join('')+'</div>'}
async function audit(){const r=await api('/api/docs/'+DOC+'/audit?limit=100');document.getElementById('aux').innerHTML='<div class="card scroll">'+r.body.slice().reverse().map(a=>'<div><small>#'+a.seq+' '+new Date(a.at).toLocaleString()+' · '+by(a.actor,a.data&&a.data.channel)+' · <b>'+e(a.type)+'</b></small></div>').join('')+'</div>'}
function openThread(c){
  const t=D.cs.find(x=>x.id===c||x.replies.some(y=>y.id===c));if(!t)return;
  focusT=t.id;tab='comments';if(stateOf(t)==='resolved')resolvedOpen=true;render();
  const card=document.getElementById('th-'+t.id);if(card)card.scrollIntoView({block:'center'});
  const a=t.anchorState;if(a&&a.blockId&&a.state!=='orphaned')frame.onload=function(){markBlocks([a.blockId],true)};
}
// Handlers named by data-click, data-change, ... (see DISPATCH); each gets the element, the event, then the arguments given with A().
Object.assign(ACT,{tick:(el,ev,id)=>tick(id),code:(el,ev,id,i,k)=>toggleCode(id,i,k),openRev:(el,ev,n)=>{ev.preventDefault();openRev(n)},toggleResolved:()=>{resolvedOpen=!resolvedOpen},backToHead,preview:(el,ev,id)=>preview(id),act:(el,ev,...a)=>act(...a),reply:(el,ev,id)=>reply(id),resolve:(el,ev,id,on)=>resolve(id,on),show:(el,ev,id)=>show(id),
  addComment,clearAnchor(){sel=null;render()},verify,audit,viewRev:(el,ev,n)=>viewRev(n),revert:(el,ev,n)=>revert(n),restore:(el,ev,n)=>restore(n),
  setCompany:el=>setAccess({company:el.value||null}),moveTo:el=>moveTo(el),selectAll:el=>el.select(),copyLink:el=>copyLink(el),linkOff,setAccess:(el,ev,b)=>setAccess(b),
  setCollection:el=>setCollection(el),blurOnEnter:(el,ev)=>{if(ev.key==='Enter')el.blur()},setRole:el=>setRole(el),share,unshare:el=>unshare(el),deleteDoc:(el,ev)=>deleteDoc(ev),uninvite:(el,ev,id)=>uninvite(id),
  openTab:(el,ev,t)=>{tab=t;render()}});
(async()=>{await load();render();const c=new URLSearchParams(location.search).get('c');if(c)openThread(c);setInterval(poll,4000)})();
`;

export function renderDoc(d, who, { unread = 0, nonce = '', theme = 'auto' } = {}) {
  const body = `<body data-doc="${esc(d.id)}"><header><a href="/">←</a><b class="doctitle">${esc(d.title)}</b><small>${esc(d.id)}</small>
<small id="rev"></small><a href="#" id="report" title="Report this page to the operator">Report</a><small id="rmsg" role="status"></small>${unread ? `<a href="/">${esc(unread)} unread</a>` : ''}${account(who, theme)}</header>
<div class="split"><div class="stage"><div class="banner" id="banner"></div>${hasScripts(d.html) ? SCRIPT_NOTE : ''}<iframe id="frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="document"></iframe></div><aside id="side">Loading…</aside></div><div id="sug" role="listbox" aria-label="People to tag"></div></body>`;
  return page(d.title, body, `${FRAME_JS}${CLIENT}${REPORT_JS(`'/api/docs/'+document.body.dataset.doc+'/report'`)}`, nonce, '', '', theme);
}
