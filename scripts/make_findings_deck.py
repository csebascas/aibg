"""Build the Early Findings + Next Steps slides from the page's anonymous findings_summary.json.

    .venv/bin/python scripts/make_findings_deck.py ~/Downloads/findings_summary.json
    .venv/bin/python scripts/make_findings_deck.py summary.json --template ~/Downloads/AIBG-5-slides.pptx --out ~/Downloads/findings.pptx

Input is the file the Match & Test page downloads ("Download findings summary"): numbers only, no tickers, metrics or
keys. Everything runs on this machine. The output deck holds client-derived numbers: keep it out of the repo.
"""
import argparse
import copy
import json
import sys
import tempfile
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import font_manager as fm
from pptx import Presentation
from pptx.util import Emu

BLUE, ORANGE, INK, GRAY, LIGHT, BAND, BAND_O = "#4A7BE5", "#F29F2E", "#1A1A1A", "#6B7280", "#E5E7EB", "#E8EEFC", "#FCF1DF"
A_T = "{http://schemas.openxmlformats.org/drawingml/2006/main}t"
fams = {f.name for f in fm.fontManager.ttflist}
plt.rcParams["font.family"] = next((f for f in ["Lato", "Helvetica Neue", "Arial"] if f in fams), "sans-serif")


def pct(x, dp=1):
    return "–" if x is None else f"{x * 100:.{dp}f}%"


def pval(p):
    return "–" if p is None else ("p < 0.001" if p < 0.001 else f"p = {p:.2f}")


def dot_plot(diffs, path, lim):
    """One dot per contract at its true position. Contracts far outside the main range get their own narrow panel
    (a broken axis, marked with //), so nothing is hidden and the other contracts stay readable."""
    left = sorted(d for d in diffs if d < -lim)
    right = sorted(d for d in diffs if d > lim)
    inside = [d for d in diffs if abs(d) <= lim]
    panels = (["L"] if left else []) + ["M"] + (["R"] if right else [])
    fig = plt.figure(figsize=(13, 3.4), dpi=200)
    gs = fig.add_gridspec(1, len(panels), width_ratios=[1.5 if p != "M" else 9 for p in panels], wspace=0.05)
    gap = lim / 22  # one dot wide: dots in the same slot stack upward and never overlap
    slots = {}
    for v in sorted(inside):
        k = round(v / gap); slots[k] = slots.get(k, 0) + 1
    top = max([1] + list(slots.values())) + 3.6
    axes = {}
    for i, pnl in enumerate(panels):
        ax = fig.add_subplot(gs[0, i]); axes[pnl] = ax
        ax.set_ylim(0, top); ax.set_yticks([])
        for sp in ax.spines.values(): sp.set_visible(False)
        ax.tick_params(length=0, pad=6)
    m = axes["M"]
    m.set_xlim(-lim, lim)
    m.axvspan(-lim, 0, color=BAND, zorder=0); m.axvspan(0, lim, color=BAND_O, zorder=0)
    m.axvline(0, color=INK, lw=2.5, zorder=2)
    seen = {}
    for v in sorted(inside):
        k = round(v / gap); seen[k] = seen.get(k, 0) + 1
        m.scatter(k * gap, 0.55 + (seen[k] - 1), s=300, color=BLUE if v < 0 else ORANGE, zorder=3, edgecolors="white", linewidths=1.5)
    step = 0.01 if lim <= 0.06 else 0.02 if lim <= 0.12 else 0.05 if lim <= 0.3 else 0.1
    n = int(lim / step + 1e-9)
    ticks = [round(i * step, 3) for i in range(-n, n + 1) if (i % 2 == 0 or n <= 4)]
    m.set_xticks(ticks); m.set_xticklabels([f"{t * 100:+.0f}%" if t else "0" for t in ticks], fontsize=15, color=GRAY)
    m.text(-lim * 0.5, top - 0.6, "MScience closer", ha="center", fontsize=17, fontweight="bold", color=BLUE)
    m.text(lim * 0.5, top - 0.6, "Kalshi closer", ha="center", fontsize=17, fontweight="bold", color="#B06A00")
    for pnl, vals, col, band in (("L", left, BLUE, BAND), ("R", right, ORANGE, BAND_O)):
        if pnl not in axes: continue
        ax = axes[pnl]; span = (max(vals) - min(vals)) or abs(vals[0]) * 0.2
        ax.set_xlim(min(vals) - span * 0.6 - 0.02, max(vals) + span * 0.6 + 0.02)
        ax.axvspan(*ax.get_xlim(), color=band, zorder=0)
        for j, v in enumerate(vals):
            ax.scatter(v, 0.55 + sum(1 for u in vals[:j] if abs(u - v) < 0.01), s=300, color=col, zorder=3, edgecolors="white", linewidths=1.5)
        ax.set_xticks(vals); ax.set_xticklabels([f"{v * 100:+.0f}%" for v in vals], fontsize=15, color=GRAY, fontweight="bold")
        edge = 1 if pnl == "L" else 0  # axis-break marks on the side that faces the main panel
        for yy in (0.0, 1.0):
            ax.plot([edge - 0.06, edge + 0.06], [yy - 0.03, yy + 0.03], transform=ax.transAxes, color=INK, lw=2, clip_on=False)
            m.plot([(1 - edge) - 0.012, (1 - edge) + 0.012], [yy - 0.03, yy + 0.03], transform=m.transAxes, color=INK, lw=2, clip_on=False)
    fig.subplots_adjust(left=0.01, right=0.99, top=0.98, bottom=0.17)
    fig.savefig(path); plt.close(fig)


