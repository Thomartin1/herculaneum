// Anthropic's Messages API behind the same interface: what src/claude.js called directly before, with the same request and the same
// reading of the answer (the first "{" to the last "}" of the text), so that Varro's behaviour on this key does not change.
import { ProviderError, checkRequest, errorFromStatus, post } from './provider.js';

export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

const toWire = (m) => {
  if (m.role === 'tool') return { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.toolCallId, content: m.content }] };
  if (m.role === 'assistant' && m.toolCalls?.length) {
    return { role: 'assistant', content: [...(m.content ? [{ type: 'text', text: m.content }] : []), ...m.toolCalls.map((c) => ({ type: 'tool_use', id: c.id, name: c.name, input: c.args ?? {} }))] };
  }
  return { role: m.role, content: m.content };
};

export function anthropicProvider({ apiKey = process.env.ANTHROPIC_API_KEY, fetchImpl = (...a) => globalThis.fetch(...a), url = ANTHROPIC_URL } = {}) {
  if (!apiKey) throw new ProviderError('not-configured', { message: 'ANTHROPIC_API_KEY is not set' });
  return {
    name: 'anthropic',
    endpointFactor: 1,
    async complete(req) {
      checkRequest(req);
      const body = { model: req.model, max_tokens: req.maxTokens, system: req.system, messages: req.messages.map(toWire) };
      if (req.tools?.length) body.tools = req.tools.map((t) => ({ name: t.name, description: t.description ?? '', input_schema: t.parameters }));
      const t0 = Date.now();
      const res = await post(fetchImpl, url, { headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, body, timeoutMs: req.timeoutMs });
      const requestId = res.headers?.get?.('request-id') ?? null;
      if (!res.ok) throw Object.assign(errorFromStatus(res.status, requestId), { message: `Anthropic API ${res.status}` });
      let data;
      try { data = await res.json(); } catch { throw new ProviderError('bad-output', { requestId }); }
      const blocks = data.content ?? [];
      const message = blocks.map((c) => c.text ?? '').join('');
      const toolCalls = blocks.filter((c) => c.type === 'tool_use').map((c) => ({ id: c.id, name: c.name, args: c.input ?? {} }));
      let json = null;
      if (req.schema && !toolCalls.length) {
        try { json = JSON.parse(message.slice(message.indexOf('{'), message.lastIndexOf('}') + 1)); } catch {
          throw Object.assign(new ProviderError('bad-output', { requestId, message: 'an answer that is not JSON' }), { usage: { in: data.usage?.input_tokens ?? 0, out: data.usage?.output_tokens ?? 0, cachedIn: data.usage?.cache_read_input_tokens ?? 0 } });
        }
      }
      return {
        message, toolCalls, json, model: data.model ?? req.model, latencyMs: Date.now() - t0, requestId: data.id ?? requestId,
        usage: { in: data.usage?.input_tokens ?? 0, out: data.usage?.output_tokens ?? 0, cachedIn: data.usage?.cache_read_input_tokens ?? 0 },
      };
    },
  };
}
