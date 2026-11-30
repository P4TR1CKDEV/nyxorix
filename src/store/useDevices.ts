import { create } from "zustand";
import { isTauri } from "../lib/platform";
import { ensureValidSession, isSupabaseConfigured, sbRest } from "../lib/supabase";
import type { Track } from "../types/music";
import { usePlayer } from "./usePlayer";

export type RemoteAction =
  | { action: "pause" }
  | { action: "play" }
  | { action: "next" }
  | { action: "prev" }
  | { action: "seek"; positionSec: number }
  | { action: "play_track"; track: Track; positionSec?: number };

export interface DeviceSession {
  deviceId: string;
  deviceName: string;
  deviceType: "desktop" | "mobile" | "web";
  track: Track | null;
  isPlaying: boolean;
  positionSec: number;
  updatedAt: number;
}

const DEVICE_ID_KEY = "nyxorix_device_id_v1";

function getDeviceMeta(): { id: string; name: string; type: "desktop" | "mobile" | "web" } {
  let id = "";
  try { id = localStorage.getItem(DEVICE_ID_KEY) || ""; } catch { /* ignore */ }
  if (!id) {
    id = typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try { localStorage.setItem(DEVICE_ID_KEY, id); } catch { /* ignore */ }
  }
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  if (isTauri()) {
    return isAndroid
      ? { id, name: "Nyxorix Android", type: "mobile" }
      : { id, name: "Nyxorix Desktop", type: "desktop" };
  }
  if (isAndroid) return { id, name: "Android Web", type: "mobile" };
  if (isIOS) return { id, name: "iOS Web", type: "mobile" };
  const browser = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : "Browser";
  return { id, name: `${browser} Web`, type: "web" };
}

interface DevicesState {
  deviceId: string;
  deviceName: string;
  deviceType: "desktop" | "mobile" | "web";
  others: DeviceSession[];
  activeOther: DeviceSession | null;
  start: () => void;
  stop: () => void;
  heartbeatNow: () => Promise<void>;
  sendCommand: (targetDeviceId: string, cmd: RemoteAction) => Promise<void>;
  takeOverFrom: (dev: DeviceSession) => Promise<void>;
}

let pollTimer: ReturnType<typeof setInterval> | null = null;
let lastCommandHandled = "";
let unsubPlayer: (() => void) | null = null;
let lastTrackId = "";
let lastPlaying = false;

