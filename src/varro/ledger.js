// varro_usage (what each call cost, 6.4) and varro_trace (what each step did, 4.5.1), in herculaneum.db.
// The ledger never holds page text. A trace holds the messages sent, the answer and the tool results only when `fullText` is on,
// (local mode, decided question 9); by default it keeps counts, model and verdicts only.

export const DAY = 86_400_000;
/** The UTC calendar, as the Mistral console's calendar windows use (6.1). */
export const utcDayStart = (t) => Math.floor(t / DAY) * DAY;
export const utcMonthStart = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };
export const nextUtcMonth = (t) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1); };

export class Ledger {
  constructor(store, { fullText = false } = {}) { this.store = store; this.fullText = fullText; }

  /** One row per model call, or per refusal (cost 0, outcome `refused:<layer>`). Returns its id. */
  record({ at, docId = null, workspaceId = null, requester = null, threadId = null, jobId = null, req = null, step, model, usage = {}, costMicro = 0, outcome, promptVersion = null, requestId = null, latencyMs = null, payer = 'operator' }) {
    const r = this.store.q(`INSERT INTO varro_usage (at, doc_id, workspace_id, requester, thread_id, job_id, req, step, model, tokens_in, tokens_out, tokens_cached, cost_micro, outcome, prompt_version, request_id, latency_ms, payer)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(at, docId, workspaceId, requester, threadId, jobId, req, step, model, usage.in ?? 0, usage.out ?? 0, usage.cachedIn ?? 0, costMicro, outcome, promptVersion, requestId, latencyMs, payer);
    return Number(r.lastInsertRowid);
  }

  /** The trace of one step. `sent`, `answer` and `toolResults` are kept only in full-text mode. */
  trace({ usageId = null, at, docId = null, jobId = null, item = null, step, promptVersion = null, toolCalls = 0, usage = {}, latencyMs = null, verdict = null, outcome = null, sent, answer, toolResults, payer = 'operator', sourceId = null, tool = null, bytes = null }) {
    const text = (v) => (this.fullText && v !== undefined ? JSON.stringify(v) : null);
    const r = this.store.q(`INSERT INTO varro_trace (usage_id, at, doc_id, job_id, item, step, prompt_version, tool_calls, tokens_in, tokens_out, latency_ms, verdict, outcome, messages, answer, tools, payer, source_id, tool, bytes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(usageId, at, docId, jobId, item, step, promptVersion, toolCalls, usage.in ?? 0, usage.out ?? 0, latencyMs, verdict, outcome, text(sent), text(answer), text(toolResults), payer, sourceId, tool, bytes);
    return Number(r.lastInsertRowid);
  }

  /** The validator's verdict and the final outcome arrive after the call. */
  settleTrace(id, { verdict = null, outcome = null }) { this.store.q('UPDATE varro_trace SET verdict = COALESCE(?, verdict), outcome = COALESCE(?, outcome) WHERE id = ?').run(verdict, outcome, id); }

  /** Micro-euros spent from `from` to now, by one column (doc_id, workspace_id, requester) or the whole server (column null). */
  spent(column, value, from) {
    if (!column) return Number(this.store.q('SELECT COALESCE(SUM(cost_micro), 0) AS n FROM varro_usage WHERE at >= ?').get(from).n);
    if (!['doc_id', 'workspace_id', 'requester'].includes(column)) throw new Error(`no such column ${column}`);
    return Number(this.store.q(`SELECT COALESCE(SUM(cost_micro), 0) AS n FROM varro_usage WHERE ${column} = ? AND at >= ?`).get(value, from).n);
  }

  /** How many separate requests a person made since `from`; a request refused by a cap does not count. */
  requestsBy(requester, from) {
    return Number(this.store.q("SELECT COUNT(DISTINCT req) AS n FROM varro_usage WHERE requester = ? AND at >= ? AND req IS NOT NULL AND outcome NOT LIKE 'refused%'").get(requester, from).n);
  }

  /** The month's spend for `admin varro-usage`: per page, person and workspace, and the server's total. */
  report(from, to) {
    const by = (col) => this.store.q(`SELECT ${col} AS id, COUNT(*) AS calls, COALESCE(SUM(tokens_in), 0) AS tokens_in, COALESCE(SUM(tokens_out), 0) AS tokens_out, COALESCE(SUM(tokens_cached), 0) AS tokens_cached,
      COALESCE(SUM(cost_micro), 0) AS cost_micro, SUM(outcome LIKE 'refused%') AS refused FROM varro_usage WHERE at >= ? AND at < ? GROUP BY ${col} ORDER BY cost_micro DESC, id`).all(from, to).map((r) => ({ ...r }));
    const total = this.store.q("SELECT COUNT(*) AS calls, COALESCE(SUM(cost_micro), 0) AS cost_micro, COALESCE(SUM(outcome LIKE 'refused%'), 0) AS refused FROM varro_usage WHERE at >= ? AND at < ?").get(from, to);
    return { total: { ...total }, pages: by('doc_id'), people: by('requester'), workspaces: by('workspace_id') };
  }
}
