import { create } from "zustand";
import {
  buildMp3Zip, convertTrackToMp3, sanitizeFilename, trackMp3Filename, triggerBrowserDownload,
  type ConvertPhase,
} from "../lib/webDownload";
import { api } from "../lib/tauri";
import type { Track } from "../types/music";

export interface WebDownloadJob {
  id: string;
  kind: "mp3" | "zip";
  label: string;
  phase: ConvertPhase | "done" | "error";
  trackIndex: number;
  totalTracks: number;
  currentTrackTitle: string;
  /** 0..1 overall progress */
  progress: number;
  failedCount: number;
  error?: string;
}

export interface CompletedWebDownload {
  id: string;
  kind: "mp3" | "zip";
  filename: string;
  sizeBytes: number;
  trackCount: number;
  finishedAt: number;
}

interface WebDownloadState {
  activeJob: WebDownloadJob | null;
  trackProgress: Record<string, { phase: ConvertPhase; progress: number }>;
  recent: CompletedWebDownload[];
  downloadTrackMp3: (track: Track) => Promise<void>;
  downloadPlaylistZip: (playlistName: string, tracks: Track[]) => Promise<void>;
  cancelActive: () => void;
  dismissActive: () => void;
}

let activeAbort: AbortController | null = null;

async function ensureYoutubeId(track: Track): Promise<string> {
  if (track.youtubeId && /^[A-Za-z0-9_-]{11}$/.test(track.youtubeId)) return track.youtubeId;
  const resolved = await api.prepareStream(track.id);
  if (resolved.youtubeId && /^[A-Za-z0-9_-]{11}$/.test(resolved.youtubeId)) return resolved.youtubeId;
  // Fallback direct search if track isn't persisted in local store yet
  const matches = await api.searchOnline(`${track.artist} ${track.title}`, "youtube");
  const best = matches.find((m) => m.youtubeId && /^[A-Za-z0-9_-]{11}$/.test(m.youtubeId));
  if (best?.youtubeId) return best.youtubeId;
  throw new Error(`Could not find stream for "${track.title}"`);
}

