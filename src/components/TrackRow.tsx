import { CheckCircle2, Download, Heart, Library, ListPlus, MoreHorizontal, Play, Sparkles } from "lucide-react";
import { useState } from "react";
import { fmtDuration } from "../lib/format";
import { isTauri } from "../lib/platform";
import { api } from "../lib/tauri";
import { useLibrary } from "../store/useLibrary";
import { usePlayer } from "../store/usePlayer";
import { useUi } from "../store/useUi";
import { useWebDownloads } from "../store/useWebDownloads";
import type { OnlineTrack, Track } from "../types/music";
import { Artwork, Badge } from "./common";

export function TrackRow({ track, context, contextName, onRemove, showAlbum = true }: {
  track: Track; index?: number; context: Track[]; contextName: string; onRemove?: () => void; showAlbum?: boolean;
}) {
  const player = usePlayer();
  const { toggleFavorite, downloads } = useLibrary();
  const openMenu = useUi((s) => s.openContextMenu);
  const toast = useUi((s) => s.showToast);
  const webDl = useWebDownloads((s) => s.trackProgress[track.id]);
  const isCur = player.current?.id === track.id;
  const dl = downloads[track.id];
  const offline = !!track.localPath;
  const native = isTauri();

  const openTrackPopup = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu({
      x: e.clientX,
      y: e.clientY,
      kind: "track",
      track,
      context,
      contextName,
      onRemove,
      removeLabel: onRemove ? "Remove from playlist" : undefined,
    });
  };

  return (
    <div
      onDoubleClick={() => void player.playTrack(track, context, contextName)}
      onContextMenu={openTrackPopup}
      className={`group relative grid items-center gap-4 px-3 py-2.5 border-b border-white/[0.06] transition rounded-lg
        hover:bg-white/[0.05] ${isCur ? "bg-white/[0.07]" : ""}
        grid-cols-[1fr_auto] md:grid-cols-[1.35fr_1fr_auto] ${showAlbum ? "lg:grid-cols-[1.35fr_1fr_0.9fr_auto]" : ""}`}
    >
      {/* Title + Compact Art */}
      <div className="flex items-center gap-3 min-w-0 cursor-pointer" onClick={() => void (isCur ? player.togglePlay() : player.playTrack(track, context, contextName))}>
        <div className="relative shrink-0">
          <Artwork track={track} size={36} className="rounded-lg" />
          <div className={`absolute inset-0 rounded-lg bg-black/45 flex items-center justify-center transition ${isCur ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}>
            {isCur && player.playing ? (
              <span className="w-2 h-2 rounded-full bg-fuchsia-400 animate-pulse shadow-[0_0_8px_#e879f9]" />
            ) : (
              <Play size={13} fill="white" className="text-white ml-0.5" />
            )}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className={`truncate text-[13.5px] font-medium flex items-center gap-1.5 ${isCur ? "text-fuchsia-300 font-semibold" : "text-white/95"}`}>
            <span className="truncate">{track.title}</span>
            {offline && <CheckCircle2 size={12} className="text-emerald-400 shrink-0" />}
            {dl && dl.stage !== "done" && dl.stage !== "error" && (
              <Badge tone="yellow">{dl.stage} {Math.round(dl.progress * 100)}%</Badge>
            )}
            {webDl && (
              <Badge tone="violet">{webDl.phase} {Math.round(webDl.progress * 100)}%</Badge>
            )}
          </div>
          <div className="md:hidden truncate text-xs text-white/50 mt-0.5">{track.artist}</div>
        </div>
      </div>

      {/* Dedicated Artist Column */}
      <div className="hidden md:block truncate text-[13px] text-white/75">{track.artist}</div>

      {/* Album Column */}
      {showAlbum && <div className="hidden lg:block truncate text-[13px] text-white/45">{track.album || "—"}</div>}

      {/* Right Column: Download MP3 (Web) + Favorite + Time + Context Menu Trigger */}
      <div className="flex items-center gap-2 justify-end">
        {!native && (
          <button
            aria-label="Download MP3"
            title="Download MP3"
            disabled={!!webDl}
            onClick={(e) => {
              e.stopPropagation();
              void useWebDownloads.getState().downloadTrackMp3(track).catch((err) => toast(String(err)));
            }}
            className="p-1 text-white/35 opacity-0 group-hover:opacity-100 hover:text-fuchsia-300 disabled:opacity-40 transition"
          >
            <Download size={14} />
          </button>
        )}
        <button aria-label="Favorite" onClick={() => void toggleFavorite(track)}
          className={`p-1 transition ${track.isFavorite ? "text-fuchsia-400" : "text-white/35 opacity-0 group-hover:opacity-100 hover:text-white"}`}>
          <Heart size={15} fill={track.isFavorite ? "currentColor" : "none"} />
        </button>
        <span className="hidden sm:block text-[12.5px] text-white/50 tabular-nums w-12 text-right">
          {track.durationMs ? fmtDuration(track.durationMs) : ""}
        </span>
        <button aria-label="Track options" onClick={openTrackPopup}
          className="p-1 text-white/40 hover:text-white transition"><MoreHorizontal size={16} /></button>
      </div>
    </div>
  );
}

export function TrackList({ tracks, name, onRemove, empty, showAlbum = true }: {
  tracks: Track[]; name: string; onRemove?: (t: Track) => void; empty?: string; showAlbum?: boolean;
}) {
  if (!tracks.length) return <p className="text-white/45 text-sm py-10 text-center">{empty ?? "Nothing here yet."}</p>;
  return (
    <div>
      <div className={`hidden md:grid items-center gap-4 px-3 pb-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/45 border-b border-white/[0.08] mb-1
        md:grid-cols-[1.35fr_1fr_auto] ${showAlbum ? "lg:grid-cols-[1.35fr_1fr_0.9fr_auto]" : ""}`}>
        <span>Title</span>
        <span>Artist</span>
        {showAlbum && <span className="hidden lg:block">Album</span>}
        <span className="text-right pr-7">Time</span>
      </div>
      {tracks.map((t, i) => (
        <TrackRow key={t.id} track={t} index={i} context={tracks} contextName={name} showAlbum={showAlbum}
          onRemove={onRemove ? () => onRemove(t) : undefined} />
      ))}
    </div>
  );
}

/** Row for a not-yet-saved online search result (supports full right-click menu). */
export function OnlineRow({ item }: { item: OnlineTrack; all?: OnlineTrack[] }) {
  const player = usePlayer();
  const { refresh } = useLibrary();
  const toast = useUi((s) => s.showToast);
  const openMenu = useUi((s) => s.openContextMenu);
  const [busy, setBusy] = useState(false);

  const play = async () => {
    setBusy(true);
    try {
      const me = await api.saveOnlineTrack(item);
      await player.playTrack(me, undefined, "");
    } catch (e) { toast(String(e)); } finally { setBusy(false); }
  };

  const act = async (fn: (t: Track) => Promise<unknown> | void, msg: string) => {
    try { const t = await api.saveOnlineTrack(item); await fn(t); await refresh(); toast(msg); } catch (e) { toast(String(e)); }
  };

  const openOnlinePopup = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openMenu({ x: e.clientX, y: e.clientY, kind: "online", onlineItem: item });
  };

  return (
    <div
      onContextMenu={openOnlinePopup}
      className="group grid grid-cols-[1fr_auto] md:grid-cols-[1.35fr_1fr_auto] items-center gap-4 px-3 py-2.5 border-b border-white/[0.06] rounded-lg hover:bg-white/[0.05] transition"
    >
      <div className="flex items-center gap-3 min-w-0 cursor-pointer" onClick={play}>
        <Artwork src={item.artworkUrl} size={36} className="rounded-lg" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13.5px] font-medium text-white/95">{item.title}</div>
          <div className="md:hidden truncate text-xs text-white/50">{item.artist}</div>
        </div>
      </div>
      <div className="hidden md:block truncate text-[13px] text-white/70">{item.artist}{item.album ? ` · ${item.album}` : ""}</div>
      <div className="flex items-center gap-1 text-white/50">
        <span className="hidden sm:block text-[12px] w-11 text-right tabular-nums mr-1">{item.durationMs ? fmtDuration(item.durationMs) : ""}</span>
        <button aria-label="Play" disabled={busy} onClick={play} className="p-1.5 rounded-full hover:bg-white/10 hover:text-white transition"><Play size={15} /></button>
        <button aria-label="Start queue from track" onClick={() => act(async (t) => { await player.startSmartFlow(t); useUi.setState({ rightPanel: "queue" }); }, `Started queue from “${item.title}”`)}
          className="p-1.5 rounded-full hover:bg-white/10 text-fuchsia-300/80 hover:text-fuchsia-200 transition"><Sparkles size={15} /></button>
        <button aria-label="Add to queue" onClick={() => act((t) => player.addToQueue(t), "Added to queue")} className="p-1.5 rounded-full hover:bg-white/10 hover:text-white transition"><ListPlus size={15} /></button>
        <button aria-label="Save to library" onClick={() => act((t) => api.addToLibrary(t.id), "Saved to library")} className="p-1.5 rounded-full hover:bg-white/10 hover:text-white transition"><Library size={15} /></button>
        {isTauri() ? (
          <button aria-label="Download with lyrics" title="Download with lyrics" onClick={() => act((t) => api.downloadTracks([t.id]), "Download started")} className="p-1.5 rounded-full hover:bg-white/10 hover:text-white transition"><Download size={15} /></button>
        ) : (
          <button
            aria-label="Download MP3"
            title="Download MP3"
            onClick={async () => {
              try {
                const t = await api.saveOnlineTrack(item);
                await useWebDownloads.getState().downloadTrackMp3(t);
              } catch (e) { toast(String(e)); }
            }}
            className="p-1.5 rounded-full hover:bg-white/10 hover:text-fuchsia-300 transition"
          >
            <Download size={15} />
          </button>
        )}
        <button aria-label="More options" onClick={openOnlinePopup} className="p-1.5 rounded-full hover:bg-white/10 hover:text-white transition"><MoreHorizontal size={15} /></button>
      </div>
    </div>
  );
}
