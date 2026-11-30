import type { Segment } from "../types/music";
import { isTauri } from "../lib/platform";
import { WebYouTubeEngine } from "./WebYouTubeEngine";

export const EQ_FREQS = [32, 64, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

interface Deck {
  el: HTMLAudioElement;
  gain: GainNode;
  src: MediaElementAudioSourceNode;
}

export interface EngineEvents {
  onTime?: (cur: number, dur: number) => void;
  onPlayState?: (playing: boolean) => void;
  /** Active deck finished and nothing was preloaded: caller should advance. */
  onEnded?: () => void;
  /** Engine switched itself to the preloaded next track (gapless/crossfade): caller should advance queue state. */
  onAdvance?: () => void;
  onError?: (msg: string) => void;
  onSegmentSkipped?: (seg: Segment, from: number) => void;
  onQualityChange?: (q: import("./WebYouTubeEngine").YtQuality) => void;
}

export class AudioEngine {
  private ctx: AudioContext;
  private decks: Deck[];
  private active = 0;
  private filters: BiquadFilterNode[] = [];
  private preamp: GainNode;
  private comp: DynamicsCompressorNode;
  private boost: GainNode;
  private limiter: DynamicsCompressorNode;
  private master: GainNode;
  private nextUrl: string | null = null;
  private crossfading = false;
  private loadSeq = 0;
  private segments: Segment[] = [];
  private suppressUntil = 0;
  ev: EngineEvents = {};
  crossfadeSec = 0;
  sponsorBlock = true;

  constructor() {
    this.ctx = new AudioContext();
    this.master = this.ctx.createGain();
    this.preamp = this.ctx.createGain();
    this.comp = this.ctx.createDynamicsCompressor();
    this.boost = this.ctx.createGain();
    this.limiter = this.ctx.createDynamicsCompressor();
    this.setNormalize(false);
    this.setBoost(100);
    let prev: AudioNode = this.preamp;
    for (const f of EQ_FREQS) {
      const b = this.ctx.createBiquadFilter();
      b.type = "peaking";
      b.frequency.value = f;
      b.Q.value = 1.1;
      b.gain.value = 0;
      prev.connect(b);
      prev = b;
      this.filters.push(b);
    }
    prev.connect(this.comp);
    this.comp.connect(this.boost);
    this.boost.connect(this.limiter);
    this.limiter.connect(this.master);
    this.master.connect(this.ctx.destination);
    this.decks = [this.makeDeck(), this.makeDeck()];
  }

  private makeDeck(): Deck {
    const el = new Audio();
    el.crossOrigin = "anonymous";
    el.preload = "auto";
    const src = this.ctx.createMediaElementSource(el);
    const gain = this.ctx.createGain();
    src.connect(gain);
    gain.connect(this.preamp);
    const d = { el, gain, src };
    el.addEventListener("timeupdate", () => this.onTimeUpdate(d));
    el.addEventListener("ended", () => this.onDeckEnded(d));
    el.addEventListener("play", () => d === this.cur && this.ev.onPlayState?.(true));
    el.addEventListener("pause", () => d === this.cur && !this.crossfading && this.ev.onPlayState?.(false));
    el.addEventListener("error", () => {
      if (d === this.cur && el.getAttribute("src")) {
        this.ev.onError?.("Playback failed for this track");
      }
    });
    return d;
  }

  private get cur() { return this.decks[this.active]; }
  private get idle() { return this.decks[1 - this.active]; }

  get currentTime() { return this.cur.el.currentTime; }
  get duration() { return this.cur.el.duration || 0; }
  get paused() { return this.cur.el.paused; }

  private onTimeUpdate(d: Deck) {
    if (d !== this.cur) return;
    const t = d.el.currentTime, dur = d.el.duration || 0;
    this.ev.onTime?.(t, dur);
    if (this.sponsorBlock && this.segments.length && Date.now() > this.suppressUntil) {
      const seg = this.segments.find((s) => t >= s.start && t < s.end - 0.3);
      if (seg) {
        d.el.currentTime = seg.end;
        this.ev.onSegmentSkipped?.(seg, t);
      }
    }
    if (this.nextUrl && this.crossfadeSec > 0 && dur > 0 && !this.crossfading && dur - t <= this.crossfadeSec + 0.05 && dur > this.crossfadeSec * 2) {
      this.startCrossfade();
    }
  }

  private async startCrossfade() {
    if (!this.nextUrl) return;
    this.crossfading = true;
    const from = this.cur, to = this.idle, fade = this.crossfadeSec, now = this.ctx.currentTime;
    to.gain.gain.cancelScheduledValues(now);
    to.gain.gain.setValueAtTime(0, now);
    to.gain.gain.linearRampToValueAtTime(1, now + fade);
    from.gain.gain.cancelScheduledValues(now);
    from.gain.gain.setValueAtTime(from.gain.gain.value, now);
    from.gain.gain.linearRampToValueAtTime(0, now + fade);
    try { await to.el.play(); } catch { /* ignore */ }
    this.active = 1 - this.active;
    this.nextUrl = null;
    this.segments = [];
    this.ev.onAdvance?.();
    setTimeout(() => { from.el.pause(); this.crossfading = false; }, fade * 1000 + 100);
  }

  private async onDeckEnded(d: Deck) {
    if (d !== this.cur || this.crossfading) return;
    if (this.nextUrl) {
      const to = this.idle;
      to.gain.gain.cancelScheduledValues(0);
      to.gain.gain.value = 1;
      this.active = 1 - this.active;
      this.nextUrl = null;
      this.segments = [];
      try { await to.el.play(); } catch { /* ignore */ }
      this.ev.onAdvance?.();
    } else {
      this.ev.onEnded?.();
    }
  }

  async resume() {
    if (this.ctx.state === "suspended") await this.ctx.resume();
  }

  async load(url: string, autoplay = true) {
    const seq = ++this.loadSeq;
    await this.resume();
    if (seq !== this.loadSeq) return;
    this.crossfading = false;
    this.nextUrl = null;
    const c = this.cur;
    this.idle.el.pause();
    this.idle.el.removeAttribute("src");
    c.gain.gain.cancelScheduledValues(0);
    c.gain.gain.value = 1;
    c.el.src = url;
    this.segments = [];
    if (autoplay) {
      try {
        await c.el.play();
      } catch (e) {
        if (seq !== this.loadSeq) return;
        const msg = String(e);
        if ((e instanceof DOMException && e.name === "AbortError") || msg.includes("AbortError")) return;
        this.ev.onError?.(msg);
      }
    }
  }

  /** Preload the next track on the idle deck (gapless / crossfade). */
  preloadNext(url: string | null) {
    this.nextUrl = url;
    const i = this.idle;
    i.gain.gain.cancelScheduledValues(0);
    i.gain.gain.value = 0;
    if (url) { i.el.src = url; i.el.load(); } else { i.el.pause(); i.el.removeAttribute("src"); }
  }

  setSegments(s: Segment[]) { this.segments = s; }
  undoSkip() { this.suppressUntil = Date.now() + 8000; }

  play() {
    return this.resume().then(() => this.cur.el.play()).catch((e) => {
      if ((e instanceof DOMException && e.name === "AbortError") || String(e).includes("AbortError")) return;
    });
  }
  pause() { this.cur.el.pause(); }
  seek(t: number) { this.cur.el.currentTime = t; }
  setVolume(v: number) { this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.01); }

  setEq(bands: number[]) { bands.forEach((g, i) => { if (this.filters[i]) this.filters[i].gain.value = g; }); }
  setPreamp(db: number) { this.preamp.gain.value = Math.pow(10, db / 20); }
  /** Clean Sound Booster (100%–300%) with automatic soft-knee anti-clipping limiter. */
  setBoost(percent: number) {
    const clamped = Math.max(100, Math.min(300, percent || 100));
    const gainVal = clamped / 100;
    this.boost.gain.setTargetAtTime(gainVal, this.ctx.currentTime, 0.015);
    const active = clamped > 100;
    this.limiter.threshold.value = active ? -1.5 : 0;
    this.limiter.knee.value = active ? 4 : 0;
    this.limiter.ratio.value = active ? 18 : 1;
    this.limiter.attack.value = 0.002;
    this.limiter.release.value = 0.12;
  }
  setNormalize(on: boolean) {
    const c = this.comp;
    c.threshold.value = on ? -24 : 0;
    c.ratio.value = on ? 4 : 1;
    c.knee.value = on ? 12 : 0;
    c.attack.value = 0.01;
    c.release.value = 0.25;
  }

  /** Smooth fade-out then pause (sleep timer). */
  fadeOutPause(sec = 5) {
    const g = this.master.gain, now = this.ctx.currentTime, v = g.value;
    g.cancelScheduledValues(now);
    g.setValueAtTime(v, now);
    g.linearRampToValueAtTime(0, now + sec);
    setTimeout(() => { this.pause(); g.cancelScheduledValues(0); g.value = v; }, sec * 1000 + 50);
  }

  setVideoQuality(_q: import("./WebYouTubeEngine").YtQuality) { /* Web IFrame only */ }
}

export type PlayerEngine = AudioEngine | WebYouTubeEngine;

let engine: PlayerEngine | null = null;
export function getEngine(): PlayerEngine {
  if (!engine) engine = isTauri() ? new AudioEngine() : new WebYouTubeEngine();
  return engine;
}
