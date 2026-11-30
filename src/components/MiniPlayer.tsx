import { emit, listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Heart, Maximize2, Music2, Pause, Pin, PinOff, Play, SkipBack, SkipForward, Volume2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fmtTime } from "../lib/format";
import { isTauri } from "../lib/platform";
import { api } from "../lib/tauri";
import { useLibrary } from "../store/useLibrary";
import { usePlayer } from "../store/usePlayer";
import { useSettings } from "../store/useSettings";
import { useUi } from "../store/useUi";

export interface MiniStatePayload {
  trackId: string | null;
  title: string;
  artist: string;
  artUrl: string | null;
  playing: boolean;
  position: number;
  duration: number;
  volume: number;
  isFavorite: boolean;
}

export type MiniCmdPayload =
  | { type: "requestState" }
  | { type: "toggle" }
  | { type: "next" }
  | { type: "prev" }
  | { type: "seek"; value: number }
  | { type: "volume"; value: number }
  | { type: "fav" }
  | { type: "focusMain" };

declare global {
  interface Window {
    documentPictureInPicture?: {
      requestWindow(opts?: { width?: number; height?: number }): Promise<Window>;
      window: Window | null;
    };
  }
}

let activePipWindow: Window | null = null;
const pipListeners = new Set<(w: Window | null) => void>();
function setPipWin(w: Window | null) {
  activePipWindow = w;
  pipListeners.forEach((fn) => fn(w));
}

/**
 * Opens a TRUE Always-On-Top pop-out Mini-Player outside the main app!
 * - Desktop (Tauri): spawns a real native borderless Always-On-Top OS window ("miniplayer")
 * - Web (Chrome/Edge): spawns a real OS-level Document Picture-in-Picture window outside the browser
 * - Fallback (Firefox/Safari): opens a draggable & freely resizable floating glass popup
 */
export async function toggleMiniPlayer() {
  if (isTauri()) {
    await api.openMiniPlayer();
    return;
  }
  if (window.documentPictureInPicture) {
    if (activePipWindow && !activePipWindow.closed) {
      activePipWindow.close();
      setPipWin(null);
      return;
    }
    try {
      const pip = await window.documentPictureInPicture.requestWindow({ width: 300, height: 300 });
      pip.document.title = "Nyxorix Mini-Player";
      // Copy stylesheets so Aurora Midnight Glass styling works identically inside the PiP OS window
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          if (sheet.href) {
            const link = pip.document.createElement("link");
            link.rel = "stylesheet";
            link.href = sheet.href;
            pip.document.head.appendChild(link);
          } else if (sheet.cssRules) {
            const style = pip.document.createElement("style");
            style.textContent = Array.from(sheet.cssRules).map((r) => r.cssText).join("\n");
            pip.document.head.appendChild(style);
          }
        } catch { /* ignore cross-origin */ }
      }
      pip.document.documentElement.style.height = "100%";
      pip.document.body.style.cssText = "margin:0;height:100%;overflow:hidden;background:#070917;";
      pip.addEventListener("pagehide", () => setPipWin(null));
      setPipWin(pip);
      return;
    } catch { /* fall through to in-app floating popup */ }
  }
  const cur = useUi.getState().miniPlayer;
  useUi.getState().setMiniPlayer(!cur);
}

