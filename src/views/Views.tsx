import { open, save } from "@tauri-apps/plugin-dialog";
import { Cloud, Download as DlIcon, FileArchive, FolderPlus, Link2, Mic2, Pencil, Plus, RefreshCw, Sparkles, Trash2, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Artwork, Badge, Button, Field, inputCls } from "../components/common";
import { TrackList, TrackRow } from "../components/TrackRow";
import { fmtBytes, fmtListening } from "../lib/format";
import { isTauri } from "../lib/platform";
import { APP_VERSION } from "../lib/runtime";
import { api } from "../lib/tauri";
import { checkForAppUpdate } from "../lib/updater";
import { useAuth } from "../store/useAuth";
import { useLibrary } from "../store/useLibrary";
import { usePlayer } from "../store/usePlayer";
import { useSettings } from "../store/useSettings";
import { useUi } from "../store/useUi";
import { useWebDownloads } from "../store/useWebDownloads";
import type { Track } from "../types/music";
import { TrackCollectionView } from "./HomeSearch";

export function LibraryView() {
  const { tracks, playlists } = useLibrary();
  const { go, openCreatePlaylist, openImport } = useUi();
  const [tab, setTab] = useState<"songs" | "playlists">("songs");
  const [f, setF] = useState("");
  const shown = useMemo(() => {
    const n = f.trim().toLowerCase();
    return n ? tracks.filter((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(n)) : tracks;
  }, [f, tracks]);

  return (
    <div className="px-4 md:px-7 pb-10">
      <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Songs & Playlists</h1>
          <p className="text-xs text-white/45 mt-0.5">{tracks.length} songs · {playlists.length} playlists</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={() => openCreatePlaylist()}><Plus size={14} className="inline mr-1" />New playlist</Button>
          <Button variant="ghost" onClick={() => openImport()}><Link2 size={14} className="inline mr-1" />Import link</Button>
        </div>
      </div>

      <div className="flex items-center gap-2 mb-5 flex-wrap">
        {(["songs", "playlists"] as const).map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`px-4 py-1.5 rounded-full text-xs font-semibold capitalize transition ${
              tab === t ? "bg-gradient-to-r from-indigo-500 to-fuchsia-500 text-white shadow" : "bg-white/[0.07] text-white/70 hover:text-white"
            }`}>
            {t}
          </button>
        ))}
        <input value={f} onChange={(e) => setF(e.target.value)} placeholder="Filter songs…" className={`${inputCls} !w-52 !rounded-full !py-1.5 ml-auto`} />
      </div>

      {tab === "songs" ? (
        <TrackList tracks={shown} name="Songs" empty="No songs yet — search, import a playlist or scan a folder." />
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-5 gap-4">
          {playlists.map((p) => (
            <button key={p.id} onClick={() => go("playlist", p.id)} className="text-left glass-card hover:bg-white/[0.08] p-3 rounded-xl transition">
              <Artwork src={p.coverUrl} size={150} className="mb-2.5 !w-full !h-auto aspect-square rounded-lg" />
              <div className="truncate font-semibold text-sm text-white">{p.name}</div>
              <div className="text-xs text-white/45 mt-0.5">{p.trackIds.length} songs</div>
            </button>
          ))}
          {!playlists.length && <p className="text-white/45 col-span-full text-center py-10">No playlists yet.</p>}
        </div>
      )}
    </div>
  );
}

