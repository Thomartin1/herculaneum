// The guard: the only code that touches the frame's real page for the document. It runs on the frame's main thread, trusted,
// and applies the runtime's changes through an allowlist. It never parses markup: every node is made with createElement(NS)
// from an allowed name, every attribute set one by one from an allowed list, so no string can turn into an element here.
const HTML = 'http://www.w3.org/1999/xhtml', SVG = 'http://www.w3.org/2000/svg', MATHML = 'http://www.w3.org/1998/Math/MathML', XLINK = 'http://www.w3.org/1999/xlink';
const NSURI = [HTML, SVG, MATHML];
const set = (s) => new Set(s.split(/\s+/).filter(Boolean));

const HTML_OK = set(`a abbr address article aside b bdi bdo blockquote br button canvas caption center cite code col colgroup data datalist dd del
  details dfn dialog div dl dt em fieldset figcaption figure font footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input ins kbd label legend li main
  mark menu meter nav ol optgroup option output p pre progress q rp rt ruby s samp search section select slot small span strong style sub summary sup
  table tbody td template textarea tfoot th thead time title tr u ul var wbr big tt strike nobr marquee`);
export const SVG_OK = set(`svg g defs desc title symbol use path rect circle ellipse line polyline polygon text tspan textPath linearGradient radialGradient
  stop pattern clipPath mask marker filter feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap
  feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feMerge feMergeNode feMorphology feOffset fePointLight
  feSpecularLighting feSpotLight feTile feTurbulence style switch`);
const MATH_OK = set(`math mi mn mo ms mtext mspace mrow mfrac msqrt mroot mstyle merror mpadded mphantom menclose msub msup msubsup munder mover
  munderover mmultiscripts mprescripts none mtable mtr mtd semantics annotation`);
// Named only so the refusal log says what was tried; anything not in the lists above is refused the same way.
const REFUSED_KNOWN = set(`script link meta base iframe frame frameset object embed applet form portal fencedframe noscript noembed noframes param
  plaintext xmp area map image foreignObject a animate animateMotion animateTransform set mpath discard feImage annotation-xml maction mglyph`);

const GLOBAL_ATTRS = set(`id class style title lang dir hidden tabindex role translate spellcheck draggable contenteditable inert slot part accesskey
  autofocus popover enterkeyhint inputmode`);
const ELEMENT_ATTRS = {
  a: 'href', img: 'src alt width height decoding loading sizes', canvas: 'width height',
  input: 'type name value checked disabled readonly required placeholder min max step minlength maxlength size pattern multiple list src alt width height',
  button: 'type name value disabled popovertarget popovertargetaction', select: 'name multiple size disabled required', option: 'value selected disabled label',
  optgroup: 'label disabled', textarea: 'name rows cols wrap placeholder disabled readonly required maxlength minlength', label: 'for', output: 'for name',
  fieldset: 'name disabled', meter: 'value min max low high optimum', progress: 'value max',
  td: 'colspan rowspan headers scope abbr align valign width height bgcolor nowrap', th: 'colspan rowspan headers scope abbr align valign width height bgcolor nowrap',
  table: 'border cellpadding cellspacing width align bgcolor summary frame rules', tr: 'align valign bgcolor height', col: 'span width align', colgroup: 'span width',
  tbody: 'align valign', thead: 'align valign', tfoot: 'align valign', ol: 'start reversed type', ul: 'type', li: 'value type', details: 'open name', dialog: 'open',
  time: 'datetime', data: 'value', del: 'datetime', ins: 'datetime', style: 'media', slot: 'name', font: 'color face size', div: 'align', p: 'align',
  h1: 'align', h2: 'align', h3: 'align', h4: 'align', h5: 'align', h6: 'align', hr: 'width size noshade align color', body: 'bgcolor text', marquee: 'direction behavior scrollamount',
};
for (const k of Object.keys(ELEMENT_ATTRS)) ELEMENT_ATTRS[k] = set(ELEMENT_ATTRS[k]);
const INPUT_TYPES = set('text search tel url email number range color date month week time datetime-local checkbox radio button reset submit hidden');
const MATH_ATTRS = set(`display mathvariant mathsize mathcolor mathbackground dir displaystyle scriptlevel fence separator stretchy symmetric largeop
  movablelimits accent accentunder form lspace rspace minsize maxsize linethickness columnalign rowalign columnspan rowspan columnlines rowlines frame
  width height depth voffset notation class id style intent arg encoding`);
const SVG_URL_ATTRS = set('href xlink:href');
const SHADOW_OK = set('article aside blockquote body div footer h1 h2 h3 h4 h5 h6 header main nav p section span');
const CALLS = set('focus blur select scrollIntoView setPointerCapture releasePointerCapture showModal close scrollTop scrollLeft');
const ID = /^-?\d{1,9}$/;

