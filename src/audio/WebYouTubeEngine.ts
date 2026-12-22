import type { Segment } from "../types/music";
import type { EngineEvents } from "./AudioEngine";

export type YtQuality = "tiny" | "small" | "medium" | "large" | "hd720" | "default";

export const YT_QUALITY_OPTIONS: { value: YtQuality; label: string }[] = [
  { value: "tiny", label: "144p" },
  { value: "small", label: "240p" },
  { value: "medium", label: "360p" },
  { value: "large", label: "480p" },
  { value: "hd720", label: "720p" },
  { value: "default", label: "Auto" },
];

const QUALITY_ORDER: YtQuality[] = ["tiny", "small", "medium", "large", "hd720"];

interface YTPlayer {
  loadVideoById(videoIdOrOpts: string | { videoId: string; suggestedQuality?: string }): void;
  cueVideoById(videoIdOrOpts: string | { videoId: string; suggestedQuality?: string }): void;
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead?: boolean): void;
  setVolume(vol: number): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  setPlaybackQuality?(suggestedQuality: string): void;
  setPlaybackQualityRange?(minQuality: string, maxQuality: string): void;
  getAvailableQualityLevels?(): string[];
  getPlaybackQuality?(): string;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          height?: string;
          width?: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: () => void;
            onStateChange?: (e: { data: number }) => void;
            onPlaybackQualityChange?: (e: { data: string }) => void;
            onError?: (e: { data: number }) => void;
          };
        }
      ) => YTPlayer;
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeIframeApi(): Promise<void> {
  if (window.YT?.Player) return Promise.resolve();
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise<void>((resolve) => {
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve();
    };
    const s = document.createElement("script");
    s.src = "https://www.youtube.com/iframe_api";
    s.async = true;
    document.head.appendChild(s);
  });
  return ytApiPromise;
}

/**
 * 100% serverless Web Player audio engine backed by the official YouTube IFrame Player API.
 * Used ONLY in browser mode; Windows & Android keep the native Rust AudioEngine untouched.
 */
export class WebYouTubeEngine {
  ev: EngineEvents = {};
  crossfadeSec = 0;
  sponsorBlock = true;

  private player: YTPlayer | null = null;
  private readyPromise: Promise<YTPlayer> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private segments: Segment[] = [];
  private suppressUntil = 0;
  private volume = 1;
  private _paused = true;
  private preferredQuality: YtQuality = "tiny"; // Always 144p by default unless user changes it
  private enforceQualityUntil = 0;

  get currentTime() { return this.player?.getCurrentTime?.() ?? 0; }
  get duration() { return this.player?.getDuration?.() ?? 0; }
  get paused() { return this._paused; }

  private applyQuality(p: YTPlayer | null = this.player) {
    if (!p) return;
    try {
      if (this.preferredQuality === "default") {
        p.setPlaybackQualityRange?.("tiny", "highres");
        p.setPlaybackQuality?.("default");
        return;
      }
      let target: string = this.preferredQuality;
      const avail = p.getAvailableQualityLevels?.() ?? [];
      if (avail.length > 0 && !avail.includes(target)) {
        const wantIdx = QUALITY_ORDER.indexOf(this.preferredQuality);
        // Prefer closest available low resolution if exact 144p isn't encoded on a specific upload
        const candidate =
          QUALITY_ORDER.slice(wantIdx + 1).find((q) => avail.includes(q)) ??
          QUALITY_ORDER.slice(0, wantIdx).reverse().find((q) => avail.includes(q));
        if (candidate) target = candidate;
      }
      p.setPlaybackQualityRange?.(target, target);
      p.setPlaybackQuality?.(target);
    } catch {
      /* ignore cross-frame timing errors */
    }
  }

  setVideoQuality(q: YtQuality) {
    this.preferredQuality = q;
    this.enforceQualityUntil = Date.now() + 3000;
    this.applyQuality();
  }

