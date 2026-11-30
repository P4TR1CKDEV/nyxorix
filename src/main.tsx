import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { StandaloneMiniWindow } from "./components/MiniPlayer";
import { isTauri } from "./lib/platform";
import "./index.css";

const isMiniWindow = new URLSearchParams(window.location.search).get("mini") === "1";

if (!isTauri() && !isMiniWindow && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isMiniWindow ? <StandaloneMiniWindow /> : <App />}
  </StrictMode>,
);
