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
  workspaceCap(workspaceId) { return Math.min(this.serverCap(), eurToMicro(this.store.getWorkspaceSetting(workspaceId, 'varro.cap_eur')) ?? this.caps.workspaceMonth); }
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
  beginRequest({ docId, workspaceId, requester, threadId = null, jobId = null }) {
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
    return { ok: true, request: new Request(this, { docId, workspaceId, requester, threadId, jobId, id: `r${t}-${++this.seq}` }) };
  }

  /** A person is told once per window (hour or day) that a limit was reached; true when they already were. */
  _told(window, requester, bucket) { const k = `${window}:${requester}:${bucket}`; const had = this.told.has(k); this.told.add(k); return had; }

  worstCase(req) {
    const inTokens = Math.ceil(requestChars(req) / CHARS_PER_TOKEN);
    return costMicro(req.model, { in: inTokens, out: req.maxTokens, cachedIn: 0 }, { endpointFactor: this.provider.endpointFactor });
  }
}

class Request {
  constructor(h, ctx) { this.h = h; Object.assign(this, ctx); this.calls = 0; this.spent = 0; }

  /** One model call: every layer is checked against this call's worst case first. Throws CapError, ModelRefused or ProviderError. */
  async complete({ step, promptVersion = null, ...req }) {
    const h = this.h;
    const t = h.now();
    const base = { at: t, docId: this.docId, workspaceId: this.workspaceId, requester: this.requester, threadId: this.threadId, jobId: this.jobId, req: this.id, step, promptVersion };
    const refuse = (layer, opts) => { h.ledger.record({ ...base, model: req.model, outcome: `refused:${layer}` }); throw new CapError(layer, REPLIES[layer], opts); };
    if (!h.enabled) throw new CapError('off', null);
    if (h.pausedUntil()) refuse('paused');
    try { usableModel(req.model, { now: t, evaluation: h.evaluation }); } catch (e) { h.log(`varro: ${e.message}`); refuse('model-refused'); }
    if (this.calls >= h.caps.requestCalls) refuse('request-calls');
    const worst = h.worstCase(req);
    const held = (k) => h.pending.get(k) ?? 0;
    const day = utcDayStart(t); const month = utcMonthStart(t);
    // Outer layers first, so that a page is told about its workspace's allowance when that is what ran out.
    const layers = [
      ['server-month', h.ledger.spent(null, null, month) + held('server'), h.serverCap()],
      ['workspace-month', h.ledger.spent('workspace_id', this.workspaceId, month) + held(`ws:${this.workspaceId}`), h.workspaceCap(this.workspaceId)],
      ['page-month', h.ledger.spent('doc_id', this.docId, month) + held(`page:${this.docId}`), h.pageCap(this.workspaceId)],
      ['person-day', h.ledger.spent('requester', this.requester, day) + held(`person:${this.requester}`), h.caps.personDay],
      ['request-cost', this.spent + held(this.id), h.caps.requestCost],
    ];
    for (const [layer, used, cap] of layers) {
      if (used + worst > cap) refuse(layer, layer === 'person-day' ? { silent: h._told('day', this.requester, day) } : undefined);
    }
    const keys = [this.id, `person:${this.requester}`, `page:${this.docId}`, `ws:${this.workspaceId}`, 'server'];
    for (const k of keys) h.pending.set(k, held(k) + worst);
    try {
      return await this._call(req, base, step, worst);
    } finally {
      for (const k of keys) { const left = held(k) - worst; if (left > 0) h.pending.set(k, left); else h.pending.delete(k); }
    }
  }

  async _call(req, base, step, worst, retried = false) {
    const h = this.h;
    this.calls++;
    let res;
    try {
      res = await h.provider.complete(req);
    } catch (e) {
      const kind = e instanceof ProviderError ? e.kind : 'unavailable';
      // A timed-out call may still be billed for what Mistral processed, and so is an answer that could not be read: the caps keep
      // counting the usage the provider reported, or the call's worst case when it reported none.
      const billed = kind === 'timeout' || (kind === 'bad-output' && !e.usage) ? worst : e.usage ? costMicro(req.model, e.usage, { endpointFactor: h.provider.endpointFactor }) : 0;
      this.spent += billed;
      h.ledger.record({ ...base, model: req.model, costMicro: billed, outcome: `error:${kind}`, usage: e.usage ?? {}, requestId: e.requestId ?? null });
      h.log(`varro: ${step} call failed (${kind}${e.status ? ` ${e.status}` : ''})`);
      if (kind === 'quota') { h.pause(); throw new CapError('paused', REPLIES.paused); }
      if (kind === 'rate' && !retried && this.calls < h.caps.requestCalls) { await h.sleep(h.backoffMs); return this._call(req, base, step, worst, true); }
      throw e;
    }
    const cost = costMicro(req.model, res.usage, { endpointFactor: h.provider.endpointFactor });
    this.spent += cost;
    const usageId = h.ledger.record({ ...base, model: res.model ?? req.model, usage: res.usage, costMicro: cost, outcome: 'ok', requestId: res.requestId, latencyMs: res.latencyMs });
    const traceId = h.ledger.trace({
      usageId, at: base.at, docId: this.docId, jobId: this.jobId, item: this.threadId, step, promptVersion: base.promptVersion, toolCalls: res.toolCalls.length, usage: res.usage, latencyMs: res.latencyMs, outcome: 'ok',
      sent: { system: req.system, messages: req.messages, tools: req.tools?.map((x) => x.name) }, answer: { message: res.message, json: res.json }, toolResults: res.toolCalls,
    });
    return { ...res, usageId, traceId, costMicro: cost };
  }
}
