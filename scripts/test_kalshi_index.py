"""
Self-check for scripts/kalshi_index.py. Synthetic Kalshi-style metas in a temp dir; touches no real files.
    .venv/bin/python scripts/test_kalshi_index.py
"""
import json
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))
import kalshi_index as ki  # noqa: E402


def rule(co, direction, num, phrase, period):
    return f"If {co} reports {direction} {num} {phrase} in {period}, then the market resolves to Yes.\n\nKalshi is not affiliated."


def market(tmp, ev, ticker, title, strike, rules, status="resolved", settled="2026-05-28T22:00:00Z", close="2026-05-28T21:00:00Z"):
    cid = f"{ev}-{strike}"
    d = tmp / "kalshi" / cid
    d.mkdir(parents=True)
    (d / "meta.json").write_text(json.dumps({
        "id": cid, "eventId": ev, "ticker": ticker, "eventTitle": title, "strike": strike, "rules": rules,
        "status": status, "closeTime": close, "settledAt": settled if status == "resolved" else None}))
    (d / "raw.json").write_text(json.dumps({"market": {"expiration_value": "148.5M"}}))


def check(name, ok):
    print(("ok   " if ok else "FAIL ") + name)
    if not ok:
        check.failed += 1


check.failed = 0

# parser pieces
p = ki.parse_rules(rule("Costco Wholesale Corporation", "above", "152 million", "total cardholders", "Q3 2026"))
check("rules: phrase/quarter/year", p == {"direction": "above", "phrase": "total cardholders", "quarter": 3, "year": 2026})
p = ki.parse_rules(rule("Medtronic plc", "Above", "9%", "cardiovascular organic revenue growth", "Q1 2027"))
check("rules: percent strike", p and p["phrase"] == "cardiovascular organic revenue growth" and p["quarter"] == 1)
p = ki.parse_rules(rule("Etsy, Inc.", "Above", "10700000000", "etsy marketplace gms", "fiscal 2026"))
check("rules: annual has no quarter", p and p["quarter"] is None and p["year"] == 2026)
p = ki.parse_rules(rule("Chipotle Mexican Grill Inc.", "above", "-1%", "comparable restaurant sales increase", "Q2 2026"))
check("rules: negative strike", p == {"direction": "above", "phrase": "comparable restaurant sales increase", "quarter": 2, "year": 2026})
p = ki.parse_rules("If Coinbase has more than 468 billion total volume in 2024 Q1, then the market resolves to Yes.")
check("rules: legacy 'has more than', year before quarter", p == {"direction": "above", "phrase": "total volume", "quarter": 1, "year": 2024})
p = ki.parse_rules("If the New York Times has added more than 300000 net digital subscribers in 2024 Q4, then the market resolves to Yes.")
check("rules: legacy 'has added more than' keeps the verb", p and p["phrase"] == "net digital subscribers added" and p["quarter"] == 4)
p = ki.parse_rules("If Netflix adds 2 million subscribers or more in 2024 Q1, then the market resolves to Yes.")
check("rules: legacy 'adds X or more' keeps the verb", p == {"direction": "above", "phrase": "subscribers added", "quarter": 1, "year": 2024})
p = ki.parse_rules("If Tesla has at least 270000 total deliveries in Q1 2025, then the market resolves to Yes.")
check("rules: legacy 'has at least', quarter before year", p == {"direction": "above", "phrase": "total deliveries", "quarter": 1, "year": 2025})
check("rules: garbage -> None", ki.parse_rules("Will it rain?") is None)
check("value: sci notation", ki.parse_value("2.64689e+09") == 2646890000.0)
check("value: M suffix", ki.parse_value("148.5M") == 148.5e6)
check("value: strike text rejected", ki.parse_value("above 13.5 million") is None)
check("quarter_end: COST Q3 FY26 = May 2026", ki.quarter_end(2026, 3, 8) == (2026, 5))
check("quarter_end: MDT Q1 FY27 = Jul 2026", ki.quarter_end(2027, 1, 4) == (2026, 7))
check("quarter_end: Dec FYE Q4", ki.quarter_end(2026, 4, 12) == (2026, 12))

