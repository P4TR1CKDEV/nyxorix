import { create } from "zustand";
import { getEngine } from "../audio/AudioEngine";
import { scheduleCloudSync } from "../lib/cloudSync";
import { isTauri } from "../lib/platform";
import { api } from "../lib/tauri";
import type { ArtistTier, RepeatMode, Segment, SmartQueueMode, Track, TrackQueueBadge } from "../types/music";
import { useSettings } from "./useSettings";

type SleepMode = "off" | "track" | number;
interface Next { track: Track; src: "user" | "context" | "radio"; idx?: number; skipped?: number }

interface PlayerState {
  mediaUrl: string;
  current: Track | null;
  playing: boolean;
  position: number;
  duration: number;
  error: string | null;
  userQueue: Track[];
  context: Track[];
  contextOrig: Track[];
  contextIdx: number;
  contextName: string;
  radioQueue: Track[];
  history: Track[];
  shuffle: boolean;
  repeat: RepeatMode;
  sleepMode: SleepMode;
  sleepEndsAt: number | null;
  segments: Segment[];
  skipToast: { seg: Segment; from: number } | null;

  // Smart Queue Engine state (synthesizing LuizCauet, HarmonicFlow, Null-Music, and kNN Vibe)
  smartMode: SmartQueueMode;
  flowScore: number | null;
  smartSummary: string;
  smartBusy: boolean;
  lockedCount: number;
  trackBadges: Record<string, TrackQueueBadge>;
  artistTiers: ArtistTier[];

  init: () => Promise<void>;
  applyAudioSettings: () => void;
  artUrl: (t: Track | null) => string | null;
  playTrack: (t: Track, context?: Track[], name?: string) => Promise<void>;
  playContext: (tracks: Track[], startIdx: number, name: string, shuffle?: boolean) => Promise<void>;
  togglePlay: () => void;
  next: (manual?: boolean) => Promise<void>;
  prev: () => Promise<void>;
  seek: (t: number) => void;
  addToQueue: (t: Track) => void;
  playNext: (t: Track) => void;
  removeFromQueue: (i: number) => void;
  moveUserQueue: (from: number, to: number) => void;
  clearUserQueue: () => void;
  playFromUserQueue: (i: number) => Promise<void>;
  jumpToContextIndex: (idx: number) => Promise<void>;
  moveUpcomingContext: (fromOffset: number, toOffset: number) => void;
  removeUpcomingContext: (offset: number) => void;
  playFromRadioQueue: (i: number) => Promise<void>;
  removeFromRadioQueue: (i: number) => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;
  setSleep: (m: SleepMode) => void;
  undoSkip: () => void;
  setSmartMode: (mode: SmartQueueMode) => Promise<void>;
  optimizeUpcoming: (overrideMode?: SmartQueueMode, lockOverride?: number) => Promise<void>;
  startSmartFlow: (seed?: Track | null) => Promise<void>;
  refreshTiers: () => Promise<void>;
}

let sleepTimer: ReturnType<typeof setTimeout> | null = null;
let recorded = false;
let errorStreak = 0;
let radioFetching = false;
let initialized = false;
let playSeq = 0;
let playsSinceAdapt = 0;
let signalRecordedForCurrent = false;

function shuffled<T>(a: T[]): T[] {
  const r = [...a];
  for (let i = r.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [r[i], r[j]] = [r[j], r[i]];
  }
  return r;
}

export function basenameOf(p: string) { return p.split(/[\\/]/).pop() ?? p; }

