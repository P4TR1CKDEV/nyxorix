import { create } from "zustand";
import { persist } from "zustand/middleware";
import { api } from "../lib/tauri";

export const EQ_PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  "Bass Boost": [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
  Rock: [4, 3, 2, -1, -2, -1, 2, 3, 4, 4],
  Pop: [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
  Electronic: [5, 4, 1, 0, -2, 2, 1, 3, 4, 5],
  Acoustic: [3, 3, 2, 1, 2, 2, 3, 3, 2, 1],
  Vocal: [-2, -2, -1, 2, 4, 4, 3, 1, 0, -1],
  "Hip-Hop": [5, 4, 2, 3, -1, -1, 2, 0, 2, 3],
};

interface SettingsState {
  eq: number[];
  eqPreset: string;
  preamp: number;
  soundBoost: number;
  crossfade: number;
  gapless: boolean;
  normalize: boolean;
  sponsorBlock: boolean;
  smartRadio: boolean;
  offlineMode: boolean;
  volume: number;
  translateLang: string;
  backend: Record<string, unknown>;
  set: (p: Partial<SettingsState>) => void;
  loadBackend: () => Promise<void>;
  setBackend: (key: string, value: unknown) => Promise<void>;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set, get) => ({
      eq: EQ_PRESETS.Flat,
      eqPreset: "Flat",
      preamp: 0,
      soundBoost: 100,
      crossfade: 0,
      gapless: true,
      normalize: false,
      sponsorBlock: true,
      smartRadio: true,
      offlineMode: false,
      volume: 0.8,
      translateLang: "en",
      backend: {},
      set: (p) => set(p),
      loadBackend: async () => { set({ backend: await api.getSettings().catch(() => ({})) }); },
      setBackend: async (key, value) => {
        await api.setSetting(key, value);
        set({ backend: { ...get().backend, [key]: value } });
      },
    }),
    {
      name: "spotcopy-settings",
      partialize: (s) => ({
        eq: s.eq, eqPreset: s.eqPreset, preamp: s.preamp, soundBoost: s.soundBoost, crossfade: s.crossfade, gapless: s.gapless, normalize: s.normalize,
        sponsorBlock: s.sponsorBlock, smartRadio: s.smartRadio, offlineMode: s.offlineMode, volume: s.volume, translateLang: s.translateLang,
      }),
    },
  ),
);