# build over a fake store
with tempfile.TemporaryDirectory() as t:
    tmp = Path(t)
    ki.STORE = tmp / "kalshi"
    ki.OUT = tmp / "match_index.json"
    ki.APPROVALS = tmp / "match_approvals.json"
    market(tmp, "KXCOST-26MAYCARDS", "COST", "Costco total cardholders in Q3 (in Q3 2026)", 152000000,
           rule("Costco Wholesale Corporation", "above", "152 million", "total cardholders", "Q3 2026"))
    market(tmp, "KXCOST-26DECCARDS", "COST", "Costco total cardholders in Q1 (in Q1 2027)", 150600000,
           rule("Costco Wholesale Corporation", "above", "150.6 million", "total cardholders", "Q1 2027"),
           status="open", close="2027-04-09T05:00:00Z")
    market(tmp, "KXRIVN-26OCTDELIV", "RIVN", "Rivian vehicles delivered in Q3", 17500,
           rule("Rivian Automotive Inc.", "Above", "17500", "total vehicles delivered", "Q3 2026"),
           settled="2026-10-02T14:00:00Z", close="2026-10-02T13:00:00Z")
    market(tmp, "KXRIVN-27JANDELIV", "RIVN", "Rivian vehicles delivered in 2026", 50000,
           rule("Rivian Automotive Inc.", "Above", "50000", "total vehicles delivered", "fiscal 2026"), status="open")
    market(tmp, "KXZZZ-26MAYX", "ZZZZ", "Zed units in Q1", 5, rule("Zed Corp", "above", "5", "units", "Q1 2026"))
    # titled Q1 but rules say Q2: must not be labeled
    market(tmp, "KXRIVN-26AUGDELIV", "RIVN", "Rivian vehicles delivered in Q1", 10000,
           rule("Rivian Automotive Inc.", "Above", "10000", "total vehicles delivered", "Q2 2026"), settled="2026-07-02T14:00:00Z")

    cwfile = tmp / "cw.csv"
    cwfile.write_text("ticker,kalshi_metric_phrase,mscience_metric\nCOST,Total  Cardholders,Paid Members\nRIVN,total vehicles delivered,Deliveries\n")
    cw, _ = ki.load_crosswalk(cwfile)
    rows = {r["eventTicker"]: r for r in ki.reparse(cw, "")}
    ki.write_index(list(rows.values()))

    r = rows["KXCOST-26MAYCARDS"]
    check("COST resolved: fiscal, PROPOSED, key", r["periodBasis"] == "fiscal" and r["labelStatus"] == "PROPOSED" and r["matchKey"] == "COST|Paid Members|2026|Q3")
    check("COST settlement value parsed", r["settlementValue"] == 148.5e6)
    r = rows["KXCOST-26DECCARDS"]
    check("COST open inherits fiscal, flagged", r["periodBasis"] == "fiscal_inferred" and "basis_inferred_from_settled_event" in r["parseFlags"])
    check("RIVN calendar-year company labeled", rows["KXRIVN-26OCTDELIV"]["matchKey"] == "RIVN|Deliveries|2026|Q3")
    r = rows["KXRIVN-27JANDELIV"]
    check("full fiscal year uses Q0", r["labelStatus"] == "PROPOSED" and r["matchKey"] == "RIVN|Deliveries|2026|Q0")
    r = rows["KXZZZ-26MAYX"]
    check("unknown fiscal year end -> UNLABELED", r["labelStatus"] == "UNLABELED" and "unknown_fiscal_year_end" in r["parseFlags"])
    check("title/rules quarter clash -> UNLABELED", rows["KXRIVN-26AUGDELIV"]["labelStatus"] == "UNLABELED")
    check("crosswalk phrase match is exact, not fuzzy", ki.reparse({("RIVN", "vehicles delivered"): "X"}, "") and
          {r["eventTicker"]: r for r in ki.reparse({("RIVN", "vehicles delivered"): "X"}, "")}["KXRIVN-26OCTDELIV"]["matchKey"] is None)
    check("no crosswalk -> every event UNLABELED",
          all(r["labelStatus"] == "UNLABELED" for r in ki.reparse({}, "")))
    check("schema keys present", {"eventTicker", "marketTickers", "matchKey", "strikeType", "strikes", "closeTs", "settlementTs",
                                   "settlementValue", "labelSource", "labelStatus", "r2Paths"} <= set(rows["KXCOST-26MAYCARDS"]))

    # review flow + update never overwrites APPROVED
    ki.review(SimpleNamespace(event="KXCOST-26MAYCARDS", by="tester", note="same definition", key=None), "APPROVED")
    ki.review(SimpleNamespace(event="KXRIVN-26OCTDELIV", by="tester", note=None, key=None), "REJECTED")
    shared = {a["eventTicker"]: a for a in json.loads(ki.APPROVALS.read_text())["approvals"]}
    check("approve is shared with the metric as a fingerprint only",
          shared["KXCOST-26MAYCARDS"]["metricSha256"] == ki.metric_fingerprint(" paid  MEMBERS ") and "Paid Members" not in ki.APPROVALS.read_text()
          and "same definition" not in ki.APPROVALS.read_text() and (shared["KXCOST-26MAYCARDS"]["fiscalYear"], shared["KXCOST-26MAYCARDS"]["fiscalQuarter"]) == (2026, 3))
    check("reject is shared", shared["KXRIVN-26OCTDELIV"]["status"] == "REJECTED")
    # crosswalk now changes; the approved row must stay as approved
    cwfile.write_text("ticker,kalshi_metric_phrase,mscience_metric\nCOST,total cardholders,Other Name\n")
    ki.cmd_update(SimpleNamespace(crosswalk=cwfile))
    idx = {r["eventTicker"]: r for r in json.loads(ki.OUT.read_text())["rows"]}
    check("update keeps APPROVED unchanged", idx["KXCOST-26MAYCARDS"]["labelStatus"] == "APPROVED" and idx["KXCOST-26MAYCARDS"]["matchKey"] == "COST|Paid Members|2026|Q3")
    check("update keeps REJECTED", idx["KXRIVN-26OCTDELIV"]["labelStatus"] == "REJECTED")
    check("update re-labels the open COST event with new crosswalk", idx["KXCOST-26DECCARDS"]["matchKey"] == "COST|Other Name|2027|Q1")
    try:
        ki.cmd_build(SimpleNamespace(crosswalk=cwfile, force=False))
        check("build refuses to clobber reviewed rows", False)
    except SystemExit:
        check("build refuses to clobber reviewed rows", True)
    try:
        ki.review(SimpleNamespace(event="KXZZZ-26MAYX", by="t", note=None, key=None), "APPROVED")
        check("cannot approve without a key", False)
    except SystemExit:
        check("cannot approve without a key", True)
    try:
        ki.review(SimpleNamespace(event="KXZZZ-26MAYX", by="t", note=None, key="OTHER|M|2026|Q1"), "APPROVED")
        check("manual key must agree with Kalshi's ticker", False)
    except SystemExit:
        check("manual key must agree with Kalshi's ticker", True)

    # crosswalk inside the repo is refused
    try:
        ki.load_crosswalk(ki.ROOT / "somewhere.csv")
        check("crosswalk in repo refused", False)
    except SystemExit:
        check("crosswalk in repo refused", True)

print(f"\n{check.failed} failure(s)")
sys.exit(1 if check.failed else 0)