export const useWebDownloads = create<WebDownloadState>((set, get) => ({
  activeJob: null,
  trackProgress: {},
  recent: [],

  cancelActive: () => {
    activeAbort?.abort();
    activeAbort = null;
    set({ activeJob: null, trackProgress: {} });
  },

  dismissActive: () => set({ activeJob: null }),

  downloadTrackMp3: async (track) => {
    if (get().activeJob && get().activeJob?.phase !== "done" && get().activeJob?.phase !== "error") {
      throw new Error("Another download is already in progress — wait or cancel it first.");
    }
    const ctrl = new AbortController();
    activeAbort = ctrl;
    const jobId = `mp3-${Date.now()}`;
    const filename = trackMp3Filename(track);

    set({
      activeJob: {
        id: jobId,
        kind: "mp3",
        label: filename,
        phase: "resolving",
        trackIndex: 1,
        totalTracks: 1,
        currentTrackTitle: `${track.artist} — ${track.title}`,
        progress: 0.02,
        failedCount: 0,
      },
      trackProgress: { [track.id]: { phase: "resolving", progress: 0.02 } },
    });

    try {
      const videoId = await ensureYoutubeId(track);
      if (ctrl.signal.aborted) return;

      const mp3 = await convertTrackToMp3(track, {
        videoId,
        signal: ctrl.signal,
        onProgress: (p) => {
          set((s) => ({
            activeJob: s.activeJob?.id === jobId
              ? { ...s.activeJob, phase: p.phase, progress: p.progress }
              : s.activeJob,
            trackProgress: { ...s.trackProgress, [track.id]: p },
          }));
        },
      });
      if (ctrl.signal.aborted) return;

      triggerBrowserDownload(mp3, filename, "audio/mpeg");
      set((s) => {
        const nextTp = { ...s.trackProgress };
        delete nextTp[track.id];
        return {
          trackProgress: nextTp,
          activeJob: s.activeJob?.id === jobId ? { ...s.activeJob, phase: "done", progress: 1 } : s.activeJob,
          recent: [
            { id: jobId, kind: "mp3" as const, filename, sizeBytes: mp3.byteLength, trackCount: 1, finishedAt: Date.now() },
            ...s.recent,
          ].slice(0, 30),
        };
      });
      setTimeout(() => {
        if (get().activeJob?.id === jobId && get().activeJob?.phase === "done") {
          set({ activeJob: null });
        }
      }, 4000);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      const msg = err instanceof Error ? err.message : String(err);
      set((s) => {
        const nextTp = { ...s.trackProgress };
        delete nextTp[track.id];
        return {
          trackProgress: nextTp,
          activeJob: s.activeJob?.id === jobId ? { ...s.activeJob, phase: "error", error: msg } : s.activeJob,
        };
      });
      throw err;
    } finally {
      if (activeAbort === ctrl) activeAbort = null;
    }
  },

  downloadPlaylistZip: async (playlistName, tracks) => {
    if (!tracks.length) throw new Error("Playlist has no tracks to download.");
    if (get().activeJob && get().activeJob?.phase !== "done" && get().activeJob?.phase !== "error") {
      throw new Error("Another download is already in progress — wait or cancel it first.");
    }
    const ctrl = new AbortController();
    activeAbort = ctrl;
    const jobId = `zip-${Date.now()}`;
    const zipFilename = `${sanitizeFilename(playlistName, "Nyxorix Playlist")}.zip`;
    const total = tracks.length;
    const padWidth = Math.max(2, String(total).length);

    set({
      activeJob: {
        id: jobId,
        kind: "zip",
        label: zipFilename,
        phase: "resolving",
        trackIndex: 1,
        totalTracks: total,
        currentTrackTitle: `${tracks[0].artist} — ${tracks[0].title}`,
        progress: 0.01,
        failedCount: 0,
      },
    });

    const AudioCtxCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const sharedCtx = new AudioCtxCtor();
    const entries: Array<{ filename: string; data: Uint8Array }> = [];
    let failed = 0;

    try {
      for (let i = 0; i < total; i++) {
        if (ctrl.signal.aborted) return;
        const t = tracks[i];
        const trackLabel = `${t.artist} — ${t.title}`;
        const baseProgress = i / total;

        set((s) => ({
          activeJob: s.activeJob?.id === jobId
            ? { ...s.activeJob, phase: "resolving", trackIndex: i + 1, currentTrackTitle: trackLabel, progress: Math.max(0.01, baseProgress) }
            : s.activeJob,
          trackProgress: { [t.id]: { phase: "resolving", progress: 0.02 } },
        }));

        try {
          const videoId = await ensureYoutubeId(t);
          if (ctrl.signal.aborted) return;
          const mp3 = await convertTrackToMp3(t, {
            videoId,
            trackNumber: i + 1,
            audioCtx: sharedCtx,
            signal: ctrl.signal,
            onProgress: (p) => {
              const overall = (i + p.progress) / total * 0.96;
              set((s) => ({
                activeJob: s.activeJob?.id === jobId
                  ? { ...s.activeJob, phase: p.phase, progress: overall }
                  : s.activeJob,
                trackProgress: { [t.id]: p },
              }));
            },
          });
          if (ctrl.signal.aborted) return;
          const idxStr = String(i + 1).padStart(padWidth, "0");
          entries.push({ filename: trackMp3Filename(t, idxStr), data: mp3 });
        } catch (err) {
          if ((err as { name?: string })?.name === "AbortError") return;
          failed++;
          set((s) => ({
            activeJob: s.activeJob?.id === jobId ? { ...s.activeJob, failedCount: failed } : s.activeJob,
          }));
        }
      }

      if (ctrl.signal.aborted) return;
      if (!entries.length) {
        throw new Error("Could not convert any tracks from this playlist.");
      }

      set((s) => ({
        trackProgress: {},
        activeJob: s.activeJob?.id === jobId
          ? { ...s.activeJob, phase: "zipping", currentTrackTitle: `Packing ${entries.length} MP3 files…`, progress: 0.98 }
          : s.activeJob,
      }));

      const zipBytes = await buildMp3Zip(entries);
      if (ctrl.signal.aborted) return;

      triggerBrowserDownload(zipBytes, zipFilename, "application/zip");
      set((s) => ({
        trackProgress: {},
        activeJob: s.activeJob?.id === jobId ? { ...s.activeJob, phase: "done", progress: 1, failedCount: failed } : s.activeJob,
        recent: [
          { id: jobId, kind: "zip" as const, filename: zipFilename, sizeBytes: zipBytes.byteLength, trackCount: entries.length, finishedAt: Date.now() },
          ...s.recent,
        ].slice(0, 30),
      }));
      setTimeout(() => {
        if (get().activeJob?.id === jobId && get().activeJob?.phase === "done") {
          set({ activeJob: null });
        }
      }, 5000);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      const msg = err instanceof Error ? err.message : String(err);
      set((s) => ({
        trackProgress: {},
        activeJob: s.activeJob?.id === jobId ? { ...s.activeJob, phase: "error", error: msg } : s.activeJob,
      }));
      throw err;
    } finally {
      await sharedCtx.close().catch(() => {});
      if (activeAbort === ctrl) activeAbort = null;
    }
  },
}));
