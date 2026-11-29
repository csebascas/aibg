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
              <div className="sub">Everything runs on this machine. The M Science file is never uploaded.</div>
            </div>
          </div>
        </div>
      </header>
      <main className="shell">
        <div className="page-head">
          <h2>Is M Science ahead of the Kalshi market, and could you trade it?</h2>
          <p>Each M Science estimate is compared with Kalshi&rsquo;s price at the moment it came out, then scored against the reported number.</p>
        </div>
        <MatchPage />
      </main>
    </>
  );
}
