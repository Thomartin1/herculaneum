// The one interface every model source sits behind:
//   complete({model, system, messages, tools, schema, maxTokens, timeoutMs, cacheKey, reasoning})
//     -> {message, toolCalls: [{id, name, args}], json, usage: {in, out, cachedIn}, model, latencyMs, requestId}
// messages: {role: 'user'|'assistant'|'tool', content, toolCalls?, toolCallId?, name?}. tools: [{name, description, parameters}].
// schema: {name, schema, strict?} (a JSON schema, strict unless `strict: false`); the reply is then parsed into `json`.

/** What went wrong with a call, without the provider's own words: those can echo a prompt or a key. */
export class ProviderError extends Error {
  /** kind: quota (402), rate (429), unavailable, timeout, bad-output, bad-request, not-configured */
  constructor(kind, { status = null, requestId = null, message } = {}) {
    super(message ?? `provider ${kind}${status ? ` (${status})` : ''}`);
    this.name = 'ProviderError';
    this.kind = kind; this.status = status; this.requestId = requestId;
    this.usage = null; // set when the provider reported usage before the answer proved unreadable: that call is still billed
  }
}

/** The only words a thread ever gets for a failed call; the details go to the server log. */
export const PUBLIC_ERROR_REPLY = 'Varro could not answer just now.';

export function checkRequest(req) {
  const bad = (why) => { throw new ProviderError('bad-request', { message: `complete(): ${why}` }); };
  if (!req || typeof req !== 'object') bad('a request object is needed');
  if (typeof req.model !== 'string' || !req.model) bad('model');
  if (!Array.isArray(req.messages) || !req.messages.length) bad('messages');
  if (!Number.isInteger(req.maxTokens) || req.maxTokens < 1) bad('maxTokens must be a positive integer (the caps need the worst case)');
  if (!Number.isInteger(req.timeoutMs) || req.timeoutMs < 1) bad('timeoutMs must be a positive integer');
  for (const m of req.messages) if (!['user', 'assistant', 'tool'].includes(m.role)) bad(`message role ${m.role}`);
  if (req.tools && !req.tools.every((t) => t.name && t.parameters)) bad('each tool needs a name and parameters');
  if (req.schema && !(req.schema.name && req.schema.schema)) bad('schema needs a name and a schema');
  return req;
}

/** Characters in everything a request sends: the basis of the caps' worst case. */
export const requestChars = (req) => JSON.stringify([req.system ?? '', req.messages, req.tools ?? [], req.schema ?? null]).length;

export const parseToolArgs = (s) => {
  if (s && typeof s === 'object') return s;
  try { return JSON.parse(s || '{}'); } catch { throw new ProviderError('bad-output', { message: 'a tool call whose arguments are not JSON' }); }
};

// Mistral, asked for JSON with a loose schema, sometimes wraps the object in ``` fences and repeats it, so a plain parse fails on a good answer. The first complete object is taken; the validators still judge its content.
function firstObject(text) {
  const start = text.indexOf('{');
  for (let i = start, depth = 0, inString = false; i >= 0 && i < text.length; i++) {
    const c = text[i];
    if (inString) { if (c === '\\') i++; else if (c === '"') inString = false; continue; }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

export const parseJsonAnswer = (text) => {
  try { return JSON.parse(text); } catch { /* fenced or repeated: try the first object */ }
  try { const o = firstObject(text); if (o) return JSON.parse(o); } catch { /* fall through */ }
  throw new ProviderError('bad-output', { message: 'an answer that is not JSON' });
};

export function errorFromStatus(status, requestId) {
  const kind = status === 402 ? 'quota' : status === 429 ? 'rate' : status >= 500 ? 'unavailable' : 'bad-request';
  return new ProviderError(kind, { status, requestId });
}

/** fetch with a deadline; a timeout or network failure becomes a ProviderError whose text holds nothing from the request. */
export async function post(fetchImpl, url, { headers, body, timeoutMs }) {
  try {
    return await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new ProviderError(e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'timeout' : 'unavailable');
  }
}
