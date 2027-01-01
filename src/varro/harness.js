// The harness around every model call (design 6.3 and 6.4): the kill switch, the caps, the rates, the ledger and the traces.
// A caller gets a Request from beginRequest() and makes every call of that request through request.complete(), which checks each
// layer against the worst case of that call BEFORE the provider is reached. Nothing here reads a key: the provider holds it.
import { RateLimit } from '../limits.js';
import { CAPS, costMicro, usableModel } from './config.js';
import { DAY, Ledger, nextUtcMonth, utcDayStart, utcMonthStart } from './ledger.js';
import { PUBLIC_ERROR_REPLY, ProviderError, requestChars } from './provider.js';

const HOUR = 3_600_000;
/** A token is counted as two characters, so that a page of code, markup or non-Latin text is not undercounted. */
export const CHARS_PER_TOKEN = 2;

export const REPLIES = {
  paused: 'Varro is unavailable for now.',
  'server-month': 'Varro is paused until next month.',
  'workspace-month': "Varro's allowance for this workspace is used up this month.",
  'page-month': "Varro's allowance for this page is used up this month; the owner can raise it.",
  'person-day': "You have used your Varro allowance for today; it is available again tomorrow.",
  'person-hour': 'You are asking Varro a lot just now; try again in a while.',
  'page-day': 'Varro has answered the most it will on this page today.',
  'request-cost': 'I stopped here: this request was growing past what one request may use.',
  'request-calls': 'I stopped here: this request was growing past what one request may use.',
  'model-refused': PUBLIC_ERROR_REPLY,
};

/** A call that a cap, a rate or the switch refused. `reply` is the one thing a thread may be told; null means say nothing. */
export class CapError extends Error {
  constructor(layer, reply, { silent = false } = {}) { super(`varro: refused by ${layer}`); this.name = 'CapError'; this.layer = layer; this.reply = silent ? null : reply; }
}

export const varroEnabled = (env = process.env) => String(env.HERC_VARRO ?? '').trim().toLowerCase() !== 'off';

const eurToMicro = (v) => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000) : null; };

export class Harness {
  constructor({ store, provider, ledger = new Ledger(store), rates = null, now = () => Date.now(), env = process.env, caps = {}, evaluation = false, backoffMs = 2000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = (m) => console.error(m) }) {
    Object.assign(this, { store, provider, ledger, rates: rates ?? new RateLimit(now), now, env, evaluation, backoffMs, sleep, log });
    this.caps = { ...CAPS, ...caps };
    this.pending = new Map(); // scope -> micro-euros reserved by calls in flight
    this.jobs = 0;
    this.told = new Set(); // windows in which a person was already told their limit was reached
    this.seq = 0;
  }

  get enabled() { return varroEnabled(this.env); }

  /** The server's monthly cap: the operator's (HERC_VARRO_SERVER_CAP_EUR) or the default. */
  serverCap() { return eurToMicro(this.env.HERC_VARRO_SERVER_CAP_EUR) ?? this.caps.serverMonth; }
  /** A workspace's cap is its own setting, never above the server's. */
  workspaceCap(workspaceId) { return Math.min(this.serverCap(), eurToMicro(this.store.varroWorkspace(workspaceId).caps.cap_eur) ?? this.caps.workspaceMonth); }
  pageCap(workspaceId) { return Math.min(this.caps.pageMonth, this.workspaceCap(workspaceId)); }

  pausedUntil() { const v = Number(this.store.getSetting('varro.paused_until') ?? 0); return v > this.now() ? v : 0; }
  pause() { this.store.setSetting('varro.paused_until', String(nextUtcMonth(this.now()))); }
  resume() { this.store.setSetting('varro.paused_until', '0'); }

  /** Two jobs at a time across the server; false means wait for one to end. */
  tryStartJob() { if (this.jobs >= this.caps.jobsAtOnce) return false; this.jobs++; return true; }
  endJob() { this.jobs = Math.max(0, this.jobs - 1); }

  /** A proposal is refreshed by Varro at most 3 times a day. */
  allowRefresh(proposalId) { return this.enabled && this.rates.ok(`varro:refresh:${proposalId}`, this.caps.refreshPerProposalDay, DAY); }

  /** The gate for a new request: the switch, the pause, and the rates. Money is checked at each call. */
  beginRequest({ docId, workspaceId, requester, threadId = null, jobId = null, stillAllowed = null }) {
    const t = this.now();
    const refuse = (layer, opts) => {
      this.ledger.record({ at: t, docId, workspaceId, requester, threadId, jobId, step: 'gate', model: '-', outcome: `refused:${layer}` });
      return { ok: false, layer, reply: opts?.silent ? null : REPLIES[layer] ?? null };
    };
    if (!this.enabled) return { ok: false, layer: 'off', reply: null };
    if (this.pausedUntil()) return refuse('paused');
    if (!this.rates.ok(`varro:person-hour:${requester}`, this.caps.personHourCalls, HOUR)) return refuse('person-hour', { silent: this._told('hour', requester, Math.floor(t / HOUR)) });
    if (!this.rates.ok(`varro:page-day:${docId}`, this.caps.pageDayCalls, DAY)) return refuse('page-day');
    if (this.ledger.requestsBy(requester, utcDayStart(t)) >= this.caps.personDayRequests) return refuse('person-day', { silent: this._told('day', requester, utcDayStart(t)) });
    return { ok: true, request: new Request(this, { docId, workspaceId, requester, threadId, jobId, id: `r${t}-${++this.seq}`, stillAllowed, ...this.providerFor({ workspaceId }) }) };
  }