const isCustom = (tag) => /^[a-z][a-z0-9._-]*-[a-z0-9._-]*$/.test(tag) && !set('annotation-xml color-profile font-face font-face-src font-face-uri font-face-format font-face-name missing-glyph').has(tag);
const onlyData = (v) => /^\s*data:/i.test(v) && !/^\s*data:\s*text\/html/i.test(v);
const fragment = (v) => /^#[^\s"'<>]*$/.test(v);
// CSS may spell a function with escapes (u\72l(), so the value is read after them. Every url() must name an id (#a); the other functions that take an address as a string are refused.
const unescapeCss = (v) => v.replace(/\\([0-9a-f]{1,6})(?:\r\n|\s)?/gi, (m, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff) || 0xfffd)).replace(/\\(.)/g, '$1');
// A /* inside a string is not a comment, so the value is read both as written and without its comments: taking them out alone would let
// '/*' and '*/' in two strings hide the url() between them. Comments are found with indexOf because a lazy regex rescans to the end for every
// unclosed /*, which is quadratic, and the server also reads every inline style of a proposal with this (src/active.js).
const uncommented = (v) => { let out = '', at = 0; for (let i = v.indexOf('/*'); i >= 0; i = v.indexOf('/*', at)) { out += v.slice(at, i); const end = v.indexOf('*/', i + 2); if (end < 0) return out; at = end + 2; } return out + v.slice(at); };
const reaches = (c) => /image-set\(|-webkit-image-set\(|@import|\bsrc\(/i.test(c) || [...c.matchAll(/url\(\s*(['"]?)([^)'"]*)/gi)].some((m) => !m[2].startsWith('#'));
export const cssAddressRefused = (v) => reaches(unescapeCss(v)) || reaches(unescapeCss(uncommented(v)));

export function elementAllowed(ns, tag) {
  if (ns === 0) return HTML_OK.has(tag) || isCustom(tag);
  if (ns === 1) return SVG_OK.has(tag);
  if (ns === 2) return MATH_OK.has(tag);
  return false;
}
const nsIndex = (el) => (el.namespaceURI === SVG ? 1 : el.namespaceURI === MATHML ? 2 : el.namespaceURI === HTML ? 0 : -1);
const localName = (el) => el.localName;

/** Whether the document may set this attribute to this value on this element. A refusal names why. */
export function attributeVerdict(el, name, value) {
  const ns = nsIndex(el), tag = localName(el);
  if (!elementAllowed(ns, tag) && !(ns === 0 && (tag === 'html' || tag === 'head' || tag === 'body'))) return 'element not allowed';
  if (!/^[a-zA-Z][a-zA-Z0-9:_.-]*$/.test(name)) return 'not an attribute name';
  const n = name.toLowerCase();
  if (n.startsWith('on')) return 'event handler attribute';
  if (value !== null && /javascript:|vbscript:|livescript:/i.test(String(value).replace(/[\s\u0000-\u001f]+/g, ''))) return 'script address';
  if (ns === 1) {
    if (n.startsWith('xmlns')) return 'namespace attribute';
    if (SVG_URL_ATTRS.has(n)) return value === null || fragment(value) ? null : 'outside address';
    if (n.startsWith('xlink:')) return 'xlink attribute';
    if (set('attributename values from to by begin').has(n)) return 'animation attribute';
    if (value !== null && cssAddressRefused(value)) return 'outside address in url()';
    return null;
  }
  if (ns === 2) return !(MATH_ATTRS.has(n) || n.startsWith('data-')) ? 'MathML attribute not allowed' : value !== null && cssAddressRefused(value) ? 'outside address in url()' : null;
  if (n === 'style' && value !== null && cssAddressRefused(value)) return 'outside address in url()';
  if (n.startsWith('aria-') || /^data-[a-z0-9_.-]+$/.test(n)) return null;
  if (GLOBAL_ATTRS.has(n)) return null;
  const per = ELEMENT_ATTRS[tag];
  if (!per || !per.has(n)) return 'attribute not allowed on ' + tag;
  if (value === null) return null;
  if (tag === 'a' && n === 'href') return fragment(value) ? null : 'outside address';
  if (n === 'src') return onlyData(value) ? null : 'outside address';
  if (tag === 'input' && n === 'type') return INPUT_TYPES.has(String(value).toLowerCase()) ? null : 'input type ' + value;
  if (tag === 'button' && n === 'type' && !set('button submit reset').has(String(value).toLowerCase())) return 'button type';
  return null;
}

/** The mirror: a map from the runtime's node ids to real nodes, and the guarded operations on them. */
export function makeGuard(doc, { foreign, log }) {
  const nodes = new Map(), ids = new WeakMap();
  const refusals = [];
  const refuse = (what, why) => { if (refusals.length < 500) refusals.push(what + ': ' + why); log && log(what, why); };
  const pinned = (n) => n.nodeType === 1 && !elementAllowed(nsIndex(n), localName(n)) && !(n.namespaceURI === HTML && set('html head body').has(localName(n)));
  function adopt(id, node) { nodes.set(id, node); ids.set(node, id); }

  /** The page's tree as the runtime gets it, with the document's scripts, handler attributes and javascript: links taken out to run there. */
  function snapshot() {
    let next = 1;
    const scripts = [], handlers = {};
    const walk = (n) => {
      if (foreign(n)) return null;
      const i = next++;
      adopt(i, n);
      if (n.nodeType === 3) return { i, x: n.data };
      if (n.nodeType === 8) return { i, m: n.data };
      if (n.nodeType !== 1) return null;
      const t = { i, g: n.localName, a: [], c: [] };
      if (n.namespaceURI !== HTML) t.s = n.namespaceURI;
      for (const a of n.attributes) {
        t.a.push([a.name, a.value]);
        if (/^on/i.test(a.name)) handlers[i + ':' + a.name.toLowerCase()] = a.value;
        if (a.name === 'href' && /^\s*javascript:/i.test(a.value)) { let code = a.value.replace(/^\s*javascript:/i, ''); try { code = decodeURIComponent(code); } catch (x) {} handlers[i + ':href'] = code; }
      }
      if (n.localName === 'script' && n.namespaceURI === HTML && !n.src && /^(|text\/javascript|application\/javascript|module)$/i.test((n.getAttribute('type') || '').trim())) scripts.push({ id: i, code: n.textContent, module: /module/i.test(n.getAttribute('type') || '') });
      const holder = n.localName === 'template' && n.content ? n.content : n;
      for (const c of holder.childNodes) { const k = walk(c); if (k) t.c.push(k); }
      return t;
    };
    const tree = walk(doc.documentElement);
    return { tree, scripts: [...scripts.filter((s) => !s.module), ...scripts.filter((s) => s.module)], handlers };
  }

  function create(id, ns, tag) {
    if (!ID.test(String(id)) || nodes.has(id)) return refuse('create #' + id, 'id taken or not a number');
    ns = Number(ns); tag = String(tag).toLowerCase();
    if (ns === 1) tag = [...SVG_OK, ...REFUSED_KNOWN].find((t) => t.toLowerCase() === tag) || tag; // SVG names keep their capitals
    if (!elementAllowed(ns, tag)) { nodes.set(id, null); return refuse('create <' + tag + '>', REFUSED_KNOWN.has(tag) ? 'refused element' : 'element not in the allowlist'); }
    const el = ns === 0 ? doc.createElement(tag) : doc.createElementNS(NSURI[ns], tag);
    adopt(id, el);
  }
  function attr(id, name, value) {
    const el = nodes.get(id);
    if (!el || el.nodeType !== 1) return;
    name = String(name); value = value === null ? null : String(value);
    const why = pinned(el) ? 'element not allowed' : attributeVerdict(el, name, value);
    if (why) return refuse(`<${el.localName}> ${name}=${value === null ? '(remove)' : JSON.stringify(value.slice(0, 60))}`, why);
    if (value === null) { el.removeAttribute(name); return; }
    if (name.startsWith('xlink:')) el.setAttributeNS(XLINK, name, value); else el.setAttribute(name, value);
    const tag = el.localName;
    if ((tag === 'input' || tag === 'textarea') && name === 'value' && el.value !== value) el.value = value;
    if (tag === 'input' && name === 'checked') el.checked = true;
    if (tag === 'option' && name === 'selected') el.selected = true;
  }
  function removedAttr(id, name) {
    const el = nodes.get(id);
    if (el && el.localName === 'input' && name === 'checked') el.checked = false;
    if (el && el.localName === 'option' && name === 'selected') el.selected = false;
  }
  function children(id, list) {
    const parent = nodes.get(id);
    if (!parent || !Array.isArray(list)) return;
    if (pinned(parent)) return refuse(`children of <${parent.localName}>`, 'element not allowed');
    const want = [];
    for (const k of list) {
      const c = nodes.get(k);
      if (!c) continue;
      if (pinned(c) && c.parentNode !== parent) { refuse(`move <${c.localName}>`, 'refused element stays where the page put it'); continue; }
      if (c.nodeType === 1 && parent.localName === 'html' && c.localName !== 'head' && c.localName !== 'body') continue;
      want.push(c);
    }
    // A style's rules are read from all its text nodes joined, so an address split across nodes is checked whole.
    if (parent.localName === 'style' && cssAddressRefused(want.filter((c) => c.nodeType === 3).map((c) => c.data).join(''))) {
      refuse('style text', 'outside address');
      for (let j = want.length - 1; j >= 0; j--) if (want[j].nodeType === 3) want.splice(j, 1);
    }
    const keep = new Set(want);
    for (const c of [...parent.childNodes]) if (ids.has(c) && !keep.has(c)) parent.removeChild(c);
    // Nodes the runtime does not know (the viewer's own script and style) stay; mirrored nodes go before the trailing ones.
    let tail = null;
    for (let c = parent.lastChild; c && !ids.has(c); c = c.previousSibling) tail = c;
    for (let j = want.length - 1; j >= 0; j--) {
      const c = want[j], ref = j === want.length - 1 ? tail : want[j + 1];
      if (c.parentNode === parent && c.nextSibling === ref) continue;
      if (pinned(c)) continue;
      try { parent.insertBefore(c, ref); } catch (e) { refuse('insert', e.name); }
    }
  }
  function shadow(id, sid) {
    const el = nodes.get(id);
    if (!el || nodes.has(sid) || !ID.test(String(sid))) return;
    if (el.namespaceURI !== HTML || !(SHADOW_OK.has(el.localName) || isCustom(el.localName))) return refuse(`shadow root on <${el.localName}>`, 'not allowed');
    try { adopt(sid, el.shadowRoot || el.attachShadow({ mode: 'open' })); } catch (e) { refuse('shadow root', e.name); }
  }
  function call(id, method, args) {
    method = String(method);
    if (id === 0) { if (method === 'scrollTo') return scrollTo(Number(args[0]) || 0, Number(args[1]) || 0); return refuse('window.' + method, 'not allowed'); }
    const el = nodes.get(id);
    if (!el || el.nodeType !== 1 || pinned(el)) return;
    if (!CALLS.has(method)) return refuse(`<${el.localName}>.${method}()`, 'not allowed');
    try {
      if (method === 'scrollTop' || method === 'scrollLeft') el[method] = Number(args[0]) || 0;
      else if (method === 'scrollIntoView') el.scrollIntoView(typeof args[0] === 'boolean' ? args[0] : undefined);
      else if (method === 'setPointerCapture' || method === 'releasePointerCapture') el[method](Number(args[0]) || 0);
      else if (method === 'showModal' || method === 'close') { if (el.localName === 'dialog') { if (method === 'showModal' && !el.open) el.showModal(); if (method === 'close' && el.open) el.close(); } }
      else el[method]();
    } catch (e) { /* a refused call is not an error for the document */ }
  }
  function hash(v) { v = String(v); if (!/^(#[^\s]*)?$/.test(v) || v.length > 2000) return refuse('location', 'only a fragment'); if (location.hash !== v) location.hash = v; }
  function apply(list) {
    if (!Array.isArray(list)) return;
    for (const op of list) {
      if (!Array.isArray(op)) continue;
      const [k, id, a, b] = op;
      if (k === 'create') create(id, a, b);
      else if (k === 'text') { if (ID.test(String(id)) && !nodes.has(id)) adopt(id, doc.createTextNode(String(a))); }
      else if (k === 'comment') { if (ID.test(String(id)) && !nodes.has(id)) adopt(id, doc.createComment('')); }
      else if (k === 'attr') { attr(id, a, b); if (b === null) removedAttr(id, a); }
      else if (k === 'data') { const n = nodes.get(id); if (n && n.nodeType === 3) { if (n.parentNode && n.parentNode.localName === 'style' && cssAddressRefused([...n.parentNode.childNodes].map((c) => (c === n ? String(a) : c.nodeType === 3 ? c.data : '')).join(''))) refuse('style text', 'outside address'); else n.data = String(a); } }
      else if (k === 'children') children(id, a);
      else if (k === 'shadow') shadow(id, a);
      else if (k === 'drop' && Array.isArray(id)) drop(id);
    }
  }
  /** The runtime forgot these ids: the guard forgets a node only once it is out of the page, so the runtime can never detach one that shows. */
  function drop(list) {
    for (const d of list) {
      const n = nodes.get(d);
      if (n && n.isConnected) continue;
      nodes.delete(d);
      if (n) ids.delete(n);
    }
  }
  /** A canvas the document draws on: only an allowed <canvas> the mirror made or found. */
  function canvas(id) { const el = nodes.get(id); return el && el.namespaceURI === HTML && el.localName === 'canvas' ? el : null; }
  return { snapshot, apply, call, hash, canvas, nodes, ids, refusals, refuse };
}
