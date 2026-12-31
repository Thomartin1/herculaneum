// Mistral chat completions on the EU endpoint (not the Agents API, whose conversations are stored at Mistral).
// The key is handed in by harnessFromEnv (MISTRAL_API_KEY); it goes into one header and appears in no error, log or prompt.
import { EU_ENDPOINT_FACTOR } from './config.js';
import { ProviderError, checkRequest, errorFromStatus, parseJsonAnswer, parseToolArgs, post } from './provider.js';

export const MISTRAL_EU_URL = 'https://api.eu.mistral.ai/v1/chat/completions';

const toWire = (m) => {
  if (m.role === 'tool') return { role: 'tool', tool_call_id: m.toolCallId, name: m.name, content: m.content };
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return { role: 'assistant', content: m.content ?? '', tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })) };
  }
  return { role: m.role, content: m.content };
};

const textOf = (content) => (typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => (typeof c === 'string' ? c : c?.type === 'text' ? c.text : '')).join('') : '');

export function mistralProvider({ apiKey, fetchImpl = (...a) => globalThis.fetch(...a), url = MISTRAL_EU_URL } = {}) {
  if (!apiKey) throw new ProviderError('not-configured', { message: 'MISTRAL_API_KEY is not set' });
  return {
    name: 'mistral',
    endpointFactor: EU_ENDPOINT_FACTOR,
    async complete(req) {
      checkRequest(req);
      const body = {
        model: req.model,
        messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), ...req.messages.map(toWire)],
        max_tokens: req.maxTokens,
        stream: false,
      };
      if (req.tools?.length) { body.tools = req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description ?? '', parameters: t.parameters } })); body.tool_choice = 'auto'; }
      if (req.schema) body.response_format = { type: 'json_schema', json_schema: { name: req.schema.name, schema: req.schema.schema, strict: req.schema.strict !== false } };
      if (req.cacheKey) body.prompt_cache_key = req.cacheKey;
      if (req.reasoning) body.reasoning_effort = req.reasoning;
      const t0 = Date.now();
      const res = await post(fetchImpl, url, { headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }, body, timeoutMs: req.timeoutMs });
      const requestId = res.headers?.get?.('x-request-id') ?? null;
      if (!res.ok) throw errorFromStatus(res.status, requestId);
      let data;
      try { data = await res.json(); } catch { throw new ProviderError('bad-output', { requestId, message: 'an answer that is not JSON' }); }
      const msg = data?.choices?.[0]?.message;
      if (!msg || !data.usage) throw new ProviderError('bad-output', { requestId, message: 'an answer without a message or usage' });
      const usage = { in: data.usage.prompt_tokens ?? 0, out: data.usage.completion_tokens ?? 0, cachedIn: data.usage.prompt_tokens_details?.cached_tokens ?? data.usage.num_cached_tokens ?? 0 };
      try {
        const message = textOf(msg.content);
        const toolCalls = (msg.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function?.name, args: parseToolArgs(c.function?.arguments) }));
        const json = req.schema && !toolCalls.length ? parseJsonAnswer(message) : null;
        return { message, toolCalls, json, model: data.model ?? req.model, latencyMs: Date.now() - t0, requestId: data.id ?? requestId, usage };
      } catch (e) {
        // An answer cut off at maxTokens fails to parse but was billed in full.
        if (e instanceof ProviderError) { e.usage = usage; e.requestId ??= data.id ?? requestId; }
        throw e;
      }
    },
  };
}