export const usePlayer = create<PlayerState>((set, get) => {
  const engine = () => getEngine();
  const offline = () => useSettings.getState().offlineMode;
  const playable = (t: Track) => !offline() || !!t.localPath;

  function peek(): Next | null {
    const s = get();
    if (s.repeat === "one") return null;
    const ui = s.userQueue.findIndex(playable);
    if (ui >= 0) return { track: s.userQueue[ui], src: "user", skipped: ui };
    for (let i = s.contextIdx + 1; i < s.context.length; i++) if (playable(s.context[i])) return { track: s.context[i], src: "context", idx: i };
    if (s.repeat === "all") for (let i = 0; i < s.context.length; i++) if (playable(s.context[i])) return { track: s.context[i], src: "context", idx: i };
    if (!offline() && s.radioQueue.length) return { track: s.radioQueue[0], src: "radio" };
    return null;
  }

  function schedulePreload() {
    if (!isTauri()) return;
    const s = get();
    const st = useSettings.getState();
    const n = peek();
    const wanted = (st.gapless || st.crossfade > 0) && s.sleepMode !== "track" && n;
    if (!wanted) {
      engine().preloadNext(null);
      return;
    }
    const targetId = n!.track.id;
    const seq = playSeq;
    void (async () => {
      try {
        if (!n!.track.localPath) await api.prepareStream(targetId);
        if (seq === playSeq) engine().preloadNext(`${get().mediaUrl}/stream/online/${targetId}`);
      } catch {
        if (seq === playSeq) engine().preloadNext(null);
      }
    })();
  }

  async function ensureRadio() {
    const s = get();
    const st = useSettings.getState();
    if (!st.smartRadio || offline() || !s.current || radioFetching) return;
    const nearEnd = s.contextIdx >= s.context.length - 3;
    if (!nearEnd || s.radioQueue.length >= 4 || s.repeat === "all") return;
    radioFetching = true;
    try {
      const exclude = [...get().context, ...get().history, ...get().radioQueue, ...(get().current ? [get().current!] : [])].map((t) => t.id);
      const res = await api.buildSmartFlow(s.current.id, exclude, 12);
      set({
        radioQueue: [...get().radioQueue, ...res.tracks],
        trackBadges: { ...get().trackBadges, ...res.trackBadges },
      });
      schedulePreload();
    } catch {
      try {
        const rel = await api.relatedTracks(s.current.id);
        const seen = new Set([...get().context, ...get().history, ...(get().current ? [get().current!] : [])].map((t) => t.id));
        const fresh = rel.filter((t) => !seen.has(t.id));
        set({ radioQueue: [...get().radioQueue, ...fresh] });
        schedulePreload();
      } catch { /* best effort */ }
    } finally {
      radioFetching = false;
    }
  }

  function emitBehaviorSignal(skipped: boolean) {
    const s = get();
    if (!s.current || signalRecordedForCurrent) return;
    const listenedMs = Math.round(s.position * 1000);
    const durMs = Math.round((s.duration || s.current.durationMs / 1000) * 1000);
    if (durMs <= 0) return;
    // Ignore accidental instant clicks (<1.5s) unless explicitly skipped
    if (!skipped && listenedMs < 1500) return;
    signalRecordedForCurrent = true;
    void api.recordListeningSignal(s.current.id, listenedMs, durMs, skipped).then(() => {
      void get().refreshTiers();
      playsSinceAdapt += 1;
      // Re-adapt the unlocked tail of the queue on early skips or every 3 songs (LuizCauet/smart-queue cadence)
      const isEarlySkip = skipped && listenedMs / Math.max(1, durMs) < 0.25;
      if (get().smartMode !== "off" && (isEarlySkip || playsSinceAdapt >= 3)) {
        playsSinceAdapt = 0;
        void get().optimizeUpcoming(undefined, 3);
      }
    }).catch(() => {});
  }

  function updateMediaSession(t: Track) {
    if (!("mediaSession" in navigator)) return;
    const art = get().artUrl(t);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: t.title, artist: t.artist, album: t.album, artwork: art ? [{ src: art, sizes: "512x512" }] : [],
    });
  }

  async function loadSegments(t: Track) {
    set({ segments: [] });
    engine().setSegments([]);
    if (!t.youtubeId || !useSettings.getState().sponsorBlock || t.sourceType === "local") return;
    try {
      const segs = JSON.parse(await api.sponsorSegments(t.youtubeId)) as Segment[];
      if (get().current?.id === t.id) { set({ segments: segs }); engine().setSegments(segs); }
    } catch { /* ignore */ }
  }

  async function start(t: Track, loadEngine: boolean) {
    const seq = ++playSeq;
    recorded = false;
    signalRecordedForCurrent = false;
    set({ current: t, position: 0, duration: t.durationMs / 1000, error: null });
    updateMediaSession(t);
    if (loadEngine) {
      if (!t.localPath) {
        try {
          const updated = await api.prepareStream(t.id);
          if (seq !== playSeq) return;
          t = updated;
          set({ current: t, duration: t.durationMs ? t.durationMs / 1000 : get().duration });
          updateMediaSession(t);
        } catch (e) {
          if (seq !== playSeq) return;
          set({ playing: false, error: `Could not play "${t.title}": ${String(e)}` });
          return;
        }
      }
      if (seq !== playSeq) return;
      const targetUrl = isTauri()
        ? `${get().mediaUrl}/stream/online/${t.id}`
        : `yt:${t.youtubeId ?? ""}`;
      await engine().load(targetUrl, true);
    }
    if (seq !== playSeq) return;
    void loadSegments(t);
    schedulePreload();
    void ensureRadio();
  }

  function commit(n: Next) {
    const s = get();
    const hist = s.current ? [...s.history, s.current].slice(-50) : s.history;
    if (n.src === "user") set({ userQueue: s.userQueue.slice((n.skipped ?? 0) + 1), history: hist });
    else if (n.src === "context") set({ contextIdx: n.idx!, history: hist });
    else set({ radioQueue: s.radioQueue.slice(1), history: hist });
  }

  async function advance(loadEngine: boolean, manualSkip = false) {
    emitBehaviorSignal(manualSkip);
    const s = get();
    if (s.repeat === "one" && loadEngine && !manualSkip && s.current) { engine().seek(0); void engine().play(); return; }
    const n = peek();
    if (!n) { set({ playing: false }); engine().pause(); return; }
    commit(n);
    await start(n.track, loadEngine);
  }

  return {
    mediaUrl: "",
    current: null, playing: false, position: 0, duration: 0, error: null,
    userQueue: [], context: [], contextOrig: [], contextIdx: -1, contextName: "",
    radioQueue: [], history: [], shuffle: false, repeat: "off",
    sleepMode: "off", sleepEndsAt: null, segments: [], skipToast: null,

    smartMode: "adaptive",
    flowScore: null,
    smartSummary: "Adaptive Smart Queue active",
    smartBusy: false,
    lockedCount: 3,
    trackBadges: {},
    artistTiers: [],

    artUrl: (t) => {
      if (!t) return null;
      if (t.artworkLocalPath) return `${get().mediaUrl}/artwork/${encodeURIComponent(basenameOf(t.artworkLocalPath))}`;
      return t.artworkUrl ?? null;
    },

    applyAudioSettings: () => {
      const st = useSettings.getState();
      const e = engine();
      e.setEq(st.eq);
      e.setPreamp(st.preamp);
      e.setBoost(st.soundBoost);
      e.setNormalize(st.normalize);
      e.crossfadeSec = st.crossfade;
      e.sponsorBlock = st.sponsorBlock;
      e.setVolume(st.volume);
      schedulePreload();
    },

    refreshTiers: async () => {
      try {
        set({ artistTiers: await api.listArtistTiers() });
      } catch { /* ignore */ }
    },

    init: async () => {
      if (initialized) return;
      initialized = true;
      set({ mediaUrl: await api.mediaUrl() });
      void get().refreshTiers();
      const e = engine();
      e.ev = {
        ...e.ev,
        onTime: (cur, dur) => {
          set({ position: cur, duration: dur || get().duration });
          const c = get().current;
          if (c && !recorded && cur > Math.min(30, (dur || 60) / 2)) {
            recorded = true;
            errorStreak = 0;
            void api.recordPlay(c.id, Math.round(cur * 1000)).then(() => scheduleCloudSync());
          }
        },
        onPlayState: (playing) => set({ playing }),
        onEnded: () => {
          if (get().sleepMode === "track") { emitBehaviorSignal(false); set({ playing: false, sleepMode: "off" }); return; }
          void advance(true, false);
        },
        onAdvance: () => {
          if (get().sleepMode === "track") { emitBehaviorSignal(false); engine().pause(); set({ sleepMode: "off" }); return; }
          void advance(false, false);
        },
        onError: (msg) => {
          set({ error: msg });
          errorStreak += 1;
          if (errorStreak <= 3) setTimeout(() => void get().next(false), 1200);
        },
        onSegmentSkipped: (seg, from) => set({ skipToast: { seg, from } }),
      };
      get().applyAudioSettings();
      useSettings.subscribe(() => get().applyAudioSettings());
      if ("mediaSession" in navigator) {
        const ms = navigator.mediaSession;
        ms.setActionHandler("play", () => get().togglePlay());
        ms.setActionHandler("pause", () => get().togglePlay());
        ms.setActionHandler("nexttrack", () => void get().next(true));
        ms.setActionHandler("previoustrack", () => void get().prev());
        ms.setActionHandler("seekto", (d) => d.seekTime != null && get().seek(d.seekTime));
      }
    },

    playTrack: async (t, context, name) => {
      const s = get();
      if (offline() && !t.localPath) { set({ error: "Offline mode: this track is not downloaded" }); return; }
      if (s.current && s.current.id !== t.id) emitBehaviorSignal(true);
      const hist = s.current ? [...s.history, s.current].slice(-50) : s.history;
      if (context) {
        const idx = Math.max(0, context.findIndex((x) => x.id === t.id));
        let ctx = context, cidx = idx;
        if (s.shuffle) { ctx = [t, ...shuffled(context.filter((x) => x.id !== t.id))]; cidx = 0; }
        set({ context: ctx, contextOrig: context, contextIdx: cidx, contextName: name ?? "", radioQueue: [], history: hist, smartMode: "adaptive" });
      } else {
        set({ context: [t], contextOrig: [t], contextIdx: 0, contextName: name ?? "", radioQueue: [], history: hist, smartMode: "adaptive" });
      }
      await start(t, true);

      // Auto-Adaptive Smart Queue:
      // - If user picked a single song (or < 3 upcoming tracks), automatically build a full adaptive queue behind it.
      // - If user picked a song inside a playlist/collection, automatically adapt the upcoming tracks.
      const cur = get();
      const remaining = cur.context.length - (cur.contextIdx + 1);
      if (remaining < 3 && !offline()) {
        const seedId = t.id;
        set({ smartBusy: true });
        void (async () => {
          try {
            const exclude = [seedId, ...get().context.map((x) => x.id), ...get().history.slice(-15).map((x) => x.id)];
            const res = await api.buildSmartFlow(seedId, Array.from(new Set(exclude)), 18);
            if (get().current?.id === seedId && res.tracks.length) {
              const nowCtx = get().context;
              set({
                context: [...nowCtx, ...res.tracks],
                contextOrig: [...nowCtx, ...res.tracks],
                contextName: cur.contextName || `Auto-Flow · ${t.artist || t.title}`,
                flowScore: res.flowScore,
                smartSummary: res.summary,
                lockedCount: 3,
                trackBadges: { ...get().trackBadges, ...res.trackBadges },
              });
              schedulePreload();
            }
          } catch { /* best effort */ } finally {
            if (get().current?.id === seedId) set({ smartBusy: false });
          }
        })();
      } else if (remaining >= 2) {
        void get().optimizeUpcoming("adaptive", 3);
      }
    },

    playContext: async (tracks, startIdx, name, shuffle) => {
      if (!tracks.length) return;
      if (shuffle !== undefined) set({ shuffle });
      await get().playTrack(tracks[startIdx] ?? tracks[0], tracks, name);
    },

    setSmartMode: async (mode) => {
      set({ smartMode: mode });
      if (mode === "off") {
        // Restore original playlist order around current track
        const s = get();
        if (s.contextOrig.length && s.current) {
          const idx = Math.max(0, s.contextOrig.findIndex((x) => x.id === s.current?.id));
          set({ context: s.contextOrig, contextIdx: idx, flowScore: null, smartSummary: "Standard order" });
          schedulePreload();
        }
        return;
      }
      if (mode === "flow") {
        await get().startSmartFlow(get().current);
        return;
      }
      await get().optimizeUpcoming(mode, 0);
    },

    optimizeUpcoming: async (overrideMode, lockOverride) => {
      const s = get();
      const mode = overrideMode ?? s.smartMode;
      if (mode === "off" || mode === "flow") return;
      const upcoming = s.context.slice(s.contextIdx + 1);
      if (upcoming.length < 2) return;
      const lock = lockOverride ?? 3;
      set({ smartBusy: true });
      try {
        const res = await api.optimizeSmartQueue(
          upcoming.map((t) => t.id),
          s.current?.id ?? null,
          mode,
          lock,
        );
        const curState = get();
        // Verify we are still in the same context
        if (curState.current?.id === s.current?.id) {
          const prefix = curState.context.slice(0, curState.contextIdx + 1);
          set({
            context: [...prefix, ...res.tracks],
            flowScore: res.flowScore,
            smartSummary: res.summary,
            lockedCount: res.lockedCount,
            trackBadges: { ...curState.trackBadges, ...res.trackBadges },
          });
          schedulePreload();
        }
      } catch { /* ignore */ } finally {
        set({ smartBusy: false });
      }
    },

    startSmartFlow: async (seed) => {
      const s = get();
      const targetSeed = seed ?? s.current;
      set({ smartBusy: true, smartMode: "flow" });
      try {
        const exclude = s.history.slice(-15).map((t) => t.id);
        const res = await api.buildSmartFlow(targetSeed?.id ?? null, exclude, 20);
        if (!res.tracks.length) {
          set({ smartBusy: false, error: "Add a few songs to your library or play a track to start Smart Flow" });
          return;
        }
        if (targetSeed && s.current?.id === targetSeed.id) {
          set({
            context: [targetSeed, ...res.tracks],
            contextOrig: [targetSeed, ...res.tracks],
            contextIdx: 0,
            contextName: `Smart Flow • ${targetSeed.artist || targetSeed.title}`,
            radioQueue: [],
            flowScore: res.flowScore,
            smartSummary: res.summary,
            lockedCount: 3,
            trackBadges: { ...get().trackBadges, ...res.trackBadges },
          });
          schedulePreload();
        } else {
          const first = targetSeed ?? res.tracks[0];
          const rest = targetSeed ? res.tracks : res.tracks.slice(1);
          const all = [first, ...rest];
          set({
            context: all,
            contextOrig: all,
            contextIdx: 0,
            contextName: "Smart Flow",
            radioQueue: [],
            flowScore: res.flowScore,
            smartSummary: res.summary,
            lockedCount: 3,
            trackBadges: { ...get().trackBadges, ...res.trackBadges },
          });
          await start(first, true);
        }
      } catch (e) {
        set({ error: `Smart Flow failed: ${String(e)}` });
      } finally {
        set({ smartBusy: false });
      }
    },

    togglePlay: () => {
      const e = engine();
      if (!get().current) return;
      if (e.paused) void e.play(); else e.pause();
    },

    next: async (manual = true) => { await advance(true, manual); },

    prev: async () => {
      const s = get();
      if (engine().currentTime > 3 || !s.history.length) { engine().seek(0); return; }
      const prev = s.history[s.history.length - 1];
      const ci = s.context.findIndex((x) => x.id === prev.id);
      set({ history: s.history.slice(0, -1), ...(ci >= 0 ? { contextIdx: ci } : {}) });
      await start(prev, true);
    },

    seek: (t) => { engine().seek(t); set({ position: t }); },

    addToQueue: (t) => { set({ userQueue: [...get().userQueue, t] }); schedulePreload(); },
    playNext: (t) => { set({ userQueue: [t, ...get().userQueue] }); schedulePreload(); },
    removeFromQueue: (i) => { set({ userQueue: get().userQueue.filter((_, k) => k !== i) }); schedulePreload(); },
    moveUserQueue: (from, to) => {
      const q = [...get().userQueue];
      if (to < 0 || to >= q.length) return;
      const [x] = q.splice(from, 1);
      q.splice(to, 0, x);
      set({ userQueue: q });
      schedulePreload();
    },
    clearUserQueue: () => { set({ userQueue: [] }); schedulePreload(); },

    playFromUserQueue: async (i) => {
      const s = get();
      const target = s.userQueue[i];
      if (!target) return;
      if (offline() && !target.localPath) { set({ error: "Offline mode: this track is not downloaded" }); return; }
      emitBehaviorSignal(true);
      const hist = s.current ? [...s.history, s.current].slice(-50) : s.history;
      const nextQueue = s.userQueue.filter((_, k) => k !== i);
      set({ userQueue: nextQueue, history: hist });
      await start(target, true);
    },

    jumpToContextIndex: async (idx) => {
      const s = get();
      const target = s.context[idx];
      if (!target) return;
      if (offline() && !target.localPath) { set({ error: "Offline mode: this track is not downloaded" }); return; }
      emitBehaviorSignal(true);
      const hist = s.current ? [...s.history, s.current].slice(-50) : s.history;
      set({ contextIdx: idx, history: hist });
      await start(target, true);
    },

    moveUpcomingContext: (fromOffset, toOffset) => {
      const s = get();
      const base = s.contextIdx + 1;
      const upcoming = s.context.slice(base);
      if (fromOffset < 0 || toOffset < 0 || fromOffset >= upcoming.length || toOffset >= upcoming.length || fromOffset === toOffset) return;
      const [moved] = upcoming.splice(fromOffset, 1);
      upcoming.splice(toOffset, 0, moved);
      // Lock through the target slot so background adaptive passes respect manual user drags
      const nextLock = Math.max(s.lockedCount, toOffset + 1);
      set({
        context: [...s.context.slice(0, base), ...upcoming],
        lockedCount: Math.min(nextLock, 12),
      });
      schedulePreload();
    },

    removeUpcomingContext: (offset) => {
      const s = get();
      const idx = s.contextIdx + 1 + offset;
      if (idx <= s.contextIdx || idx >= s.context.length) return;
      const nextCtx = s.context.filter((_, k) => k !== idx);
      set({ context: nextCtx });
      schedulePreload();
      void ensureRadio();
    },

    playFromRadioQueue: async (i) => {
      const s = get();
      const target = s.radioQueue[i];
      if (!target) return;
      emitBehaviorSignal(true);
      const hist = s.current ? [...s.history, s.current].slice(-50) : s.history;
      const nextRadio = s.radioQueue.slice(i + 1);
      set({
        context: [...s.context, target],
        contextIdx: s.context.length,
        radioQueue: nextRadio,
        history: hist,
      });
      await start(target, true);
    },

    removeFromRadioQueue: (i) => {
      set({ radioQueue: get().radioQueue.filter((_, k) => k !== i) });
      schedulePreload();
      void ensureRadio();
    },

    toggleShuffle: () => {
      const s = get();
      const on = !s.shuffle;
      if (!s.context.length) { set({ shuffle: on }); return; }
      const cur = s.current;
      if (on) {
        const rest = shuffled(s.contextOrig.filter((x) => x.id !== cur?.id));
        set({ shuffle: true, context: cur ? [cur, ...rest] : rest, contextIdx: cur ? 0 : -1 });
      } else {
        const idx = Math.max(0, s.contextOrig.findIndex((x) => x.id === cur?.id));
        set({ shuffle: false, context: s.contextOrig, contextIdx: idx });
      }
      schedulePreload();
    },

    cycleRepeat: () => {
      const m: RepeatMode = get().repeat === "off" ? "all" : get().repeat === "all" ? "one" : "off";
      set({ repeat: m });
      schedulePreload();
    },

    setSleep: (m) => {
      if (sleepTimer) clearTimeout(sleepTimer);
      sleepTimer = null;
      if (typeof m === "number") {
        set({ sleepMode: m, sleepEndsAt: Date.now() + m * 60000 });
        sleepTimer = setTimeout(() => { engine().fadeOutPause(5); set({ sleepMode: "off", sleepEndsAt: null }); }, m * 60000);
      } else {
        set({ sleepMode: m, sleepEndsAt: null });
      }
      schedulePreload();
    },

    undoSkip: () => {
      const t = get().skipToast;
      if (!t) return;
      engine().undoSkip();
      engine().seek(Math.max(0, t.from - 0.5));
      set({ skipToast: null });
    },
  };
});
