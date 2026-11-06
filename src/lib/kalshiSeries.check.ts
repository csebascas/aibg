import { publicSeriesFor, type PublicKalshiSeries } from "./kalshiSeries";

const ok = (v: boolean, w: string) => { if (!v) throw new Error(`FAIL: ${w}`); };
const series: PublicKalshiSeries[] = [
  { ticker: "KXWALMARTA", title: "Walmart Annual KPI", tags: ["KPIs", "Walmart"] },
  { ticker: "KXCBVOLUME", title: "Coinbase volume", tags: ["KPIs"] },
  { ticker: "KXTSLA", title: "Tesla KPI", tags: ["KPIs"] },
];
const rows = [
  { parts: { ticker: "WMT" }, companyName: "Walmart Inc." },
  { parts: { ticker: "COIN" }, companyName: "Coinbase Global, Inc." },
  { parts: { ticker: "TSLA" }, companyName: "Tesla, Inc." },
];
const got = publicSeriesFor(rows, series);
ok(got.WMT?.[0] === "KXWALMARTA", "company name selects Walmart public series");
ok(got.COIN?.[0] === "KXCBVOLUME", "company name selects Coinbase public series");
ok(got.TSLA?.[0] === "KXTSLA", "company name selects Tesla public series");
ok(!publicSeriesFor([{ parts: { ticker: "X" }, companyName: "Volume Inc." }], series).X, "generic metric words never select a company series");
console.log("kalshiSeries.check: ok");