export function PlaylistView({ id }: { id: string }) {
  const { playlists, tracks: all, refresh } = useLibrary();
  const { openRenamePlaylist, openDeletePlaylist, showToast: toast } = useUi();
  const [tracks, setTracks] = useState<Track[]>([]);
  const [matchingLyrics, setMatchingLyrics] = useState(false);
  const p = playlists.find((x) => x.id === id);

  useEffect(() => {
    void api.playlistTracks(id).then((list) => {
      setTracks(list);
      if (p?.coverUrl && list.some((t) => t.artworkUrl === p.coverUrl)) {
        void api.repairPlaylistCovers(id);
      }
    }).catch(() => setTracks([]));
  }, [id, playlists, all, p?.coverUrl]);

  if (!p) return <p className="p-8 text-white/45">Playlist not found.</p>;
  return (
    <TrackCollectionView
      title={p.name}
      cover={p.coverUrl}
      tracks={tracks}
      onRemove={async (t) => { await api.removeFromPlaylist(p.id, t.id); await refresh(); }}
      actions={
        <>
          {isTauri() && (
            <button
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-xs font-semibold text-white/85 hover:text-white transition disabled:opacity-40"
              disabled={matchingLyrics || !tracks.length}
              onClick={async () => {
                setMatchingLyrics(true);
                toast(`Matching lyrics for ${tracks.length} tracks…`);
                try {
                  const n = await api.matchPlaylistLyrics(p.id);
                  toast(`Matched lyrics for ${n} of ${tracks.length} tracks`);
                } catch (e) { toast(String(e)); } finally { setMatchingLyrics(false); }
              }}
            >
              <Mic2 size={13} className={matchingLyrics ? "animate-pulse text-fuchsia-400" : ""} />
              {matchingLyrics ? "Matching lyrics…" : "Match lyrics"}
            </button>
          )}
          <button
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/[0.08] hover:bg-white/[0.15] text-xs font-semibold text-white/70 hover:text-white transition"
            onClick={() => openRenamePlaylist(p.id, p.name)}
          >
            <Pencil size={13} />Rename
          </button>
          {isTauri() && (
            <button
              aria-label="Export playlist"
              className="p-2 rounded-full bg-white/[0.06] hover:bg-white/[0.14] text-white/65 hover:text-white transition"
              onClick={async () => {
                const path = await save({ defaultPath: `${p.name}.m3u8`, filters: [{ name: "Playlist", extensions: ["m3u8", "json"] }] });
                if (path) { try { await api.exportPlaylist(p.id, path); toast("Playlist exported"); } catch (e) { toast(String(e)); } }
              }}
            >
              <Upload size={15} />
            </button>
          )}
          <button
            aria-label="Delete playlist"
            className="p-2 rounded-full bg-white/[0.06] hover:bg-rose-500/20 text-white/65 hover:text-rose-300 transition"
            onClick={() => openDeletePlaylist(p.id, p.name)}
          >
            <Trash2 size={15} />
          </button>
        </>
      }
    />
  );
}

export function SmartView({ kind }: { kind: "liked" | "mostPlayed" | "recent" }) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const { tracks: all } = useLibrary();
  useEffect(() => {
    const f = kind === "liked" ? api.favoriteTracks : kind === "mostPlayed" ? api.mostPlayed : api.recentlyAdded;
    void f().then(setTracks);
  }, [kind, all]);
  const title = kind === "liked" ? "Liked Songs" : kind === "mostPlayed" ? "Most Played" : "Recently Added";
  return <TrackCollectionView title={title} subtitle="Smart playlist" tracks={tracks} empty="Nothing here yet." />;
}

