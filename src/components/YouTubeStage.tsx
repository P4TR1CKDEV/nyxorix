import { GripHorizontal, Maximize2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getEngine } from "../audio/AudioEngine";
import { YT_QUALITY_OPTIONS, type YtQuality } from "../audio/WebYouTubeEngine";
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
 * Persistent, never-reparented YouTube IFrame container for Web Player ToS compliance:
 * - Always >= 200x200 px, 100% visible, interactive, and unobscured whenever a YouTube track is active.
 * - Defaults to 144p ("tiny") data-saver quality, user-selectable up to 720p / Auto.
 * - Docks inside `#nyxorix-yt-slot` in RightPanel, and when minimized (or when RightPanel is closed)
 *   keeps showing as a compact draggable 200x200 floating Mini-Player without ever reloading the iframe.
 */
export function YouTubeStage() {
  const current = usePlayer((s) => s.current);
  const rightPanel = useUi((s) => s.rightPanel);
  const fullscreen = useUi((s) => s.fullscreen);
  const ytMinimized = useUi((s) => s.ytMinimized);
  const ytQuality = useUi((s) => s.ytQuality);
  const setYtMinimized = useUi((s) => s.setYtMinimized);
  const setYtQuality = useUi((s) => s.setYtQuality);

  const [rect, setRect] = useState<BoxRect | null>(null);
  const [dragPos, setDragPos] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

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
      const slot = !fullscreen && !ytMinimized ? document.getElementById("nyxorix-yt-slot") : null;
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
      // Persistent floating Mini-Player (compact 200x200 official YouTube viewport, above PlayerBar)
      const w = 200;
      const h = 200;
      const maxLeft = Math.max(12, window.innerWidth - w - 12);
      const maxTop = Math.max(64, window.innerHeight - h - 98);
      const left = dragPos ? Math.min(maxLeft, Math.max(12, dragPos.x)) : Math.max(12, window.innerWidth - w - 16);
      const top = dragPos ? Math.min(maxTop, Math.max(64, dragPos.y)) : maxTop;
      setRect((prev) =>
        prev &&
        !prev.dockedInPanel &&
        Math.abs(prev.left - left) < 0.5 &&
        Math.abs(prev.top - top) < 0.5 &&
        Math.abs(prev.width - w) < 0.5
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
    const interval = setInterval(syncPosition, 350);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(interval);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [rightPanel, fullscreen, ytMinimized, active, dragPos]);

  if (isTauri()) return null;

  const box = rect ?? {
    left: typeof window !== "undefined" ? Math.max(12, window.innerWidth - 216) : 16,
    top: typeof window !== "undefined" ? Math.max(64, window.innerHeight - 298) : 96,
    width: 200,
    height: 200,
    dockedInPanel: false,
  };

  const onHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button,select,a")) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: box.left, origY: box.top };
  };

  const onHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const nx = dragRef.current.origX + (e.clientX - dragRef.current.startX);
    const ny = dragRef.current.origY + (e.clientY - dragRef.current.startY);
    setDragPos({
      x: Math.min(Math.max(12, window.innerWidth - 212), Math.max(12, nx)),
      y: Math.min(Math.max(64, window.innerHeight - 298), Math.max(64, ny)),
    });
  };

  const onHeaderPointerUp = () => {
    dragRef.current = null;
  };

  const restoreToPanel = () => {
    setYtMinimized(false);
    if (!useUi.getState().rightPanel && window.innerWidth >= 900) {
      useUi.setState({ rightPanel: "queue" });
    }
  };

  return (
    <div
      style={{
        position: "fixed",
        left: `${Math.round(box.left)}px`,
        top: `${Math.round(box.dockedInPanel ? box.top : box.top - 28)}px`,
        width: `${Math.round(box.width)}px`,
        height: `${Math.round(box.dockedInPanel ? box.height : box.height + 28)}px`,
        zIndex: fullscreen ? 45 : box.dockedInPanel ? 25 : 38,
        visibility: active ? "visible" : "hidden",
        pointerEvents: active ? "auto" : "none",
      }}
      className={
        box.dockedInPanel
          ? "rounded-2xl overflow-hidden bg-black shadow-lg shadow-black/40 border border-white/12"
          : "rounded-2xl overflow-hidden bg-[#10142e]/95 backdrop-blur-xl shadow-2xl shadow-black/75 border border-white/15 flex flex-col"
      }
    >
      {/* Draggable Mini-Player bar ONLY when minimized or outside RightPanel (sits ABOVE the 200x200 iframe, never covering it) */}
      {!box.dockedInPanel && (
        <div
          onPointerDown={onHeaderPointerDown}
          onPointerMove={onHeaderPointerMove}
          onPointerUp={onHeaderPointerUp}
          onPointerCancel={onHeaderPointerUp}
          className="h-[28px] px-2 flex items-center justify-between gap-1 bg-[#0c1026] border-b border-white/10 shrink-0 cursor-grab active:cursor-grabbing select-none"
        >
          <span className="flex items-center gap-1 text-[9.5px] font-bold uppercase tracking-[0.1em] text-white/65 truncate">
            <GripHorizontal size={11} className="text-white/40 shrink-0" />
            Mini-Player
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <select
              aria-label="Video quality"
              value={ytQuality}
              onChange={(e) => setYtQuality(e.target.value as YtQuality)}
              className="bg-white/10 hover:bg-white/15 text-[10px] font-semibold text-fuchsia-200 rounded px-1 py-0.5 border border-white/10 focus:outline-none cursor-pointer"
            >
              {YT_QUALITY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value} className="bg-[#0e122b] text-white">
                  {o.label}
                </option>
              ))}
            </select>
            {!fullscreen && (
              <button
                type="button"
                title="Expand into Side Panel"
                onClick={restoreToPanel}
                className="text-white/60 hover:text-white transition p-1 rounded hover:bg-white/10"
              >
                <Maximize2 size={11} />
              </button>
            )}
          </div>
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
