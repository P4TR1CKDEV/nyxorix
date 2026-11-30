import { create } from "zustand";
import { getEngine } from "../audio/AudioEngine";
import type { YtQuality } from "../audio/WebYouTubeEngine";
import { isTauri } from "../lib/platform";
import type { Track } from "../types/music";

export type View = "home" | "search" | "library" | "downloads" | "stats" | "settings" | "playlist" | "liked" | "mostPlayed" | "recent";
export type RightPanel = "lyrics" | "queue" | null;
export type LegalTab = "terms" | "privacy" | "license";

export interface PlaylistModalState {
  mode: "create" | "rename" | "delete";
  playlistId?: string;
  initialName?: string;
  addTrackId?: string;
}

export interface ContextMenuState {
  x: number;
  y: number;
  kind: "track" | "online" | "sleep";
  track?: Track;
  onlineItem?: import("../types/music").OnlineTrack;
  context?: Track[];
  contextName?: string;
  onRemove?: () => void;
  removeLabel?: string;
}

interface UiState {
  view: View;
  param: string | null;
  back: { view: View; param: string | null }[];
  forward: { view: View; param: string | null }[];
  rightPanel: RightPanel;
  fullscreen: boolean;
  miniPlayer: boolean;
  ytMinimized: boolean;
  ytQuality: YtQuality;
  importOpen: boolean;
  importUrl: string;
  accountOpen: boolean;
  eqOpen: boolean;
  legalTab: LegalTab | null;
  playlistModal: PlaylistModalState | null;
  contextMenu: ContextMenuState | null;
  searchQuery: string;
  menuTrack: Track | null;
  toast: string | null;
  go: (view: View, param?: string | null) => void;
  setSearchQuery: (q: string) => void;
  goBack: () => void;
  goForward: () => void;
  setRight: (p: RightPanel) => void;
  setFullscreen: (b: boolean) => void;
  setMiniPlayer: (b: boolean) => void;
  setYtMinimized: (b: boolean) => void;
  setYtQuality: (q: YtQuality) => void;
  openContextMenu: (m: ContextMenuState) => void;
  closeContextMenu: () => void;
  openLegal: (tab: LegalTab) => void;
  openImport: (url?: string) => void;
  openCreatePlaylist: (addTrackId?: string) => void;
  openRenamePlaylist: (playlistId: string, initialName: string) => void;
  openDeletePlaylist: (playlistId: string, initialName: string) => void;
  closePlaylistModal: () => void;
  showToast: (m: string) => void;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useUi = create<UiState>((set, get) => ({
  view: "home", param: null, back: [], forward: [],
  rightPanel: typeof window !== "undefined" && !isTauri() && window.innerWidth >= 900 ? "queue" : null,
  fullscreen: false, miniPlayer: false, ytMinimized: false, ytQuality: "tiny", importOpen: false, importUrl: "", accountOpen: false, eqOpen: false, legalTab: null,
  playlistModal: null, contextMenu: null, searchQuery: "", menuTrack: null, toast: null,
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  go: (view, param = null) => {
    const { view: v, param: p, back } = get();
    set({ view, param, back: [...back, { view: v, param: p }].slice(-30), forward: [], fullscreen: false });
  },
  goBack: () => {
    const { back, view, param, forward } = get();
    const b = back[back.length - 1];
    if (b) set({ view: b.view, param: b.param, back: back.slice(0, -1), forward: [{ view, param }, ...forward] });
  },
  goForward: () => {
    const { forward, view, param, back } = get();
    const f = forward[0];
    if (f) set({ view: f.view, param: f.param, forward: forward.slice(1), back: [...back, { view, param }] });
  },
  setRight: (rightPanel) => set({ rightPanel: get().rightPanel === rightPanel ? null : rightPanel }),
  setFullscreen: (fullscreen) => set({ fullscreen }),
  setMiniPlayer: (miniPlayer) => set({ miniPlayer }),
  setYtMinimized: (ytMinimized) => set({ ytMinimized }),
  setYtQuality: (ytQuality) => {
    set({ ytQuality });
    if (!isTauri()) getEngine().setVideoQuality(ytQuality);
  },
  openContextMenu: (contextMenu) => set({ contextMenu }),
  closeContextMenu: () => set({ contextMenu: null }),
  openLegal: (legalTab) => set({ legalTab }),
  openImport: (url = "") => set({ importOpen: true, importUrl: url }),
  openCreatePlaylist: (addTrackId) => set({ playlistModal: { mode: "create", addTrackId } }),
  openRenamePlaylist: (playlistId, initialName) => set({ playlistModal: { mode: "rename", playlistId, initialName } }),
  openDeletePlaylist: (playlistId, initialName) => set({ playlistModal: { mode: "delete", playlistId, initialName } }),
  closePlaylistModal: () => set({ playlistModal: null }),
  showToast: (m) => {
    set({ toast: m });
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => set({ toast: null }), 3500);
  },
}));