def retext(shape, text):
    ts = list(shape._element.iter(A_T)); ts[0].text = text
    for t in ts[1:]: t.text = ""


def ph(slide, idx): return next(p for p in slide.placeholders if p.placeholder_format.idx == idx)


def clone_title(src, dst, a, b, sub):
    for i in (1, 2):
        d = ph(dst, i); d._element.getparent().replace(d._element, copy.deepcopy(ph(src, i)._element))
    for t, v in zip(ph(dst, 1)._element.iter(A_T), [a, b]): t.text = v
    for t, v in zip(ph(dst, 2)._element.iter(A_T), [sub]): t.text = v


def add_box(dst, src_shape, text, x, y, w, h, size=None):
    el = copy.deepcopy(src_shape._element); dst.shapes._spTree.append(el)
    sh = dst.shapes[-1]; sh.left, sh.top, sh.width, sh.height = Emu(x), Emu(y), Emu(w), Emu(h)
    retext(sh, text)
    if size:
        for r in el.iter("{http://schemas.openxmlformats.org/drawingml/2006/main}rPr"): r.set("sz", str(size))
    return sh


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("summary", type=Path)
    ap.add_argument("--template", type=Path, default=Path("~/Downloads/AIBG-5-slides.pptx"))
    ap.add_argument("--out", type=Path)
    a = ap.parse_args()
    summary = json.loads(a.summary.expanduser().read_text())
    allr, wo, cut = summary["all"], summary.get("withoutExtreme"), summary["extremeCutoff"]
    out = (a.out or a.summary.expanduser().with_name("findings_early_findings_next_steps.pptx")).expanduser()

    prs = Presentation(str(a.template.expanduser()))
    base = prs.slides[4]  # template's Early Findings slide: layout, title style, text styles
    stat_big = next(s for s in base.shapes if s.has_text_frame and not s.is_placeholder)
    stat_lab = [s for s in base.shapes if s.has_text_frame and not s.is_placeholder][1]
    foot = [s for s in base.shapes if s.has_text_frame and not s.is_placeholder][4]

    tmp = Path(tempfile.mkdtemp())
    main = wo or allr  # the chart and tiles show the contracts without the far-out one; the note below says what that contract does
    shown = main["diffs"]
    lim = max(0.04, max([abs(d) for d in shown] or [0.04]) * 1.2)
    dot_plot(shown, tmp / "main.png", lim)

    s1 = prs.slides.add_slide(base.slide_layout)
    clone_title(base, s1, "EARLY ", "FINDINGS", "Who got closer to the real number, MScience or Kalshi?")
    W, x0, y0 = 7950000, 596900, 1280000
    s1.shapes.add_picture(str(tmp / "main.png"), Emu(x0), Emu(y0), width=Emu(W))
    ty = y0 + int(W * 3.4 / 13) - 10000
    edge = main["meanDiff"]
    edge_who = "Kalshi" if edge is not None and edge > 0 else "MScience"
    luck = "could still be luck" if (main["pPaired"] is None or main["pPaired"] >= 0.05) else "probably not luck"
    tiles = [(f"{main['kalshiCloser']} of {main['n']}", "contracts where Kalshi was closer"),
             (f"{abs(edge) * 100:.1f}%" if edge is not None else "–", f"{edge_who}'s average edge"),
             (pval(main["pPaired"]).replace("p = ", "p "), luck)]
    tw = W // 3
    for j, (big, small) in enumerate(tiles):
        add_box(s1, stat_big, big, x0 + j * tw, ty, tw - 60000, 380000, 2400)
        add_box(s1, stat_lab, small, x0 + j * tw, ty + 400000, tw - 60000, 220000, 1100)
    ex = summary["extremeCount"]
    lines = [f"That's {main['n']} contracts, so it's a first look. Kalshi only just started listing these and more settle every quarter, so we'll redo it as they come in."]
    if wo and ex:
        allmean = allr["meanDiff"]
        who = "MScience" if allmean is not None and allmean < 0 else "Kalshi"
        lines.append(f"One more contract, where MScience was almost exactly right, is left off the chart. Counting it, the average swings to {who} ({abs(allmean) * 100:.1f}%), but it still isn't a clear result.")
    lines.append("We're still checking with MScience how their estimate dates are recorded.")
    for i, t in enumerate(lines):
        add_box(s1, foot, t, x0, 4140000 + i * 150000, W, 150000, 900)

    s2 = prs.slides.add_slide(base.slide_layout)
    clone_title(base, s2, "NEXT ", "STEPS", "For each estimate before a report, how close did MScience get compared to Kalshi?")
    steps = [("01", "Pair them up", "Take each MScience estimate and look at what Kalshi was pricing at that same moment."),
             ("02", "See who missed by less", "Compare both to the number the company actually reported."),
             ("03", "Watch it change", "Check whether either one gets closer as the report date gets near.")]
    for k, (n, h, b) in enumerate(steps):
        x = 596900 + k * 2800000
        add_box(s2, stat_big, n, x, 1700000, 2500000, 600000)
        add_box(s2, stat_lab, h, x, 2450000, 2500000, 254000, 1200)
        add_box(s2, foot, b, x, 2850000, 2500000, 900000, 1000)

    ids = prs.slides._sldIdLst
    for sid in list(ids)[:5]:  # drop the template's own slides; keep only the two new ones
        prs.part.drop_rel(sid.rId); ids.remove(sid)
    prs.save(str(out))
    print(f"wrote {out}")


if __name__ == "__main__":
    main()
