"""Build two slides using the aggregate `findings_summary.json` dashboard export.

    .venv/bin/python scripts/make_findings_deck.py ~/Downloads/findings_summary.json
    .venv/bin/python scripts/make_findings_deck.py --selftest

The default template is ~/Downloads/AIBG-5-slides.pptx. Keep client-derived
outputs outside the repository.
"""
import argparse
import copy
import json
from pathlib import Path

MIN_QUARTERS = 5
A_T = "{http://schemas.openxmlformats.org/drawingml/2006/main}t"
C_NV_PR = "{http://schemas.openxmlformats.org/presentationml/2006/main}cNvPr"
METHODS = {"median": "50% threshold", "pdf": "distribution mean"}
GROUPS = {"all": "all quarters", "T1": "tier T1", "T2": "tier T2", "high": "high volume"}
# What each miss was divided by (src/lib/errorBase.ts). Exports from before 2026-11-30 have no errorBase: they are % of reported.
BASES = {
    "pct": ("% of reported", "absolute percentage error", lambda v: f"{v * 100:+.1f} pp"),
    "steps": ("Steps", "error in Kalshi ladder steps (miss / gap between neighbouring strikes)", lambda v: f"{v:+.2f} steps"),
    "mase": ("MASE", "scaled error (miss / the metric's typical change from a year earlier)", lambda v: f"{v:+.2f}x"),
}


def findings(summary):
    """Read both current and legacy summaries without carrying forward individual errors."""
    if summary.get("schemaVersion", 1) not in (1, 2, 3):
        raise ValueError("Unsupported findings export version. Export the findings again from the dashboard.")
    aggregate = summary["all"]
    n = aggregate["n"]
    method = METHODS.get(summary.get("method"), "method not recorded")
    group = GROUPS.get(summary.get("group"), "group not recorded")
    excluded = summary.get("excludedContractCount")
    base_label, base_name, fmt = BASES.get(summary.get("errorBase", "pct"), BASES["pct"])
    scope = f"{n} contract-quarters · {group} · Kalshi {method} · error base {base_label}"
    if excluded:
        scope += f" · {excluded} manual exclusions across the run"
    if n < MIN_QUARTERS:
        return scope, [], f"Fewer than {MIN_QUARTERS} quarters contributed. Aggregate accuracy results are withheld."

    mean, ci, p = aggregate["meanDiff"], aggregate["ci"], aggregate["pPaired"]
    gap = fmt(mean) if mean is not None else "Unavailable"
    test = "Unavailable" if p is None else "p < 0.001" if p < 0.001 else f"p = {p:.3f}"
    tiles = [
        (f"{aggregate['mscienceCloser']} of {n}", "M Science had smaller error"),
        (gap, "Mean paired error difference"),
        (test, "Two-sided paired t-test"),
    ]
    interval = f" 95% confidence interval: {fmt(ci[0])} to {fmt(ci[1])}." if ci else ""
    note = f"M Science minus Kalshi {base_name}. Negative differences favor M Science.{interval}"
    if n < 30:
        note += " Treat the small-sample results as exploratory."
    return scope, tiles, note


def set_runs(shape, values):
    for i, node in enumerate(shape._element.iter(A_T)):
        node.text = values[i] if i < len(values) else ""


def placeholder(slide, idx):
    return next(p for p in slide.placeholders if p.placeholder_format.idx == idx)


def clone_title(src, dst, first, second, subtitle):
    for i in (1, 2):
        target = placeholder(dst, i)
        element = copy.deepcopy(placeholder(src, i)._element)
        element.find(f".//{C_NV_PR}").set("id", str(target.shape_id))
        target._element.getparent().replace(target._element, element)
    set_runs(placeholder(dst, 1), [first, second])
    set_runs(placeholder(dst, 2), [subtitle])


def add_box(dst, source, text, x, y, w, h, size):
    element = copy.deepcopy(source._element)
    element.find(f".//{C_NV_PR}").set("id", str(dst.shapes._next_shape_id))
    dst.shapes._spTree.append(element)
    shape = dst.shapes[-1]
    shape.left, shape.top, shape.width, shape.height = x, y, w, h
    set_runs(shape, [text])
    for run in element.iter("{http://schemas.openxmlformats.org/drawingml/2006/main}rPr"):
        run.set("sz", str(size))


