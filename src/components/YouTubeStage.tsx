import { useEffect, useState } from "react";
import { getEngine } from "../audio/AudioEngine";
import { isTauri } from "../lib/platform";
import { usePlayer } from "../store/usePlayer";
import { useUi } from "../store/useUi";

interface BoxRect {
  left: number;
  top: number;
  width: number;
  height: number;
  dockedInPanel: boolean;
}

/**
 * Persistent, never-reparented YouTube IFrame container for Web Player:
 * - Defaults to 144p ("tiny") data-saver quality, user-selectable up to 720p / Auto.
 * - Docks inside `#nyxorix-yt-slot` in RightPanel when visible.
 * - When RightPanel is closed or fullscreen is active, hides off-screen without reloading
 *   the iframe so audio playback continues uninterrupted (no floating Mini-Player).
 */
export function YouTubeStage() {
  const current = usePlayer((s) => s.current);
  const rightPanel = useUi((s) => s.rightPanel);
  const fullscreen = useUi((s) => s.fullscreen);

  const [rect, setRect] = useState<BoxRect | null>(null);

  const ytId = current?.youtubeId ?? null;
  const active = !isTauri() && Boolean(ytId);

  useEffect(() => {
    if (isTauri()) return;
    const eng = getEngine();
    eng.ev.onQualityChange = (q) => useUi.setState({ ytQuality: q });
    eng.setVideoQuality(useUi.getState().ytQuality);
  }, []);

  useEffect(() => {
    if (isTauri()) return;

    let raf = 0;
    const syncPosition = () => {
      const slot = !fullscreen ? document.getElementById("nyxorix-yt-slot") : null;
      if (slot) {
        const r = slot.getBoundingClientRect();
        if (r.width >= 200 && r.height >= 200) {
          setRect((prev) =>
            prev &&
            prev.dockedInPanel &&
            Math.abs(prev.left - r.left) < 0.5 &&
            Math.abs(prev.top - r.top) < 0.5 &&
            Math.abs(prev.width - r.width) < 0.5 &&
            Math.abs(prev.height - r.height) < 0.5
              ? prev
              : { left: r.left, top: r.top, width: r.width, height: r.height, dockedInPanel: true }
          );
          return;
        }
      }
      setRect((prev) =>
        prev && !prev.dockedInPanel
          ? prev
          : { left: -9999, top: 0, width: 200, height: 200, dockedInPanel: false }
      );
    };

    syncPosition();
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(syncPosition);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    const interval = setInterval(syncPosition, 350);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(interval);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [rightPanel, fullscreen, active]);

  if (isTauri()) return null;

  const box = rect ?? { left: -9999, top: 0, width: 200, height: 200, dockedInPanel: false };
  const visible = active && box.dockedInPanel;

  return (
    <div
      style={{
        position: "fixed",
        left: `${Math.round(box.left)}px`,
        top: `${Math.round(box.top)}px`,
        width: `${Math.round(box.width)}px`,
        height: `${Math.round(box.height)}px`,
        zIndex: 25,
        visibility: visible ? "visible" : "hidden",
        pointerEvents: visible ? "auto" : "none",
      }}
      className="rounded-2xl overflow-hidden bg-black shadow-lg shadow-black/40 border border-white/12"
    >
      {/* Official YouTube IFrame Host (child managed imperatively by YT.Player) */}
      <div
        id="nyxorix-yt-stage-inner"
        style={{ width: "100%", height: "100%" }}
        className="bg-black"
      />
    </div>
  );
}