  /** A person is told once per window (hour or day) that a limit was reached; true when they already were. */
  _told(window, requester, bucket) { const k = `${window}:${requester}:${bucket}`; const had = this.told.has(k); this.told.add(k); return had; }

  /** I11: the provider that serves one job, and who pays for it. Phase 1 always answers the operator's own; a workspace's key joins here later. */
  providerFor({ workspaceId } = {}) { void workspaceId; return { provider: this.provider, payer: 'operator' }; }

  worstCase(req, provider = this.provider) {
    const inTokens = Math.ceil(requestChars(req) / CHARS_PER_TOKEN);
    return costMicro(req.model, { in: inTokens, out: req.maxTokens, cachedIn: 0 }, { endpointFactor: provider.endpointFactor });
  }
}

/**
 * I10: the one place that holds money for calls in flight. Caps are named layers, outermost first, so that a layer for a source can join
 * the list without touching a caller. `reserve` answers a ticket or the layer that refused; `settle` releases the hold and counts what was really spent.
 */
export class Budget {
  constructor(h, request) { this.h = h; this.request = request; this.spent = 0; }

  /** [name, micro-euros already used, cap, requester to tell once (or null)] for every layer a call of this kind must fit. */
  layers({ shares }) {
    const h = this.h; const r = this.request;
    const t = h.now();
    const held = (k) => h.pending.get(k) ?? 0;
    const day = utcDayStart(t); const month = utcMonthStart(t);
    const out = [
      ['server-month', h.ledger.spent(null, null, month) + held('server'), h.serverCap()],
      ['workspace-month', h.ledger.spent('workspace_id', r.workspaceId, month) + held(`ws:${r.workspaceId}`), h.workspaceCap(r.workspaceId)],
      ['page-month', h.ledger.spent('doc_id', r.docId, month) + held(`page:${r.docId}`), h.pageCap(r.workspaceId)],
    ];
    // A call made for several people is checked against each person's day for their share of its worst case.
    for (const who of shares) out.push(['person-day', h.ledger.spent('requester', who.requester, day) + held(`person:${who.requester}`), h.caps.personDay, who]);
    out.push(['request-cost', this.spent + held(r.id), h.caps.requestCost]);
    return out;
  }

  /** Answers { ok: true, ticket } and holds the worst case, or { ok: false, layer, silent } without holding anything. */
  /** A call's own layer for a source (one per source) joins `layers` when sources exist; `kind`, `step` and `source` are its way in. */
  reserve({ worstCase, shares = null }) {
    const h = this.h; const r = this.request;
    const total = shares?.reduce((n, x) => n + x.weight, 0) ?? 0;
    const split = shares?.length ? shares.map((x) => ({ requester: x.requester, worst: Math.ceil(worstCase * x.weight / total) })) : [{ requester: r.requester, worst: worstCase }];
    const day = utcDayStart(h.now());
    for (const [layer, used, cap, who] of this.layers({ shares: split })) {
      if (used + (who ? who.worst : worstCase) > cap) return { ok: false, layer, silent: layer === 'person-day' ? h._told('day', who.requester, day) : false };
    }
    const keys = [[r.id, worstCase], ['server', worstCase], [`ws:${r.workspaceId}`, worstCase], [`page:${r.docId}`, worstCase], ...split.map((x) => [`person:${x.requester}`, x.worst])];
    for (const [k, v] of keys) h.pending.set(k, (h.pending.get(k) ?? 0) + v);
    return { ok: true, ticket: { keys } };
  }

  settle(ticket, { spent = 0 } = {}) {
    const h = this.h;
    for (const [k, v] of ticket.keys) { const left = (h.pending.get(k) ?? 0) - v; if (left > 0) h.pending.set(k, left); else h.pending.delete(k); }
    this.spent += spent;
  }
}

class Request {
  constructor(h, ctx) { this.h = h; Object.assign(this, ctx); this.calls = 0; this.budget = new Budget(h, this); }
  get spent() { return this.budget.spent; }

