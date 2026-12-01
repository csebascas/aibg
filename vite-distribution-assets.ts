import fs from "node:fs";
import path from "node:path";
import type { Plugin } from "vite";

const indexStrings = [
  "eventTicker", "matchKey", "ticker", "metric", "kalshiTitle", "kalshiRulesText",
  "kalshiMetricPhrase", "strikeType", "labelSource", "labelStatus", "periodBasis",
  "unlabeledReason", "kalshiFiscalLabel",
];
const indexNumbers = ["fiscalYear", "fiscalQuarter", "reportTs", "closeTs", "settlementTs", "settlementValue"];
const indexStringArrays = ["marketTickers", "r2Paths", "parseFlags"];
const marketFiles = ["meta.json", "prices.parquet", "book.json"];

/** Package market inputs and shareable match labels, keeping the full review index in the local dev store. */
export function distributionAssets(): Plugin {
  let root: string;
  return {
    name: "distribution-assets",
    apply: "build",
    config: () => ({ publicDir: false }),
    configResolved(config) { root = config.root; },
    generateBundle() {
      for (const file of ["nunito-sans-OFL.txt", "spectral-OFL.txt"]) {
        const source = fs.readFileSync(new URL(`./src/assets/fonts/${file}`, import.meta.url));
        this.emitFile({ type: "asset", fileName: `assets/${file}`, source });
      }
    },
    writeBundle({ dir }) {
      if (!dir) throw new Error("Distribution assets require an output directory.");
      // Team approvals (metric fingerprints, no names) ship without reviewer identities or times.
      const approvals = path.join(fs.realpathSync(root), "public/match_approvals.json");
      if (fs.lstatSync(approvals, { throwIfNoEntry: false })?.isFile() && fs.realpathSync(approvals) === approvals) {
        const list = JSON.parse(fs.readFileSync(approvals, "utf8")).approvals;
        if (!Array.isArray(list)) throw new Error("Invalid match_approvals.json.");
        const keep = ["eventTicker", "status", "ticker", "fiscalYear", "fiscalQuarter", "metricSha256", "kalshiFiscalLabel"];
        fs.writeFileSync(path.resolve(dir, "match_approvals.json"), JSON.stringify({ version: 1, approvals: list.map((a: Record<string, unknown>) => Object.fromEntries(keep.filter((k) => k in a).map((k) => [k, a[k]]))) }));
      }
      const data = path.join(fs.realpathSync(root), "public/data");
      // Check parent directories too, so assets cannot be read through symlinks.
      const plainFile = (file: string) => !!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && fs.realpathSync(file) === file;
      const plainDir = (file: string) => !!fs.lstatSync(file, { throwIfNoEntry: false })?.isDirectory() && fs.realpathSync(file) === file;
      if (!plainDir(data)) return;
      const out = path.resolve(dir, "data");
      const at = (...parts: string[]) => path.join(data, ...parts);
      const dest = (file: string) => {
        const to = path.join(out, file);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        return to;
      };
      const read = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
      const write = (file: string, value: unknown) => fs.writeFileSync(dest(file), JSON.stringify(value));
      const copy = (file: string) => {
        if (plainFile(at(file))) fs.copyFileSync(at(file), dest(file));
      };

      const matchIndex = at("contracts/match_index.json");
      if (plainFile(matchIndex)) {
        const { version, builtAt, rows } = read(matchIndex);
        if (typeof version !== "string" || typeof builtAt !== "string" || !Array.isArray(rows)) {
          throw new Error("Invalid distribution match index. Rebuild the local index before packaging.");
        }
        write("contracts/match_index.json", {
          version, builtAt, rows: rows.map((row: Record<string, unknown>) => {
            const clean: Record<string, unknown> = { reviewedBy: null, reviewedAt: null, definitionNote: null };
            for (const key of indexStrings) {
              const value = row[key];
              if (typeof value === "string" || value === null) clean[key] = value;
            }
            for (const key of indexNumbers) {
              const value = row[key];
              if (typeof value === "number" || value === null) clean[key] = value;
            }
            for (const key of indexStringArrays) {
              const value = row[key];
              if (Array.isArray(value) && value.every((item) => typeof item === "string")) clean[key] = value;
            }
            const strikes = row.strikes;
            if (Array.isArray(strikes) && strikes.every((item) => typeof item === "number")) clean.strikes = strikes;
            return clean;
          }),
        });
      }

      const baseline = at("contracts/mscience_baseline_audit.json");
      if (plainFile(baseline)) {
        const { approvedMappings, expectedContractQuarters } = read(baseline);
        if (!Number.isSafeInteger(approvedMappings) || !Number.isSafeInteger(expectedContractQuarters) ||
            approvedMappings < 0 || approvedMappings > expectedContractQuarters) {
          throw new Error("Invalid distribution baseline counts. Rebuild the local baseline before packaging.");
        }
        write("contracts/mscience_baseline_audit.json", { approvedMappings, expectedContractQuarters });
      }

      for (const file of ["contracts/index.json", "markets.json", "priors.json"]) copy(file);
      for (const group of ["events", "tickers"]) {
        if (!plainDir(at(group))) continue;
        for (const file of fs.readdirSync(at(group))) {
          const publicName = group === "events" ? /^[A-Z0-9.-]+-\d{4}-\d{2}-\d{2}\.json$/ : /^[A-Z0-9.-]+\.json$/;
          if (file === "index.json" || publicName.test(file)) copy(path.join(group, file));
        }
      }
      for (const venue of ["kalshi", "polymarket"]) {
        const folder = path.join("contracts", venue);
        if (!plainDir(at(folder))) continue;
        for (const market of fs.readdirSync(at(folder), { withFileTypes: true })) {
          if (!market.isDirectory() || market.name.startsWith(".")) continue;
          for (const file of marketFiles) copy(path.join(folder, market.name, file));
        }
      }
    },
  };
}
