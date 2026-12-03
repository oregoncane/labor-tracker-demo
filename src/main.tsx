import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import SummaryPage from "./SummaryPage";
import { decodeSnapshot, summaryFromHash } from "./lib/shift-summary";
import { registerServiceWorker } from "./notifications";

/** The demo, or the shareable shift summary when the hash is #/summary/<data>. */
function Root() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const encoded = summaryFromHash(hash);
  const snapshot = useMemo(() => (encoded === null ? null : decodeSnapshot(encoded)), [encoded]);
  if (encoded !== null) return <SummaryPage key={encoded} snapshot={snapshot} backHref={import.meta.env.BASE_URL} backLabel="Labor Tracker demo" />;
  return <App />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);

// Production only: a service worker in `vite dev` would cache stale modules.
if (import.meta.env.PROD) {
  window.addEventListener("load", () => void registerServiceWorker());
}
