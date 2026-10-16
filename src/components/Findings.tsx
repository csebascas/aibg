import { useState } from "react";
import { FINDINGS } from "../data/findings";
import { Seg } from "./ui";

export function Findings() {
  const [venue, setVenue] = useState<"all" | "Polymarket" | "Kalshi">("all");
  const [onlyCorrections, setOnlyCorrections] = useState(false);
  const rows = FINDINGS.filter(
    (f) => (venue === "all" || f.venue === venue || f.venue === "Both") && (!onlyCorrections || f.correction),
  );
  return (
    <>
      <div className="callout">
        <b>How to read the links:</b> they open raw JSON. <code>t</code> is a Unix timestamp in seconds (UTC); paste it
        into an epoch converter to see the date. <code>p</code> is the Yes price, which reads as a probability (0.92 = 92%).
        Change <code>startTs</code>/<code>endTs</code> to move the day window.
      </div>
      <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
        <Seg label="Venue" value={venue} onChange={setVenue} options={[{ value: "all", label: "Both" }, { value: "Polymarket", label: "Polymarket" }, { value: "Kalshi", label: "Kalshi" }]} />
        <label className="chk"><input type="checkbox" checked={onlyCorrections} onChange={(e) => setOnlyCorrections(e.target.checked)} />Only things that correct the original table</label>
      </div>
      <div className="findings">
        {rows.map((f) => (
          <article key={f.id} className="card card-pad finding">
            <div className="meta">
              {f.venue !== "Both" && <span className="pill"><span className={`venue-dot ${f.venue}`} />{f.venue}</span>}
              {f.correction && <span className="pill correction">Corrects vendor table</span>}
              <span className="label-sm">Checked {f.checkedOn}</span>
            </div>
            <h3>{f.title}</h3>
            <p>{f.detail}</p>
            {f.links.length > 0 && (
              <ul>
                {f.links.map((l) => (
                  <li key={l.url}><a href={l.url} target="_blank" rel="noreferrer">{l.label} ↗</a></li>
                ))}
              </ul>
            )}
          </article>
        ))}
      </div>
    </>
  );
}
