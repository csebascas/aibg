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
              <h1>Match &amp; Test</h1>
              <div className="sub">Compare MScience estimates with Kalshi - all processing stays on this machine</div>
            </div>
          </div>
        </div>
      </header>
      <main className="shell">
        <div className="page-head">
          <h2>Match MScience rows to Kalshi and test them</h2>
          <p>Upload a file, review its Kalshi matches, then compare relative miss or directional accuracy. Nothing is uploaded or stored.</p>
        </div>
        <MatchPage />
      </main>
    </>
  );
}