export function DownloadsView() {
  const { downloads, tracks } = useLibrary();
  const webDl = useWebDownloads();
  const offlineTracks = tracks.filter((t) => t.localPath);
  const active = Object.values(downloads).filter((d) => d.stage !== "done");
  const total = offlineTracks.reduce((a, t) => a + (t.fileSizeBytes ?? 0), 0);
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const settings = useSettings();
  const dir = (settings.backend.downloadDir as string) || "(default: Music/Nyxorix)";

  if (!isTauri()) {
    const job = webDl.activeJob;
    return (
      <div className="px-4 md:px-7 pb-10">
        <h1 className="text-2xl font-bold tracking-tight mb-1">MP3 &amp; ZIP Downloads</h1>
        <p className="text-xs text-white/50 mb-5 flex items-center gap-2 flex-wrap">
          <Badge tone="violet">192 kbps MP3</Badge>
          <Badge tone="green">ID3v2 + Cover Art</Badge>
          <span>Saved directly to your browser’s Downloads folder</span>
        </p>

        {job && job.phase !== "done" && (
          <div className="glass-card rounded-xl p-4 mb-6">
            <div className="flex items-center justify-between gap-2 text-sm">
              <span className="truncate font-semibold text-white">{job.label}</span>
              <div className="flex items-center gap-3 text-xs shrink-0">
                <span className={job.phase === "error" ? "text-rose-400" : "text-white/60"}>
                  {job.phase === "error" ? job.error : `${job.phase} ${Math.round(job.progress * 100)}%`}
                </span>
                <button className="text-rose-300 hover:underline" onClick={job.phase === "error" ? webDl.dismissActive : webDl.cancelActive}>
                  {job.phase === "error" ? "Dismiss" : "Cancel"}
                </button>
              </div>
            </div>
            <div className="text-xs text-white/45 truncate mt-1">
              {job.kind === "zip" ? `Track ${job.trackIndex} / ${job.totalTracks} · ` : ""}{job.currentTrackTitle}
            </div>
            <div className="h-1.5 bg-white/10 rounded-full mt-2.5 overflow-hidden">
              <div className="h-full bg-gradient-to-r from-indigo-400 via-fuchsia-400 to-rose-400 rounded-full transition-all"
                style={{ width: `${Math.max(4, job.progress * 100)}%` }} />
            </div>
          </div>
        )}

        {webDl.recent.length > 0 ? (
          <div className="glass-card rounded-2xl divide-y divide-white/[0.06] overflow-hidden">
            {webDl.recent.map((r) => (
              <div key={r.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="flex items-center gap-3 min-w-0">
                  {r.kind === "zip" ? <FileArchive size={18} className="text-indigo-300 shrink-0" /> : <DlIcon size={18} className="text-fuchsia-300 shrink-0" />}
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-white">{r.filename}</div>
                    <div className="text-xs text-white/45">
                      {r.trackCount} {r.trackCount === 1 ? "track" : "tracks"} · {fmtBytes(r.sizeBytes)} · {new Date(r.finishedAt).toLocaleTimeString()}
                    </div>
                  </div>
                </div>
                <Badge tone={r.kind === "zip" ? "violet" : "green"}>{r.kind.toUpperCase()}</Badge>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-white/45 text-center py-12 text-sm">
            Click the download icon on any track to save it as a tagged <strong>.mp3</strong>, or open any playlist and click <strong>Download ZIP (.mp3)</strong>.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="px-4 md:px-7 pb-10">
      <h1 className="text-2xl font-bold tracking-tight mb-1">Downloads</h1>
      <p className="text-xs text-white/50 mb-5 flex items-center gap-2 flex-wrap">
        <span>{offlineTracks.length} tracks · {fmtBytes(total)}</span>
        <Badge tone="green">auto best</Badge>
        <span className="truncate">folder: {dir}</span>
      </p>

      {active.length > 0 && (
        <div className="glass-card rounded-xl p-4 mb-6 space-y-3">
          {active.map((d) => {
            const t = byId.get(d.trackId);
            return (
              <div key={d.trackId} className="text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-white/90">{t ? `${t.artist} — ${t.title}` : d.trackId}</span>
                  <div className="flex items-center gap-2 shrink-0 text-xs">
                    <span className={d.stage === "error" ? "text-rose-400" : "text-white/55"}>
                      {d.stage === "error" ? d.message : `${d.stage} ${Math.round(d.progress * 100)}%`}
                    </span>
                    {d.stage === "error" && (
                      <>
                        <button className="text-fuchsia-300 hover:underline" onClick={() => void api.downloadTracks([d.trackId])}>Retry</button>
                        <button className="text-white/45 hover:text-white" onClick={() => {
                          const next = { ...useLibrary.getState().downloads };
                          delete next[d.trackId];
                          useLibrary.setState({ downloads: next });
                        }}>Dismiss</button>
                      </>
                    )}
                  </div>
                </div>
                <div className="h-1 bg-white/10 rounded-full mt-1.5 overflow-hidden">
                  <div className="h-full bg-gradient-to-r from-indigo-400 via-fuchsia-400 to-rose-400 rounded-full transition-all"
                    style={{ width: `${Math.max(4, d.progress * 100)}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {offlineTracks.length > 0 ? (
        <div>
          <div className="hidden md:grid grid-cols-[1.35fr_1fr_0.9fr_auto] gap-4 px-3 pb-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-white/45 border-b border-white/[0.08] mb-1">
            <span>Title</span><span>Artist</span><span>Album</span><span className="text-right pr-7">Time</span>
          </div>
          {offlineTracks.map((t, i) => {
            const d = downloads[t.id];
            return (
              <div key={t.id} className="relative">
                <TrackRow track={t} index={i} context={offlineTracks} contextName="Downloads" />
                {(t.bitrateKbps || d?.lyrics) && (
                  <div className="hidden xl:flex gap-1.5 absolute right-28 top-1/2 -translate-y-1/2 pointer-events-none">
                    {t.bitrateKbps ? <Badge>{t.bitrateKbps} kbps</Badge> : null}
                    {d?.lyrics && <Badge tone="violet">{d.lyrics}</Badge>}
                    <Badge>{fmtBytes(t.fileSizeBytes)}</Badge>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-white/45 text-center py-12 text-sm">Downloaded and scanned tracks appear here and play offline.</p>
      )}
    </div>
  );
}

export function StatsView() {
  const { stats, refreshStats } = useLibrary();
  const auth = useAuth();
  const player = usePlayer();
  useEffect(() => {
    void refreshStats();
    void player.refreshTiers();
    if (auth.account && !auth.account.isGuest) {
      void auth.sync(() => void refreshStats());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshStats]);

  if (!stats) return <p className="p-8 text-white/45">Loading…</p>;

  return (
    <div className="px-4 md:px-7 pb-10">
      <h1 className="text-2xl font-bold tracking-tight mb-5">Listening Stats & Smart Taste</h1>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3.5 mb-6">
        <div className="glass-card rounded-2xl p-5">
          <div className="text-3xl font-extrabold bg-gradient-to-r from-indigo-300 via-fuchsia-300 to-rose-300 bg-clip-text text-transparent">
            {fmtListening(stats.totalMs)}
          </div>
          <div className="text-xs uppercase tracking-wider text-white/45 mt-1">Listened</div>
        </div>
        <div className="glass-card rounded-2xl p-5">
          <div className="text-3xl font-extrabold bg-gradient-to-r from-indigo-300 via-fuchsia-300 to-rose-300 bg-clip-text text-transparent">
            {stats.totalPlays}
          </div>
          <div className="text-xs uppercase tracking-wider text-white/45 mt-1">Plays</div>
        </div>
        <div className="glass-card rounded-2xl p-5 col-span-2 sm:col-span-1">
          <div className="text-3xl font-extrabold bg-gradient-to-r from-emerald-300 to-cyan-300 bg-clip-text text-transparent">
            {player.artistTiers.length}
          </div>
          <div className="text-xs uppercase tracking-wider text-white/45 mt-1">Learned Artist Tiers</div>
        </div>
      </div>

      <div className="grid md:grid-cols-2 gap-6">
        <div className="glass-card rounded-2xl p-5">
          <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-white/50 mb-3">Top tracks</h2>
          {stats.topTracks.map((t, i) => (
            <button key={t.id} onClick={() => void player.playTrack(t, stats.topTracks, "Top tracks")}
              onContextMenu={(e) => { e.preventDefault(); useUi.getState().openContextMenu({ x: e.clientX, y: e.clientY, kind: "track", track: t, context: stats.topTracks, contextName: "Top tracks" }); }}
              className="flex items-center gap-3 w-full text-left p-2 rounded-lg hover:bg-white/[0.06] transition">
              <span className="w-5 text-white/40 text-xs tabular-nums">{i + 1}</span>
              <Artwork track={t} size={36} className="rounded-lg" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{t.title}</div>
                <div className="truncate text-xs text-white/45">{t.artist}</div>
              </div>
              <span className="text-xs text-white/45 tabular-nums">{t.playCount}×</span>
            </button>
          ))}
          {!stats.topTracks.length && <p className="text-white/45 text-sm">Play some music first.</p>}
        </div>

        <div className="glass-card rounded-2xl p-5">
          <h2 className="text-xs font-bold uppercase tracking-[0.14em] text-white/50 mb-3 flex items-center gap-1.5">
            <Sparkles size={13} className="text-fuchsia-300" />
            {player.artistTiers.length ? "Smart Queue Artist Affinity (1–10)" : "Top Artists"}
          </h2>
          {player.artistTiers.length > 0 ? (
            <div className="space-y-2.5">
              {player.artistTiers.slice(0, 12).map((a) => (
                <div key={a.artistKey} className="flex items-center gap-3">
                  <span className="truncate text-sm text-white/85 flex-1">{a.artistName}</span>
                  <div className="w-24 h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-indigo-400 to-fuchsia-400"
                      style={{ width: `${Math.min(100, (a.tier / 10) * 100)}%` }} />
                  </div>
                  <span className="text-xs text-white/55 tabular-nums w-8 text-right">{a.tier.toFixed(1)}</span>
                </div>
              ))}
            </div>
          ) : (
            stats.topArtists.map(([a, n], i) => (
              <div key={a} className="flex items-center gap-3 p-2">
                <span className="w-5 text-white/40 text-xs tabular-nums">{i + 1}</span>
                <span className="flex-1 truncate text-sm">{a}</span>
                <span className="text-xs text-white/45 tabular-nums">{n} plays</span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export function SettingsView() {
  const native = isTauri();
  const s = useSettings();
  const auth = useAuth();
  const toast = useUi((u) => u.showToast);
  const { refresh } = useLibrary();
  const [scanning, setScanning] = useState(false);
  const folders = (s.backend.libraryFolders as string[]) ?? [];
  const str = (k: string) => (s.backend[k] as string) ?? "";
  const section = "glass-card rounded-2xl p-5 mb-4";

  const pickFolder = async (): Promise<string | null> => {
    try { const r = await open({ directory: true, multiple: false }); return typeof r === "string" ? r : null; }
    catch { toast("Folder picker is not available on this device"); return null; }
  };
  const scan = async (list: string[]) => {
    setScanning(true);
    try { const n = await api.scanLibrary(list); await refresh(); toast(`Indexed ${n} tracks`); } catch (e) { toast(String(e)); } finally { setScanning(false); }
  };

  return (
    <div className="px-4 md:px-7 pb-10 max-w-3xl">
      <h1 className="text-2xl font-bold tracking-tight mb-5">Settings</h1>

      {native && (
        <>
          <div className={section}>
            <h2 className="font-bold text-sm uppercase tracking-wider text-white/75 mb-3">Local music library</h2>
            {folders.map((f) => (
              <div key={f} className="flex items-center justify-between text-sm py-1.5 border-b border-white/[0.06]">
                <span className="truncate select-text text-white/85">{f}</span>
                <button className="text-white/45 hover:text-rose-400 transition" onClick={() => void s.setBackend("libraryFolders", folders.filter((x) => x !== f))}>
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            <div className="flex gap-2 mt-3">
              <Button variant="ghost" onClick={async () => { const f = await pickFolder(); if (f && !folders.includes(f)) { const l = [...folders, f]; await s.setBackend("libraryFolders", l); await scan(l); } }}>
                <FolderPlus size={14} className="inline mr-1.5" />Add folder
              </Button>
              <Button variant="ghost" disabled={!folders.length || scanning} onClick={() => void scan(folders)}>
                <RefreshCw size={14} className={`inline mr-1.5 ${scanning ? "animate-spin" : ""}`} />Rescan
              </Button>
            </div>
          </div>

          <div className={section}>
            <h2 className="font-bold text-sm uppercase tracking-wider text-white/75 mb-3">Downloads</h2>
            <Field label="Download folder (leave empty for default)">
              <div className="flex gap-2">
                <input className={inputCls} value={str("downloadDir")} onChange={(e) => void s.setBackend("downloadDir", e.target.value)} />
                <Button variant="ghost" onClick={async () => { const f = await pickFolder(); if (f) await s.setBackend("downloadDir", f); }}>Browse</Button>
              </div>
            </Field>
            <p className="text-xs text-white/45">Quality is always chosen automatically (best available stream). Lyrics are saved as .lrc next to the file and embedded in the tags.</p>
          </div>
        </>
      )}

      <div className={section}>
        <h2 className="font-bold text-sm uppercase tracking-wider text-white/75 mb-3">Lyrics</h2>
        <Field label="Translation language (ISO code)">
          <input className={inputCls} value={s.translateLang} onChange={(e) => s.set({ translateLang: e.target.value })} />
        </Field>
      </div>

      {native && (
        <>
          <div className={section}>
            <h2 className="font-bold text-sm uppercase tracking-wider text-white/75 mb-3">Spotify import (optional)</h2>
            <p className="text-xs text-white/45 mb-3">Without keys, up to 100 tracks per Spotify playlist are imported. Add your own free Spotify developer client credentials to import full playlists.</p>
            <Field label="Client ID"><input className={inputCls} value={str("spotifyClientId")} onChange={(e) => void s.setBackend("spotifyClientId", e.target.value)} /></Field>
            <Field label="Client Secret"><input type="password" className={inputCls} value={str("spotifyClientSecret")} onChange={(e) => void s.setBackend("spotifyClientSecret", e.target.value)} /></Field>
          </div>

          <div className={section}>
            <h2 className="font-bold text-sm uppercase tracking-wider text-white/75 mb-3">Playlist files</h2>
            <Button variant="ghost" onClick={async () => {
              const f = await open({ multiple: false, filters: [{ name: "Playlist", extensions: ["m3u", "m3u8", "json"] }] });
              if (typeof f === "string") { try { await api.importPlaylistFile(f); await refresh(); toast("Playlist imported"); } catch (e) { toast(String(e)); } }
            }}>
              <DlIcon size={14} className="inline mr-1.5" />Import .m3u8 / .json
            </Button>
            <p className="text-xs text-white/45 mt-2">Export a playlist from its page with the upload icon.</p>
          </div>
        </>
      )}

      <div className={section}>
        <h2 className="font-bold text-sm uppercase tracking-wider text-white/75 mb-3 flex items-center gap-2"><Cloud size={15} />Account & cloud sync</h2>
        <p className="text-sm text-white/60 mb-3">
          {auth.account ? `${auth.account.isGuest ? "Guest" : auth.account.username}${auth.account.syncToken ? " · Cloud sync connected" : ""}` : "Not signed in"}
        </p>
        <Button variant="ghost" onClick={() => useUi.setState({ accountOpen: true })}>Manage account</Button>
      </div>

      {/* Updates, Legal & Credits */}
      <div className={section}>
        <h2 className="font-bold text-sm uppercase tracking-wider text-white/75 mb-2">About Nyxorix</h2>
        <p className="text-sm text-white/75 font-semibold">Version v{APP_VERSION}</p>
        <p className="text-xs text-white/50 mt-0.5">© 2026 Nyxorix · Made with love by P4TR1CK</p>
        <div className="mt-3 rounded-xl bg-white/[0.03] border border-white/[0.07] p-3 text-xs text-white/70 space-y-1 leading-relaxed">
          <div className="text-[11px] font-bold uppercase tracking-wider text-fuchsia-300/90 mb-1">What's New in v{APP_VERSION}</div>
          <p>• <strong className="text-white/90">YouTube ToS Compliance:</strong> Official visible Now Playing Video stage (&ge; 200×200) &amp; Terms disclosures so Web playback respects YouTube Terms of Service.</p>
          <p>• <strong className="text-white/90">144p Default Quality Switcher:</strong> Streams default automatically to 144p to save bandwidth and can be changed anytime (144p–720p / Auto).</p>
          <p>• <strong className="text-white/90">Minimizable Persistent Mini-Player:</strong> Minimize the side-panel video while keeping the compact draggable Mini-Player active.</p>
          <p>• <strong className="text-white/90">Spotify-Style Queue:</strong> Drag-and-drop track ordering &amp; Recently Played history tab.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 mt-3">
          {native && (
            <Button variant="ghost" onClick={async () => {
              toast("Checking for updates…");
              try {
                const u = await checkForAppUpdate();
                if (u) {
                  window.dispatchEvent(new CustomEvent("Nyxorix-update-found", { detail: u }));
                } else {
                  toast(`You're up to date (v${APP_VERSION})`);
                }
              } catch {
                toast("Could not check for updates right now");
              }
            }}>
              <RefreshCw size={14} className="inline mr-1.5" />Check for updates
            </Button>
          )}
          <Button variant="ghost" onClick={() => useUi.getState().openLegal("terms")}>Terms of Service</Button>
          <Button variant="ghost" onClick={() => useUi.getState().openLegal("privacy")}>Privacy Policy</Button>
          <Button variant="ghost" onClick={() => useUi.getState().openLegal("license")}>MIT License</Button>
        </div>
      </div>
    </div>
  );
}
