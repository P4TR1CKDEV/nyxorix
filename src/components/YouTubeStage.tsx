import { PanelRightOpen } from "lucide-react";
import { useEffect, useState } from "react";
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
 * Persistent, never-reparented YouTube IFrame container for Web Player TOS compliance:
 * - Always >= 200x200 px, 100% visible, interactive, and unobscured whenever a YouTube track is active.
 * - Seamlessly aligns into `#nyxorix-yt-slot` inside RightPanel (matching the "NOW PLAYING VIDEO" card),
 *   and smoothly docks to the bottom-right corner if RightPanel is closed or on mobile — without ever
 *   unmounting or reloading the underlying YouTube `<iframe>`.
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
      // Fallback floating corner dock (>= 240x200 video viewport, above PlayerBar)
      const w = 240;
      const h = 200;
      const left = Math.max(12, window.innerWidth - w - 16);
      const top = Math.max(56, window.innerHeight - h - 98);
      setRect((prev) =>
        prev &&
        !prev.dockedInPanel &&
        Math.abs(prev.left - left) < 0.5 &&
        Math.abs(prev.top - top) < 0.5
          ? prev
          : { left, top, width: w, height: h, dockedInPanel: false }
      );
    };

    syncPosition();
    const onResize = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(syncPosition);
    };
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    const interval = setInterval(syncPosition, 400);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(interval);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [rightPanel, fullscreen, active]);

  if (isTauri()) return null;

  const box = rect ?? {
    left: typeof window !== "undefined" ? Math.max(12, window.innerWidth - 256) : 16,
    top: typeof window !== "undefined" ? Math.max(56, window.innerHeight - 298) : 96,
    width: 240,
    height: 200,
    dockedInPanel: false,
  };

  return (
    <div
      style={{
        position: "fixed",
        left: `${Math.round(box.left)}px`,
        top: `${Math.round(box.dockedInPanel ? box.top : box.top - 26)}px`,
        width: `${Math.round(box.width)}px`,
        height: `${Math.round(box.dockedInPanel ? box.height : box.height + 26)}px`,
        zIndex: fullscreen ? 45 : box.dockedInPanel ? 25 : 38,
        visibility: active ? "visible" : "hidden",
        pointerEvents: active ? "auto" : "none",
      }}
      className={
        box.dockedInPanel
          ? "rounded-2xl overflow-hidden bg-black shadow-lg shadow-black/40 border border-white/12"
          : "rounded-2xl overflow-hidden bg-[#10142e]/95 backdrop-blur-xl shadow-2xl shadow-black/70 border border-white/15 flex flex-col"
      }
    >
      {/* Header bar ONLY when floating outside RightPanel (sits ABOVE the 240x200 iframe, never covering it) */}
      {!box.dockedInPanel && (
        <div className="h-[26px] px-2.5 flex items-center justify-between bg-[#0c1026] border-b border-white/10 shrink-0">
          <span className="text-[9.5px] font-bold uppercase tracking-[0.14em] text-white/60">Now Playing Video</span>
          {!fullscreen && (
            <button
              type="button"
              title="Dock in Queue Panel"
              onClick={() => useUi.setState({ rightPanel: "queue" })}
              className="text-white/55 hover:text-white transition p-0.5"
            >
              <PanelRightOpen size={12} />
            </button>
          )}
        </div>
      )}

      {/* Official YouTube IFrame Host (>= 200x200 px, unobscured; child managed imperatively by YT.Player) */}
      <div
        id="nyxorix-yt-stage-inner"
        style={{ width: "100%", height: `${Math.round(box.height)}px` }}
        className="bg-black shrink-0"
      />
    </div>
  );
}
