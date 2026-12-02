import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import { registerServiceWorker } from "./notifications";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Production only: a service worker in `vite dev` would cache stale modules.
if (import.meta.env.PROD) {
  window.addEventListener("load", () => void registerServiceWorker());
}
