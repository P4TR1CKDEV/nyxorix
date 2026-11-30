import {
  ChevronDown, Heart, ListMusic, Maximize2, Mic2, Moon, Pause, PictureInPicture2, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, SlidersHorizontal, Sparkles, Volume2, Undo2,
} from "lucide-react";
import { useEffect } from "react";
import { extractColor } from "../lib/colorExtract";
import { fmtTime } from "../lib/format";
import { useLibrary } from "../store/useLibrary";
import { usePlayer } from "../store/usePlayer";
import { useSettings } from "../store/useSettings";
import { useUi } from "../store/useUi";
import { Artwork, useIsMobile } from "./common";
import { DevicesButton } from "./DevicesPopover";
import { LyricsView } from "./LyricsView";
import { toggleMiniPlayer } from "./MiniPlayer";
import { QueueView } from "./QueueView";

export function SeekBar() {
  const { position, duration, seek, segments } = usePlayer();
  const dur = duration || 0;
  const pct = dur > 0 ? Math.min(100, (position / dur) * 100) : 0;
  return (
    <div className="flex items-center gap-3 w-full text-[11px] text-white/50">
      <span className="w-9 text-right tabular-nums">{fmtTime(position)}</span>
      <div className="relative flex-1 h-4 flex items-center group">
        <div className="absolute inset-x-0 h-[3px] rounded-full bg-white/15 overflow-hidden pointer-events-none">
          <div className="h-full rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.6)]" style={{ width: `${pct}%` }} />
        </div>
        {segments.map((s, i) => dur > 0 && (
          <div key={i} className="absolute h-[3px] rounded-full bg-amber-300/80 pointer-events-none"
            style={{ left: `${(s.start / dur) * 100}%`, width: `${((s.end - s.start) / dur) * 100}%` }} />
        ))}
        <input type="range" min={0} max={dur || 1} step={0.1} value={Math.min(position, dur || 1)}
          onChange={(e) => seek(parseFloat(e.target.value))} className="slim-range w-full relative z-10" />
      </div>
      <span className="w-9 tabular-nums">{fmtTime(dur)}</span>
    </div>
  );
}

export function Controls({ large = false }: { large?: boolean }) {
  const p = usePlayer();
  return (
    <div className="flex items-center gap-5">
      <button aria-label="Previous" onClick={() => void p.prev()} className="text-white/75 hover:text-white transition hover:scale-110">
        <SkipBack size={large ? 24 : 18} fill="currentColor" />
      </button>
      <button aria-label="Play or pause" onClick={p.togglePlay}
        className={`flex items-center justify-center transition hover:scale-110 ${
          large ? "w-14 h-14 rounded-full bg-white text-[#0b0e24] shadow-xl shadow-white/20" : "w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white"
        }`}>
        {p.playing
          ? <Pause size={large ? 24 : 18} fill="currentColor" />
          : <Play size={large ? 24 : 18} fill="currentColor" className="ml-0.5" />}
      </button>
      <button aria-label="Next" onClick={() => void p.next(true)} className="text-white/75 hover:text-white transition hover:scale-110">
        <SkipForward size={large ? 24 : 18} fill="currentColor" />
      </button>
    </div>
  );
}

