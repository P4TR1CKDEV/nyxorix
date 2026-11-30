import { CloudDownload, Compass, FileArchive, Link2, Play, Shuffle, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { AnnouncementSquare } from "../components/AnnouncementCard";
import { Artwork, Button } from "../components/common";
import { OnlineRow, TrackList } from "../components/TrackRow";
import { isUrl } from "../lib/format";
import { isTauri } from "../lib/platform";
import { api } from "../lib/tauri";
import { useLibrary } from "../store/useLibrary";
import { usePlayer } from "../store/usePlayer";
import { useSettings } from "../store/useSettings";
import { useUi } from "../store/useUi";
import { useWebDownloads } from "../store/useWebDownloads";
import type { OnlineTrack, Track } from "../types/music";

function dayHeadline() {
  const day = new Date().getDay();
  if (day === 0 || day === 6) return "Weekend Smart Flow";
  const h = new Date().getHours();
  if (h < 12) return "Morning Smart Flow";
  if (h < 18) return "Afternoon Smart Flow";
  return "Late Night Smart Flow";
}

export function HomeView() {
  const { playlists, tracks, stats, refreshStats } = useLibrary();
  const { go, openImport, showToast } = useUi();
  const player = usePlayer();
  useEffect(() => { void refreshStats(); }, [refreshStats, tracks.length]);

  // Curated "Made For You" showcase list: recent + top + library deduplicated
  const featuredTracks = useMemo(() => {
    const seen = new Set<string>();
    const out: Track[] = [];
    const push = (list?: Track[]) => {
      for (const t of list ?? []) {
        if (!seen.has(t.id)) { seen.add(t.id); out.push(t); }
      }
    };
    push(stats?.topTracks);
    push(stats?.recent);
    push(tracks);
    return out.slice(0, 30);
  }, [stats?.topTracks, stats?.recent, tracks]);

  const launchFlow = async () => {
    if (!featuredTracks.length) {
      go("search");
      return;
    }
    await player.startSmartFlow(player.current ?? featuredTracks[0]);
    useUi.setState({ rightPanel: "queue" });
    showToast("Smart Flow activated");
  };

  return (
    <div className="px-4 md:px-7 pb-10">
      {/* Top Row: Aurora Mesh Hero Banner + Compact Upper-Right Announcement/Ad Square */}
      <div className="flex items-stretch gap-4 mb-7">
        <section className="aurora-hero relative flex-1 min-w-0 rounded-2xl overflow-hidden min-h-[205px] md:min-h-[212px] px-6 md:px-8 py-6 flex items-end justify-between shadow-2xl shadow-black/45 border border-white/10">
          {/* Subtle vertical editorial glass prism */}
          <div className="pointer-events-none absolute left-[46%] top-6 bottom-6 w-16 md:w-20 bg-white/[0.08] backdrop-blur-md rounded-sm border border-white/[0.07] opacity-75" />

          <div className="relative z-10 min-w-0 pr-4">
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.16em] text-white/80 mb-2">
              <Sparkles size={12} /> Made For You
            </div>
            <h1 className="text-3xl sm:text-4xl md:text-[40px] font-extrabold tracking-tight text-white leading-tight drop-shadow-sm">
              {dayHeadline()}
            </h1>
            <div className="flex items-center gap-3 mt-2 text-sm text-white/90 font-medium flex-wrap">
              <span>{featuredTracks.length} {featuredTracks.length === 1 ? "Song" : "Songs"}</span>
              {featuredTracks.length > 0 && (
                <button
                  aria-label={isTauri() ? "Download all featured songs" : "Download all featured songs as ZIP (.mp3)"}
                  title={isTauri() ? "Download all with lyrics" : "Download ZIP (.mp3)"}
                  onClick={async () => {
                    try {
                      if (isTauri()) {
                        await api.downloadTracks(featuredTracks.map((t) => t.id));
                        showToast(`Downloading ${featuredTracks.length} tracks with lyrics…`);
                      } else {
                        await useWebDownloads.getState().downloadPlaylistZip(dayHeadline(), featuredTracks);
                      }
                    } catch (e) { showToast(String(e)); }
                  }}
                  className="text-white/85 hover:text-white transition"
                >
                  <CloudDownload size={18} />
                </button>
              )}
              {featuredTracks.length > 0 && (
                <button
                  onClick={() => void launchFlow()}
                  className="ml-1 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/25 hover:bg-black/40 border border-white/20 backdrop-blur-md text-xs font-semibold text-white transition"
                >
                  <Sparkles size={12} /> Adaptive Flow
                </button>
              )}
            </div>
          </div>

          {/* Large Frosted Circular Play Button on Right */}
          <button
            aria-label="Play Smart Flow"
            onClick={() => void launchFlow()}
            className="relative z-10 w-16 h-16 md:w-[74px] md:h-[74px] rounded-full bg-black/25 hover:bg-black/40 border border-white/25 backdrop-blur-md flex items-center justify-center shadow-2xl hover:scale-105 active:scale-95 transition shrink-0 self-center"
          >
            <Play size={28} fill="white" className="text-white ml-1" />
          </button>
        </section>

        {/* Compact One-Square Announcement & Ads Slot (middle-up-right) */}
        <AnnouncementSquare />
      </div>

      {/* Main Hairline-Divided Track Table right under Hero (matches reference image) */}
      {featuredTracks.length > 0 ? (
        <div className="mb-10">
          <TrackList tracks={featuredTracks} name="Made For You" />
        </div>
      ) : (
        <div className="glass-card rounded-2xl p-10 text-center mb-8">
          <h2 className="text-xl font-bold mb-2">Your library is ready</h2>
          <p className="text-white/55 text-sm mb-5 max-w-md mx-auto">
            Search any song to stream, import a YouTube / Spotify / Deezer playlist, or scan a local music folder in Settings.
          </p>
          <div className="flex gap-2.5 justify-center flex-wrap">
            <Button onClick={() => go("search")}><Compass size={14} className="inline mr-1.5" />Browse music</Button>
            <Button variant="ghost" onClick={() => openImport()}><Link2 size={14} className="inline mr-1.5" />Import playlist link</Button>
          </div>
        </div>
      )}

      {/* Playlists Quick Shelf */}
      {playlists.length > 0 && (
        <section className="mb-8">
          <h2 className="text-sm font-bold uppercase tracking-[0.14em] text-white/50 mb-3">Your Playlists</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3.5">
            {playlists.slice(0, 10).map((p) => (
              <button key={p.id} onClick={() => go("playlist", p.id)}
                className="glass-card hover:bg-white/[0.08] rounded-xl p-3 text-left transition group">
                <Artwork src={p.coverUrl} size={140} className="mb-2.5 !w-full !h-auto aspect-square rounded-lg" />
                <div className="truncate text-[13.5px] font-semibold text-white group-hover:text-fuchsia-200 transition">{p.name}</div>
                <div className="text-xs text-white/45 mt-0.5">{p.trackIds.length} songs</div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export function SearchView() {
  const { searchQuery: q, setSearchQuery: setQ, openImport, go } = useUi();
  const [online, setOnline] = useState<OnlineTrack[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { tracks, playlists } = useLibrary();
  const offline = useSettings((s) => s.offlineMode);

  const local = useMemo(() => {
    const n = q.trim().toLowerCase();
    return n && !isUrl(n)
      ? tracks.filter((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(n)).slice(0, 30)
      : [];
  }, [q, tracks]);

  useEffect(() => {
    const query = q.trim();
    if (!query || isUrl(query) || offline) { setOnline([]); setErr(null); return; }
    let cancelled = false;
    const h = setTimeout(async () => {
      setBusy(true); setErr(null);
      try {
        // Automatic source selection: try primary catalog first, seamlessly fall back if needed
        let results = await api.searchOnline(query, "youtube").catch(() => [] as OnlineTrack[]);
        if (!results.length) {
          results = await api.searchOnline(query, "deezer");
        }
        if (!cancelled) setOnline(results);
      } catch (e) {
        if (!cancelled) { setErr(String(e)); setOnline([]); }
      } finally {
        if (!cancelled) setBusy(false);
      }
    }, 420);
    return () => { cancelled = true; clearTimeout(h); };
  }, [q, offline]);

  return (
    <div className="px-4 md:px-7 pb-10">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Browse & Search</h1>
          <p className="text-xs text-white/45 mt-0.5">Type in the search bar above or paste a playlist link</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => openImport()}><Link2 size={14} className="inline mr-1.5" />Import link</Button>
        </div>
      </div>

      {isUrl(q) && (
        <div className="glass-card rounded-xl p-4 flex items-center justify-between gap-4 mb-5">
          <div className="text-sm min-w-0">
            <div className="font-semibold text-white">Playlist or track link detected</div>
            <div className="text-white/50 truncate text-xs mt-0.5">{q}</div>
          </div>
          <Button onClick={() => openImport(q.trim())}><Link2 size={14} className="inline mr-1.5" />Open importer</Button>
        </div>
      )}

      {local.length > 0 && (
        <div className="mb-6">
          <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-white/50 mb-3">In your library</h2>
          <TrackList tracks={local} name="Search" />
        </div>
      )}

      {offline && q && <p className="text-amber-300 text-sm py-2">Offline mode — showing library matches only</p>}
      {busy && <p className="text-white/50 text-sm py-6">Searching…</p>}
      {err && <p className="text-rose-400 text-sm py-4">{err}</p>}

      {online.length > 0 && (
        <div className="mt-2">
          <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-white/50 mb-3">
            Results
          </h2>
          {online.map((o, i) => <OnlineRow key={`${o.source}-${o.sourceId}-${i}`} item={o} all={online} />)}
        </div>
      )}

      {!q && (
        <div className="space-y-6 mt-2">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {["Lo-Fi Chill", "Late Night R&B", "Workout Bass", "Acoustic Indie"].map((vibe) => (
              <button key={vibe} onClick={() => setQ(vibe)}
                className="glass-card hover:bg-white/[0.09] rounded-xl p-4 text-left transition group">
                <div className="text-sm font-bold text-white group-hover:text-fuchsia-200">{vibe}</div>
                <div className="text-[11px] text-white/45 mt-1">Explore tracks</div>
              </button>
            ))}
          </div>
          {playlists.length > 0 && (
            <div>
              <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-white/50 mb-3">Jump back into playlists</h2>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {playlists.slice(0, 8).map((p) => (
                  <button key={p.id} onClick={() => go("playlist", p.id)} className="glass-card hover:bg-white/[0.08] rounded-xl p-3 flex items-center gap-3 text-left transition">
                    <Artwork src={p.coverUrl} size={44} className="rounded-lg" />
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{p.name}</div>
                      <div className="text-xs text-white/45">{p.trackIds.length} songs</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function TrackCollectionView({ title, subtitle, tracks, cover, actions, onRemove, empty }: {
  title: string; subtitle?: string; tracks: Track[]; cover?: string | null; actions?: React.ReactNode; onRemove?: (t: Track) => void; empty?: string;
}) {
  const player = usePlayer();
  const showToast = useUi((s) => s.showToast);
  const native = isTauri();
  const activeJob = useWebDownloads((s) => s.activeJob);
  const webBusy = Boolean(activeJob && activeJob.phase !== "done" && activeJob.phase !== "error");

  const startDownloadAll = async () => {
    try {
      if (native) {
        await api.downloadTracks(tracks.map((t) => t.id));
        showToast(`Downloading ${tracks.length} tracks with lyrics…`);
      } else {
        await useWebDownloads.getState().downloadPlaylistZip(title, tracks);
      }
    } catch (e) { showToast(String(e)); }
  };

  return (
    <div className="px-4 md:px-7 pb-10">
      {/* Aurora Mesh Hero Banner */}
      <section className="aurora-hero relative rounded-2xl overflow-hidden min-h-[195px] md:min-h-[220px] px-6 md:px-8 py-6 flex items-end justify-between shadow-2xl shadow-black/45 mb-5 border border-white/10">
        {cover && (
          <img src={cover} alt="" className="pointer-events-none absolute inset-0 w-full h-full object-cover opacity-20 mix-blend-luminosity scale-105 blur-sm" />
        )}
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-transparent" />

        <div className="relative z-10 flex items-end gap-5 min-w-0 pr-4">
          {(cover || tracks[0]) && (
            <Artwork src={cover} track={cover ? undefined : tracks[0]} size={112}
              className="hidden sm:flex rounded-xl shadow-2xl border border-white/15 shrink-0" />
          )}
          <div className="min-w-0">
            <div className="text-[11px] uppercase tracking-[0.16em] font-bold text-white/80 mb-1">
              {subtitle ? subtitle.replace(/\s*•\s*$/, "") : "Playlist"}
            </div>
            <h1 className="text-3xl md:text-[40px] font-extrabold tracking-tight text-white truncate leading-tight drop-shadow-sm">
              {title}
            </h1>
            <div className="flex items-center gap-3 mt-2 text-sm text-white/90 font-medium">
              <span>{tracks.length} {tracks.length === 1 ? "Song" : "Songs"}</span>
              <button
                disabled={!tracks.length || (!native && webBusy)}
                aria-label={native ? "Download all with lyrics" : "Download playlist as ZIP (.mp3)"}
                title={native ? "Download all with lyrics" : "Download playlist as ZIP (.mp3)"}
                onClick={() => void startDownloadAll()}
                className="text-white/85 hover:text-white disabled:opacity-40 transition"
              >
                <CloudDownload size={18} />
              </button>
            </div>
          </div>
        </div>

        {/* Frosted Circular Play Button */}
        <button
          disabled={!tracks.length}
          aria-label="Play playlist"
          onClick={() => void player.playContext(tracks, 0, title, false)}
          className="relative z-10 w-16 h-16 md:w-[70px] md:h-[70px] rounded-full bg-black/25 hover:bg-black/40 border border-white/25 backdrop-blur-md flex items-center justify-center shadow-2xl hover:scale-105 active:scale-95 disabled:opacity-40 transition shrink-0 self-center"
        >
          <Play size={28} fill="white" className="text-white ml-1" />
        </button>
      </section>

      {/* Action Bar */}
      <div className="flex items-center gap-2 mb-5 flex-wrap">
        <button
          disabled={!tracks.length}
          onClick={() => void player.playContext(tracks, Math.floor(Math.random() * tracks.length), title, true)}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-xs font-semibold text-white/85 hover:text-white disabled:opacity-40 transition"
        >
          <Shuffle size={14} />Shuffle
        </button>
        <button
          disabled={!tracks.length}
          onClick={async () => {
            await player.playContext(tracks, 0, title, false);
            await player.setSmartMode("adaptive");
            useUi.setState({ rightPanel: "queue" });
            showToast("Smart Queue active");
          }}
          className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-fuchsia-500/20 hover:bg-fuchsia-500/30 border border-fuchsia-400/30 text-xs font-semibold text-fuchsia-200 disabled:opacity-40 transition"
        >
          <Sparkles size={13} />Smart Queue
        </button>
        {!native && (
          <button
            disabled={!tracks.length || webBusy}
            onClick={() => void startDownloadAll()}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-indigo-500/20 hover:bg-indigo-500/35 border border-indigo-400/30 text-xs font-semibold text-indigo-100 disabled:opacity-40 transition"
          >
            <FileArchive size={13} />
            {webBusy && activeJob?.kind === "zip" ? `Zipping ${Math.round(activeJob.progress * 100)}%…` : "Download ZIP (.mp3)"}
          </button>
        )}
        {actions}
      </div>

      <TrackList tracks={tracks} name={title} onRemove={onRemove} empty={empty} />
    </div>
  );
}
