import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ArrowDownToLine, BarChart3, ChevronLeft, ChevronRight, Clock, Compass, Copy, Heart, Link2, ListMusic, Maximize2, Minimize2, Minus, Music, Plus, Search, Settings, Sparkles, Square, Wifi, WifiOff, X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { YT_QUALITY_OPTIONS, type YtQuality } from "../audio/WebYouTubeEngine";
import { isUrl } from "../lib/format";
import { isTauri } from "../lib/platform";
import { useAuth } from "../store/useAuth";
import { useLibrary } from "../store/useLibrary";
import { usePlayer } from "../store/usePlayer";
import { useSettings } from "../store/useSettings";
import { useUi, type View } from "../store/useUi";
import { LyricsView } from "./LyricsView";
import { PwaInstallButton } from "./PwaInstallButton";
import { QueueView } from "./QueueView";
import { useIsMobile } from "./common";

function NavItem({ icon, label, view, param }: { icon: ReactNode; label: string; view: View; param?: string }) {
  const { view: v, param: p, go } = useUi();
  const active = v === view && (param === undefined || p === param);
  return (
    <button onClick={() => go(view, param ?? null)}
      className={`group flex items-center gap-3.5 px-3 py-2 rounded-xl w-full text-left text-[13.5px] transition ${
        active ? "text-white font-semibold bg-white/[0.08]" : "text-white/65 hover:text-white hover:bg-white/[0.04]"
      }`}>
      <span className={active ? "text-white" : "text-white/60 group-hover:text-white"}>{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  );
}

export function Sidebar() {
  const { playlists } = useLibrary();
  const auth = useAuth();
  const { go, openImport, openCreatePlaylist, view, param } = useUi();
  const displayName = auth.account
    ? (auth.account.isGuest ? "Guest" : auth.account.displayName || auth.account.username)
    : "Sign in";
  const statusLabel = auth.account?.syncToken ? "CLOUD SYNC" : auth.account?.isGuest ? "GUEST" : auth.account ? "PERSONAL" : "LOCAL";

  return (
    <aside className="w-[232px] shrink-0 glass-sidebar border-r border-white/[0.06] flex flex-col px-3.5 py-4 min-h-0">
      {/* Top User Profile Header + Settings Gear (matches reference image) */}
      <div className="flex items-center gap-3 px-1.5 mb-6" data-tauri-drag-region>
        <button onClick={() => useUi.setState({ accountOpen: true })} className="flex items-center gap-3 min-w-0 flex-1 text-left group">
          <div className="w-10 h-10 rounded-full bg-gradient-to-tr from-indigo-500 via-fuchsia-500 to-rose-400 p-[2px] shrink-0 shadow-md shadow-fuchsia-500/20 overflow-hidden">
            {auth.account?.avatarUrl ? (
              <img src={auth.account.avatarUrl} alt="" className="w-full h-full rounded-full object-cover" />
            ) : (
              <div className="w-full h-full rounded-full bg-[#121633] flex items-center justify-center text-sm font-bold text-white uppercase">
                {displayName.slice(0, 1)}
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13.5px] font-bold text-white truncate group-hover:text-fuchsia-200 transition">{displayName}</div>
            <div className="text-[10px] tracking-[0.12em] uppercase text-white/45 font-semibold">{statusLabel}</div>
          </div>
        </button>
        <button aria-label="Settings" onClick={() => go("settings")}
          className={`p-1.5 rounded-full transition ${view === "settings" ? "text-white bg-white/15" : "text-white/55 hover:text-white hover:bg-white/10"}`}>
          <Settings size={17} />
        </button>
      </div>

      {/* Primary Navigation */}
      <div className="space-y-0.5">
        <NavItem icon={<Heart size={16} />} label="Made For You" view="home" />
        <NavItem icon={<Compass size={16} />} label="Browse" view="search" />
        <NavItem icon={<Clock size={16} />} label="Recent" view="recent" />
        <NavItem icon={<Music size={16} />} label="Songs" view="library" />
        <NavItem icon={<ArrowDownToLine size={16} />} label="Downloads" view="downloads" />
        <NavItem icon={<BarChart3 size={16} />} label="Stats" view="stats" />
      </div>

      {/* Playlists Section */}
      <div className="mt-7 flex items-center justify-between px-3 mb-2">
        <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-white/40">Playlists</span>
        <div className="flex items-center gap-1">
          <button aria-label="Import link" onClick={() => openImport()}
            className="p-1 rounded-md text-white/45 hover:text-white hover:bg-white/10 transition"><Link2 size={14} /></button>
          <button aria-label="New playlist" onClick={() => openCreatePlaylist()}
            className="p-1 rounded-md text-white/45 hover:text-white hover:bg-white/10 transition"><Plus size={15} /></button>
        </div>
      </div>

      <div className="overflow-y-auto flex-1 space-y-0.5 px-1">
        <button onClick={() => go("liked")}
          className={`flex items-center justify-between px-2.5 py-1.5 w-full rounded-lg text-[13px] transition ${
            view === "liked" ? "text-white font-semibold bg-white/[0.08]" : "text-white/65 hover:text-white hover:bg-white/[0.04]"
          }`}>
          <span className="truncate">Liked</span>
        </button>
        <button onClick={() => go("mostPlayed")}
          className={`flex items-center justify-between px-2.5 py-1.5 w-full rounded-lg text-[13px] transition ${
            view === "mostPlayed" ? "text-white font-semibold bg-white/[0.08]" : "text-white/65 hover:text-white hover:bg-white/[0.04]"
          }`}>
          <span className="truncate">Most Played</span>
        </button>
        {playlists.map((p) => (
          <button key={p.id} onClick={() => go("playlist", p.id)}
            className={`flex items-center justify-between gap-2 px-2.5 py-1.5 w-full rounded-lg text-[13px] text-left transition ${
              view === "playlist" && param === p.id ? "text-white font-semibold bg-white/[0.08]" : "text-white/65 hover:text-white hover:bg-white/[0.04]"
            }`}>
            <span className="truncate">{p.name}</span>
          </button>
        ))}
      </div>

      {/* Credits & Legal Footer */}
      <div className="mt-3 pt-3 px-2.5 border-t border-white/[0.06] text-[10.5px] leading-relaxed text-white/40 shrink-0">
        <div>© 2026 Nyxorix</div>
        <div className="text-white/55 font-medium">Made with love by P4TR1CK</div>
        <div className="flex items-center gap-1.5 mt-1 text-[10px] text-white/35">
          <button onClick={() => useUi.getState().openLegal("terms")} className="hover:text-white transition">Terms</button>
          <span>·</span>
          <button onClick={() => useUi.getState().openLegal("privacy")} className="hover:text-white transition">Privacy</button>
          <span>·</span>
          <button onClick={() => useUi.getState().openLegal("license")} className="hover:text-white transition">License</button>
        </div>
      </div>
    </aside>
  );
}

export function TopBar() {
  const ui = useUi();
  const mobile = useIsMobile();
  const { offlineMode, set } = useSettings();
  const [maximized, setMaximized] = useState(false);

  const desktopNative = !mobile && isTauri();

  useEffect(() => {
    if (!desktopNative) return;
    const win = getCurrentWindow();
    void win.isMaximized().then(setMaximized).catch(() => {});
    const onResize = () => void win.isMaximized().then(setMaximized).catch(() => {});
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [desktopNative]);

  const onSearchChange = (val: string) => {
    ui.setSearchQuery(val);
    if (ui.view !== "search" && val.trim()) ui.go("search");
  };

  return (
    <div
      data-tauri-drag-region
      onDoubleClick={(e) => {
        if (!desktopNative || (e.target as HTMLElement).closest("button, input")) return;
        void getCurrentWindow().toggleMaximize();
      }}
      className="h-14 shrink-0 flex items-center gap-3 px-4 md:px-6 sticky top-0 z-20"
    >
      {/* Navigation chevrons */}
      <div className="flex items-center gap-1 shrink-0">
        <button aria-label="Back" onClick={ui.goBack} disabled={!ui.back.length}
          className="w-7 h-7 rounded-full hover:bg-white/10 disabled:opacity-25 flex items-center justify-center text-white/75 transition"><ChevronLeft size={16} /></button>
        <button aria-label="Forward" onClick={ui.goForward} disabled={!ui.forward.length}
          className="w-7 h-7 rounded-full hover:bg-white/10 disabled:opacity-25 flex items-center justify-center text-white/75 transition"><ChevronRight size={16} /></button>
      </div>

      {/* Inline Global Search Bar (matches reference image) */}
      <div className="flex items-center gap-2.5 flex-1 max-w-xl bg-white/[0.04] hover:bg-white/[0.06] focus-within:bg-white/[0.08] border border-white/[0.06] focus-within:border-white/20 rounded-full px-3.5 py-1.5 transition">
        <Search size={15} className="text-white/45 shrink-0" />
        <input
          value={ui.searchQuery}
          onChange={(e) => onSearchChange(e.target.value)}
          onFocus={() => { if (ui.view !== "search" && ui.searchQuery.trim()) ui.go("search"); }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && isUrl(ui.searchQuery)) {
              ui.openImport(ui.searchQuery.trim());
            } else if (e.key === "Enter" && ui.view !== "search") {
              ui.go("search");
            }
          }}
          placeholder="Search songs, artists, albums, playlists and more..."
          className="bg-transparent w-full text-[13px] text-white placeholder:text-white/40 outline-none select-text"
        />
        {ui.searchQuery && (
          <button aria-label="Clear search" onClick={() => ui.setSearchQuery("")} className="text-white/40 hover:text-white"><X size={14} /></button>
        )}
      </div>

      {/* Drag spacer */}
      <div className="flex-1 h-full" data-tauri-drag-region />

      {/* One-click Installable PWA button on Web */}
      <PwaInstallButton />

      {/* Online/Offline toggle */}
      <button onClick={() => set({ offlineMode: !offlineMode })}
        className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
          offlineMode ? "bg-amber-400/20 text-amber-200 border border-amber-400/30" : "bg-white/[0.06] text-white/60 hover:text-white"
        }`}>
        {offlineMode ? <WifiOff size={12} /> : <Wifi size={12} />}
        <span className="hidden sm:inline">{offlineMode ? "Offline" : "Online"}</span>
      </button>

      {/* Borderless Window Controls (Hide / Resize / Close) on Desktop Native App only */}
      {desktopNative && (
        <div className="flex items-center gap-1 ml-1 pl-2 border-l border-white/10">
          <button aria-label="Minimize" onClick={() => void getCurrentWindow().minimize()}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-white/65 hover:text-white hover:bg-white/10 transition">
            <Minus size={15} />
          </button>
          <button aria-label="Maximize or Restore" onClick={() => void getCurrentWindow().toggleMaximize()}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-white/65 hover:text-white hover:bg-white/10 transition">
            {maximized ? <Copy size={13} /> : <Square size={12} />}
          </button>
          <button aria-label="Close" onClick={() => void getCurrentWindow().close()}
            className="w-8 h-8 rounded-lg flex items-center justify-center text-white/65 hover:text-white hover:bg-rose-500/80 transition">
            <X size={15} />
          </button>
        </div>
      )}
    </div>
  );
}

export function BottomNav() {
  const { view, go } = useUi();
  const item = (v: View, icon: ReactNode, label: string) => (
    <button onClick={() => go(v)} className={`flex-1 flex flex-col items-center gap-0.5 py-2 text-[10px] ${view === v ? "text-white font-semibold" : "text-white/50"}`}>{icon}{label}</button>
  );
  return (
    <nav className="flex bg-[#090c1f]/95 backdrop-blur-xl border-t border-white/[0.06] pb-[env(safe-area-inset-bottom)]">
      {item("home", <Heart size={20} />, "For You")}
      {item("search", <Compass size={20} />, "Browse")}
      {item("library", <Music size={20} />, "Songs")}
      {item("downloads", <ArrowDownToLine size={20} />, "Offline")}
      {item("settings", <Settings size={20} />, "Settings")}
    </nav>
  );
}

export function RightPanel() {
  const { rightPanel, setRight, ytMinimized, setYtMinimized, ytQuality, setYtQuality } = useUi();
  const curYtId = usePlayer((s) => s.current?.youtubeId ?? null);
  if (!rightPanel) return null;
  const webMode = !isTauri();
  return (
    <aside className="w-[360px] shrink-0 glass-sidebar border-l border-white/[0.06] p-4 flex flex-col min-h-0">
      <div className="flex items-center justify-between mb-3 shrink-0">
        <div className="flex gap-1 bg-white/[0.05] p-1 rounded-full">
          {(["lyrics", "queue"] as const).map((t) => (
            <button key={t} onClick={() => useUi.setState({ rightPanel: t })}
              className={`px-3.5 py-1 rounded-full text-xs font-semibold capitalize transition flex items-center gap-1.5 ${
                rightPanel === t ? "bg-white/15 text-white shadow" : "text-white/55 hover:text-white"
              }`}>
              {t === "queue" ? <><Sparkles size={13} />Queue</> : <><ListMusic size={13} />Lyrics</>}
            </button>
          ))}
        </div>
        <button aria-label="Close panel" onClick={() => setRight(rightPanel)} className="p-1.5 rounded-full text-white/50 hover:text-white hover:bg-white/10 transition"><X size={16} /></button>
      </div>

      {/* Official YouTube IFrame Player slot on Web (144p default, minimizable into persistent Mini-Player for YouTube ToS) */}
      {webMode && (
        ytMinimized ? (
          <div className="mb-3 shrink-0 h-8 px-2.5 rounded-xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="w-1.5 h-1.5 rounded-full bg-fuchsia-400 animate-pulse shrink-0" />
              <span className="text-[11px] font-medium text-white/65 truncate">Mini-Player active</span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <select
                aria-label="Video quality"
                value={ytQuality}
                onChange={(e) => setYtQuality(e.target.value as YtQuality)}
                className="bg-white/10 hover:bg-white/15 text-[10.5px] font-semibold text-fuchsia-200 rounded-md px-1.5 py-0.5 border border-white/10 focus:outline-none cursor-pointer"
              >
                {YT_QUALITY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value} className="bg-[#0e122b] text-white">
                    {o.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                title="Expand video in panel"
                onClick={() => setYtMinimized(false)}
                className="p-1 rounded-md text-white/60 hover:text-white hover:bg-white/10 transition"
              >
                <Maximize2 size={12} />
              </button>
            </div>
          </div>
        ) : (
          <div className="mb-3.5 shrink-0">
            <div className="flex items-center justify-between px-1 mb-1.5 gap-2">
              <span className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-white/50 truncate">
                Now Playing Video
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <select
                  aria-label="Video quality"
                  value={ytQuality}
                  onChange={(e) => setYtQuality(e.target.value as YtQuality)}
                  className="bg-white/[0.08] hover:bg-white/[0.14] text-[10.5px] font-semibold text-fuchsia-200 rounded-md px-1.5 py-0.5 border border-white/10 focus:outline-none cursor-pointer"
                >
                  {YT_QUALITY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value} className="bg-[#0e122b] text-white">
                      {o.label}
                    </option>
                  ))}
                </select>
                {curYtId && (
                  <a
                    href={`https://www.youtube.com/watch?v=${encodeURIComponent(curYtId)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[10.5px] font-semibold text-white/45 hover:text-white transition"
                  >
                    YouTube ↗
                  </a>
                )}
                <button
                  type="button"
                  title="Minimize to floating Mini-Player"
                  onClick={() => setYtMinimized(true)}
                  className="p-1 rounded-md text-white/50 hover:text-white hover:bg-white/10 transition"
                >
                  <Minimize2 size={12} />
                </button>
              </div>
            </div>
            <div
              id="nyxorix-yt-slot"
              className="w-full h-[200px] rounded-2xl bg-black/50 border border-white/12 overflow-hidden relative flex items-center justify-center"
            >
              {!curYtId && (
                <span className="text-xs text-white/35">Pick any song to play via YouTube (144p default)</span>
              )}
            </div>
          </div>
        )
      )}

      <div className="flex-1 min-h-0">{rightPanel === "lyrics" ? <LyricsView /> : <QueueView />}</div>
    </aside>
  );
}
