// A scripted provider for tests: no network, no key. Each call takes the next step of the script, which is an answer
// ({message, toolCalls, json, usage}), an `error` (a ProviderError kind) or a function of the request; it records every request it saw.
import { ProviderError, checkRequest, requestChars } from './provider.js';

export function standInProvider(script = [], { name = 'standin', endpointFactor = 1 } = {}) {
  const calls = [];
  const next = typeof script === 'function' ? script : (req, n) => script[n];
  return {
    name, endpointFactor, calls,
    async complete(req) {
      checkRequest(req);
      const n = calls.length;
      calls.push(structuredClone(req));
      let step = next(req, n);
      if (typeof step === 'function') step = step(req, n);
      if (!step) throw new Error(`stand-in provider: no scripted answer for call ${n + 1}`);
      if (step.error) throw Object.assign(new ProviderError(step.error, { status: step.status ?? null }), { usage: step.usage ?? null });
      const message = step.message ?? (step.json ? JSON.stringify(step.json) : '');
      return {
        message, toolCalls: step.toolCalls ?? [], json: step.json ?? null, model: step.model ?? req.model, latencyMs: step.latencyMs ?? 1, requestId: step.requestId ?? `standin-${n + 1}`,
        usage: step.usage ?? { in: Math.ceil(requestChars(req) / 4), out: Math.ceil(message.length / 4), cachedIn: 0 },
      };
    },
  };
}
