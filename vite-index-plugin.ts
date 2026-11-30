// Dev-server-only local endpoints for the match-key index (review queue UI). No network, no client data.
//
//   GET  /api/idx/status                 -> { version, builtAt, counts, crosswalkPath, crosswalkExists }
//   GET  /api/idx/candidates?ticker=&fy=&fq=  -> IndexRow[]   (from public/data/contracts/match_index.json)
//   GET  /api/idx/catalog                -> public Kalshi series titles/tags only
//   POST /api/idx/approve  { eventTicker, mscienceMetric, by, note? } -> { ok, row }
//   POST /api/idx/reject   { eventTicker, by, note }                  -> { ok }
//   POST /api/idx/refresh  { tickers: string[] }                      -> { jobId }
//   GET  /api/idx/job?id=                -> { state, lines, summary? }
//
// Privacy contract: this server never reads or returns CSV contents. The only M Science-derived string is the
// metric name the reviewer types; it is written only to the local crosswalk file (outside the repo) and into
// match_index.json's key. Nothing leaves the machine except public ticker symbols: sync_store.py reads public
// contract files from the team's R2 bucket, and discover_kalshi_contracts.py asks Kalshi for public rules/metadata.
// R2 keys stay in .env and are never read or returned here.
// Hardening (same as vite-pm-plugin.ts): dev server only, same-origin requests only, strict input validation,
// fixed argument lists run WITHOUT a shell, one refresh job at a time, review writes blocked while it runs.

import type { Plugin } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const TICKER_RE = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const EVENT_RE = /^[A-Za-z0-9][A-Za-z0-9._\-]{0,63}$/;
const BY_RE = /^[\p{L}\p{N} ._@\-]{1,40}$/u;
const SERIES_RE = /^KX[A-Z0-9]{1,60}$/;
// One upload often has far more than 60 companies; discovery remains bounded
// and sends only their public ticker symbols.
// Discovery runs in bounded subprocess batches. A normal MScience export can
// contain substantially more companies than one safe public-API batch.
const DISCOVERY_BATCH_SIZE = 250;
const MAX_TICKERS = 2_000;
const MAX_BODY = 32 * 1024;

export interface RunResult { code: number; lines: string[] }
export type Runner = (cmd: string, args: string[], onLine?: (l: string) => void) => Promise<RunResult>;

export interface IdxOptions {
  root: string;
  python: string;
  crosswalkPath: string;
  run: Runner;
}

/** Remove anything that looks like a credential before a line is stored or returned. */
export function scrub(line: string): string {
  if (/R2_[A-Z_]+|SECRET|ACCESS_KEY|\.env\b/i.test(line)) return "[line hidden: may mention credentials]";
  return line.replace(/[A-Za-z0-9/+=_\-]{32,}/g, "[hidden]").slice(0, 300);
}

