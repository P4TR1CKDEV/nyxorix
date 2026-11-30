import { Volume2, Zap } from "lucide-react";
import { EQ_FREQS } from "../audio/AudioEngine";
import { isTauri } from "../lib/platform";
import { EQ_PRESETS, useSettings } from "../store/useSettings";
import { useUi } from "../store/useUi";
import { Modal } from "./common";

const label = (f: number) => (f >= 1000 ? `${f / 1000}k` : `${f}`);
const BOOST_STEPS = [100, 150, 200, 250, 300];

export function EqualizerModal() {
  const close = () => useUi.setState({ eqOpen: false });
  const s = useSettings();
  const boosted = s.soundBoost > 100;
  const native = isTauri();
  const row = "flex items-center justify-between py-2 border-b border-white/5";

  return (
    <Modal title="Audio, Sound Booster & Equalizer" onClose={close} wide>
      {/* Sound Booster Card (100% - 300% with transparent anti-clipping limiter) */}
      <div className="glass-card rounded-2xl p-4 mb-5 border border-white/10">
        <div className="flex items-center justify-between gap-2 mb-2.5">
          <div className="flex items-center gap-2">
            <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${
              boosted ? "bg-gradient-to-tr from-fuchsia-500 to-cyan-400 text-white shadow-lg shadow-fuchsia-500/30" : "bg-white/10 text-white/60"
            }`}>
              <Zap size={16} />
            </div>
            <div>
              <div className="text-sm font-bold text-white flex items-center gap-2">
                Sound Booster
                {boosted && <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-400/15 text-emerald-300 font-semibold">Anti-Clip Active</span>}
              </div>
              <div className="text-[11px] text-white/45">
                {native ? "Boost loudness cleanly up to 300% without harsh distortion" : "Full 300% DSP boost is active in the Windows & Android desktop app"}
              </div>
            </div>
          </div>
          <div className={`text-xl font-extrabold tabular-nums ${boosted ? "bg-gradient-to-r from-fuchsia-300 to-cyan-300 bg-clip-text text-transparent" : "text-white/75"}`}>
            {s.soundBoost}%
          </div>
        </div>

        <div className="flex items-center gap-3 mb-2.5">
          <Volume2 size={15} className="text-white/45 shrink-0" />
          <input
            type="range"
            min={100}
            max={300}
            step={5}
            value={s.soundBoost}
            onChange={(e) => s.set({ soundBoost: parseInt(e.target.value, 10) })}
            className="flex-1"
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {BOOST_STEPS.map((v) => (
            <button
              key={v}
              onClick={() => s.set({ soundBoost: v })}
              className={`px-3 py-1 rounded-full text-[11px] font-semibold transition ${
                s.soundBoost === v
                  ? "bg-gradient-to-r from-fuchsia-500 to-cyan-500 text-white shadow"
                  : "bg-white/[0.07] text-white/65 hover:text-white hover:bg-white/15"
              }`}
            >
              {v === 100 ? "Off (100%)" : `${v}%`}
            </button>
          ))}
        </div>
      </div>

      {/* 10-Band Equalizer Presets */}
      <div className="flex flex-wrap gap-2 mb-4">
        {Object.keys(EQ_PRESETS).map((n) => (
          <button key={n} onClick={() => s.set({ eq: EQ_PRESETS[n], eqPreset: n })}
            className={`px-3 py-1 rounded-full text-xs font-semibold transition ${
              s.eqPreset === n ? "bg-gradient-to-r from-indigo-500 to-fuchsia-500 text-white shadow" : "bg-white/[0.08] text-white/75 hover:bg-white/[0.15]"
            }`}>{n}</button>
        ))}
      </div>
      <div className="flex justify-between gap-1 h-40 mb-2">
        {EQ_FREQS.map((f, i) => (
          <div key={f} className="flex flex-col items-center flex-1 gap-1">
            <span className="text-[10px] text-muted">{s.eq[i] > 0 ? "+" : ""}{s.eq[i]}</span>
            <input type="range" min={-12} max={12} step={1} value={s.eq[i]}
              onChange={(e) => { const eq = [...s.eq]; eq[i] = parseInt(e.target.value, 10); s.set({ eq, eqPreset: "Custom" }); }}
              className="flex-1 w-1" style={{ writingMode: "vertical-lr", direction: "rtl", appearance: "slider-vertical" as never }} />
            <span className="text-[10px] text-muted">{label(f)}</span>
          </div>
        ))}
      </div>
      <div className={row}><span className="text-sm">Preamp ({s.preamp} dB)</span>
        <input type="range" min={-12} max={12} value={s.preamp} onChange={(e) => s.set({ preamp: parseInt(e.target.value, 10) })} className="w-48" /></div>
      <div className={row}><span className="text-sm">Crossfade ({s.crossfade}s)</span>
        <input type="range" min={0} max={12} value={s.crossfade} onChange={(e) => s.set({ crossfade: parseInt(e.target.value, 10) })} className="w-48" /></div>
      <div className={row}><span className="text-sm">Gapless playback</span>
        <input type="checkbox" checked={s.gapless} onChange={(e) => s.set({ gapless: e.target.checked })} /></div>
      <div className={row}><span className="text-sm">Volume normalization</span>
        <input type="checkbox" checked={s.normalize} onChange={(e) => s.set({ normalize: e.target.checked })} /></div>
      <div className={row}><span className="text-sm">SponsorBlock (skip non-music parts)</span>
        <input type="checkbox" checked={s.sponsorBlock} onChange={(e) => s.set({ sponsorBlock: e.target.checked })} /></div>
    </Modal>
  );
}
