import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { StandaloneMiniWindow } from "./components/MiniPlayer";
import "./index.css";

const isMiniWindow = new URLSearchParams(window.location.search).get("mini") === "1";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isMiniWindow ? <StandaloneMiniWindow /> : <App />}
  </StrictMode>,
);
