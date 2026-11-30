import { getCurrentWindow } from "@tauri-apps/api/window";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { StandaloneMiniWindow } from "./components/MiniPlayer";
import { isTauri } from "./lib/platform";
import "./index.css";

function detectMiniWindow(): boolean {
  if (new URLSearchParams(window.location.search).get("mini") === "1") return true;
  if (isTauri()) {
    try {
      return getCurrentWindow().label === "miniplayer";
    } catch {
      return false;
    }
  }
  return false;
}

const isMiniWindow = detectMiniWindow();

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
