// Dev-server-only endpoint that lets the page read Polymarket's 1-minute price history
// without the browser ever talking to the internet (the page's CSP is connect-src 'self').
//
//   GET /api/pm/minutes?token=<yes token id>&start=<unix>&end=<unix>
//
// Privacy contract: the ONLY things that leave this machine are a public market token id and a
// time range, sent to clob.polymarket.com. The uploaded client file is never sent here (the page
// code has no path that attaches it), and this server never sees it.
// Hardening: GET only, strict input validation, one fixed upstream host, same-origin requests
// only (so other websites open in your browser cannot use it), results cached under data/cache/
// (git-ignored).

import type { Plugin } from "vite";
import fs from "node:fs";
import path from "node:path";

const CLOB = "https://clob.polymarket.com/prices-history";
const DAY = 86400;
const MAX_SPAN = 16 * DAY;

async function fetchWindow(token: string, start: number, end: number): Promise<{ t: number; p: number }[]> {
  const url = `${CLOB}?market=${token}&startTs=${start}&endTs=${end}&fidelity=1`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (r.status === 429 || r.status >= 500) { await new Promise((ok) => setTimeout(ok, 1000 * 2 ** attempt)); continue; }
    if (!r.ok) throw new Error(`Polymarket returned HTTP ${r.status}`);
    const j = (await r.json()) as { history?: { t: number; p: number }[] };
    return (j.history ?? []).map((h) => ({ t: h.t, p: h.p }));
  }
  throw new Error("Polymarket kept rate-limiting; try again in a minute");
}

export function pmMinutes(): Plugin {
  const cacheDir = path.resolve(process.cwd(), "data", "cache", "minutes");
  return {
    name: "pm-minutes",
    apply: "serve", // never part of a production build
    configureServer(server) {
      server.middlewares.use("/api/pm/minutes", async (req, res) => {
        const send = (code: number, body: unknown) => {
          res.statusCode = code;
          res.setHeader("content-type", "application/json");
          res.setHeader("cache-control", "no-store");
          res.end(JSON.stringify(body));
        };
        try {
          if (req.method !== "GET") return send(405, { error: "GET only" });
          const site = req.headers["sec-fetch-site"];
          if (site && site !== "same-origin") return send(403, { error: "same-origin requests only" });
          const q = new URL(req.url ?? "", "http://local").searchParams;
          const token = q.get("token") ?? "";
          const start = Number(q.get("start")), end = Number(q.get("end"));
          if (!/^\d{10,100}$/.test(token)) return send(400, { error: "bad token" });
          if (!Number.isInteger(start) || !Number.isInteger(end) || end <= start || end - start > MAX_SPAN || start < 1_600_000_000)
            return send(400, { error: "bad time range (max 16 days)" });

          const now = Math.floor(Date.now() / 1000);
          const settled = end < now - 3600; // windows entirely in the past never change
          const file = path.join(cacheDir, `${token}_${start}_${end}.json`);
          if (settled && fs.existsSync(file)) return send(200, { points: JSON.parse(fs.readFileSync(file, "utf8")), source: "cache" });

          const points: { t: number; p: number }[] = [];
          for (let t = start; t < end; t += DAY) points.push(...(await fetchWindow(token, t, Math.min(t + DAY, end))));
          const uniq = [...new Map(points.map((p) => [p.t, p])).values()].sort((a, b) => a.t - b.t);
          if (settled) { fs.mkdirSync(cacheDir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(uniq)); }
          return send(200, { points: uniq, source: "live" });
        } catch (e) {
          return send(502, { error: e instanceof Error ? e.message : "upstream failure" });
        }
      });
    },
  };
}