export const useDevices = create<DevicesState>((set, get) => {
  const meta = getDeviceMeta();

  async function heartbeatAndPoll() {
    if (!isSupabaseConfigured()) return;
    const sess = await ensureValidSession().catch(() => null);
    if (!sess) {
      if (get().others.length) set({ others: [], activeOther: null });
      return;
    }

    const p = usePlayer.getState();
    const now = Date.now();
    // 1. Upsert our own live device status
    await sbRest("device_sessions", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({
        user_id: sess.user.id,
        device_id: meta.id,
        device_name: meta.name,
        device_type: meta.type,
        track_json: p.current ? {
          id: p.current.id, title: p.current.title, artist: p.current.artist, album: p.current.album,
          durationMs: p.current.durationMs, sourceType: p.current.sourceType, sourceId: p.current.sourceId,
          youtubeId: p.current.youtubeId, artworkUrl: p.current.artworkUrl,
          isFavorite: p.current.isFavorite, playCount: p.current.playCount,
          addedAt: p.current.addedAt, updatedAt: p.current.updatedAt, inLibrary: p.current.inLibrary,
        } : null,
        is_playing: p.playing,
        position_sec: Math.round((p.position || 0) * 10) / 10,
        updated_at: now,
      }),
    }).catch(() => {});

    // 2. Fetch all devices for this user
    const rows = await sbRest<Array<{
      device_id: string;
      device_name: string;
      device_type: "desktop" | "mobile" | "web";
      track_json: Track | null;
      is_playing: boolean;
      position_sec: number;
      command_json: RemoteAction | null;
      command_id: string | null;
      updated_at: number;
    }>>(`device_sessions?user_id=eq.${sess.user.id}&order=updated_at.desc`).catch(() => null);
    if (!rows) return;

    // 3. Execute any incoming remote command targeted at THIS device
    const me = rows.find((r) => r.device_id === meta.id);
    if (me?.command_json && me.command_id && me.command_id !== lastCommandHandled) {
      lastCommandHandled = me.command_id;
      const cmd = me.command_json;
      // Clear command immediately so it only executes once
      void sbRest(`device_sessions?user_id=eq.${sess.user.id}&device_id=eq.${encodeURIComponent(meta.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ command_json: null, command_id: null }),
      }).catch(() => {});

      const pl = usePlayer.getState();
      if (cmd.action === "pause" && pl.playing) pl.togglePlay();
      else if (cmd.action === "play" && !pl.playing && pl.current) pl.togglePlay();
      else if (cmd.action === "next") void pl.next(true);
      else if (cmd.action === "prev") void pl.prev();
      else if (cmd.action === "seek") pl.seek(cmd.positionSec);
      else if (cmd.action === "play_track" && cmd.track) {
        void pl.playTrack(cmd.track, undefined, "").then(() => {
          if (cmd.positionSec && cmd.positionSec > 2) {
            setTimeout(() => usePlayer.getState().seek(cmd.positionSec!), 700);
          }
        });
      }
    }

    // 4. Filter active sibling devices (seen within last 35s)
    const cutoff = now - 35_000;
    const others: DeviceSession[] = rows
      .filter((r) => r.device_id !== meta.id && Number(r.updated_at) >= cutoff)
      .map((r) => ({
        deviceId: r.device_id,
        deviceName: r.device_name,
        deviceType: r.device_type || "web",
        track: r.track_json,
        isPlaying: Boolean(r.is_playing),
        positionSec: Number(r.position_sec || 0),
        updatedAt: Number(r.updated_at),
      }));

    const activeOther = others.find((d) => d.isPlaying && d.track) ?? others.find((d) => d.track) ?? null;
    set({ others, activeOther });
  }

  return {
    deviceId: meta.id,
    deviceName: meta.name,
    deviceType: meta.type,
    others: [],
    activeOther: null,

    start: () => {
      if (pollTimer) return;
      void heartbeatAndPoll();
      pollTimer = setInterval(() => void heartbeatAndPoll(), 3500);
      unsubPlayer = usePlayer.subscribe((state) => {
        const tid = state.current?.id ?? "";
        if (tid !== lastTrackId || state.playing !== lastPlaying) {
          lastTrackId = tid;
          lastPlaying = state.playing;
          void heartbeatAndPoll();
        }
      });
    },

    stop: () => {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (unsubPlayer) { unsubPlayer(); unsubPlayer = null; }
      set({ others: [], activeOther: null });
    },

    heartbeatNow: heartbeatAndPoll,

    sendCommand: async (targetDeviceId, cmd) => {
      const sess = await ensureValidSession();
      if (!sess) return;
      const cid = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await sbRest(`device_sessions?user_id=eq.${sess.user.id}&device_id=eq.${encodeURIComponent(targetDeviceId)}`, {
        method: "PATCH",
        body: JSON.stringify({ command_json: cmd, command_id: cid }),
      });
      setTimeout(() => void heartbeatAndPoll(), 800);
    },

    takeOverFrom: async (dev) => {
      if (!dev.track) return;
      // Stop playback on the other device and continue seamlessly on this device
      await get().sendCommand(dev.deviceId, { action: "pause" }).catch(() => {});
      await usePlayer.getState().playTrack(dev.track, undefined, "");
      if (dev.positionSec > 2) {
        setTimeout(() => usePlayer.getState().seek(dev.positionSec), 800);
      }
    },
  };
});
