// Viewer. The document renders in an iframe with sandbox="allow-scripts" and NO allow-same-origin: in Chrome 152 and later its scripts
// (animations, charts) run, but in an opaque origin, so they cannot touch the app, its cookies or its API.
// The document's own policy header also blocks network access (connect/form/frame); WebRTC, dns-prefetch and preconnect are closed separately (below).
// The document is served from its own address (/frame/<id>, /s/<token>/frame; on a second domain when HERC_FRAME_DOMAIN is set) with its own policy header, so in Chrome 152 and later its inline scripts and
// handlers work as written (elsewhere the runner runs them, below). The app page that embeds it carries a policy whose frame-src is 'self' (the frame domain's origin when one is set): that is what stops a document's script or
// link from navigating its frame to an outside address, and the frame then shows a notice.
// The channels out of the frame are postMessage (which block was clicked, what text is selected, the page's computed background colour, and that Cmd or Ctrl+K was pressed) and, where the runner runs the document, one bare true when it stopped a runaway script; in Chrome 152 and later nothing else leaves once Connection-Allowlist is enforced.
// CSP does not govern WebRTC, dns-prefetch or preconnect; FRAME_CONNECTIONS below closes those in Chrome 152 and later. In every other
// browser the browser never runs the document's scripts: the runner (runner/, decision 0036) runs them inside QuickJS and applies their changes to the page
// through a guard, and the document's hint links are removed.
import { parse, serializeOuter } from 'parse5';
import { assetUrl } from './web.js';
import { THEMES, THEME_NAMES, NOTICE, STOPPED_NOTE } from './shared.js';
import { renderApp, surroundRule, parseRgb } from '../dist/ssr.mjs';
import { shownBackground, lookOf } from './docbg.js';
import { LOOK_STYLE, SCHEME_TOKENS, HUE_180, lookFrom } from './look.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const frameCsp = (scriptSrc) => `default-src 'none'; script-src ${scriptSrc}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'`;
const FRAME_STYLE = '[data-b]:hover{outline:1px dashed #8a2f1d88;outline-offset:2px}.herc-hl{outline:2px solid #d97706!important;outline-offset:2px;background-image:linear-gradient(#fbbf2422,#fbbf2422)}.herc-glow{box-shadow:0 0 0 3px #d9770699,0 0 22px #d9770677!important;transition:box-shadow .26s cubic-bezier(.3,1.3,.5,1)}@media(prefers-reduced-motion:reduce){.herc-glow{transition:none}}.herc-fresh{animation:herc-fresh 2.52s both}@keyframes herc-fresh{0%{box-shadow:0 0 0 0 #d9770600,0 0 0 0 #d9770600}10.3%,89.7%{box-shadow:0 0 0 3px #d9770699,0 0 22px #d9770677}100%{box-shadow:0 0 0 0 #d9770600,0 0 0 0 #d9770600}}@keyframes herc-still{from{box-shadow:0 0 0 3px #d9770699,0 0 22px #d9770677}to{box-shadow:0 0 0 0 #d9770600,0 0 0 0 #d9770600}}@media(prefers-reduced-motion:reduce){.herc-fresh{animation:herc-still 2.5s step-end both}}';
// The only channel out of the frame: which block was clicked, what text is selected, the page's computed background colour (the app accepts it only as rgb(n, n, n)), that Cmd or Ctrl+K was pressed (a bare true), and what to highlight or light up. The runner's own bare true, that it stopped a runaway script, travels the same way from its own script. It takes one more thing in: the look to show (light, dark or null), from the page that holds the frame and from no one else.
const BRIDGE_JS = String.raw`(function(){function blk(n){while(n&&n.nodeType!==1)n=n.parentNode;return n&&n.closest&&n.closest("[data-b]")}
document.addEventListener("click",function(ev){var b=blk(ev.target);if(!b)return;var s=String(getSelection()||"").trim();parent.postMessage({herc:1,block:b.getAttribute("data-b"),quote:s.slice(0,300)},"*")},true);
var LK=document.getElementById("herc-look"),TK=${JSON.stringify(SCHEME_TOKENS)},HU=${JSON.stringify(HUE_180)};
function inv(){return!!LK&&LK.media!=="not all"}
function rgbOf(v){var m=/^rgb\((\d+), (\d+), (\d+)\)$/.exec(v||"");return m?[+m[1],+m[2],+m[3]]:null}
function lin(v){v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)}
function tone(c){return c&&.2126*lin(c[0])+.7152*lin(c[1])+.0722*lin(c[2])<.179?"dark":"light"}
function flip(c){var a=[255-c[0],255-c[1],255-c[2]];return HU.map(function(r){return Math.min(255,Math.max(0,Math.round(r[0]*a[0]+r[1]*a[1]+r[2]*a[2])))})}
function own(l){var n=0,re=/prefers-color-scheme\s*:\s*(dark|light)|(?:min|max)-width\s*:\s*0\.000([12])px/gi;function fix(q){if(!q)return;var t=q.mediaText,u=t.replace(re,function(m,a,b){var s=a?a.toLowerCase():b==="1"?"dark":"light";return l?TK[s][s===l?0:1]:"prefers-color-scheme: "+s});if(u!==t)q.mediaText=u}function walk(rs){for(var i=0;i<rs.length&&n<20000;i++){n++;var r=rs[i];if(r.media)fix(r.media);if(r.cssRules)walk(r.cssRules)}}for(var i=0;i<document.styleSheets.length;i++){var s=document.styleSheets[i];if(s.ownerNode===LK)continue;fix(s.media);try{walk(s.cssRules)}catch(x){}}}
var last,wait=0;function raw(){for(var el of [document.documentElement,document.body]){var v=el&&getComputedStyle(el).backgroundColor;if(/^rgb\(\d+, \d+, \d+\)$/.test(v))return v}return null}
function bg(){wait=0;var c=raw(),l=LK&&LK.getAttribute("data-look");if(l){var m=tone(rgbOf(c))!==l?"all":"not all";if(LK.media!==m)LK.media=m}if(inv())c="rgb("+flip(rgbOf(c)||[255,255,255]).join(", ")+")";if(c!==last){last=c;parent.postMessage({herc:1,bg:c},"*")}}
function put(l){if(!LK)return;LK.media="not all";own(l);if(l){if(tone(rgbOf(raw()))!==l)LK.media="all";LK.setAttribute("data-look",l)}else LK.removeAttribute("data-look");last=void 0;bg()}
function soon(){if(!wait)wait=setTimeout(bg,250)}
function again(){var l=LK&&LK.getAttribute("data-look");if(l)put(l)}again();bg();addEventListener("load",function(){again();bg()});try{var mo=new MutationObserver(soon);mo.observe(document.documentElement,{attributes:true,attributeFilter:["class","style","bgcolor"]});document.body&&mo.observe(document.body,{attributes:true,attributeFilter:["class","style","bgcolor"]});document.addEventListener("transitionend",soon,true);document.addEventListener("animationend",soon,true)}catch(x){}
addEventListener("keydown",function(ev){if((ev.metaKey||ev.ctrlKey)&&!ev.altKey&&!ev.shiftKey&&String(ev.key).toLowerCase()==="k"){ev.preventDefault();parent.postMessage({herc:1,palette:true},"*")}},true);
addEventListener("message",function(ev){var d=ev.data||{};if(!d.herc)return;if("look"in d){if(ev.source===parent&&(d.look===null||d.look==="light"||d.look==="dark"))put(d.look);return}if(Array.isArray(d.fresh))d.fresh.forEach(function(id){if(typeof id!=="string"||!/^[\w-]{1,40}$/.test(id))return;var x=document.querySelector('[data-b="'+id+'"]');if(!x)return;x.classList.remove("herc-fresh");void x.offsetWidth;x.classList.add("herc-fresh");x.addEventListener("animationend",function f(e){if(e.target!==x||e.animationName.indexOf("herc-")!==0)return;x.classList.remove("herc-fresh");x.removeEventListener("animationend",f)})});if(d.glow){document.querySelectorAll(".herc-glow").forEach(function(x){x.classList.remove("herc-glow")});d.glow.forEach(function(id){var x=document.querySelector('[data-b="'+id+'"]');if(x)x.classList.add("herc-glow")});return}if(!("mark"in d))return;document.querySelectorAll(".herc-hl").forEach(function(x){x.classList.remove("herc-hl")});(d.mark||[]).forEach(function(id){var x=document.querySelector('[data-b="'+id+'"]');if(x){x.classList.add("herc-hl");if(d.scroll&&x.scrollIntoView)x.scrollIntoView({block:"center"})}})});})();`;

/** Chrome 152 and later enforce Connection-Allowlist, which is what closes WebRTC, dns-prefetch and preconnect for a document's own scripts.
 * Only a Chromium brand at that version in Sec-CH-UA counts; a request without the hint (plain HTTP away from localhost, any other browser) is sealed. */
export const chromeFamily = (headers) => Number(/(?:^|,)\s*"Chromium"\s*;\s*v="(\d+)/.exec(headers['sec-ch-ua'] || '')?.[1]) >= 152;
/** The first Firefox (Gecko) major version that enforces Connection-Allowlist by default, or null while none does (Mozilla bugs 2062159 and 2097582). Empty, so Firefox keeps the sealed
 * route. Setting it also means changing the script note (SCRIPT_NOTE here and app/viewer.jsx), the README's Viewer paragraph and test/gecko.test.js's empty-gate test, once release Firefox passes the name-lookup test of browser/firefox-native.test.js. */
export const GECKO_NATIVE_FROM = null;
/** The Firefox major version a User-Agent names, or null for anything else. Firefox sends no Sec-CH-UA, so the User-Agent is all there is: it must carry Gecko's rv: and
 * Firefox/ tokens, and not AppleWebKit (Firefox on iOS, FxiOS, is WebKit and has no Firefox/ token). The Firefox/ number is the version: ESR 115 says rv:109.0 Firefox/115.0,
 * so an rv: above it is no Firefox. A browser that lies about this only changes the policy of its own frame. */
export function geckoMajor(headers) {
  const ua = String(headers['user-agent'] || '');
  if (headers['sec-ch-ua'] || /AppleWebKit|FxiOS/.test(ua)) return null;
  const rv = /; rv:(\d{1,4})\.\d+[;)]/.exec(ua), ff = /(?:^|\s)Firefox\/(\d{1,4})\.\d+(?:\s|$)/.exec(ua);
  if (!rv || !ff || !/\sGecko\/\d+/.test(ua) || Number(rv[1]) > Number(ff[1])) return null;
  return Number(ff[1]);
}
/** Whether a Firefox that enforces Connection-Allowlist asks for this frame: the gate is set, its version is at or above it, and the frame comes from the frame domain,
 * where Firefox gives it a process of its own (same-site frames keep the sealed route). */
export const geckoNative = (headers, { from = GECKO_NATIVE_FROM, secondSite = false } = {}) => {
  const major = geckoMajor(headers);
  return secondSite && from != null && major != null && major >= from;
};
/** The Connection-Allowlist header of the document's own response: Chrome 152 and later then refuse every connection the document starts,
 * WebRTC (STUN/TURN), dns-prefetch and preconnect included, which CSP does not govern. Other browsers ignore it. */
export const FRAME_CONNECTIONS = '()';
// Elsewhere the browser itself runs none of the document's scripts: script-src admits only the viewer's bridge and the runner, by a nonce chosen per
// response, plus 'wasm-unsafe-eval' so the runner can compile its engine (it permits WebAssembly, never eval of text). Inline scripts, handler attributes
// and javascript: links stay refused. A hash would also admit an external script whose integrity attribute carries it (CSP3), which would make every
// reader's browser contact the author's server. The read-only link frame has the runner too, and no bridge.
// sandbox allow-scripts stays for the bridge and the runner.
export const FRAME_CSP = frameCsp("'unsafe-inline'");
/** The policy header of the document's own response: sealed on every side, and framed only by this app. */
// sandbox gives the response an opaque origin even when it is opened as a page, not only inside the sandboxed iframe.
// `ancestors` is 'self' when the app serves its own frames, and the app's origin when frames come from a second domain (HERC_FRAME_DOMAIN).
const frameHeader = (csp, ancestors) => `${csp}; sandbox allow-scripts; frame-ancestors ${ancestors}`;
export const FRAME_HEADER_CSP = frameHeader(FRAME_CSP, "'self'");
export const frameHeaderCsp = (ancestors) => frameHeader(FRAME_CSP, ancestors);
export const sealedHeaderCsp = (nonce, ancestors = "'self'") => frameHeader(frameCsp(nonce ? `'nonce-${nonce}' 'wasm-unsafe-eval'` : "'none'"), ancestors);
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
const legalLinks = '<p><small><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/legal">Legal notice</a></small></p>';

const SCRIPT_NOTE = '<p class="scriptnote" id="scriptnote">This document has scripts. In Chrome they run as written; in other browsers they run in a contained engine, where a script that runs too long is stopped.</p>';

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
 * `sealed` is for browsers that do not enforce Connection-Allowlist: the hint links are taken out of the markup, and the runner (loaded by the response's
 * nonce, which `runner` needs) runs the document's scripts, only for a document that has any. The runner comes last so it reads the whole document.
 * `runner` is `sealed` unless the browser runs the document's scripts itself (Firefox's native route keeps the hint-link removal but needs no runner).
 * `look` ('light' or 'dark') shows it in that tone for display only: its own prefers-color-scheme design first, then a colour invert (src/look.js). */
export function renderFrame(html, { bridge = false, sealed = false, nonce = '', look = null, runner = sealed } = {}) {
  look = lookFrom(look);
  const base = sealed ? stripHintLinks(html) : html;
  const shown = look ? lookOf(base, look) : null;
  const doc = shown ? shown.html : base;
  const at = afterDoctype(doc);
  const n = nonce ? ` nonce="${nonce}"` : '';
  // The bridge always gets the invert's style, switched off, so that a look picked in the viewer needs no new page.
  const invert = bridge || shown?.invert ? `<style id="herc-look"${sealed ? n : ''}${look ? ` data-look="${look}"` : ''}${shown?.invert ? '' : ' media="not all"'}>${LOOK_STYLE}</style>` : '';
  // The style carries the nonce too: the runner skips the nodes that carry it when it copies the page for the document, so the frame's own style stays out of it.
  return `${doc.slice(0, at)}<style${sealed ? n : ''}>${FRAME_STYLE}</style>${invert}${doc.slice(at)}${bridge ? `<script${n}>${BRIDGE_JS}</script>` : ''}${runner && hasScripts(doc) ? `<script${n} src="${assetUrl('runner.js')}"></script>` : ''}`;
}

/** The header every HTML page is sent with, with a nonce per response. Only a page that shows a document (`frames`) may frame our own address, or the frame domain's origin when one is set. */
const TURNSTILE = 'https://challenges.cloudflare.com';
export const pagePolicy = (nonce, { frames = false, captcha = false, frameOrigin = '' } = {}) => `default-src 'self'; script-src 'nonce-${nonce}'${captcha ? ` ${TURNSTILE}` : ''}; connect-src 'self'${captcha ? ` ${TURNSTILE}` : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src data: blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-src ${[frames && (frameOrigin || "'self'"), captcha && TURNSTILE].filter(Boolean).join(' ') || "'none'"}; child-src ${[frames && (frameOrigin || "'self'"), captcha && TURNSTILE].filter(Boolean).join(' ') || "'none'"}; frame-ancestors 'none'`;

/** Handlers cannot be inline attributes under pagePolicy: an element names its handler (data-click, data-submit, data-change, data-focus, data-keydown) and one listener per event finds it in ACT. */
const on = (ev, name, ...args) => ` data-${ev}="${name}"${args.length ? ` data-args="${esc(JSON.stringify(args))}"` : ''}`;
const DISPATCH = String.raw`const ACT={};
for(const [t,d] of [['click','click'],['submit','submit'],['change','change'],['focus','focusin'],['keydown','keydown']])document.addEventListener(d,ev=>{const el=ev.target.closest&&ev.target.closest('[data-'+t+']');const f=el&&ACT[el.dataset[t]];if(f)f(el,ev,...JSON.parse(el.dataset.args||'[]'))});
`;

/** The scroll H: two rolls joined by a bar. The wordmark spells HERCULANEUM in Cinzel capitals with it as the H; a screen reader reads "Herculaneum" (Minimal shows plain text). */
const SCROLL_H = '<svg viewBox="0 -1.6 19 27.2" aria-hidden="true"><rect x="1" y="0" width="5" height="24" rx="2.5"/><rect x="13" y="0" width="5" height="24" rx="2.5"/><rect x="2.4" y="-1.6" width="2.2" height="2.6" rx=".6"/><rect x="14.4" y="-1.6" width="2.2" height="2.6" rx=".6"/><rect x="2.4" y="23" width="2.2" height="2.6" rx=".6"/><rect x="14.4" y="23" width="2.2" height="2.6" rx=".6"/><rect x="6" y="10.2" width="7" height="3.6"/></svg>';
const wordmark = (tag = 'b', cls = 'wordmark') => `<${tag} class="${cls}"><span class="lk" aria-hidden="true"><span class="lkh">${SCROLL_H}</span>erculaneum</span><span class="wt">Herculaneum</span></${tag}>`;
const LOOK_NAMES = { '': 'As made', light: 'Light', dark: 'Dark' };
/** The display switch on the read-only link page: the one choice per browser (cookie herc_look, set by theme.js), shown by the server in the frame's address. */
const lookMenu = (look) => `<span class="lookswitch" role="group" aria-label="Show the document">${Object.entries(LOOK_NAMES).map(([v, n]) => `<button type="button" data-look-page="${v}" aria-pressed="${v === (look || '')}">${n}</button>`).join('')}</span>`;
const themeMenu = (theme) => `<select class="thm" data-theme-menu aria-label="Theme">${THEMES.map((t) => `<option value="${t}"${t === theme ? ' selected' : ''}>${THEME_NAMES[t]}</option>`).join('')}</select>`;

const page = (title, body, script = '', nonce = '', tail = '', head = '', theme = 'auto', bg = null, looked = false) => `<!doctype html><html lang="en" data-theme="${THEMES.includes(theme) ? theme : 'auto'}"${bg ? ` class="docbg${looked ? ' looked' : ''}"` : ''}><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>${head}${bg ? `<style>${surroundRule(parseRgb(bg))}</style>` : ''}<link rel="icon" type="image/svg+xml" href="${assetUrl('favicon.svg')}"><link rel="stylesheet" href="${assetUrl('herculaneum.css')}">
${body}<script src="${assetUrl('theme.js')}" nonce="${nonce}"></script><script nonce="${nonce}">${DISPATCH}${script}</script>${tail}`;

const brand = `<b class="brand">${wordmark('span')}</b>`;




/** What someone holding a share link sees: the document alone, read-only, without signing in. */
export function renderShared(d, { token = null, legal = false, nonce = '', theme = 'auto', look = null, frameOrigin = '' } = {}) {
  look = lookFrom(look);
  return page(d.title, `<meta name="robots" content="noindex,nofollow"><div class="sharedpage"><header><b class="doctitle">${esc(d.title)}</b><small>Read-only</small><span class="acct">${lookMenu(look)}${themeMenu(theme)}</span></header>
<div class="stage shared">${hasScripts(d.html) ? SCRIPT_NOTE : ''}<iframe id="frame" sandbox="allow-scripts" referrerpolicy="no-referrer" title="document"${token ? ` src="${esc(frameOrigin)}/s/${esc(token)}/frame${look ? `?look=${look}` : ''}"` : ''}></iframe></div>
<footer class="sharedfoot"><span id="rmsg" role="status"></span> <a href="#" id="report">Report this page</a>${token ? `<dialog id="reportbox" class="dialog" aria-labelledby="reportask"><form method="dialog"><p class="dmsg" id="reportask">What is wrong with this page? (phishing, abuse, illegal content…)</p><p><input id="reportwhy" aria-labelledby="reportask" autocomplete="off"></p><p class="dbtn"><button type="button" id="reportno">Cancel</button><button type="submit" class="primary" value="go">Send</button></p></form></dialog>` : ''}${legal ? ' · <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/legal">Legal notice</a>' : ''}</footer></div>`, `${FRAME_JS}watchLeaving(document.getElementById('frame'));
` + REPORT_JS(token ? 'location.pathname+\'/report\'' : null) + STOPPED_JS, nonce, '', '', theme, shownBackground(d, look), !!look);
}

/** The runner stops a script that runs for over a second and tells the page that holds the frame; the page says so once, above the document. */
const STOPPED_JS = `
(function(){const f=document.getElementById('frame');addEventListener('message',function(ev){if(ev.source!==f.contentWindow||!ev.data||ev.data.herc!==1||ev.data.stopped!==true||document.getElementById('scriptstopped'))return;
  const p=document.createElement('p');p.className='scriptnote';p.id='scriptstopped';p.setAttribute('role','status');p.textContent=${JSON.stringify(STOPPED_NOTE)};f.parentNode.insertBefore(p,f)})})();`;

/** The Report link's behaviour, shared by the share page and the document page: ask why, post it, say what happened. */
const REPORT_JS = (url) => url ? `
(function(){const box=document.getElementById('reportbox'),why=document.getElementById('reportwhy');
document.getElementById('reportno').onclick=function(){box.close()};
document.getElementById('report').onclick=function(ev){ev.preventDefault();why.value='';box.returnValue='';box.showModal();why.focus()};
box.onclose=async function(){const reason=why.value.trim();if(!reason||box.returnValue!=='go')return;
  const r=await fetch(${url},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({reason})});const m=document.getElementById('rmsg');
  if(m)m.textContent=r.ok?'Thank you, the operator was told.':r.status===429?'Too many reports: try again later.':'Could not send the report.'};})();` : `document.getElementById('report').hidden=true;`;

/** Runs in the page. A frame navigation blocked by frame-src is reported to this page: put the notice in the frame instead of the browser's blocked page. */
const FRAME_JS = String.raw`const NOTICE=${JSON.stringify(NOTICE)};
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