  /** One model call: every layer is checked against this call's worst case first. Throws CapError, ModelRefused or ProviderError.
   *  `shares` ([{requester, weight}]) charges a call made for several people to each, in proportion to its weight. */
  async complete({ step, promptVersion = null, shares = null, ...req }) {
    const h = this.h;
    const t = h.now();
    const base = { at: t, docId: this.docId, workspaceId: this.workspaceId, requester: this.requester, threadId: this.threadId, jobId: this.jobId, req: this.id, step, promptVersion, payer: this.payer };
    const refuse = (layer, opts) => { h.ledger.record({ ...base, model: req.model, outcome: `refused:${layer}` }); throw new CapError(layer, REPLIES[layer], opts); };
    if (!h.enabled || this.stillAllowed?.() === false) throw new CapError('off', null);
    if (h.pausedUntil()) refuse('paused');
    try { usableModel(req.model, { now: t, evaluation: h.evaluation }); } catch (e) { h.log(`varro: ${e.message}`); refuse('model-refused'); }
    if (this.calls >= h.caps.requestCalls) refuse('request-calls');
    const worst = h.worstCase(req, this.provider);
    // Outer layers first, so that a page is told about its workspace's allowance when that is what ran out.
    const held = this.budget.reserve({ kind: 'model', step, worstCase: worst, shares });
    if (!held.ok) refuse(held.layer, held.layer === 'person-day' ? { silent: held.silent } : undefined);
    try {
      return await this._call(req, base, step, worst, shares);
    } finally {
      this.budget.settle(held.ticket);
    }
  }

  /** One ledger row per call, or per person when the call was made for several: tokens and cost split by weight, the remainder to the first. */
  _record(base, fields, shares) {
    const people = shares?.length ? shares : [{ requester: this.requester, weight: 1 }];
    const total = people.reduce((n, x) => n + x.weight, 0);
    const part = (n, w) => Math.floor(n * w / total);
    const ids = people.map((x, i) => {
      const f = (n) => { const q = part(n, x.weight); return i === 0 ? n - people.slice(1).reduce((m, y) => m + part(n, y.weight), 0) : q; };
      const u = fields.usage ?? {};
      return this.h.ledger.record({ ...base, ...fields, requester: x.requester, usage: { in: f(u.in ?? 0), out: f(u.out ?? 0), cachedIn: f(u.cachedIn ?? 0) }, costMicro: f(fields.costMicro ?? 0) });
    });
    return ids[0];
  }

  async _call(req, base, step, worst, shares, retried = false) {
    const h = this.h;
    this.calls++;
    let res;
    const t0 = Date.now();
    try {
      res = await this.provider.complete(req);
    } catch (e) {
      const kind = e instanceof ProviderError ? e.kind : 'unavailable';
      // A timed-out call may still be billed for what Mistral processed, and so is an answer that could not be read: the caps keep
      // counting the usage the provider reported, or the call's worst case when it reported none.
      const billed = kind === 'timeout' || (kind === 'bad-output' && !e.usage) ? worst : e.usage ? costMicro(req.model, e.usage, { endpointFactor: this.provider.endpointFactor }) : 0;
      this.budget.spent += billed;
      const usageId = this._record(base, { model: req.model, costMicro: billed, outcome: `error:${kind}`, usage: e.usage ?? {}, requestId: e.requestId ?? null, latencyMs: Date.now() - t0 }, shares);
      // A call that failed leaves its prompt and the reason too, so a run that ends in 'could not answer' can be read back.
      h.ledger.trace({ usageId, at: base.at, docId: this.docId, jobId: this.jobId, item: this.threadId, step, promptVersion: base.promptVersion, usage: e.usage ?? {}, latencyMs: Date.now() - t0, outcome: `error:${kind}`, verdict: e.status ? `status ${e.status}` : null, payer: this.payer,
        sent: { system: req.system, messages: req.messages, tools: req.tools?.map((x) => x.name) } });
      h.log(`varro: ${step} call failed (${kind}${e.status ? ` ${e.status}` : ''})`);
      if (kind === 'quota') { h.pause(); throw new CapError('paused', REPLIES.paused); }
      if (kind === 'rate' && !retried && this.calls < h.caps.requestCalls) { await h.sleep(h.backoffMs); return this._call(req, base, step, worst, shares, true); }
      throw e;
    }
    const cost = costMicro(req.model, res.usage, { endpointFactor: this.provider.endpointFactor });
    this.budget.spent += cost;
    const usageId = this._record(base, { model: res.model ?? req.model, usage: res.usage, costMicro: cost, outcome: 'ok', requestId: res.requestId, latencyMs: res.latencyMs }, shares);
    const traceId = h.ledger.trace({
      usageId, at: base.at, docId: this.docId, jobId: this.jobId, item: this.threadId, step, promptVersion: base.promptVersion, toolCalls: res.toolCalls.length, usage: res.usage, latencyMs: res.latencyMs, outcome: 'ok', payer: this.payer,
      sent: { system: req.system, messages: req.messages, tools: req.tools?.map((x) => x.name) }, answer: { message: res.message, json: res.json }, toolResults: res.toolCalls,
    });
    return { ...res, usageId, traceId, costMicro: cost };
  }
}
