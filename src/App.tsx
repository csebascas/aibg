import { useEffect, useState } from "react";
import { MatchPage } from "./components/match/MatchPage";

export default function App() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Keep old links useful after reducing the app to this single workflow.
    if (window.location.hash !== "#match") window.history.replaceState(null, "", "#match");
    setReady(true);
  }, []);

  if (!ready) return null;
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div>
              <h1>M Science × Kalshi</h1>
              <div className="sub">Local research dashboard · M Science forecasts and Kalshi markets</div>
            </div>
          </div>
        </div>
      </header>
      <main className="shell">
        <div className="page-head">
          <h2>Forecast accuracy and simulated trading returns</h2>
          <p>Compare paired forecasts against the same reported outcome. The backtest estimates returns for linked forecasts with a verifiable decision time and historical order-book coverage.</p>
        </div>
        <MatchPage />
      </main>
    </>
  );
}