/** Mounted once in Main Window (Desktop) to stream live playback state & execute commands from the pop-out OS window. */
export function useMiniPlayerBridge() {
  useEffect(() => {
    if (!isTauri()) return;

    const pushState = () => {
      const p = usePlayer.getState();
      const lib = useLibrary.getState();
      const vol = useSettings.getState().volume;
      const cur = p.current;
      const fav = cur ? (lib.tracks.find((t) => t.id === cur.id)?.isFavorite ?? cur.isFavorite) : false;
      const payload: MiniStatePayload = {
        trackId: cur?.id ?? null,
        title: cur?.title ?? "Ready to play",
        artist: cur?.artist ?? "Choose a track in Nyxorix",
        artUrl: p.artUrl(cur),
        playing: p.playing,
        position: p.position,
        duration: p.duration || 0,
        volume: vol,
        isFavorite: fav,
      };
      void emit("mini-state", payload);
    };

    const unsubPlayer = usePlayer.subscribe(pushState);
    const unsubSettings = useSettings.subscribe(pushState);
    const unsubLib = useLibrary.subscribe(pushState);
    const tick = setInterval(() => {
      if (usePlayer.getState().playing) pushState();
    }, 350);

    let unlisten: (() => void) | null = null;
    void listen<MiniCmdPayload>("mini-cmd", (ev) => {
      const cmd = ev.payload;
      const p = usePlayer.getState();
      if (cmd.type === "requestState") pushState();
      else if (cmd.type === "toggle") p.togglePlay();
      else if (cmd.type === "next") void p.next(true);
      else if (cmd.type === "prev") void p.prev();
      else if (cmd.type === "seek") p.seek(cmd.value);
      else if (cmd.type === "volume") useSettings.getState().set({ volume: cmd.value });
      else if (cmd.type === "fav" && p.current) {
        const lib = useLibrary.getState();
        const cur = lib.tracks.find((t) => t.id === p.current!.id) ?? p.current;
        void lib.toggleFavorite(cur);
      } else if (cmd.type === "focusMain") {
        void api.focusMainWindow();
      }
    }).then((fn) => { unlisten = fn; });

    pushState();
    return () => {
      unsubPlayer();
      unsubSettings();
      unsubLib();
      clearInterval(tick);
      unlisten?.();
    };
  }, []);
}

