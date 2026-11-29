import { DEFAULT_THRESHOLDS } from "../../lib/audit";
import { DEFAULT_RULES } from "../../lib/backtest";
import { NEAR_CLOSE_HOURS } from "../../lib/select";

// Every rule and formula the page uses, in order, with the numbers it uses. The long version with the change log
// is docs/METHODOLOGY.md; keep both in step.

const th = DEFAULT_THRESHOLDS, r = DEFAULT_RULES;

export function Method() {
  return <section className="card card-pad mt-method" aria-labelledby="method-title">
    <h3 id="method-title">How it&rsquo;s calculated</h3>
    <p>Everything runs on this machine. The M Science file is read in this tab and never sent anywhere. Kalshi data is public.</p>

    <h4>1. Link each M Science estimate to one Kalshi event</h4>
    <p>Same ticker → same fiscal year and quarter → same metric. Shorthand is spelled out first (subs = subscribers, GMV = gross merchandise value) and plurals made singular. It links automatically when:</p>
    <ul>
      <li>the wording is the same as Kalshi&rsquo;s, or</li>
      <li>the wording is near-identical (≥ 80% of words shared, well ahead of any other event), or</li>
      <li>it is the only ladder that quarter whose strikes surround the consensus number, and ≥ 60% of words are shared.</li>
    </ul>
    <p>Same idea, different words count as the same (SSS = comps = same-store = identical sales; Y/Y = change = growth; &ldquo;excl. fuel&rdquo; = &ldquo;without fuel&rdquo;). A % metric never links to a count or dollar ladder, even when approved. An automatic link must be the company&rsquo;s best-fitting metric for that event (the company total, not one brand&rsquo;s figure). Words that change the meaning (US vs global, adjusted, net, gross, online vs store…) block automatic links. Full-year numbers match Kalshi&rsquo;s yearly markets. Events one quarter either side (fiscal vs calendar labels) are only suggested, never linked. Everything else waits for a person in the Matching tab, and every automatic link is listed there to spot-check. No AI is used to link contracts.</p>
    <p>Safety checks, any of which stops the link:</p>
    <ul>
      <li>Kalshi&rsquo;s report or settlement is {th.fiscalWindowDays[0]}–{th.fiscalWindowDays[1]} days after the quarter ends (catches fiscal vs calendar quarter mix-ups).</li>
      <li>The estimate is not within {NEAR_CLOSE_HOURS} hours of Kalshi closing (the company may already have reported). Date-only rows skip this; they are priced the evening before.</li>
      <li>The estimate is in the same range as Kalshi&rsquo;s strikes (catches thousands vs millions).</li>
      <li>One estimate ↔ one Kalshi event.</li>
    </ul>

    <h4>2. The moment we read Kalshi</h4>
    <p>The estimate&rsquo;s own time. If the file only has a date, 23:59 New York time the day before. Only prices at or before that moment are used; the code stops if a later one slips in.</p>

    <h4>3. Kalshi&rsquo;s price for each &ldquo;above X?&rdquo; strike</h4>
    <code className="mt-eq">price = (best bid + best ask) ÷ 2 if the gap is ≤ {th.spreadCapCents}¢, otherwise the last trade</code>
    <p>A price older than {th.staleHours} hours is marked stale. If most strikes are stale the ladder is flagged.</p>

    <h4>4. Kalshi&rsquo;s number (K)</h4>
    <p>Each price is the market&rsquo;s chance the reported number lands above that strike. Chances must fall as the strike rises; out-of-order ones are averaged with their neighbours (weighted by volume) and kept between 1% and 99%. K is where that ladder crosses 50%:</p>
    <code className="mt-eq">K = lower strike + (chance at lower − 50%) ÷ (chance at lower − chance at upper) × (upper strike − lower strike)</code>
    <p>Option in Detailed checks: the centre of a bell curve fitted to the ladder instead.</p>

    <h4>5. Who was closer</h4>
    <code className="mt-eq">off by = |forecast − reported| ÷ |reported|</code>
    <code className="mt-eq">difference = M Science off by − Kalshi off by   (below 0 = M Science closer)</code>
    <p>All estimates for one contract-quarter are averaged into one result, so a company updated four times does not count four times.</p>

    <h4>6. Right side of Kalshi</h4>
    <code className="mt-eq">right side if (M − K) and (reported − K) have the same sign</code>
    <p>Ties are left out. The p-value is the chance of a result at least this far from 50% if each call were a coin flip (exact binomial). Under 0.05 = unlikely to be luck. Under 30 contract-quarters = a hint, not a result.</p>

    <h4>7. Timing and volume groups</h4>
    <p>Timing: 90–31, 30–15 and 14–3 days before the report date. Volume: thirds of this file&rsquo;s contract-quarters by contracts traded on the whole ladder before the estimate.</p>

    <h4>8. Backtest (Stage 1: all-in rules)</h4>
    <ol>
      <li>For each strike: estimate above it → buy YES; below it → buy NO; equal → skip.</li>
      <li>Use the Kalshi order book at the estimate&rsquo;s moment (the newest snapshot before it, at most {r.maxBookAgeHours} h old). Buying NO at q¢ = selling YES at (100 − q)¢.</li>
      <li>Buy the cheapest offers across all those strikes first (best payout per dollar) until the money for that estimate (default ${r.budget.toLocaleString()}) runs out.</li>
      <li>Skip any offer at or below {r.minPx}¢ or at or above {r.maxPx}¢ (agreed Nov 24; 20–80¢ also available).</li>
      <li>Hold to settlement. A contract pays $1 if its side wins, else $0. Kalshi&rsquo;s own result is used; if missing, the reported number.</li>
    </ol>
    <code className="mt-eq">fee per fill = round up to the cent of {r.feeRate} × contracts × price × (1 − price)</code>
    <code className="mt-eq">profit = payouts − amount paid − fees</code>
    <p>Not in yet: the deck&rsquo;s 2σ stop (σ still to be defined; the price band stands in) and Stage 2 (trust weight w, ¼ Kelly), deferred on Nov 24. The backtest does not lower the order book after our own buys, and treats each estimate as having fresh money.</p>

    <h4>9. Data</h4>
    <ul>
      <li><b>Kalshi prices:</b> Kalshi&rsquo;s free public API, one row per minute with best bid/ask, trades and volume.</li>
      <li><b>Kalshi order books:</b> Predexon. Checked Nov 27 on six KPI ladders from busy (Tesla) to tiny ($515 traded): full books for all. History starts <b>Jan 8 2026</b>, so earlier estimates cannot be backtested. The order-book endpoint is free on every plan; the $49/month Dev plan only makes the pull faster (20 vs 1 request per second).</li>
    </ul>
  </section>;
}
