import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import { scheduleCloudSync } from "../lib/cloudSync";
import { isTauri } from "../lib/platform";
import { api } from "../lib/tauri";
import type { DownloadEvent, Playlist, Stats, Track } from "../types/music";

interface LibraryState {
  tracks: Track[];
  playlists: Playlist[];
  stats: Stats | null;
  downloads: Record<string, DownloadEvent>;
  ready: boolean;
  refresh: () => Promise<void>;
  refreshStats: () => Promise<void>;
  toggleFavorite: (t: Track) => Promise<void>;
  init: () => Promise<void>;
}

let listening = false;

export const useLibrary = create<LibraryState>((set, get) => ({
  tracks: [],
  playlists: [],
  stats: null,
  downloads: {},
  ready: false,
  refresh: async () => {
    const [tracks, playlists] = await Promise.all([api.listTracks(), api.listPlaylists()]);
    set({ tracks, playlists, ready: true });
  },
  refreshStats: async () => set({ stats: await api.stats() }),
  toggleFavorite: async (t) => {
    await api.setFavorite(t.id, !t.isFavorite);
    await get().refresh();
    scheduleCloudSync(() => void get().refresh());
  },
  init: async () => {
    await get().refresh();
    if (listening || !isTauri()) return;
    listening = true;
    await listen<DownloadEvent>("download-progress", (e) => {
      const ev = e.payload;
      set({ downloads: { ...get().downloads, [ev.trackId]: ev } });
      if (ev.stage === "done") void get().refresh();
    });
    await listen("library-updated", () => {
      void get().refresh();
    });
  },
}));