  private ensurePlayer(): Promise<YTPlayer> {
    if (this.player) return Promise.resolve(this.player);
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = (async () => {
      await loadYouTubeIframeApi();
      let host = document.getElementById("spotcopy-yt-host");
      if (!host) {
        let stage = document.getElementById("nyxorix-yt-stage-inner");
        if (!stage) {
          stage = document.createElement("div");
          stage.id = "nyxorix-yt-stage-inner";
          stage.style.cssText = "position:fixed;left:-9999px;top:0;width:200px;height:200px;visibility:hidden;pointer-events:none;";
          document.body.appendChild(stage);
        }
        host = document.createElement("div");
        host.id = "spotcopy-yt-host";
        host.style.cssText = "width:100%;height:100%;";
        stage.appendChild(host);
      }
      return new Promise<YTPlayer>((resolve) => {
        const p = new window.YT!.Player(host!, {
          height: "100%",
          width: "100%",
          playerVars: {
            autoplay: 1,
            controls: 1,
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            vq: "tiny",
            origin: window.location.origin,
          },
          events: {
            onReady: () => {
              this.player = p;
              p.setVolume(Math.round(this.volume * 100));
              this.applyQuality(p);
              this.startTicker();
              resolve(p);
            },
            onStateChange: (e) => {
              // -1 = UNSTARTED, 3 = BUFFERING, 1 = PLAYING, 2 = PAUSED, 0 = ENDED, 5 = CUED
              if (e.data === -1 || e.data === 3 || e.data === 5) {
                this.applyQuality(p);
              } else if (e.data === 1) {
                this._paused = false;
                if (Date.now() < this.enforceQualityUntil) this.applyQuality(p);
                this.ev.onPlayState?.(true);
              } else if (e.data === 2) {
                this._paused = true;
                this.ev.onPlayState?.(false);
              } else if (e.data === 0) {
                this._paused = true;
                this.ev.onEnded?.();
              }
            },
            onPlaybackQualityChange: (e) => {
              const incoming = e.data;
              if (Date.now() < this.enforceQualityUntil && this.preferredQuality !== "default" && incoming !== this.preferredQuality) {
                this.applyQuality(p);
                return;
              }
              // User changed quality manually inside YouTube's gear menu — honor their selection
              const valid = YT_QUALITY_OPTIONS.find((o) => o.value === incoming)?.value;
              if (valid && Date.now() >= this.enforceQualityUntil) {
                this.preferredQuality = valid;
                this.ev.onQualityChange?.(valid);
              }
            },
            onError: (e) => {
              this._paused = true;
              this.ev.onError?.(`YouTube playback unavailable (code ${e.data})`);
            },
          },
        });
      });
    })();
    return this.readyPromise;
  }

  private startTicker() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (!this.player || this._paused) return;
      const t = this.player.getCurrentTime?.() ?? 0;
      const dur = this.player.getDuration?.() ?? 0;
      this.ev.onTime?.(t, dur);
      if (this.sponsorBlock && this.segments.length && Date.now() > this.suppressUntil) {
        const seg = this.segments.find((s) => t >= s.start && t < s.end - 0.3);
        if (seg) {
          this.player.seekTo(seg.end, true);
          this.ev.onSegmentSkipped?.(seg, t);
        }
      }
    }, 250);
  }

  async resume() { /* no-op for IFrame */ }

  async load(urlOrYt: string, autoplay = true) {
    const videoId = urlOrYt.startsWith("yt:") ? urlOrYt.slice(3) : urlOrYt;
    if (!videoId) {
      this.ev.onError?.("No playable YouTube stream ID for this track");
      return;
    }
    this.segments = [];
    this.enforceQualityUntil = Date.now() + 3500;
    const p = await this.ensurePlayer();
    p.setVolume(Math.round(this.volume * 100));
    const suggestedQuality = this.preferredQuality;
    if (autoplay) p.loadVideoById({ videoId, suggestedQuality });
    else p.cueVideoById({ videoId, suggestedQuality });
    this.applyQuality(p);
    setTimeout(() => this.applyQuality(p), 350);
    setTimeout(() => this.applyQuality(p), 1200);
  }

  preloadNext(_url: string | null) { /* not supported by single YT IFrame */ }
  setSegments(s: Segment[]) { this.segments = s; }
  undoSkip() { this.suppressUntil = Date.now() + 8000; }

  async play() {
    const p = await this.ensurePlayer();
    p.playVideo();
  }
  pause() { this.player?.pauseVideo(); }
  seek(t: number) { this.player?.seekTo(t, true); }
  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    this.player?.setVolume(Math.round(this.volume * 100));
  }

  // Web Audio DSP controls are native-only; safe no-ops in browser IFrame mode
  setEq(_bands: number[]) {}
  setPreamp(_db: number) {}
  setBoost(_percent: number) {}
  setNormalize(_on: boolean) {}

  fadeOutPause(sec = 5) {
    const startVol = this.volume;
    const steps = 15;
    let step = 0;
    const h = setInterval(() => {
      step++;
      this.setVolume(startVol * Math.max(0, 1 - step / steps));
      if (step >= steps) {
        clearInterval(h);
        this.pause();
        this.setVolume(startVol);
      }
    }, (sec * 1000) / steps);
  }
}
