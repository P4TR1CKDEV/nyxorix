import { GripVertical, Heart, MoreHorizontal, Pause, Play, RefreshCw, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { fmtDuration } from "../lib/format";
import { useLibrary } from "../store/useLibrary";
import { usePlayer } from "../store/usePlayer";
import { useSettings } from "../store/useSettings";
import { useUi } from "../store/useUi";
import type { SmartQueueMode, Track, TrackQueueBadge } from "../types/music";
import { Artwork } from "./common";

type SectionId = "user" | "context";

interface DragState {
  section: SectionId;
  fromIdx: number;
  overIdx: number;
  trackTitle: string;
}

function EqBars() {
  return (
    <span className="inline-flex items-end gap-[2px] h-3 w-3 shrink-0" aria-hidden="true">
      <span className="w-[2.5px] bg-fuchsia-400 rounded-full animate-[pulse_0.7s_ease-in-out_infinite] h-2.5" />
      <span className="w-[2.5px] bg-fuchsia-400 rounded-full animate-[pulse_0.9s_ease-in-out_0.15s_infinite] h-3" />
      <span className="w-[2.5px] bg-fuchsia-400 rounded-full animate-[pulse_0.65s_ease-in-out_0.3s_infinite] h-1.5" />
    </span>
  );
}

function QueueTrackRow({
  track,
  badge,
  isNowPlaying = false,
  playing = false,
  draggableSection,
  rowIndex,
  isDragging = false,
  dropLine = null,
  onStartDrag,
  onPlay,
  onRemove,
  removeLabel = "Remove from queue",
}: {
  track: Track;
  badge?: TrackQueueBadge;
  isNowPlaying?: boolean;
  playing?: boolean;
  draggableSection?: SectionId;
  rowIndex?: number;
  isDragging?: boolean;
  dropLine?: "above" | "below" | null;
  onStartDrag?: (section: SectionId, idx: number, title: string, e: React.PointerEvent) => void;
  onPlay?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
}) {
  const openMenu = useUi((s) => s.openContextMenu);
  const { tracks, toggleFavorite } = useLibrary();
  const live = tracks.find((x) => x.id === track.id) ?? track;
  const isFav = live.isFavorite;

  const openCtx = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu({ x: e.clientX, y: e.clientY, kind: "track", track: live, onRemove, removeLabel });
  };

  return (
    <div
      data-qsection={draggableSection}
      data-qindex={rowIndex}
      onContextMenu={openCtx}
      onDoubleClick={onPlay}
      className={`group relative flex items-center gap-2.5 px-2 py-1.5 rounded-lg transition select-none ${
        isNowPlaying ? "bg-white/[0.06]" : "hover:bg-white/[0.07]"
      } ${isDragging ? "opacity-40 scale-[0.99]" : ""}`}
    >
      {dropLine === "above" && (
        <div className="pointer-events-none absolute -top-[1px] left-2 right-2 h-[2px] rounded-full bg-fuchsia-400 shadow-[0_0_8px_#e879f9]" />
      )}
      {dropLine === "below" && (
        <div className="pointer-events-none absolute -bottom-[1px] left-2 right-2 h-[2px] rounded-full bg-fuchsia-400 shadow-[0_0_8px_#e879f9]" />
      )}

      {/* Drag Grip Handle (Spotify style) */}
      {draggableSection !== undefined && rowIndex !== undefined && onStartDrag && (
        <button
          type="button"
          aria-label="Drag to reorder"
          onPointerDown={(e) => onStartDrag(draggableSection, rowIndex, track.title, e)}
          className="p-0.5 -ml-1 text-white/25 opacity-0 group-hover:opacity-100 hover:text-white/80 cursor-grab active:cursor-grabbing touch-none shrink-0 transition"
        >
          <GripVertical size={14} />
        </button>
      )}

      {/* Artwork + Hover Play/Pause Overlay */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onPlay?.();
        }}
        className="relative shrink-0 rounded-md overflow-hidden"
        aria-label={isNowPlaying && playing ? "Pause" : `Play ${track.title}`}
      >
        <Artwork track={track} size={40} className="rounded-md" />
        <span
          className={`absolute inset-0 bg-black/55 flex items-center justify-center transition ${
            isNowPlaying ? "opacity-0 group-hover:opacity-100" : "opacity-0 group-hover:opacity-100"
          }`}
        >
          {isNowPlaying && playing ? (
            <Pause size={15} fill="white" className="text-white" />
          ) : (
            <Play size={15} fill="white" className="text-white ml-0.5" />
          )}
        </span>
      </button>

      {/* Title & Artist */}
      <div className="min-w-0 flex-1 cursor-pointer" onClick={onPlay}>
        <div className={`truncate text-[13px] font-medium flex items-center gap-1.5 ${
          isNowPlaying ? "text-fuchsia-300 font-semibold" : "text-white group-hover:text-white"
        }`}>
          {isNowPlaying && playing && <EqBars />}
          <span className="truncate">{track.title}</span>
        </div>
        <div className="truncate text-[11.5px] text-white/55 flex items-center gap-1.5 mt-0.5">
          <span className="truncate">{track.artist || "Unknown Artist"}</span>
          {badge?.bpm ? (
            <span className="text-[9.5px] font-semibold px-1.5 py-0.2 rounded bg-white/[0.07] text-white/65 tabular-nums shrink-0">
              {Math.round(badge.bpm)} BPM
            </span>
          ) : null}
          {badge?.transition === "perfect" && !isNowPlaying && (
            <span className="text-[9px] font-semibold px-1.5 py-0.2 rounded bg-emerald-400/15 text-emerald-300 shrink-0">
              Beat Lock
            </span>
          )}
        </div>
      </div>

      {/* Right Side: Duration at rest, Heart + Remove + Menu on hover */}
      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          aria-label={isFav ? "Remove from Liked Songs" : "Save to Liked Songs"}
          onClick={(e) => {
            e.stopPropagation();
            void toggleFavorite(live);
          }}
          className={`p-1 rounded-md transition ${
            isFav ? "text-fuchsia-400" : "text-white/35 opacity-0 group-hover:opacity-100 hover:text-white"
          }`}
        >
          <Heart size={13} fill={isFav ? "currentColor" : "none"} />
        </button>

        {onRemove && (
          <button
            type="button"
            title={removeLabel}
            aria-label={removeLabel}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            className="p-1 rounded-md text-white/35 opacity-0 group-hover:opacity-100 hover:text-white transition"
          >
            <X size={14} />
          </button>
        )}

        <span className="text-[11px] text-white/40 tabular-nums w-9 text-right group-hover:hidden">
          {track.durationMs ? fmtDuration(track.durationMs) : ""}
        </span>

        <button
          type="button"
          aria-label="More options"
          onClick={openCtx}
          className="hidden group-hover:inline-flex p-1 rounded-md text-white/45 hover:text-white transition"
        >
          <MoreHorizontal size={15} />
        </button>
      </div>
    </div>
  );
}

