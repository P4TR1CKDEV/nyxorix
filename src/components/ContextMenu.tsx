import {
  Check, ChevronRight, Download, Heart, Library, ListEnd, ListPlus, MonitorSpeaker, Moon, Pause, Play, Plus, Trash2,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { scheduleCloudSync } from "../lib/cloudSync";
import { isTauri } from "../lib/platform";
import { api } from "../lib/tauri";
import { useDevices } from "../store/useDevices";
import { useLibrary } from "../store/useLibrary";
import { usePlayer } from "../store/usePlayer";
import { useUi } from "../store/useUi";
import { useWebDownloads } from "../store/useWebDownloads";
import type { Track } from "../types/music";

const SLEEP_OPTIONS: { label: string; value: "off" | "track" | number }[] = [
  { label: "Off", value: "off" },
  { label: "15 minutes", value: 15 },
  { label: "30 minutes", value: 30 },
  { label: "45 minutes", value: 45 },
  { label: "60 minutes", value: 60 },
  { label: "End of track", value: "track" },
];

type SubKind = "playlists" | "sleep" | null;

export function ContextMenu() {
  const menu = useUi((s) => s.contextMenu);
  const close = useUi((s) => s.closeContextMenu);
  const toast = useUi((s) => s.showToast);
  const { playlists, tracks, refresh, toggleFavorite, downloads } = useLibrary();
  const player = usePlayer();
  const { others, sendCommand } = useDevices();

  const [hoveredSub, setHoveredSub] = useState<SubKind>(null);
  const [subTopOffset, setSubTopOffset] = useState(0);
  const closeSubTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const subRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0, width: 240 });
  const [subPos, setSubPos] = useState({ left: 0, top: 0 });

  useEffect(() => {
    setHoveredSub(null);
    return () => { if (closeSubTimer.current) clearTimeout(closeSubTimer.current); };
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu) return;
    const w = mainRef.current?.offsetWidth ?? 240;
    const h = mainRef.current?.offsetHeight ?? 320;
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - w - 10));
    const top = Math.max(8, Math.min(menu.y, window.innerHeight - h - 10));
    setPos({ left, top, width: w });
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu || !hoveredSub) return;
    const sw = subRef.current?.offsetWidth ?? 216;
    const sh = subRef.current?.offsetHeight ?? 230;
    // Open to the right if space allows, otherwise flip cleanly to the left
    const openRight = pos.left + pos.width + sw + 10 <= window.innerWidth;
    const left = openRight ? pos.left + pos.width + 4 : Math.max(8, pos.left - sw - 4);
    const rawTop = pos.top + subTopOffset;
    const top = Math.max(8, Math.min(rawTop, window.innerHeight - sh - 10));
    setSubPos({ left, top });
  }, [menu, hoveredSub, pos, subTopOffset, playlists.length]);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    const onScroll = () => close();
    window.addEventListener("keydown", onKey);
    window.addEventListener("wheel", onScroll, { passive: true });
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("wheel", onScroll);
    };
  }, [menu, close]);

  if (!menu) return null;

  const ensureTrack = async (): Promise<Track | null> => {
    if (menu.track) return menu.track;
    if (menu.onlineItem) return api.saveOnlineTrack(menu.onlineItem);
    return null;
  };

  const run = async (fn: () => Promise<unknown> | void, msg?: string) => {
    close();
    try { await fn(); if (msg) toast(msg); } catch (e) { toast(String(e)); }
  };

  const openFlyout = (kind: SubKind, e: React.MouseEvent<HTMLElement>) => {
    if (closeSubTimer.current) { clearTimeout(closeSubTimer.current); closeSubTimer.current = null; }
    if (kind && mainRef.current) {
      const rect = e.currentTarget.getBoundingClientRect();
      const parentRect = mainRef.current.getBoundingClientRect();
      setSubTopOffset(Math.max(0, rect.top - parentRect.top - 6));
    }
    setHoveredSub(kind);
  };

  const scheduleCloseFlyout = () => {
    if (closeSubTimer.current) clearTimeout(closeSubTimer.current);
    closeSubTimer.current = setTimeout(() => setHoveredSub(null), 160);
  };

  const keepFlyoutOpen = () => {
    if (closeSubTimer.current) { clearTimeout(closeSubTimer.current); closeSubTimer.current = null; }
  };

  const track = menu.track;
  const liveTrack = track ? (tracks.find((x) => x.id === track.id) ?? track) : null;
  const isFav = liveTrack?.isFavorite ?? false;
  const isCur = track ? player.current?.id === track.id : false;
  const titleText = track?.title ?? menu.onlineItem?.title ?? "";
  const artistText = track?.artist ?? menu.onlineItem?.artist ?? "";
  const native = isTauri();

  const item = "w-full text-left px-3.5 py-2 text-[13px] text-white/85 hover:text-white hover:bg-white/10 flex items-center gap-2.5 transition";

  // Direct Sleep Timer popup (e.g. clicking the Moon button on PlayerBar)
  if (menu.kind === "sleep") {
    return (
      <>
        <div className="fixed inset-0 z-[70]" onClick={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
        <div
          ref={mainRef}
          style={{ left: pos.left, top: pos.top }}
          className="fixed z-[75] w-56 bg-[#121633]/96 backdrop-blur-2xl rounded-2xl shadow-2xl shadow-black/60 border border-white/15 py-1.5 overflow-hidden"
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div className="px-3.5 py-2 text-xs font-bold text-white/80 border-b border-white/[0.08] flex items-center justify-between">
            <span className="flex items-center gap-1.5"><Moon size={13} className="text-fuchsia-400" />Sleep Timer</span>
            {player.sleepEndsAt && (
              <span className="text-[10px] text-fuchsia-300 font-normal">
                {new Date(player.sleepEndsAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
          </div>
          {SLEEP_OPTIONS.map((opt) => {
            const active = player.sleepMode === opt.value;
            return (
              <button key={String(opt.value)} className={item} onClick={() => run(() => player.setSleep(opt.value),
                opt.value === "off" ? "Sleep timer off" : `Sleep timer: ${opt.label}`)}>
                <span className="flex-1">{opt.label}</span>
                {active && <Check size={14} className="text-fuchsia-400" />}
              </button>
            );
          })}
        </div>
      </>
    );
  }

  return (
    <>
      <div className="fixed inset-0 z-[70]" onClick={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />

      {/* Main Context Menu */}
      <div
        ref={mainRef}
        style={{ left: pos.left, top: pos.top }}
        className="fixed z-[75] w-60 bg-[#121633]/96 backdrop-blur-2xl rounded-2xl shadow-2xl shadow-black/60 border border-white/15 py-1.5 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.preventDefault()}
      >
        {titleText && (
          <div className="px-3.5 py-2 border-b border-white/[0.08] mb-1" onMouseEnter={scheduleCloseFlyout}>
            <div className="text-xs font-bold text-white truncate">{titleText}</div>
            {artistText && <div className="text-[11px] text-white/45 truncate">{artistText}</div>}
          </div>
        )}

        <button className={item} onMouseEnter={scheduleCloseFlyout} onClick={() => run(async () => {
          if (isCur) { player.togglePlay(); return; }
          const t = await ensureTrack();
          if (t) await player.playTrack(t, menu.context, menu.contextName);
        })}>
          {isCur && player.playing ? <Pause size={14} /> : <Play size={14} />}
          {isCur && player.playing ? "Pause" : "Play"}
        </button>

        <button className={item} onMouseEnter={scheduleCloseFlyout} onClick={() => run(async () => {
          const t = await ensureTrack();
          if (t) player.playNext(t);
        }, "Playing next")}>
          <ListEnd size={14} />Play next
        </button>

        <button className={item} onMouseEnter={scheduleCloseFlyout} onClick={() => run(async () => {
          const t = await ensureTrack();
          if (t) player.addToQueue(t);
        }, "Added to queue")}>
          <ListPlus size={14} />Add to queue
        </button>

        <button className={item} onMouseEnter={scheduleCloseFlyout} onClick={() => run(async () => {
          const t = await ensureTrack();
          if (!t) return;
          if (liveTrack) await toggleFavorite(liveTrack);
          else { await api.setFavorite(t.id, true); await refresh(); }
        }, isFav ? "Removed from Favorites" : "Added to Favorites")}>
          <Heart size={14} className={isFav ? "text-fuchsia-400" : ""} fill={isFav ? "currentColor" : "none"} />
          {isFav ? "Remove from Favorites" : "Add to Favorites"}
        </button>

        {/* Hover Flyout Trigger: Add to playlist */}
        <button
          className={`${item} ${hoveredSub === "playlists" ? "bg-white/10 text-white" : ""}`}
          onMouseEnter={(e) => openFlyout("playlists", e)}
          onMouseLeave={scheduleCloseFlyout}
          onClick={(e) => openFlyout("playlists", e)}
        >
          <Plus size={14} /><span className="flex-1">Add to playlist</span><ChevronRight size={13} className="text-white/45" />
        </button>

        {(!liveTrack || !liveTrack.inLibrary) && (
          <button className={item} onMouseEnter={scheduleCloseFlyout} onClick={() => run(async () => {
            const t = await ensureTrack();
            if (t) { await api.addToLibrary(t.id); await refresh(); }
          }, "Saved to library")}>
            <Library size={14} />Save to library
          </button>
        )}

        {native ? (
          <button
            className={item}
            onMouseEnter={scheduleCloseFlyout}
            disabled={liveTrack ? downloads[liveTrack.id]?.stage === "downloading" : false}
            onClick={() => run(async () => {
              const t = await ensureTrack();
              if (t) await api.downloadTracks([t.id]);
            }, "Download started")}
          >
            <Download size={14} />Download with lyrics
          </button>
        ) : (
          <button
            className={item}
            onMouseEnter={scheduleCloseFlyout}
            onClick={() => run(async () => {
              const t = await ensureTrack();
              if (t) await useWebDownloads.getState().downloadTrackMp3(t);
            })}
          >
            <Download size={14} className="text-fuchsia-300" />Download MP3
          </button>
        )}

        {others.length > 0 && (
          <div className="border-t border-white/[0.08] my-1 pt-1" onMouseEnter={scheduleCloseFlyout}>
            {others.slice(0, 2).map((dev) => (
              <button key={dev.deviceId} className={item} onClick={() => run(async () => {
                const t = await ensureTrack();
                if (t) await sendCommand(dev.deviceId, { action: "play_track", track: t });
              }, `Sent to ${dev.deviceName}`)}>
                <MonitorSpeaker size={14} className="text-cyan-300" />
                <span className="truncate">Play on {dev.deviceName}</span>
              </button>
            ))}
          </div>
        )}

        {/* Hover Flyout Trigger: Sleep timer */}
        <div className="border-t border-white/[0.08] my-1 pt-1">
          <button
            className={`${item} ${hoveredSub === "sleep" ? "bg-white/10 text-white" : ""}`}
            onMouseEnter={(e) => openFlyout("sleep", e)}
            onMouseLeave={scheduleCloseFlyout}
            onClick={(e) => openFlyout("sleep", e)}
          >
            <Moon size={14} className={player.sleepMode !== "off" ? "text-fuchsia-400" : ""} />
            <span className="flex-1">Sleep timer</span>
            <span className="text-[11px] text-white/45">
              {player.sleepMode === "off" ? "" : player.sleepMode === "track" ? "End" : `${player.sleepMode}m`}
            </span>
            <ChevronRight size={13} className="text-white/45" />
          </button>
        </div>

        {menu.onRemove && (
          <div className="border-t border-white/[0.08] mt-1 pt-1" onMouseEnter={scheduleCloseFlyout}>
            <button className={`${item} text-rose-300 hover:text-rose-200`} onClick={() => run(menu.onRemove!)}>
              <Trash2 size={14} />{menu.removeLabel ?? "Remove"}
            </button>
          </div>
        )}
      </div>

      {/* Cascading Side Flyout Submenu (opens automatically on hover right next to the menu!) */}
      {hoveredSub && (
        <div
          ref={subRef}
          style={{ left: subPos.left, top: subPos.top }}
          onMouseEnter={keepFlyoutOpen}
          onMouseLeave={scheduleCloseFlyout}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
          className="fixed z-[76] w-56 bg-[#121633]/98 backdrop-blur-2xl rounded-2xl shadow-2xl shadow-black/70 border border-white/15 py-1.5 overflow-hidden"
        >
          {hoveredSub === "playlists" && (
            <div className="max-h-72 overflow-y-auto">
              <button className={item} onClick={() => run(async () => {
                const t = await ensureTrack();
                useUi.getState().openCreatePlaylist(t?.id);
              })}>
                <Plus size={14} className="text-fuchsia-400" />New playlist…
              </button>
              {playlists.length > 0 && <div className="border-t border-white/[0.08] my-1" />}
              {playlists.map((p) => (
                <button key={p.id} className={item} onClick={() => run(async () => {
                  const t = await ensureTrack();
                  if (t) { await api.addToPlaylist(p.id, [t.id]); await refresh(); scheduleCloudSync(() => void refresh()); }
                }, `Added to “${p.name}”`)}>
                  <span className="truncate">{p.name}</span>
                </button>
              ))}
              {!playlists.length && <p className="px-3.5 py-2 text-xs text-white/40">No playlists yet.</p>}
            </div>
          )}

          {hoveredSub === "sleep" && (
            <div>
              {SLEEP_OPTIONS.map((opt) => {
                const active = player.sleepMode === opt.value;
                return (
                  <button key={String(opt.value)} className={item} onClick={() => run(() => player.setSleep(opt.value),
                    opt.value === "off" ? "Sleep timer off" : `Sleep timer: ${opt.label}`)}>
                    <span className="flex-1">{opt.label}</span>
                    {active && <Check size={14} className="text-fuchsia-400" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </>
  );
}
