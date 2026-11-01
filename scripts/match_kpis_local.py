"""
Match a client's KPI list (an .xlsx of the metrics an analyst team tracks) against Kalshi's public KPI markets,
ON THIS MACHINE. Claude must never read the workbook or this script's output (CLAUDE.md rule 4): run it yourself.

    .venv/bin/python scripts/match_kpis_local.py ~/Downloads/KPI2.xlsx
    .venv/bin/python scripts/match_kpis_local.py --selftest      # synthetic data only, no network

Only public GETs go to Kalshi (the KPI series list and each series' events); nothing from the workbook is sent.
A Kalshi KPI "category" = one series + one metric code, e.g. KXHIMS:SUBS = every quarter of "Hims subscribers".
A workbook row matches a category when it names the same company (name or ticker, sheet name included) AND shares
at least one metric word with the Kalshi title (deliveries ~ delivered, GMV ~ gross merchandise volume, ...).

Prints ONLY Kalshi-side text and counts, never workbook text: a run typed into a Claude chat (`!` prefix) sends its
output to the API. The matching rows themselves go only to ~/client-data/kpi_matches.csv (outside the repo); open
that in Excel to weed out false matches. Ends with one line of matched Kalshi categories (public tickers) to paste back.
"""
import argparse
import csv
import io
import re
import sys
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path

M = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
REL_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
OUT = Path.home() / "client-data" / "kpi_matches.csv"


# ----------------------------------------------------------------------------- workbook (stdlib, no openpyxl)
def xlsx_rows(path):
    """(sheet name, row number, [cell texts]) for every non-empty row of every sheet."""
    with zipfile.ZipFile(path) as z:
        shared = []
        if "xl/sharedStrings.xml" in z.namelist():
            for si in ET.parse(z.open("xl/sharedStrings.xml")).getroot().iter(M + "si"):
                shared.append("".join(t.text or "" for t in si.iter(M + "t")))
        rels = {r.get("Id"): r.get("Target") for r in ET.parse(z.open("xl/_rels/workbook.xml.rels")).getroot()}
        for sh in ET.parse(z.open("xl/workbook.xml")).getroot().iter(M + "sheet"):
            target = rels[sh.get(REL_ID)].lstrip("/")
            target = target if target.startswith("xl/") else "xl/" + target
            for _, row in ET.iterparse(z.open(target)):  # streamed: a big sheet never sits in memory whole
                if row.tag != M + "row":
                    continue
                cells = []
                for c in row.iter(M + "c"):
                    if c.get("t") == "inlineStr":
                        v = "".join(t.text or "" for t in c.iter(M + "t"))
                    else:
                        v = c.findtext(M + "v") or ""
                        if c.get("t") == "s" and v:
                            v = shared[int(v)]
                    if v.strip():
                        cells.append(v.strip())
                if cells:
                    yield sh.get("name"), int(row.get("r") or 0), cells
                row.clear()


# ----------------------------------------------------------------------------- matching
STOP = set("in the of a an and for on by to at this year how much many will be grow growth before total "
           "quarter quarterly annual fiscal kpi kpis q1 q2 q3 q4 fy yoy change number".split())
ABBR = {"gmv": "gross merchandise volume", "gms": "gross merchandise sales", "gtv": "gross transaction value",
        "dau": "daily active users", "mau": "monthly active users", "sss": "same store sales", "comps": "comparable sales",
        "subs": "subscribers", "arpu": "average revenue per user", "aov": "average order value", "pax": "passengers"}


def stems(text: str) -> set:
    """Metric words, crudely stemmed to 6 letters so deliveries / delivered / delivery agree."""
    out = set()
    for w in re.findall(r"[a-z0-9+]+", text.lower()):
        for x in ABBR.get(w, w).split():
            if len(x) >= 2 and x not in STOP and not x.isdigit():  # 'U.S.' must not become 'u' + 's'
                out.add(x[:6])
    return out


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def company_of(series: dict) -> tuple[str, list, set]:
    """Company name, names to look for (normalised) and ticker tokens, from 'Hims KPI' / 'KXHIMSA'."""
    name = re.sub(r"\b(annual|quarter(ly)?|kpis?|deliveries by|energy business|by)\b", " ", series["title"], flags=re.I).strip()
    names = {norm(name)}
    first = norm(name.split()[0]) if name.split() else ""
    if len(first) >= 5:  # 'Tesla', 'Medtronic'; never 'New' (New York Times) or 'The'
        names.add(first)
    t = series["ticker"][2:] if series["ticker"].startswith("KX") else series["ticker"]
    ticks = {t, t[:-1]} if t.endswith("A") else {t}
    return name, [n for n in names if len(n) >= 3], {x for x in ticks if 2 <= len(x) <= 5}


def categories(kalshi_series: list, events_by_series: dict) -> list:
    """One entry per (series, metric code) with a readable title and how many events (quarters / years) exist."""
    out = {}
    for s in kalshi_series:
        company, names, ticks = company_of(s)
        for e in events_by_series.get(s["ticker"], []):
            suffix = e["event_ticker"].split("-", 1)[1] if "-" in e["event_ticker"] else ""
            m = re.match(r"^\d{2}[A-Z]{3}(?:\d{2})?([A-Z][A-Z0-9]*)$", suffix)
            key = f"{s['ticker']}:{m[1] if m else ''}".rstrip(":")
            title = re.sub(r"\s+in\s+(Q[1-4]\s*)?(fiscal\s+)?(20\d\d)?\s*$", "", e.get("title") or "", flags=re.I).strip()
            c = out.setdefault(key, {"key": key, "title": title, "events": 0, "names": names, "ticks": ticks,
                                     "stems": stems(f"{e.get('title')} {e.get('sub_title')}") - stems(company)})
            c["events"] += 1
    return list(out.values())