/** What the sign-in and front pages do: sign in with a password or a provider, or ask for the link that sets a password. */
const signInScript = (siteKey) => `${NEXT}
${POST}
${captchaScript(siteKey)}
const WHY={email_not_verified:'Your identity provider did not confirm your email address.',domain_not_allowed:'This email domain is not allowed here.',account_not_linked:'This address already has an account that uses another sign-in method.',access_denied:'Sign-in was cancelled.',accounts_full:'No new accounts are accepted right now: this service is full.',rate_limited:'Too many accounts were created from your address. Try again tomorrow.',INVALID_TOKEN:'That link was already used or is not valid. Ask for a new one.',EXPIRED_TOKEN:'That link has expired. Ask for a new one.',ATTEMPTS_EXCEEDED:'That link was already used. Ask for a new one.'};
if(q.get('error'))err(WHY[q.get('error')]||'Sign-in did not work. Please try again.');
const v=id=>document.getElementById(id).value;
async function social(provider){const r=await post('/api/auth/sign-in/social',{provider,callbackURL:next,errorCallbackURL:'/login'});r.ok&&r.b.url?location.href=r.b.url:err(r.b.message||'Sign-in is not available right now.')}
async function local(ev){ev.preventDefault();const r=await post('/api/auth/sign-in/local',{email:v('email'),name:v('name')});r.ok?location.href=next:err(r.b.message||'Sign-in failed.')}
async function password(ev){ev.preventDefault();err('');const r=await post('/api/auth/sign-in/email',{email:v('email'),password:v('password')},cap());recap();r.ok?location.href=next:err(r.status===429?(r.b.message||'Too many attempts. Try again later.'):r.status===401?'Wrong email or password.':(r.b.message||'Sign-in did not work. Please try again.'))}
async function link(ev){ev.preventDefault();err('');if(!document.getElementById('email').reportValidity())return;const r=await post('/api/auth/herc/link',{email:v('email')},cap());recap();r.ok?document.getElementById('ok').textContent='Check your mail. If we can send you a link, it is there: it works once, for 30 minutes, and opens a page where you choose a password.':err(r.b.message||'Could not send the link.')}
Object.assign(ACT,{social:(el,ev,id)=>social(id),local:(el,ev)=>local(ev),password:(el,ev)=>password(ev),link:(el,ev)=>link(ev)});`;