export const defaultRunner = (cwd: string): Runner => (cmd, args, onLine) =>
  new Promise((resolve) => {
    const lines: string[] = [];
    const push = (chunk: string) => {
      for (const l of chunk.split(/\r?\n/)) if (l.trim()) { const s = scrub(l); lines.push(s); onLine?.(s); }
    };
    let child;
    try { child = spawn(cmd, args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"], env: process.env }); }
    catch { return resolve({ code: 127, lines: ["could not start the process"] }); }
    child.stdout.setEncoding("utf8").on("data", push);
    child.stderr.setEncoding("utf8").on("data", push);
    child.on("error", () => resolve({ code: 127, lines: ["could not start the process"] }));
    child.on("close", (code) => resolve({ code: code ?? 1, lines }));
  });

export function defaultOptions(root = process.cwd()): IdxOptions {
  const venv = path.join(root, ".venv", "bin", "python");
  const fromEnv = process.env.IDX_CROSSWALK_PATH;
  return {
    root,
    python: fs.existsSync(venv) ? venv : "python3",
    crosswalkPath: fromEnv ? path.resolve(fromEnv) : path.join(os.homedir(), "client-data", "metric_crosswalk.csv"),
    run: defaultRunner(root),
  };
}

type Row = Record<string, unknown> & {
  eventTicker: string; ticker: string; fiscalYear: number | null; fiscalQuarter: number | null;
  kalshiMetricPhrase: string | null; labelStatus: string; periodBasis?: string | null; parseFlags?: string[];
};
type Index = { version: string; builtAt: string; rows: Row[] };

export function createIdxHandler(o: IdxOptions) {
  const indexFile = path.join(o.root, "public", "data", "contracts", "match_index.json");
  const kidx = path.join(o.root, "scripts", "kalshi_index.py");
  const sync = path.join(o.root, "scripts", "sync_store.py");
  const discover = path.join(o.root, "scripts", "discover_kalshi_contracts.py");
  const jobs = new Map<string, { state: "running" | "done" | "error"; lines: string[]; summary?: string }>();
  let running: string | null = null;
  let catalogCache: { at: number; rows: { ticker: string; title: string; tags: string[] }[] } | null = null;

  async function catalog() {
    if (catalogCache && Date.now() - catalogCache.at < 15 * 60_000) return catalogCache.rows;
    const rows: { ticker: string; title: string; tags: string[] }[] = [];
    let cursor: string | null = null;
    do {
      const u = new URL("https://api.elections.kalshi.com/trade-api/v2/series");
      u.searchParams.set("category", "Financials"); u.searchParams.set("limit", "200"); if (cursor) u.searchParams.set("cursor", cursor);
      const r = await fetch(u); if (!r.ok) throw new HttpError(502, "Kalshi catalog unavailable");
      const j = await r.json() as { series?: unknown[]; cursor?: unknown };
      for (const x of j.series ?? []) {
        const s = x as { ticker?: unknown; title?: unknown; tags?: unknown };
        if (typeof s.ticker === "string" && SERIES_RE.test(s.ticker) && typeof s.title === "string" && Array.isArray(s.tags) && s.tags.every((t) => typeof t === "string")) rows.push({ ticker: s.ticker, title: s.title, tags: s.tags as string[] });
      }
      cursor = typeof j.cursor === "string" && j.cursor ? j.cursor : null;
    } while (cursor);
    catalogCache = { at: Date.now(), rows }; return rows;
  }

  const readIndex = (): Index | null => {
    try { return JSON.parse(fs.readFileSync(indexFile, "utf8")) as Index; } catch { return null; }
  };

  async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    if (!/^application\/json\b/i.test(String(req.headers["content-type"] ?? ""))) throw new HttpError(415, "send application/json");
    let size = 0; const chunks: Buffer[] = [];
    for await (const c of req) { size += (c as Buffer).length; if (size > MAX_BODY) throw new HttpError(413, "body too large"); chunks.push(c as Buffer); }
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!v || typeof v !== "object" || Array.isArray(v)) throw 0;
      return v as Record<string, unknown>;
    } catch { throw new HttpError(400, "body must be a JSON object"); }
  }

  const str = (v: unknown, name: string, re: RegExp | null, max: number, optional = false): string | undefined => {
    if (v === undefined || v === null || v === "") { if (optional) return undefined; throw new HttpError(400, `${name} is required`); }
    if (typeof v !== "string") throw new HttpError(400, `${name} must be text`);
    const s = v.replace(/\s+/g, " ").trim();
    if (!s || s.length > max || /[\u0000-\u001f]/.test(s) || (re && !re.test(s))) throw new HttpError(400, `bad ${name}`);
    return s;
  };

  function findEvent(eventTicker: string): { idx: Index; row: Row } {
    const idx = readIndex();
    if (!idx) throw new HttpError(404, "no match_index.json yet");
    const row = idx.rows.find((r) => r.eventTicker === eventTicker);
    if (!row) throw new HttpError(404, "unknown event");
    return { idx, row };
  }

  const pyFail = (r: RunResult) => new HttpError(422, r.lines.filter((l) => l.trim()).slice(-3).join(" | ") || "the index script refused");

  async function review(kind: "approve" | "reject", b: Record<string, unknown>) {
    if (running) throw new HttpError(409, "a refresh is running; try again when it finishes");
    const eventTicker = str(b.eventTicker, "eventTicker", EVENT_RE, 64)!;
    const by = str(b.by, "by", BY_RE, 40)!;
    const note = str(b.note, "note", null, 500, kind === "approve");
    const { row } = findEvent(eventTicker);
    if (kind === "reject") {
      const r = await o.run(o.python, [kidx, "reject", eventTicker, `--by=${by}`, `--note=${note}`]);
      if (r.code !== 0) throw pyFail(r);
      return { ok: true };
    }
    const metric = str(b.mscienceMetric, "mscienceMetric", /^[^|]+$/, 120)!;
    // A yearly market ("in fiscal 2026") is approved as quarter 0, the full year.
    const annual = row.fiscalYear != null && (row.fiscalQuarter === 0 || (row.fiscalQuarter == null && (row.parseFlags ?? []).includes("annual_not_quarterly")));
    if (annual) row.fiscalQuarter = 0;
    if (row.fiscalYear == null || row.fiscalQuarter == null || (!annual && row.periodBasis === "unclear"))
      throw new HttpError(422, "the period of this event is unclear; it cannot be approved here");
    if (!row.kalshiMetricPhrase) throw new HttpError(422, "no metric phrase was read from Kalshi's text");
    if (!TICKER_RE.test(row.ticker)) throw new HttpError(422, "event has no usable ticker");
    // Optional M Science period label, allowed only one quarter off Kalshi's (fiscal vs calendar); the script re-checks.
    const msFy = typeof b.msFiscalYear === "number" && Number.isInteger(b.msFiscalYear) && b.msFiscalYear > 2000 && b.msFiscalYear < 2100 ? b.msFiscalYear : null;
    const msFq = typeof b.msFiscalQuarter === "number" && [1, 2, 3, 4].includes(b.msFiscalQuarter) ? b.msFiscalQuarter : null;
    const shifted = msFy !== null && msFq !== null && (msFy !== row.fiscalYear || msFq !== row.fiscalQuarter);
    const key = shifted ? `${row.ticker}|${metric}|${msFy}|Q${msFq}` : `${row.ticker}|${metric}|${row.fiscalYear}|Q${row.fiscalQuarter}`;
    // Approve FIRST: it validates the key and writes nothing when it refuses. The phrase list is a convenience for
    // other quarters, so a clash there must not block (or, written first, leave a stray row behind that blocks every retry).
    const args = [kidx, "approve", eventTicker, `--by=${by}`, `--key=${key}`, ...(shifted ? ["--period-shift"] : [])];
    if (note) args.push(`--note=${note}`);
    const ap = await o.run(o.python, args);
    if (ap.code !== 0) throw pyFail(ap);
    const cw = await o.run(o.python, [kidx, "crosswalk-add", `--ticker=${row.ticker}`, `--phrase=${row.kalshiMetricPhrase}`, `--metric=${metric}`, `--crosswalk=${o.crosswalkPath}`]);
    if (cw.code !== 0) return { ok: true, row: findEvent(eventTicker).row, warning: `Approved. Not remembered for other quarters: ${pyFail(cw).message}` };
    return { ok: true, row: findEvent(eventTicker).row };
  }

  function refresh(b: Record<string, unknown>) {
    if (running) throw new HttpError(409, "a refresh is already running");
    if (!Array.isArray(b.tickers) || b.tickers.length === 0 || b.tickers.length > MAX_TICKERS) throw new HttpError(400, `tickers: 1 to ${MAX_TICKERS} items`);
    const tickers = [...new Set(b.tickers.map((t) => (typeof t === "string" ? t : "")))];
    if (!tickers.every((t) => TICKER_RE.test(t))) throw new HttpError(400, "bad ticker");
    const supplied = b.seriesFor === undefined ? {} : b.seriesFor;
    if (!supplied || typeof supplied !== "object" || Array.isArray(supplied)) throw new HttpError(400, "bad seriesFor");
    const seriesFor = new Map<string, string[]>();
    for (const [ticker, values] of Object.entries(supplied as Record<string, unknown>)) {
      if (!tickers.includes(ticker) || !Array.isArray(values) || values.length > 12 || !values.every((v) => typeof v === "string" && SERIES_RE.test(v))) throw new HttpError(400, "bad seriesFor");
      seriesFor.set(ticker, (values as string[]).map((series) => `--series-for=${ticker}=${series}`));
    }
    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const job: { state: "running" | "done" | "error"; lines: string[]; summary?: string } = { state: "running", lines: [] };
    jobs.set(id, job); running = id;
    while (jobs.size > 10) jobs.delete(jobs.keys().next().value as string);
    const add = (l: string) => { job.lines.push(l); if (job.lines.length > 50) job.lines.shift(); };
    (async () => {
      try {
        const batches = Array.from({ length: Math.ceil(tickers.length / DISCOVERY_BATCH_SIZE) }, (_, i) => tickers.slice(i * DISCOVERY_BATCH_SIZE, (i + 1) * DISCOVERY_BATCH_SIZE));
        for (const [i, batch] of batches.entries()) {
          add(`batch ${i + 1}/${batches.length}: checking the shared public Kalshi contract store`);
          const s = await o.run(o.python, [sync, "pull", "--venue", "kalshi", "--ticker", ...batch], add);
          if (s.code !== 0) add("shared-store pull failed; continuing with direct public Kalshi discovery");
          add(`batch ${i + 1}/${batches.length}: discovering public Kalshi contract rules`);
          const batchSeries = batch.flatMap((ticker) => seriesFor.get(ticker) ?? []);
          const d = await o.run(o.python, [discover, "--ticker", ...batch, ...batchSeries], add);
          if (d.code !== 0) { job.state = "error"; job.summary = "Kalshi discovery failed"; return; }
        }
        add("step 3/3: rebuilding the match index");
        const u = await o.run(o.python, [kidx, "update", `--crosswalk=${o.crosswalkPath}`], add);
        if (u.code !== 0) { job.state = "error"; job.summary = "index rebuild failed"; return; }
        job.state = "done";
        job.summary = [...u.lines].reverse().find((l) => l.startsWith("wrote ")) ?? "done";
      } catch { job.state = "error"; job.summary = "unexpected failure"; }
      finally { running = null; }
    })();
    return { jobId: id };
  }

  /** connect-style handler; `req.url` is what follows /api/idx */
  return async function handle(req: IncomingMessage, res: ServerResponse) {
    const send = (code: number, body: unknown) => {
      res.statusCode = code;
      res.setHeader("content-type", "application/json");
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify(body));
    };
    try {
      const site = req.headers["sec-fetch-site"];
      if (site && site !== "same-origin") return send(403, { error: "same-origin requests only" });
      const origin = req.headers.origin;
      if (origin) { let h = ""; try { h = new URL(String(origin)).host; } catch { /* bad */ } if (h !== req.headers.host) return send(403, { error: "same-origin requests only" }); }
      const u = new URL(req.url ?? "", "http://local");
      const route = u.pathname.replace(/\/+$/, "");
      const get = req.method === "GET", post = req.method === "POST";

      if (get && route === "/status") {
        const idx = readIndex();
        const counts = { APPROVED: 0, PROPOSED: 0, UNLABELED: 0, REJECTED: 0 };
        for (const r of idx?.rows ?? []) if (r.labelStatus in counts) counts[r.labelStatus as keyof typeof counts]++;
        return send(200, { version: idx?.version ?? null, builtAt: idx?.builtAt ?? null, counts, crosswalkPath: o.crosswalkPath, crosswalkExists: fs.existsSync(o.crosswalkPath) });
      }
      if (get && route === "/catalog") return send(200, await catalog());
      if (get && route === "/candidates") {
        const ticker = (u.searchParams.get("ticker") ?? "").toUpperCase();
        if (!TICKER_RE.test(ticker)) return send(400, { error: "bad ticker" });
        const fyS = u.searchParams.get("fy"), fqS = u.searchParams.get("fq");
        const fy = fyS == null ? null : Number(fyS), fq = fqS == null ? null : Number(fqS);
        if ((fy !== null && !/^\d{4}$/.test(fyS!)) || (fq !== null && !/^[1-4]$/.test(fqS!))) return send(400, { error: "bad fy/fq" });
        const idx = readIndex();
        if (!idx) return send(404, { error: "no match_index.json yet" });
        return send(200, idx.rows.filter((r) => r.ticker === ticker && (fy === null || r.fiscalYear === fy) && (fq === null || r.fiscalQuarter === fq)));
      }
      if (get && route === "/job") {
        const id = u.searchParams.get("id") ?? "";
        const j = /^[a-z0-9]{1,20}$/.test(id) ? jobs.get(id) : undefined;
        if (!j) return send(404, { error: "unknown job" });
        return send(200, { state: j.state, lines: j.lines.slice(-50), ...(j.summary ? { summary: j.summary } : {}) });
      }
      if (post && (route === "/approve" || route === "/reject" || route === "/refresh")) {
        const b = await readBody(req);
        if (route === "/refresh") return send(200, refresh(b));
        return send(200, await review(route === "/approve" ? "approve" : "reject", b));
      }
      if (["/status", "/catalog", "/candidates", "/job", "/approve", "/reject", "/refresh"].includes(route)) return send(405, { error: "wrong method" });
      return send(404, { error: "not found" });
    } catch (e) {
      if (e instanceof HttpError) return send(e.code, { error: e.message });
      return send(500, { error: "internal error" });
    }
  };
}

class HttpError extends Error { constructor(public code: number, msg: string) { super(msg); } }

export function idxApi(): Plugin {
  return {
    name: "idx-api",
    apply: "serve", // never part of a production build
    configureServer(server) {
      const opts = defaultOptions();
      if (path.relative(opts.root, opts.crosswalkPath) !== "" && !path.relative(opts.root, opts.crosswalkPath).startsWith("..")) {
        console.warn("[idx-api] IDX_CROSSWALK_PATH points inside the repo; endpoints disabled");
        return;
      }
      server.middlewares.use("/api/idx", createIdxHandler(opts));
    },
  };
}