function AdaptiveMiniSurface({
  state,
  onToggle,
  onPrev,
  onNext,
  onSeek,
  onVolume,
  onFav,
  onFocusMain,
  onClose,
  pinned,
  onTogglePin,
  dragRegion = false,
  onHeaderPointerDown,
}: {
  state: MiniStatePayload;
  onToggle: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSeek: (v: number) => void;
  onVolume: (v: number) => void;
  onFav: () => void;
  onFocusMain: () => void;
  onClose: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  dragRegion?: boolean;
  onHeaderPointerDown?: (e: React.PointerEvent) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 300, h: 300 });

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (r) setSize({ w: Math.round(r.width), h: Math.round(r.height) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { w, h } = size;
  const isStrip = w >= 330 && h < 200;
  const isTiny = w < 245 || h < 240;
  const isTall = h >= 350;

  const artSize = isStrip
    ? Math.max(44, Math.min(h - 34, 96))
    : Math.max(54, Math.min(Math.round(Math.min(w - 50, h * (isTall ? 0.48 : 0.42))), 260));
  const titlePx = Math.max(12, Math.min(Math.round(w * 0.056), isStrip ? 17 : 24));
  const artistPx = Math.max(10, Math.min(Math.round(w * 0.04), 15));
  const pct = state.duration > 0 ? Math.min(100, (state.position / state.duration) * 100) : 0;

  const artNode = state.artUrl ? (
    <img src={state.artUrl} alt="" style={{ width: artSize, height: artSize }}
      className="rounded-2xl object-cover shadow-2xl shadow-black/60 ring-1 ring-white/15 shrink-0" />
  ) : (
    <div style={{ width: artSize, height: artSize }}
      className="rounded-2xl bg-gradient-to-br from-indigo-950/90 via-purple-950/75 to-fuchsia-950/60 ring-1 ring-white/15 flex items-center justify-center text-white/35 shrink-0">
      <Music2 size={Math.max(18, Math.round(artSize * 0.38))} />
    </div>
  );

  return (
    <div ref={boxRef} className="relative w-full h-full flex flex-col overflow-hidden aurora-canvas text-white select-none">
      {state.artUrl && (
        <img src={state.artUrl} alt="" className="pointer-events-none absolute inset-0 w-full h-full object-cover scale-125 blur-2xl opacity-35" />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#070917]/55 via-[#070917]/40 to-[#070917]/92" />

      {/* Draggable Header */}
      <div
        data-tauri-drag-region={dragRegion ? true : undefined}
        onPointerDown={onHeaderPointerDown}
        className="relative z-10 flex items-center justify-between px-3 py-2 shrink-0 cursor-move"
      >
        <span className="text-[10px] font-bold uppercase tracking-[0.18em] text-white/55 pointer-events-none">Nyxorix</span>
        <div className="flex items-center gap-1">
          {onTogglePin && (
            <button aria-label={pinned ? "Unpin from top" : "Keep on top of all apps"} onClick={onTogglePin}
              className={`p-1 rounded-lg transition ${pinned ? "bg-fuchsia-500/30 text-fuchsia-200" : "text-white/55 hover:text-white hover:bg-white/10"}`}>
              {pinned ? <Pin size={13} /> : <PinOff size={13} />}
            </button>
          )}
          <button aria-label="Show main app" onClick={onFocusMain}
            className="p-1 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition">
            <Maximize2 size={12} />
          </button>
          <button aria-label="Close mini-player" onClick={onClose}
            className="p-1 rounded-lg text-white/60 hover:text-white hover:bg-rose-500/75 transition">
            <X size={13} />
          </button>
        </div>
      </div>

      {isStrip ? (
        <div className="relative z-10 flex-1 min-h-0 flex items-center gap-3.5 px-4 pb-3">
          {artNode}
          <div className="min-w-0 flex-1 space-y-1.5">
            <div style={{ fontSize: `${titlePx}px` }} className="font-bold leading-tight truncate text-white">{state.title}</div>
            <div style={{ fontSize: `${artistPx}px` }} className="text-white/60 truncate">{state.artist}</div>
            <div className="relative h-3 flex items-center">
              <div className="absolute inset-x-0 h-[3px] rounded-full bg-white/15 overflow-hidden pointer-events-none">
                <div className="h-full bg-white rounded-full" style={{ width: `${pct}%` }} />
              </div>
              <input type="range" min={0} max={state.duration || 1} step={0.2} value={Math.min(state.position, state.duration || 1)}
                onChange={(e) => onSeek(parseFloat(e.target.value))} className="slim-range w-full relative z-10" />
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button aria-label="Previous" onClick={onPrev} className="p-1 text-white/75 hover:text-white"><SkipBack size={16} fill="currentColor" /></button>
            <button aria-label="Play or pause" onClick={onToggle} className="w-9 h-9 rounded-full bg-white text-[#070917] flex items-center justify-center shadow-lg">
              {state.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
            </button>
            <button aria-label="Next" onClick={onNext} className="p-1 text-white/75 hover:text-white"><SkipForward size={16} fill="currentColor" /></button>
          </div>
        </div>
      ) : (
        <div className="relative z-10 flex-1 min-h-0 flex flex-col items-center justify-between px-4 pb-3.5 pt-0.5 text-center">
          <div className="flex-1 min-h-0 flex items-center justify-center w-full">{artNode}</div>

          <div className="w-full min-w-0 my-2 px-1">
            <div style={{ fontSize: `${titlePx}px` }} className="font-bold leading-snug truncate text-white drop-shadow-sm">{state.title}</div>
            <div style={{ fontSize: `${artistPx}px` }} className="text-white/60 truncate mt-0.5">{state.artist}</div>
          </div>

          <div className="w-full space-y-1">
            <div className="relative h-3 flex items-center">
              <div className="absolute inset-x-0 h-[3px] rounded-full bg-white/20 overflow-hidden pointer-events-none">
                <div className="h-full bg-white rounded-full shadow-[0_0_8px_rgba(255,255,255,0.65)]" style={{ width: `${pct}%` }} />
              </div>
              <input type="range" min={0} max={state.duration || 1} step={0.2} value={Math.min(state.position, state.duration || 1)}
                onChange={(e) => onSeek(parseFloat(e.target.value))} className="slim-range w-full relative z-10" />
            </div>
            {!isTiny && (
              <div className="flex justify-between text-[10px] text-white/45 tabular-nums">
                <span>{fmtTime(state.position)}</span>
                <span>{fmtTime(state.duration)}</span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-center gap-4 mt-1.5">
            {!isTiny && state.trackId && (
              <button aria-label="Favorite" onClick={onFav}
                className={`p-1 transition ${state.isFavorite ? "text-fuchsia-400" : "text-white/45 hover:text-white"}`}>
                <Heart size={15} fill={state.isFavorite ? "currentColor" : "none"} />
              </button>
            )}
            <button aria-label="Previous" onClick={onPrev} className="text-white/75 hover:text-white transition hover:scale-110">
              <SkipBack size={isTiny ? 15 : 18} fill="currentColor" />
            </button>
            <button aria-label="Play or pause" onClick={onToggle}
              className={`${isTiny ? "w-8 h-8" : "w-10 h-10"} rounded-full bg-white text-[#070917] flex items-center justify-center shadow-xl hover:scale-105 transition`}>
              {state.playing ? <Pause size={isTiny ? 15 : 18} fill="currentColor" /> : <Play size={isTiny ? 15 : 18} fill="currentColor" className="ml-0.5" />}
            </button>
            <button aria-label="Next" onClick={onNext} className="text-white/75 hover:text-white transition hover:scale-110">
              <SkipForward size={isTiny ? 15 : 18} fill="currentColor" />
            </button>
          </div>

          {isTall && (
            <div className="w-full max-w-[200px] flex items-center gap-2 mt-2.5 text-white/55">
              <Volume2 size={13} className="shrink-0" />
              <div className="relative flex-1 h-3 flex items-center">
                <div className="absolute inset-x-0 h-[3px] rounded-full bg-white/15 overflow-hidden pointer-events-none">
                  <div className="h-full bg-white rounded-full" style={{ width: `${state.volume * 100}%` }} />
                </div>
                <input type="range" min={0} max={1} step={0.01} value={state.volume}
                  onChange={(e) => onVolume(parseFloat(e.target.value))} className="slim-range w-full relative z-10" />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Real separate OS-level Always-On-Top desktop window ("miniplayer") that floats outside the main app! */
export function StandaloneMiniWindow() {
  const [pinned, setPinned] = useState(true);
  const [state, setState] = useState<MiniStatePayload>({
    trackId: null, title: "Ready to play", artist: "Choose a track in Nyxorix",
    artUrl: null, playing: false, position: 0, duration: 0, volume: 1, isFavorite: false,
  });

  useEffect(() => {
    document.documentElement.style.background = "#070917";
    document.body.style.background = "#070917";
    const onCtx = (e: MouseEvent) => e.preventDefault();
    window.addEventListener("contextmenu", onCtx);
    let unlisten: (() => void) | null = null;
    let received = false;
    void listen<MiniStatePayload>("mini-state", (ev) => {
      received = true;
      setState(ev.payload);
    }).then((fn) => {
      unlisten = fn;
      void emit<MiniCmdPayload>("mini-cmd", { type: "requestState" });
    });
    const t1 = setTimeout(() => { if (!received) void emit<MiniCmdPayload>("mini-cmd", { type: "requestState" }); }, 200);
    const t2 = setTimeout(() => { if (!received) void emit<MiniCmdPayload>("mini-cmd", { type: "requestState" }); }, 700);
    const t3 = setTimeout(() => { if (!received) void emit<MiniCmdPayload>("mini-cmd", { type: "requestState" }); }, 1500);
    return () => {
      window.removeEventListener("contextmenu", onCtx);
      clearTimeout(t1);
      clearTimeout(t2);
      clearTimeout(t3);
      unlisten?.();
    };
  }, []);

  const send = (cmd: MiniCmdPayload) => void emit("mini-cmd", cmd);

  return (
    <div className="h-full w-full border border-white/20 overflow-hidden bg-[#070917]">
      <AdaptiveMiniSurface
        dragRegion
        onHeaderPointerDown={(e) => {
          if (e.button === 0 && !(e.target as HTMLElement).closest("button")) {
            void getCurrentWindow().startDragging().catch(() => {});
          }
        }}
        state={state}
        pinned={pinned}
        onTogglePin={() => {
          const next = !pinned;
          setPinned(next);
          void getCurrentWindow().setAlwaysOnTop(next).catch(() => {});
        }}
        onToggle={() => send({ type: "toggle" })}
        onPrev={() => send({ type: "prev" })}
        onNext={() => send({ type: "next" })}
        onSeek={(value) => send({ type: "seek", value })}
        onVolume={(value) => send({ type: "volume", value })}
        onFav={() => send({ type: "fav" })}
        onFocusMain={() => send({ type: "focusMain" })}
        onClose={() => void getCurrentWindow().close()}
      />
    </div>
  );
}

/** Web Document Picture-in-Picture OS pop-out window (Chrome/Edge) + Fallback draggable popup (Firefox/Safari). */
export function WebMiniPlayerPortal() {
  const [pipWin, setPip] = useState<Window | null>(activePipWindow);
  const miniOpen = useUi((s) => s.miniPlayer);
  const setMini = useUi((s) => s.setMiniPlayer);
  const p = usePlayer();
  const { toggleFavorite, tracks } = useLibrary();
  const volume = useSettings((s) => s.volume);
  const setS = useSettings((s) => s.set);

  const [rect, setRect] = useState(() => ({
    x: Math.max(20, window.innerWidth - 320),
    y: Math.max(70, window.innerHeight - 405),
    w: 290,
    h: 290,
  }));
  const dragRef = useRef<{ mode: "move" | "resize-se" | "resize-e" | "resize-s"; sx: number; sy: number; rx: number; ry: number; rw: number; rh: number } | null>(null);

  useEffect(() => {
    const fn = (w: Window | null) => setPip(w);
    pipListeners.add(fn);
    return () => { pipListeners.delete(fn); };
  }, []);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      if (d.mode === "move") {
        setRect((r) => ({
          ...r,
          x: Math.max(8, Math.min(window.innerWidth - r.w - 8, d.rx + (e.clientX - d.sx))),
          y: Math.max(8, Math.min(window.innerHeight - r.h - 8, d.ry + (e.clientY - d.sy))),
        }));
      } else {
        setRect((r) => ({
          ...r,
          w: d.mode === "resize-s" ? r.w : Math.max(210, Math.min(window.innerWidth - r.x - 10, d.rw + (e.clientX - d.sx))),
          h: d.mode === "resize-e" ? r.h : Math.max(120, Math.min(window.innerHeight - r.y - 10, d.rh + (e.clientY - d.sy))),
        }));
      }
    };
    const onUp = () => { dragRef.current = null; };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, []);

  const cur = p.current;
  const fav = cur ? (tracks.find((t) => t.id === cur.id)?.isFavorite ?? cur.isFavorite) : false;
  const state: MiniStatePayload = {
    trackId: cur?.id ?? null,
    title: cur?.title ?? "Ready to play",
    artist: cur?.artist ?? "Choose a track",
    artUrl: p.artUrl(cur),
    playing: p.playing,
    position: p.position,
    duration: p.duration || 0,
    volume,
    isFavorite: fav,
  };

  const commonHandlers = {
    state,
    onToggle: p.togglePlay,
    onPrev: () => void p.prev(),
    onNext: () => void p.next(true),
    onSeek: (v: number) => p.seek(v),
    onVolume: (v: number) => setS({ volume: v }),
    onFav: () => { if (cur) void toggleFavorite({ ...cur, isFavorite: fav }); },
  };

  // 1. Real OS-level Always-On-Top Document Picture-in-Picture window (leaves browser!)
  if (pipWin && !pipWin.closed) {
    return createPortal(
      <AdaptiveMiniSurface
        {...commonHandlers}
        onFocusMain={() => window.focus()}
        onClose={() => { pipWin.close(); setPipWin(null); }}
      />,
      pipWin.document.body
    );
  }

  // 2. Fallback draggable/resizable floating popup for browsers without Document PiP
  if (!miniOpen) return null;
  const startDrag = (mode: "move" | "resize-se" | "resize-e" | "resize-s", e: React.PointerEvent) => {
    e.stopPropagation();
    dragRef.current = { mode, sx: e.clientX, sy: e.clientY, rx: rect.x, ry: rect.y, rw: rect.w, rh: rect.h };
  };

  return (
    <div style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
      className="fixed z-50 rounded-2xl overflow-hidden border border-white/20 shadow-[0_24px_64px_rgba(0,0,0,0.75)]">
      <AdaptiveMiniSurface
        {...commonHandlers}
        onHeaderPointerDown={(e) => { if (!(e.target as HTMLElement).closest("button")) startDrag("move", e); }}
        onFocusMain={() => { setMini(false); if (cur) useUi.getState().setFullscreen(true); }}
        onClose={() => setMini(false)}
      />
      <div onPointerDown={(e) => startDrag("resize-e", e)} className="absolute right-0 top-8 bottom-4 w-1.5 z-20 cursor-ew-resize" />
      <div onPointerDown={(e) => startDrag("resize-s", e)} className="absolute left-4 right-4 bottom-0 h-1.5 z-20 cursor-ns-resize" />
      <div onPointerDown={(e) => startDrag("resize-se", e)} className="absolute right-0 bottom-0 z-30 w-5 h-5 cursor-nwse-resize flex items-end justify-end p-1 text-white/45 hover:text-white">
        <svg width="10" height="10" viewBox="0 0 10 10"><path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      </div>
    </div>
  );
}