def build_deck(template, output, summary):
    from pptx import Presentation

    scope, tiles, note = findings(summary)
    deck = Presentation(str(template))
    base = deck.slides[4]
    styles = [s for s in base.shapes if s.has_text_frame and not s.is_placeholder]
    stat, label, foot = styles[0], styles[1], styles[4]
    original = list(deck.slides._sldIdLst)
    first = deck.slides.add_slide(base.slide_layout)
    clone_title(base, first, "EARLY ", "FINDINGS", "Who got closer to the reported figure?")
    x, width = 596900, 7950000
    add_box(first, foot, scope, x, 1500000, width, 250000, 1200)
    for i, (big, small) in enumerate(tiles):
        column = width // 3
        add_box(first, stat, big, x + i * column, 2050000, column - 60000, 490000, 2600)
        add_box(first, label, small, x + i * column, 2630000, column - 60000, 320000, 1200)
    add_box(first, foot, note, x, 3300000, width, 700000, 1200)

    second = deck.slides.add_slide(base.slide_layout)
    clone_title(base, second, "NEXT ", "STEPS", "Test forecast accuracy as more company results arrive")
    steps = [
        ("01", "Pair estimates", "Read Kalshi prices at the timestamp of each eligible M Science publication."),
        ("02", "Compare forecast errors", "Compare both forecasts with the reported figure, scale each miss by the error base (MASE by default; Steps and % of reported as checks), and average within each contract-quarter."),
        ("03", "Track timing and coverage", "Compare errors across publication windows and track which market links and prices were usable."),
    ]
    for i, (number, title, body) in enumerate(steps):
        left = x + i * 2800000
        add_box(second, stat, number, left, 1700000, 2500000, 600000, 3000)
        add_box(second, label, title, left, 2450000, 2500000, 254000, 1200)
        add_box(second, foot, body, left, 2850000, 2500000, 900000, 1050)

    for entry in original:
        deck.part.drop_rel(entry.rId)
        deck.slides._sldIdLst.remove(entry)
    deck.save(str(output))


def selftest():
    aggregate = {"n": 8, "meanDiff": -0.02, "ci": [-0.04, 0.01], "pPaired": 0.09, "mscienceCloser": 5}
    legacy = {"all": {**aggregate, "diffs": [0.91234]}, "extremeCount": 1, "extremeCutoff": 0.3, "withoutExtreme": {"n": 7}}
    current = {"schemaVersion": 3, "errorBase": "pct", "all": aggregate, "method": "median", "group": "T1", "excludedContractCount": 2}
    assert findings(legacy)[1] == findings(current)[1]
    assert "5 of 8" in repr(findings(current)) and "+1.0 pp" in findings(current)[2]
    assert "tier T1" in findings(current)[0] and "2 manual exclusions across the run" in findings(current)[0]
    assert "0.91234" not in repr(findings(legacy))
    assert findings({"schemaVersion": 2, "all": {"n": 4}})[1] == []
    assert "error base % of reported" in findings(legacy)[0], "exports without errorBase read as % of reported"
    steps = findings({**current, "errorBase": "steps", "all": {**aggregate, "meanDiff": -0.4, "ci": [-0.9, 0.1]}})
    assert "-0.40 steps" in repr(steps[1]) and "+0.10 steps" in steps[2] and "ladder steps" in steps[2] and "error base Steps" in steps[0]
    mase = findings({**current, "errorBase": "mase"})
    assert "-0.02x" in repr(mase[1]) and "typical change" in mase[2] and "pp" not in mase[2]
    print("findings deck schema checks passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("summary", nargs="?", type=Path)
    parser.add_argument("--template", type=Path, default=Path("~/Downloads/AIBG-5-slides.pptx"))
    parser.add_argument("--out", type=Path)
    parser.add_argument("--selftest", action="store_true")
    args = parser.parse_args()
    if args.selftest:
        return selftest()
    if args.summary is None:
        parser.error("give a findings summary JSON file")
    summary_path = args.summary.expanduser()
    output = (args.out or summary_path.with_name("findings_early_findings_next_steps.pptx")).expanduser()
    build_deck(args.template.expanduser(), output, json.loads(summary_path.read_text()))
    print(f"wrote {output}")


if __name__ == "__main__":
    main()