def match(rows, cats) -> dict:
    """category key -> [(score, sheet, row, text)] for rows naming the company and sharing metric words."""
    hits = defaultdict(list)
    for sheet, r, cells in rows:
        text = f"{sheet} | " + " | ".join(cells)
        n, toks, st = norm(text), set(re.findall(r"\b[A-Z][A-Z.]{1,5}\b", text)), None
        for c in cats:
            if not (any(x in n for x in c["names"]) or c["ticks"] & toks):
                continue
            st = st if st is not None else stems(text)
            score = len(c["stems"] & st)
            if score:
                hits[c["key"]].append((score, sheet, r, text))
    return hits


# ----------------------------------------------------------------------------- Kalshi (public)
def kalshi_kpis():
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from fetch_kalshi_contracts import Api  # polite spacing + retries on 429
    api = Api(0.4)
    series = list(api.pages("/series", "series", category="Financials", tags="KPIs"))
    print(f"Kalshi: {len(series)} KPI series; listing their events ...", flush=True)
    events = {s["ticker"]: list(api.pages("/events", "events", series_ticker=s["ticker"], limit=200)) for s in series}
    return series, events


def main():
    ap = argparse.ArgumentParser(description="Match a KPI workbook against Kalshi KPI markets, locally.")
    ap.add_argument("xlsx", nargs="?", help="the workbook, e.g. ~/Downloads/KPI2.xlsx")
    ap.add_argument("--selftest", action="store_true", help="check the parser and matcher on synthetic data")
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    if not args.xlsx:
        ap.error("give the workbook path")

    series, events = kalshi_kpis()
    cats = categories(series, events)
    rows = list(xlsx_rows(Path(args.xlsx).expanduser()))
    print(f"workbook: {len(rows):,} non-empty rows; Kalshi: {len(cats)} KPI categories\n")
    hits = match(rows, cats)

    by_key = {c["key"]: c for c in cats}
    ranked = sorted(hits, key=lambda k: (-max(h[0] for h in hits[k]), k))
    for k in ranked:
        best = max(hits[k])
        print(f"{k:<28} {by_key[k]['title'][:52]:<52} {by_key[k]['events']:>2} event(s) on Kalshi | "
              f"{len(hits[k])} matching row(s), best score {best[0]} (row {best[2]}; text in the CSV only)")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with OUT.open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["kalshi_category", "kalshi_title", "kalshi_events", "score", "sheet", "row", "row_text"])
        for k in ranked:
            for score, sheet, r, text in sorted(hits[k], reverse=True):
                w.writerow([k, by_key[k]["title"], by_key[k]["events"], score, sheet, r, text])
    print(f"\n{len(ranked)} of {len(cats)} Kalshi KPI categories match the workbook; every matching row is in {OUT}")
    print("Check the list above, then paste this line back (public Kalshi tickers only):")
    print("PULL " + " ".join(ranked))


def selftest():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("xl/workbook.xml", f'<workbook xmlns="{M[1:-1]}" xmlns:r="{REL_ID[1:REL_ID.index("}")]}">'
                                      '<sheets><sheet name="Consumer" r:id="rId1"/></sheets></workbook>')
        z.writestr("xl/_rels/workbook.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                                                 '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
        z.writestr("xl/sharedStrings.xml", f'<sst xmlns="{M[1:-1]}"><si><t>Hims &amp; Hers</t></si><si><r><t>Total </t></r><r><t>Subscribers</t></r></si></sst>')
        z.writestr("xl/worksheets/sheet1.xml", f'<worksheet xmlns="{M[1:-1]}"><sheetData>'
                   '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>'
                   '<row r="2"><c r="A2" t="inlineStr"><is><t>HIMS</t></is></c><c r="B2" t="inlineStr"><is><t>Revenue</t></is></c></row>'
                   '<row r="3"><c r="A3" t="inlineStr"><is><t>TSLA</t></is></c><c r="B3" t="inlineStr"><is><t>Vehicle deliveries</t></is></c><c r="C3"><v>384122</v></c></row>'
                   '</sheetData></worksheet>')
    buf.seek(0)
    rows = list(xlsx_rows(buf))
    assert rows[0] == ("Consumer", 1, ["Hims & Hers", "Total Subscribers"]), rows[0]
    assert rows[2][2] == ["TSLA", "Vehicle deliveries", "384122"], rows[2]
    series = [{"ticker": "KXHIMS", "title": "Hims KPI"}, {"ticker": "KXTSLA", "title": "Tesla KPI"}]
    events = {"KXHIMS": [{"event_ticker": "KXHIMS-26NOVSUBS", "title": "Hims subscribers in Q3", "sub_title": "subscribers in Q3 2026"},
                         {"event_ticker": "KXHIMS-26AUGSUBS", "title": "Hims subscribers in Q2", "sub_title": ""}],
              "KXTSLA": [{"event_ticker": "KXTSLA-27APRDELIV", "title": "Tesla deliveries in Q1 2027", "sub_title": "total deliveries in Q1 2027"}]}
    cats = categories(series, events)
    assert {c["key"]: c["events"] for c in cats} == {"KXHIMS:SUBS": 2, "KXTSLA:DELIV": 1}, cats
    hits = match(rows, cats)
    assert [h[2] for h in hits["KXHIMS:SUBS"]] == [1], hits  # row 2 (HIMS revenue) shares no metric word
    assert [h[2] for h in hits["KXTSLA:DELIV"]] == [3], hits  # ticker token + 'deliveries'
    print("selftest ok")


if __name__ == "__main__":
    main()
