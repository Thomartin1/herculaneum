// Varro's price and routing tables, as data. Prices change and models retire (design 5.1), so every row is dated and carries its
// retirement date; nothing else in the harness names a model or a price.

export const PRICES_AS_OF = '2026-12-30';

/** Mistral's EU endpoint costs this much more than the list price (design 5.1). */
export const EU_ENDPOINT_FACTOR = 1.1;

/**
 * Euro per million tokens at the global list price (one million tokens at 1 euro is exactly 1 micro-euro a token).
 * `cached` null: no cached price is listed, so cached input is charged at 10 % of the input price (Mistral's rule).
 * `retires` null: no retirement announced. `preview` models may silently change and keep data, so real pages never use them.
 * Ids are pinned and versioned: `-latest` aliases still point at deprecated models, and retired ids answer 400.
 */
export const MODELS = {
  'mistral-small-2603': { name: 'Mistral Small 4', stage: 'GA', context: 256_000, eur: { in: 0.1275, cached: null, out: 0.51 }, retires: null },
  'mistral-large-4-0': { name: 'Mistral Large 4', stage: 'GA', context: 1_000_000, eur: { in: 0.595, cached: 0.0595, out: 1.785 }, retires: null },
  'mistral-5-nano': { name: 'Mistral 5 Nano', stage: 'preview', context: 1_000_000, eur: { in: 0.0892, cached: 0.0105, out: 0.255 }, retires: null, preview: true },
  'mistral-5-flash': { name: 'Mistral 5 Flash', stage: 'preview', context: 1_000_000, eur: { in: 0.1785, cached: 0.021, out: 0.51 }, retires: null, preview: true },
  'ministral-3b-2512': { name: 'Ministral 3 3B', stage: 'GA', context: 256_000, eur: { in: 0.085, cached: null, out: 0.085 }, retires: null, unused: true },
  'ministral-8b-2512': { name: 'Ministral 3 8B', stage: 'GA', context: 256_000, eur: { in: 0.1275, cached: null, out: 0.1275 }, retires: null, unused: true },
  'ministral-14b-2512': { name: 'Ministral 3 14B', stage: 'GA', context: 256_000, eur: { in: 0.17, cached: null, out: 0.17 }, retires: null, unused: true },
  // No price is listed for these, and they are on their way out: kept so that asking for one gives a plain refusal.
  'mistral-medium-3-5': { name: 'Mistral Medium 3.5', stage: 'deprecated', context: 256_000, eur: null, retires: '2027-04-30' },
  'codestral-2508': { name: 'Codestral', stage: 'deprecated', context: 128_000, eur: null, retires: '2026-12-31' },
};

/** Step and class -> first model and its settings, then the models to try in order after each validation failure (design 5.2). */
export const ROUTING = {
  triage: { model: 'mistral-small-2603', reasoning: 'none', maxTokens: 400, onFailure: [{ model: 'mistral-small-2603', reasoning: 'none' }] },
  answer: { model: 'mistral-small-2603', reasoning: 'none', onFailure: [{ model: 'mistral-large-4-0', reasoning: 'low' }] },
  typo: { model: 'mistral-small-2603', reasoning: 'none', onFailure: [{ model: 'mistral-small-2603', reasoning: 'high' }, { model: 'mistral-large-4-0', reasoning: 'low' }] },
  restyle: { model: 'mistral-small-2603', reasoning: 'high', onFailure: [{ model: 'mistral-large-4-0', reasoning: 'medium' }] },
  // A chart, diagram or animation spec. Measured on 24 drawing requests on bench pages: Small 4 high drew 0 of 20 figures (page-tool
  // loops to the call limit, specs of the wrong shape), Large 4 low 7 of 18 at about 1.4 cents a request. Only low was measured first.
  visual: { model: 'mistral-large-4-0', reasoning: 'low', onFailure: [{ model: 'mistral-large-4-0', reasoning: 'medium' }] },
  script: { model: 'mistral-large-4-0', reasoning: 'low', onFailure: [{ model: 'mistral-large-4-0', reasoning: 'high' }] },
  refresh: { model: 'mistral-small-2603', reasoning: 'high', onFailure: [{ model: 'mistral-large-4-0', reasoning: 'medium' }] },
};

/** Euro a month, per layer; micro-euros are what the code counts. The operator can set the first two. */
const EUR = (n) => Math.round(n * 1_000_000);
export const CAPS = {
  serverMonth: EUR(9), // local key; the alpha key's console limit is higher and its server cap is set from the environment
  workspaceMonth: EUR(10),
  pageMonth: EUR(2),
  personDay: EUR(1),
  personDayRequests: 100,
  requestCost: EUR(0.25),
  requestCalls: 16,
  personHourCalls: 20,
  pageDayCalls: 60,
  jobsAtOnce: 2,
  refreshPerProposalDay: 3,
};
export const microEuros = EUR;

export const RETIREMENT_WARNING_DAYS = 30;
const DAY = 86_400_000;
const retireTime = (m) => (m.retires ? Date.parse(`${m.retires}T23:59:59Z`) : null);

/** Models that retire within `days` days of `now` and are in the routing tables, for a warning in the server log. */
export function retiringSoon(now = Date.now(), days = RETIREMENT_WARNING_DAYS, routing = ROUTING, models = MODELS) {
  const used = new Set(Object.values(routing).flatMap((r) => [r.model, ...(r.onFailure ?? []).map((f) => f.model)]).filter(Boolean));
  return [...used].filter((id) => { const t = models[id] && retireTime(models[id]); return t != null && t - now <= days * DAY; }).map((id) => ({ model: id, retires: models[id].retires }));
}

export class ModelRefused extends Error {}

/** The row of a model Varro may call now, or a refusal that says why. */
export function usableModel(id, { now = Date.now(), evaluation = false, models = MODELS } = {}) {
  const m = models[id];
  if (!m) throw new ModelRefused(`model ${id} is not in the price table (ids are pinned and versioned; no -latest aliases)`);
  if (!m.eur) throw new ModelRefused(`model ${id} has no listed price`);
  const t = retireTime(m);
  if (t != null && t <= now) throw new ModelRefused(`model ${id} retired on ${m.retires}`);
  if (m.preview && !evaluation) throw new ModelRefused(`model ${id} is a preview model: only the evaluation on test pages may use it`);
  return m;
}

/** Micro-euros for one call, rounded up so that a sum of calls never understates. `endpointFactor` follows the adapter's endpoint. */
export function costMicro(id, usage, { endpointFactor = EU_ENDPOINT_FACTOR, models = MODELS } = {}) {
  const m = models[id];
  if (!m?.eur) throw new ModelRefused(`model ${id} has no listed price`);
  const cachedIn = Math.min(usage.cachedIn ?? 0, usage.in ?? 0);
  const cachedPrice = m.eur.cached ?? m.eur.in * 0.1;
  return Math.ceil(((usage.in - cachedIn) * m.eur.in + cachedIn * cachedPrice + (usage.out ?? 0) * m.eur.out) * endpointFactor);
}