export function PlayerBar() {
  const p = usePlayer();
  const { toggleFavorite, tracks } = useLibrary();
  const ui = useUi();
  const volume = useSettings((s) => s.volume);
  const soundBoost = useSettings((s) => s.soundBoost);
  const setS = useSettings((s) => s.set);
  const mobile = useIsMobile();
  const cur = p.current;
  const fav = cur ? (tracks.find((t) => t.id === cur.id)?.isFavorite ?? cur.isFavorite) : false;

  if (mobile) {
    return (
      <div className="mx-2 mb-1.5 rounded-2xl glass-player border border-white/10 shadow-2xl overflow-hidden" onClick={() => cur && ui.setFullscreen(true)}>
        <div className="flex items-center gap-3 p-2.5">
          <Artwork track={cur} size={42} round />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-white">{cur?.title ?? "Not playing"}</div>
            <div className="truncate text-xs text-white/55">{cur?.artist}</div>
          </div>
          <button aria-label="Play or pause" onClick={(e) => { e.stopPropagation(); p.togglePlay(); }} className="p-2 text-white">
            {p.playing ? <Pause size={24} fill="white" /> : <Play size={24} fill="white" />}
          </button>
        </div>
        <div className="h-[2px] bg-white/10"><div className="h-full bg-gradient-to-r from-fuchsia-400 to-cyan-400" style={{ width: `${p.duration ? (p.position / p.duration) * 100 : 0}%` }} /></div>
      </div>
    );
  }

  const openBarContext = (e: React.MouseEvent) => {
    e.preventDefault();
    if (cur) ui.openContextMenu({ x: e.clientX, y: e.clientY, kind: "track", track: cur });
    else ui.openContextMenu({ x: e.clientX, y: e.clientY, kind: "sleep" });
  };

  return (
    <div onContextMenu={openBarContext}
      className="h-[84px] px-5 grid grid-cols-[minmax(220px,1fr)_minmax(340px,560px)_minmax(280px,1fr)] items-center gap-4 glass-player border-t border-white/[0.08]">
      {/* Left: Circular Artwork + Track Info (right-click for Track & Sleep Timer menu) */}
      <div className="flex items-center gap-3.5 min-w-0">
        {cur ? (
          <div className="relative shrink-0 cursor-pointer" onClick={() => ui.setFullscreen(true)}>
            <Artwork track={cur} size={46} round className="ring-2 ring-white/15 shadow-lg shadow-fuchsia-500/15" />
          </div>
        ) : (
          <div className="w-[46px] h-[46px] rounded-full bg-white/[0.06] border border-white/10 shrink-0" />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-bold text-white hover:text-fuchsia-200 cursor-pointer transition"
            onClick={() => cur && ui.setRight("lyrics")}>{cur?.title ?? "Ready to play"}</div>
          <div className="truncate text-[11.5px] text-white/50">{cur?.artist ?? "Choose a track to start playing"}</div>
        </div>
        {cur && (
          <button aria-label="Favorite" onClick={() => void toggleFavorite({ ...cur, isFavorite: fav })}
            className={`p-1.5 rounded-full transition ${fav ? "text-fuchsia-400" : "text-white/40 hover:text-white"}`}>
            <Heart size={16} fill={fav ? "currentColor" : "none"} />
          </button>
        )}
      </div>

      {/* Center: Clean White Transport + Thin Luminous Seek Bar */}
      <div className="flex flex-col items-center gap-1">
        <Controls />
        <SeekBar />
      </div>

      {/* Right: Sleep Timer, Shuffle, Repeat, Lyrics, Queue, Devices, EQ, Mini-Player, Fullscreen, Volume */}
      <div className="flex items-center justify-end gap-2 text-white/60">
        <button
          aria-label="Sleep timer"
          onClick={(e) => { e.stopPropagation(); ui.openContextMenu({ x: e.clientX, y: e.clientY - 220, kind: "sleep" }); }}
          className={`p-1.5 rounded-full transition hover:text-white ${p.sleepMode !== "off" ? "text-fuchsia-400 bg-fuchsia-500/15" : "hover:bg-white/10"}`}
        >
          <Moon size={15} />
        </button>
        <button aria-label="Shuffle" onClick={p.toggleShuffle}
          className={`p-1.5 rounded-full transition hover:text-white ${p.shuffle ? "text-fuchsia-400" : ""}`}>
          <Shuffle size={15} />
        </button>
        <button aria-label="Repeat" onClick={p.cycleRepeat}
          className={`p-1.5 rounded-full transition hover:text-white ${p.repeat !== "off" ? "text-fuchsia-400" : ""}`}>
          {p.repeat === "one" ? <Repeat1 size={16} /> : <Repeat size={15} />}
        </button>
        <button aria-label="Lyrics" onClick={() => ui.setRight("lyrics")}
          className={`p-1.5 rounded-full transition hover:text-white ${ui.rightPanel === "lyrics" ? "text-white bg-white/15" : ""}`}>
          <Mic2 size={16} />
        </button>
        <button aria-label="Queue" onClick={() => ui.setRight("queue")}
          className={`p-1.5 rounded-full transition hover:text-white ${ui.rightPanel === "queue" ? "text-white bg-white/15" : ""}`}>
          <ListMusic size={16} />
        </button>
        <DevicesButton />
        <button aria-label="Equalizer & audio" onClick={() => useUi.setState({ eqOpen: true })} className="p-1.5 rounded-full hover:text-white transition">
          <SlidersHorizontal size={15} />
        </button>
        <button aria-label="Mini-Player" onClick={() => toggleMiniPlayer()}
          className={`p-1.5 rounded-full hover:text-white transition ${ui.miniPlayer ? "text-fuchsia-300 bg-white/15" : ""}`}>
          <PictureInPicture2 size={15} />
        </button>
        <button aria-label="Full screen" onClick={() => cur && ui.setFullscreen(true)} className="p-1.5 rounded-full hover:text-white transition">
          <Maximize2 size={15} />
        </button>
        <div className="flex items-center gap-1.5 pl-1">
          {soundBoost > 100 && (
            <button
              aria-label="Sound Booster active"
              onClick={() => useUi.setState({ eqOpen: true })}
              className="px-1.5 py-0.5 rounded-full bg-gradient-to-r from-fuchsia-500/30 to-cyan-500/30 border border-fuchsia-400/40 text-[10px] font-bold text-fuchsia-200 tabular-nums hover:brightness-125 transition"
            >
              {soundBoost}%
            </button>
          )}
          <Volume2 size={15} className="text-white/60 shrink-0" />
          <div className="relative w-20 h-4 flex items-center">
            <div className="absolute inset-x-0 h-[3px] rounded-full bg-white/15 overflow-hidden pointer-events-none">
              <div className="h-full rounded-full bg-white" style={{ width: `${volume * 100}%` }} />
            </div>
            <input type="range" min={0} max={1} step={0.01} value={volume}
              onChange={(e) => setS({ volume: parseFloat(e.target.value) })} className="slim-range w-full relative z-10" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function FullScreenPlayer() {
  const p = usePlayer();
  const ui = useUi();
  const cur = p.current;
  const art = p.artUrl(cur);
  const tab = ui.rightPanel === "queue" ? "queue" : ui.rightPanel === "lyrics" ? "lyrics" : "art";
  useEffect(() => {
    void extractColor(art).then((c) => document.documentElement.style.setProperty("--accent-dynamic", c));
  }, [art]);
  if (!cur) return null;
  return (
    <div className="fixed inset-0 z-40 flex flex-col p-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] backdrop-blur-3xl"
      style={{ background: "radial-gradient(80% 70% at 50% 25%, rgb(var(--accent-dynamic) / 0.55) 0%, #070917 85%)" }}>
      <div className="flex items-center justify-between mb-4" data-tauri-drag-region>
        <button aria-label="Minimize full screen" onClick={() => ui.setFullscreen(false)} className="p-2 rounded-full hover:bg-white/10 transition"><ChevronDown size={26} /></button>
        <div className="text-xs text-center">
          <div className="text-white/55 tracking-widest uppercase text-[10px]">Playing From</div>
          <div className="font-semibold text-white">{p.contextName || "Smart Queue"}</div>
        </div>
        <button aria-label="Equalizer" onClick={() => useUi.setState({ eqOpen: true })} className="p-2 rounded-full hover:bg-white/10 transition"><SlidersHorizontal size={20} /></button>
      </div>
      <div className="flex-1 min-h-0 overflow-hidden max-w-4xl w-full mx-auto">
        {tab === "art" && (
          <div className="h-full flex items-center justify-center">
            <Artwork track={cur} size={Math.min(window.innerWidth - 64, 380)} className="shadow-2xl ring-1 ring-white/15 !rounded-2xl" />
          </div>
        )}
        {tab === "lyrics" && <LyricsView big />}
        {tab === "queue" && <QueueView />}
      </div>
      <div className="max-w-xl w-full mx-auto mt-4">
        <div className="mb-3 text-center">
          <div className="text-2xl font-bold truncate text-white">{cur.title}</div>
          <div className="text-white/60 truncate text-sm mt-0.5">{cur.artist}</div>
        </div>
        <SeekBar />
        <div className="mt-4 flex items-center justify-center gap-6">
          <button aria-label="Shuffle" onClick={p.toggleShuffle} className={p.shuffle ? "text-fuchsia-400" : "text-white/55 hover:text-white"}><Shuffle size={18} /></button>
          <Controls large />
          <button aria-label="Repeat" onClick={p.cycleRepeat} className={p.repeat !== "off" ? "text-fuchsia-400" : "text-white/55 hover:text-white"}>
            {p.repeat === "one" ? <Repeat1 size={18} /> : <Repeat size={18} />}
          </button>
        </div>
        <div className="mt-5 flex justify-center gap-8 text-white/65">
          <button onClick={() => ui.setRight(tab === "lyrics" ? null : "lyrics")}
            className={`flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full transition ${tab === "lyrics" ? "bg-white/15 text-white" : "hover:text-white"}`}>
            <Mic2 size={16} />Lyrics
          </button>
          <button onClick={() => ui.setRight(tab === "queue" ? null : "queue")}
            className={`flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full transition ${tab === "queue" ? "bg-white/15 text-white" : "hover:text-white"}`}>
            <Sparkles size={16} />Smart Queue
          </button>
        </div>
      </div>
      {p.skipToast && (
        <button onClick={p.undoSkip} className="absolute bottom-24 left-1/2 -translate-x-1/2 bg-[#141834] border border-white/15 rounded-full px-4 py-2 text-sm flex items-center gap-2">
          <Undo2 size={14} />Skipped {p.skipToast.seg.category} — Undo
        </button>
      )}
    </div>
  );
}
