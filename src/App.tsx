import { ArrowRightLeft, MonitorSpeaker, Pause, SkipForward, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import { AccountModal } from "./components/AccountModal";
import { ContextMenu } from "./components/ContextMenu";
import { EqualizerModal } from "./components/EqualizerModal";
import { ImportModal } from "./components/ImportModal";
import { BottomNav, RightPanel, Sidebar, TopBar } from "./components/Layout";
import { LegalModal } from "./components/LegalModal";
import { useMiniPlayerBridge, WebMiniPlayerPortal } from "./components/MiniPlayer";
import { FullScreenPlayer, PlayerBar } from "./components/PlayerBar";
import { PlaylistModal } from "./components/PlaylistModal";
import { UpdateModal } from "./components/UpdateModal";
import { WebDownloadToast } from "./components/WebDownloadToast";
import { YouTubeStage } from "./components/YouTubeStage";
import { useIsMobile } from "./components/common";
import { extractColor } from "./lib/colorExtract";
import { isTauri } from "./lib/platform";
import { initRuntimeSupabaseConfig } from "./lib/supabase";
import { checkForAppUpdate, type UpdateManifest } from "./lib/updater";
import { useAuth } from "./store/useAuth";
import { useDevices } from "./store/useDevices";
import { useLibrary } from "./store/useLibrary";
import { usePlayer } from "./store/usePlayer";
import { useSettings } from "./store/useSettings";
import { useUi } from "./store/useUi";
import { HomeView, SearchView } from "./views/HomeSearch";
import { DownloadsView, LibraryView, PlaylistView, SettingsView, SmartView, StatsView } from "./views/Views";

function Main() {
  const { view, param } = useUi();
  switch (view) {
    case "home": return <HomeView />;
    case "search": return <SearchView />;
    case "library": return <LibraryView />;
    case "downloads": return <DownloadsView />;
    case "stats": return <StatsView />;
    case "settings": return <SettingsView />;
    case "playlist": return <PlaylistView id={param ?? ""} />;
    case "liked": return <SmartView kind="liked" />;
    case "mostPlayed": return <SmartView kind="mostPlayed" />;
    case "recent": return <SmartView kind="recent" />;
  }
}

export default function App() {
  const mobile = useIsMobile();
  const ui = useUi();
  const player = usePlayer();
  const auth = useAuth();
  const library = useLibrary();
  const devices = useDevices();
  const loadBackend = useSettings((s) => s.loadBackend);
  const art = player.artUrl(player.current);
  const [updateAvailable, setUpdateAvailable] = useState<UpdateManifest | null>(null);
  const nativeDesktop = isTauri() && !/Android/i.test(navigator.userAgent);
  useMiniPlayerBridge();

  useEffect(() => {
    void (async () => {
      await initRuntimeSupabaseConfig();
      await library.init();
      await loadBackend();
      await player.init();
      await auth.load();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-check for desktop updates shortly after launch
  useEffect(() => {
    if (!nativeDesktop) return;
    const onManual = (ev: Event) => {
      const detail = (ev as CustomEvent<UpdateManifest>).detail;
      if (detail) setUpdateAvailable(detail);
    };
    window.addEventListener("auralis-update-found", onManual);
    const t = setTimeout(() => {
      void checkForAppUpdate().then((u) => { if (u) setUpdateAvailable(u); }).catch(() => {});
    }, 3500);
    return () => { clearTimeout(t); window.removeEventListener("auralis-update-found", onManual); };
  }, [nativeDesktop]);

  // Start multi-device live presence & remote control when signed in to a non-guest account
  useEffect(() => {
    if (auth.account && !auth.account.isGuest) {
      devices.start();
      return () => devices.stop();
    }
    devices.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.account?.id, auth.account?.isGuest]);

  // first launch: ask who the user is
  useEffect(() => { if (auth.loaded && !auth.account) useUi.setState({ accountOpen: true }); }, [auth.loaded, auth.account]);

  // background cloud sync (tracks, liked songs, playlists & smart taste) every 45 seconds
  useEffect(() => {
    if (!auth.account || auth.account.isGuest) return;
    const run = () => void auth.sync(() => void library.refresh());
    run();
    const h = setInterval(run, 45000);
    return () => clearInterval(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.account?.id, auth.account?.isGuest]);

  // adaptive ambient tint from album art
  useEffect(() => {
    void extractColor(art).then((c) => document.documentElement.style.setProperty("--accent-dynamic", c));
  }, [art]);

  // Native app lockdown: disable browser context menu (while allowing our custom React onContextMenu!), DevTools/refresh/zoom shortcuts
  useEffect(() => {
    const onContext = (e: MouseEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag !== "INPUT" && tag !== "TEXTAREA") e.preventDefault();
    };
    const onDrag = (e: DragEvent) => e.preventDefault();
    const onWheel = (e: WheelEvent) => { if (e.ctrlKey) e.preventDefault(); };
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (
        e.key === "F12" || e.key === "F5" || e.key === "F3" || e.key === "F7" ||
        (e.ctrlKey && e.shiftKey && ["i", "j", "c", "k", "e", "r"].includes(k)) ||
        (e.ctrlKey && ["u", "r", "p", "s", "f", "g", "h", "j", "o", "n", "t", "w", "+", "-", "=", "0"].includes(k)) ||
        (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight"))
      ) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const t = e.target as HTMLElement;
      if (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT") return;
      if (e.code === "Space") { e.preventDefault(); usePlayer.getState().togglePlay(); }
      if (e.code === "ArrowRight" && e.ctrlKey) void usePlayer.getState().next(true);
      if (e.code === "ArrowLeft" && e.ctrlKey) void usePlayer.getState().prev();
    };
    // Bubble phase on contextmenu so track/queue React onContextMenu handlers run first while still blocking native WebView menu
    window.addEventListener("contextmenu", onContext);
    window.addEventListener("dragstart", onDrag, { capture: true });
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    window.addEventListener("keydown", onKey, { capture: true });
    return () => {
      window.removeEventListener("contextmenu", onContext);
      window.removeEventListener("dragstart", onDrag, { capture: true });
      window.removeEventListener("wheel", onWheel, { capture: true });
      window.removeEventListener("keydown", onKey, { capture: true });
    };
  }, []);

  useEffect(() => {
    if (player.error) ui.showToast(player.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [player.error]);

  const activeOther = devices.activeOther;

  return (
    <div className="h-full flex flex-col aurora-canvas text-white border border-white/[0.08] overflow-hidden">
      <div className="flex-1 min-h-0 flex">
        {!mobile && <Sidebar />}
        <div className="flex-1 min-w-0 flex flex-col min-h-0">
          {!mobile ? <TopBar /> : <div className="pt-[env(safe-area-inset-top)]"><TopBar /></div>}
          <div className="flex-1 min-h-0 flex">
            <main className="flex-1 min-w-0 overflow-y-auto relative">
              <Main />
            </main>
            {!mobile && <RightPanel />}
          </div>
        </div>
      </div>

      {/* Live Multi-Device Remote Listening Bar when another device is playing */}
      {activeOther && activeOther.isPlaying && activeOther.track && (
        <div className="px-4 py-1.5 bg-gradient-to-r from-cyan-500/20 via-indigo-500/20 to-fuchsia-500/20 border-t border-cyan-400/25 flex items-center justify-between gap-3 text-xs backdrop-blur-xl">
          <div className="flex items-center gap-2 min-w-0">
            <MonitorSpeaker size={14} className="text-cyan-300 shrink-0 animate-pulse" />
            <span className="truncate text-white/90">
              <strong className="text-cyan-200">{activeOther.deviceName}</strong> is playing{" "}
              <strong className="text-white">{activeOther.track.title}</strong> — {activeOther.track.artist}
            </span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button onClick={() => void devices.sendCommand(activeOther.deviceId, { action: "pause" }).then(() => ui.showToast(`Stopped ${activeOther.deviceName}`))}
              className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/10 hover:bg-white/20 text-white font-semibold transition">
              <Pause size={11} />Stop
            </button>
            <button onClick={() => void devices.sendCommand(activeOther.deviceId, { action: "next" }).then(() => ui.showToast(`Skipped on ${activeOther.deviceName}`))}
              className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/10 hover:bg-white/20 text-white font-semibold transition">
              <SkipForward size={11} />Change
            </button>
            <button onClick={() => void devices.takeOverFrom(activeOther).then(() => ui.showToast(`Now playing on ${devices.deviceName}`))}
              className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-gradient-to-r from-indigo-500 to-fuchsia-500 text-white font-semibold transition">
              <ArrowRightLeft size={11} />Play here
            </button>
          </div>
        </div>
      )}

      <PlayerBar />
      {mobile && <BottomNav />}
      {!nativeDesktop && <YouTubeStage />}
      {!nativeDesktop && <WebMiniPlayerPortal />}
      {ui.fullscreen && <FullScreenPlayer />}
      {ui.importOpen && <ImportModal />}
      {ui.accountOpen && <AccountModal />}
      {ui.eqOpen && <EqualizerModal />}
      {ui.playlistModal && <PlaylistModal />}
      {ui.legalTab && <LegalModal />}
      {updateAvailable && <UpdateModal update={updateAvailable} onClose={() => setUpdateAvailable(null)} />}
      {!isTauri() && <WebDownloadToast />}
      <ContextMenu />

      {ui.toast && (
        <div className="fixed bottom-24 left-1/2 -translate-x-1/2 z-[80] bg-white/95 text-[#080a1a] text-xs font-semibold px-4 py-2 rounded-full shadow-2xl max-w-[90vw] truncate">
          {ui.toast}
        </div>
      )}
      {player.skipToast && !ui.fullscreen && (
        <button onClick={player.undoSkip}
          className="fixed bottom-24 right-6 z-[80] bg-[#171b3a]/95 border border-white/15 backdrop-blur-xl rounded-full px-4 py-2 text-xs font-medium flex items-center gap-2 shadow-2xl hover:bg-[#222854] transition">
          <Undo2 size={14} />Skipped {player.skipToast.seg.category} — Undo
        </button>
      )}
    </div>
  );
}