export function QueueView() {
  const p = usePlayer();
  const { playlists } = useLibrary();
  const { go } = useUi();
  const smartRadio = useSettings((s) => s.smartRadio);
  const setS = useSettings((s) => s.set);

  const [tab, setTab] = useState<"queue" | "recent">("queue");
  const [drag, setDrag] = useState<DragState | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const upcoming = p.context.slice(p.contextIdx + 1, p.contextIdx + 81);
  const recentHistory = [...p.history].reverse();

  // Match contextName to a user playlist if applicable so clicking "Next from: <Playlist>" jumps there like Spotify
  const matchedPlaylist = p.contextName
    ? playlists.find((pl) => pl.name === p.contextName)
    : undefined;

  const startDrag = (section: SectionId, idx: number, title: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setDrag({ section, fromIdx: idx, overIdx: idx, trackTitle: title });
  };

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const row = el?.closest?.("[data-qsection]") as HTMLElement | null;
      if (!row) return;
      const sec = row.dataset.qsection as SectionId | undefined;
      const idx = Number(row.dataset.qindex);
      if (sec === drag.section && !Number.isNaN(idx) && idx !== drag.overIdx) {
        setDrag((d) => (d ? { ...d, overIdx: idx } : null));
      }
    };
    const onUp = () => {
      if (drag.fromIdx !== drag.overIdx) {
        if (drag.section === "user") {
          p.moveUserQueue(drag.fromIdx, drag.overIdx);
        } else {
          p.moveUpcomingContext(drag.fromIdx, drag.overIdx);
        }
      }
      setDrag(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [drag, p]);

  const dropIndicator = (section: SectionId, idx: number): "above" | "below" | null => {
    if (!drag || drag.section !== section || drag.fromIdx === drag.overIdx || drag.overIdx !== idx) return null;
    return drag.overIdx < drag.fromIdx ? "above" : "below";
  };

  return (
    <div className="h-full flex flex-col min-h-0">
      {/* Spotify-style Sub-Tabs: Queue | Recently played */}
      <div className="flex items-center gap-4 border-b border-white/[0.08] pb-2.5 mb-3 shrink-0 px-1">
        <button
          type="button"
          onClick={() => setTab("queue")}
          className={`relative text-[13px] font-bold pb-1 transition ${
            tab === "queue" ? "text-white" : "text-white/50 hover:text-white/80"
          }`}
        >
          Queue
          {tab === "queue" && (
            <span className="absolute left-0 right-0 -bottom-[11px] h-[2px] rounded-full bg-gradient-to-r from-indigo-400 to-fuchsia-400" />
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab("recent")}
          className={`relative text-[13px] font-bold pb-1 transition ${
            tab === "recent" ? "text-white" : "text-white/50 hover:text-white/80"
          }`}
        >
          Recently played
          {tab === "recent" && (
            <span className="absolute left-0 right-0 -bottom-[11px] h-[2px] rounded-full bg-gradient-to-r from-indigo-400 to-fuchsia-400" />
          )}
        </button>
      </div>

      {/* Scrollable Body */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto pb-24 pr-1 space-y-5">
        {tab === "recent" ? (
          recentHistory.length > 0 ? (
            <div className="space-y-0.5">
              {recentHistory.map((t, i) => (
                <QueueTrackRow
                  key={`${t.id}-hist-${i}`}
                  track={t}
                  badge={p.trackBadges[t.id]}
                  onPlay={() => void p.playTrack(t)}
                />
              ))}
            </div>
          ) : (
            <div className="text-center py-12 px-4">
              <p className="text-sm font-semibold text-white/75">Nothing played yet</p>
              <p className="text-xs text-white/45 mt-1">Tracks you finish or skip will show up here so you can jump back anytime.</p>
            </div>
          )
        ) : (
          <>
            {/* 1. Now Playing */}
            <section>
              <h3 className="text-[13px] font-bold text-white px-2 mb-1.5">Now playing</h3>
              {p.current ? (
                <>
                  <QueueTrackRow
                    track={p.current}
                    badge={p.trackBadges[p.current.id]}
                    isNowPlaying
                    playing={p.playing}
                    onPlay={p.togglePlay}
                  />
                  {/* Sonic Beat & Genre DJ Controls */}
                  <div className="mt-2 mx-1 px-2.5 py-2 rounded-xl bg-white/[0.035] border border-white/[0.07] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10.5px] font-semibold text-fuchsia-200/85 truncate">
                        {p.smartBusy ? "Analyzing beat, BPM & genre…" : p.smartSummary}
                      </span>
                      <button
                        type="button"
                        title="Generate fresh Sonic Mix from this song's beat & genre"
                        disabled={p.smartBusy}
                        onClick={() => void p.startSmartFlow(p.current)}
                        className="inline-flex items-center gap-1 text-[10px] font-semibold text-white/60 hover:text-white transition shrink-0 disabled:opacity-40"
                      >
                        <RefreshCw size={10} className={p.smartBusy ? "animate-spin" : ""} />
                        Sonic Mix
                      </button>
                    </div>
                    {upcoming.length >= 2 && (
                      <div className="flex items-center gap-1 flex-wrap">
                        {([
                          { id: "adaptive", label: "Beat Flow" },
                          { id: "ramp_up", label: "Ramp Up" },
                          { id: "chill_down", label: "Chill" },
                          { id: "wave", label: "DJ Wave" },
                          { id: "off", label: "Original" },
                        ] as { id: SmartQueueMode; label: string }[]).map((m) => {
                          const active = p.smartMode === m.id || (m.id === "adaptive" && p.smartMode === "flow");
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => void p.setSmartMode(m.id)}
                              className={`px-2 py-0.5 rounded-full text-[10px] font-semibold transition ${
                                active
                                  ? "bg-fuchsia-500/25 text-fuchsia-200 border border-fuchsia-400/35"
                                  : "bg-white/[0.05] text-white/55 hover:text-white border border-transparent"
                              }`}
                            >
                              {m.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div className="rounded-xl bg-white/[0.04] border border-white/[0.06] p-4 text-center">
                  <p className="text-xs text-white/55 mb-2.5">Pick any song to generate a beat &amp; genre matched Sonic Queue.</p>
                  <button
                    type="button"
                    onClick={() => void p.startSmartFlow(null)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-gradient-to-r from-indigo-500 to-fuchsia-500 text-xs font-bold text-white shadow hover:brightness-110 transition"
                  >
                    <Sparkles size={12} /> Start Sonic Mix
                  </button>
                </div>
              )}
            </section>

            {/* 2. Next in queue (User-added tracks — Spotify style with Clear queue) */}
            {p.userQueue.length > 0 && (
              <section>
                <div className="flex items-center justify-between px-2 mb-1.5">
                  <h3 className="text-[13px] font-bold text-white">Next in queue</h3>
                  <button
                    type="button"
                    onClick={p.clearUserQueue}
                    className="text-xs font-semibold text-white/55 hover:text-white transition"
                  >
                    Clear queue
                  </button>
                </div>
                <div className="space-y-0.5">
                  {p.userQueue.map((t, i) => (
                    <QueueTrackRow
                      key={`${t.id}-uq-${i}`}
                      track={t}
                      badge={p.trackBadges[t.id]}
                      draggableSection="user"
                      rowIndex={i}
                      isDragging={drag?.section === "user" && drag.fromIdx === i}
                      dropLine={dropIndicator("user", i)}
                      onStartDrag={startDrag}
                      onPlay={() => void p.playFromUserQueue(i)}
                      onRemove={() => p.removeFromQueue(i)}
                      removeLabel="Remove from queue"
                    />
                  ))}
                </div>
              </section>
            )}

            {/* 3. Next from: <Context / Playlist / Smart Flow> */}
            {upcoming.length > 0 && (
              <section>
                <div className="flex items-baseline justify-between gap-2 px-2 mb-1.5">
                  <h3 className="text-[13px] font-bold text-white truncate">
                    {p.contextName ? (
                      <>
                        <span className="text-white/65 font-semibold">Next from: </span>
                        {matchedPlaylist ? (
                          <button
                            type="button"
                            onClick={() => go("playlist", matchedPlaylist.id)}
                            className="hover:underline text-white font-bold"
                          >
                            {p.contextName}
                          </button>
                        ) : (
                          <span>{p.contextName}</span>
                        )}
                      </>
                    ) : (
                      "Next up"
                    )}
                  </h3>
                  {p.smartBusy && (
                    <span className="text-[10.5px] text-fuchsia-300/80 shrink-0 animate-pulse">Adapting…</span>
                  )}
                </div>
                <div className="space-y-0.5">
                  {upcoming.map((t, i) => (
                    <QueueTrackRow
                      key={`${t.id}-ctx-${i}`}
                      track={t}
                      badge={p.trackBadges[t.id]}
                      draggableSection="context"
                      rowIndex={i}
                      isDragging={drag?.section === "context" && drag.fromIdx === i}
                      dropLine={dropIndicator("context", i)}
                      onStartDrag={startDrag}
                      onPlay={() => void p.jumpToContextIndex(p.contextIdx + 1 + i)}
                      onRemove={() => p.removeUpcomingContext(i)}
                      removeLabel="Remove from queue"
                    />
                  ))}
                </div>
              </section>
            )}

            {/* 4. Autoplay / Next up recommendations (Spotify style) */}
            <section className="pt-2 border-t border-white/[0.06]">
              <div className="flex items-center justify-between px-2 mb-1">
                <div>
                  <h3 className="text-[13px] font-bold text-white">
                    {p.radioQueue.length > 0 ? "Next up" : "Autoplay"}
                  </h3>
                  <p className="text-[11px] text-white/45">
                    {smartRadio ? "Similar songs will keep playing when this ends" : "Playback stops when the queue ends"}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={smartRadio}
                  aria-label="Toggle Autoplay"
                  onClick={() => setS({ smartRadio: !smartRadio })}
                  className={`w-9 h-5 rounded-full relative transition shrink-0 ${
                    smartRadio ? "bg-gradient-to-r from-indigo-500 to-fuchsia-500" : "bg-white/15"
                  }`}
                >
                  <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${smartRadio ? "left-4" : "left-0.5"}`} />
                </button>
              </div>

              {smartRadio && p.radioQueue.length > 0 && (
                <div className="space-y-0.5 mt-2">
                  {p.radioQueue.map((t, i) => (
                    <QueueTrackRow
                      key={`${t.id}-rad-${i}`}
                      track={t}
                      badge={p.trackBadges[t.id]}
                      onPlay={() => void p.playFromRadioQueue(i)}
                      onRemove={() => p.removeFromRadioQueue(i)}
                      removeLabel="Remove suggestion"
                    />
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