const emailField = (auto) => `<p><label>Email <input id="email" type="email" required autocomplete="email"${auto ? ' autofocus' : ''}></label></p>`;
const socialButtons = (methods) => {
  const social = (id, label) => `<p><button class="primary wide" ${on('click', 'social', id)}>${esc(label)}</button></p>`;
  return `${methods.oidc ? social('oidc', `Continue with ${methods.oidc}`) : ''}${methods.google ? social('google', 'Continue with Google') : ''}${methods.claude ? social('claude', 'Continue with Claude') : ''}`;
};

export function renderLogin(methods, { legal = false, terms = '', nonce = '', theme = 'auto' } = {}) {
  let form = '';
  if (methods.local) form = `<form${on('submit', 'local')}>${emailField(true)}<p><label>Name (first time only) <input id="name" autocomplete="name"></label></p>${wide('Continue')}</form><p><small>Local mode: no password is checked, and this server only answers on this computer.</small></p>`;
  else if (methods.password) {
    form = `<form${on('submit', 'password')}>${emailField(false)}
<p><label>Password <input id="password" type="password" autocomplete="current-password" required></label></p>${captchaBox(methods.captcha)}${wide('Sign in')}
${methods.link ? `<p><button type="button" class="wide"${on('click', 'link')}>No password yet, or forgot it?</button></p><p><small>We email you a link. It opens a page where you choose a password, which is also how you create an account.</small></p>` : '<p><small>Accounts and password resets are handled by whoever runs this server.</small></p>'}</form>`;
  }
  const body = `<main class="narrow">${wordmark('h1')}<p>Sign in to open your documents.</p>
${socialButtons(methods)}
${form}<p id="err" class="bad" role="alert"></p><p id="ok" role="status"></p>${legal ? `<p><small>By signing in you accept the <a href="/terms">terms</a> (version ${esc(terms)}); the version you accept at your first sign-in and the date are recorded with your account.</small></p>${legalLinks}` : ''}</main>`;
  return page('Sign in · Herculaneum', body, signInScript(methods.captcha), nonce, captchaTail(methods.captcha, nonce), '', theme);
}

