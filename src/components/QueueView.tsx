import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Lock, MoreHorizontal, Radio, X } from "lucide-react";
import { useState } from "react";
import { usePlayer } from "../store/usePlayer";
import { useSettings } from "../store/useSettings";
import { useUi } from "../store/useUi";
import type { Track, TrackQueueBadge } from "../types/music";
import { Artwork } from "./common";

function Row({ t, badge, locked, onPlay, onRemove, removeLabel, children }: {
  t: Track; badge?: TrackQueueBadge; locked?: boolean; onPlay?: () => void; onRemove?: () => void; removeLabel?: string; children?: React.ReactNode;
}) {
  const openMenu = useUi((s) => s.openContextMenu);
  const openCtx = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu({ x: e.clientX, y: e.clientY, kind: "track", track: t, onRemove, removeLabel });
  };
  return (
    <div onContextMenu={openCtx} className="group flex items-center gap-2.5 p-1.5 rounded-xl hover:bg-white/[0.06] transition">
      <Artwork track={t} size={38} />
      <div className="min-w-0 flex-1 cursor-pointer" onClick={onPlay}>
        <div className="truncate text-[13px] font-medium text-white flex items-center gap-1.5">
          {locked && <Lock size={11} className="text-white/40 shrink-0" />}
          <span className="truncate">{t.title}</span>
        </div>
        <div className="truncate text-[11px] text-white/50 flex items-center gap-1.5">
          <span className="truncate">{t.artist}</span>
          {badge?.bpm ? <span className="text-[10px] text-cyan-300/80 shrink-0">{badge.bpm} BPM</span> : null}
          {badge?.key ? <span className="text-[10px] text-fuchsia-300/80 shrink-0">{badge.key}</span> : null}
          {badge?.bucket === "discovery" && <span className="text-[9px] uppercase px-1.5 py-0.2 rounded-full bg-cyan-400/15 text-cyan-300 shrink-0">new</span>}
          {badge?.bucket === "favorite" && <span className="text-[9px] uppercase px-1.5 py-0.2 rounded-full bg-fuchsia-500/20 text-fuchsia-300 shrink-0">fav</span>}
        </div>
      </div>
      {children}
      <button aria-label="Track options" onClick={openCtx} className="p-1 text-white/35 opacity-0 group-hover:opacity-100 hover:text-white transition">
        <MoreHorizontal size={14} />
      </button>
    </div>
  );
}

export function QueueView() {
  const p = usePlayer();
  const smartRadio = useSettings((s) => s.smartRadio);
  const setS = useSettings((s) => s.set);
  const [showTiers, setShowTiers] = useState(false);

  const upcoming = p.context.slice(p.contextIdx + 1);
  const lockCount = Math.min(p.lockedCount, upcoming.length);
  const lockedTracks = upcoming.slice(0, lockCount);
  const adaptiveTracks = upcoming.slice(lockCount);

  return (
    <div className="h-full overflow-y-auto pb-24 pr-1 space-y-4">
      {/* Now Playing */}
      <div>
        <h3 className="text-[11px] uppercase tracking-[0.12em] font-bold text-white/45 mb-1.5">Now Playing</h3>
        {p.current ? <Row t={p.current} badge={p.trackBadges[p.current.id]} /> : <p className="text-white/45 text-xs">Pick any song to start playing</p>}
      </div>

      {/* Explicit User Queue */}
      {p.userQueue.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <h3 className="text-[11px] uppercase tracking-[0.12em] font-bold text-fuchsia-300/80">Next In Queue</h3>
            <button onClick={p.clearUserQueue} className="text-[11px] text-white/45 hover:text-white">Clear</button>
          </div>
          {p.userQueue.map((t, i) => (
            <Row key={`${t.id}-${i}`} t={t} badge={p.trackBadges[t.id]}
              onRemove={() => p.removeFromQueue(i)} removeLabel="Remove from queue">
              <div className="flex opacity-0 group-hover:opacity-100 text-white/55">
                <button onClick={() => p.moveUserQueue(i, i - 1)} className="p-1 hover:text-white"><ArrowUp size={13} /></button>
                <button onClick={() => p.moveUserQueue(i, i + 1)} className="p-1 hover:text-white"><ArrowDown size={13} /></button>
                <button onClick={() => p.removeFromQueue(i)} className="p-1 hover:text-white"><X size={13} /></button>
              </div>
            </Row>
          ))}
        </div>
      )}

      {/* Up Next */}
      {lockedTracks.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <h3 className="text-[11px] uppercase tracking-[0.12em] font-bold text-white/45 flex items-center gap-1.5">
              <Lock size={11} />Up Next
            </h3>
            <span className="text-[10px] text-white/35 truncate max-w-[140px]">{p.contextName}</span>
          </div>
          {lockedTracks.map((t, i) => (
            <Row key={`${t.id}-l${i}`} t={t} locked badge={p.trackBadges[t.id]} onPlay={() => void p.playTrack(t, p.contextOrig, p.contextName)} />
          ))}
        </div>
      )}

      {/* Upcoming Adapted Queue */}
      {adaptiveTracks.length > 0 && (
        <div>
          <h3 className="text-[11px] uppercase tracking-[0.12em] font-bold text-white/45 mb-1.5">
            Later In Queue
          </h3>
          {adaptiveTracks.slice(0, 80).map((t, i) => (
            <Row key={`${t.id}-c${i}`} t={t} badge={p.trackBadges[t.id]} onPlay={() => void p.playTrack(t, p.contextOrig, p.contextName)} />
          ))}
        </div>
      )}

      {/* Infinite Auto-Play */}
      <div className="pt-2 border-t border-white/[0.06]">
        <div className="flex items-center justify-between mb-1">
          <h3 className="text-xs font-bold text-white/80 flex items-center gap-1.5"><Radio size={13} className="text-cyan-400" />Auto-Play</h3>
          <button onClick={() => setS({ smartRadio: !smartRadio })}
            className={`w-9 h-5 rounded-full relative transition ${smartRadio ? "bg-gradient-to-r from-fuchsia-500 to-indigo-500" : "bg-white/15"}`}>
            <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-white transition-all ${smartRadio ? "left-4" : "left-0.5"}`} />
          </button>
        </div>
        <p className="text-[11px] text-white/45 mb-2">Keeps the music going automatically when your queue ends.</p>
        {smartRadio && p.radioQueue.map((t, i) => (
          <Row key={`${t.id}-r${i}`} t={t} badge={p.trackBadges[t.id]} onPlay={() => void p.playTrack(t, undefined, "")} />
        ))}
      </div>

      {/* Learned Artist Affinity */}
      {p.artistTiers.length > 0 && (
        <div className="pt-2 border-t border-white/[0.06]">
          <button onClick={() => setShowTiers(!showTiers)}
            className="flex items-center justify-between w-full text-left text-[11px] uppercase tracking-[0.12em] font-bold text-white/50 hover:text-white py-1">
            <span>Learned Taste ({p.artistTiers.length} artists)</span>
            {showTiers ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
          {showTiers && (
            <div className="mt-2 space-y-1.5">
              {p.artistTiers.slice(0, 12).map((a) => (
                <div key={a.artistKey} className="flex items-center gap-2 text-xs">
                  <span className="truncate flex-1 text-white/80">{a.artistName}</span>
                  <div className="w-20 h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-indigo-400 to-fuchsia-400" style={{ width: `${(a.tier / 10) * 100}%` }} />
                  </div>
                  <span className="w-8 text-right text-[11px] font-semibold text-white/60 tabular-nums">{a.tier.toFixed(1)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
