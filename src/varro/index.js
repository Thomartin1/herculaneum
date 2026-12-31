// Varro's harness from the environment. Nothing in the server calls this yet: the reasoning pipeline (a later part) will.
import { Harness, varroEnabled } from './harness.js';
import { Ledger } from './ledger.js';
import { mistralProvider } from './mistral.js';

/** null when Varro is off or has no key; the key is read from the environment here and nowhere else. */
export function harnessFromEnv({ store, env = process.env, fullText = false, ...rest }) {
  if (!varroEnabled(env)) return null;
  // The harness prices only the models in the Mistral table, so Mistral is its one provider; Anthropic keeps the two hooks of src/claude.js.
  if ((env.HERC_VARRO_PROVIDER ?? 'mistral').toLowerCase() !== 'mistral' || !env.MISTRAL_API_KEY) return null;
  const provider = mistralProvider({ apiKey: env.MISTRAL_API_KEY });
  return new Harness({ store, provider, ledger: new Ledger(store, { fullText }), env, ...rest });
}

export { Harness, varroEnabled, Ledger };