/** What a signed-out visitor sees at /: the one page search engines may index. */
export function renderFront(methods, { legal = false, terms = '', nonce = '', theme = 'auto' } = {}) {
  const signup = methods.link
    ? `<form${on('submit', 'link')}>${emailField(false)}${captchaBox(methods.captcha)}${wide('Email me a link')}</form><p><small>We email you a link, which proves the address is yours. It opens a page where you choose a password, and your account is created when you do.</small></p>`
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

/** Where the emailed link lands: it asks for the password. Opening the page uses nothing up, so a mail scanner that follows links does no harm. */
export function renderLinkPassword(link, { token = '', nonce = '', theme = 'auto' } = {}) {
  const body = link
    ? `<main class="narrow">${wordmark('h1')}<p>Choose a password for <b>${esc(link.email)}</b>.</p><form${on('submit', 'choose')}>
${link.known ? '' : `<p><label>First name (optional) <input id="first-name" autocomplete="given-name" maxlength="40"></label></p><p><label>Last name (optional) <input id="last-name" autocomplete="family-name" maxlength="40"></label></p>`}
<p><label>Password (15 to 128 characters) <input id="password" type="password" autocomplete="new-password" minlength="15" maxlength="128" required autofocus></label></p>${wide('Save and sign in')}</form>
<p><small>Any characters, spaces included: a few ordinary words make a good one. This ends every other session of this account.</small></p><p id="err" class="bad" role="alert"></p></main>`
    : `<main class="narrow">${wordmark('h1')}<p>That link was already used or has expired.</p><p><a href="/login">Ask for a new one</a></p></main>`;
  return page('Choose a password · Herculaneum', body, `${POST}
const names=()=>{const f=document.getElementById('first-name');return f?{firstName:f.value,lastName:document.getElementById('last-name').value}:{}};
ACT.choose=async(el,ev)=>{ev.preventDefault();err('');const r=await post('/api/auth/herc/link/complete',{token:${jsString(token)},password:document.getElementById('password').value,...names()});
  r.ok?location.href='/':err(r.b.message||'Could not save the password.')};`, nonce, '', '', theme);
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



// ---- the signed-in pages: React, rendered here and hydrated by dist/app.js ----
const dataJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
/** The page shell around a React page: the server's rendering inside #root, its props for the browser as inert JSON, then the two scripts under the nonce. `bg` is the document's own background from the server's reading, as three integers. */
function reactPage(title, props, { nonce = '', theme = 'auto', bg = null, looked = false, frameOrigin = '' } = {}) {
  const t = THEMES.includes(theme) ? theme : 'auto';
  return `<!doctype html><html lang="en" data-theme="${t}"${frameOrigin ? ` data-frame-origin="${esc(frameOrigin)}"` : ''}${bg ? ` class="docbg${looked ? ' looked' : ''}"` : ''}><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="icon" type="image/svg+xml" href="${assetUrl('favicon.svg')}"><link rel="stylesheet" href="${assetUrl('herculaneum.css')}">${bg ? `<style>${surroundRule(parseRgb(bg))}</style>` : ''}
<div id="root">${renderApp({ ...props, theme: t })}</div><script type="application/json" id="herc-props">${dataJson({ ...props, theme: t })}</script><script src="${assetUrl('theme.js')}" nonce="${nonce}"></script><script src="${assetUrl('app.js')}" nonce="${nonce}"></script>`;
}

export const renderIndex = (data, who, { legal = false, nonce = '', theme = 'auto', frameOrigin = '' } = {}) => reactPage('Herculaneum', { page: 'home', ...data, who, legal }, { nonce, theme, frameOrigin });
export const renderAccount = (who, { password = false, hasPassword = false, link = false, deletable = false, tokens = false, nameFields = null, nonce = '', theme = 'auto' } = {}) => reactPage('Account · Herculaneum', { page: 'account', who, password, hasPassword, link, deletable, tokens, nameFields }, { nonce, theme });
export const renderWorkspaces = (data, who, { nonce = '', theme = 'auto' } = {}) => reactPage('Workspaces · Herculaneum', { page: 'workspaces', ...data, who }, { nonce, theme });
export const renderDevice = (who, { ends = 0, nonce = '', theme = 'auto' } = {}) => reactPage('Connect a terminal · Herculaneum', { page: 'device', who, ends }, { nonce, theme });
export function renderDoc(d, who, { unread = 0, nonce = '', theme = 'auto', look = null, frameOrigin = '' } = {}) {
  look = lookFrom(look);
  return reactPage(d.title, { page: 'viewer', doc: { id: d.id, title: d.title, rev: d.rev }, who, unread, look, scriptNote: hasScripts(d.html) }, { nonce, theme, bg: shownBackground(d, look), looked: !!look, frameOrigin });
}
