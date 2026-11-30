import { create } from "zustand";
import { persist } from "zustand/middleware";
import { syncAllWithSupabase } from "../lib/cloudSync";
import { isTauri } from "../lib/platform";
import {
  ensureValidSession, initRuntimeSupabaseConfig, isSupabaseConfigured, sbDeleteAccount, sbLogin, sbLogout, sbRegister, sbUpdatePassword, sbUpdateProfile,
} from "../lib/supabase";
import { api } from "../lib/tauri";
import type { Account } from "../types/music";

const ENV_SYNC_URL = (import.meta.env.VITE_SYNC_SERVER_URL as string | undefined)?.trim() ?? "";

interface AuthState {
  account: Account | null;
  loaded: boolean;
  serverUrl: string;
  localAvatar: string | null;
  syncing: boolean;
  lastSync: number | null;
  syncMsg: string | null;
  setServerUrl: (u: string) => void;
  load: () => Promise<void>;
  guest: () => Promise<void>;
  register: (username: string, email: string, password: string, display: string) => Promise<void>;
  login: (login: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  updatePassword: (newPassword: string) => Promise<void>;
  updateProfilePhoto: (avatarUrl: string | null) => Promise<void>;
  deleteAccount: () => Promise<void>;
  sync: (onDone?: () => void) => Promise<void>;
}

export const useAuth = create<AuthState>()(
  persist(
    (set, get) => ({
      account: null,
      loaded: false,
      serverUrl: ENV_SYNC_URL,
      localAvatar: null,
      syncing: false,
      lastSync: null,
      syncMsg: null,
      setServerUrl: (serverUrl) => set({ serverUrl }),

      load: async () => {
        await initRuntimeSupabaseConfig();
        let account = await api.currentAccount();
        const savedAvatar = get().localAvatar;
        if (isTauri() && isSupabaseConfigured()) {
          const sess = await ensureValidSession().catch(() => null);
          if (sess) {
            account = account && !account.isGuest
              ? { ...account, avatarUrl: sess.user.avatarUrl ?? savedAvatar, syncToken: sess.accessToken, syncServerUrl: "cloud" }
              : {
                  id: sess.user.id,
                  username: sess.user.username,
                  email: sess.user.email,
                  displayName: sess.user.displayName,
                  avatarUrl: sess.user.avatarUrl ?? savedAvatar,
                  isGuest: false,
                  syncToken: sess.accessToken,
                  syncServerUrl: "cloud",
                  createdAt: Date.now(),
                };
          }
        } else if (account) {
          const sess = await ensureValidSession().catch(() => null);
          account = { ...account, avatarUrl: sess?.user.avatarUrl ?? account.avatarUrl ?? savedAvatar };
        }
        set({ account, loaded: true });
      },

      guest: async () => { set({ account: await api.continueAsGuest() }); },

      register: async (u, e, p, d) => {
        await initRuntimeSupabaseConfig();
        if (isTauri()) {
          let cloudToken: string | null = null;
          let cloudAccount: Account | null = null;
          if (isSupabaseConfigured()) {
            const sess = await sbRegister(u, e, p, d);
            cloudToken = sess.accessToken;
            cloudAccount = {
              id: sess.user.id,
              username: sess.user.username,
              email: sess.user.email,
              displayName: sess.user.displayName,
              isGuest: false,
              syncToken: sess.accessToken,
              syncServerUrl: "cloud",
              createdAt: Date.now(),
            };
          }
          // Mirror locally in SQLite for offline support
          const local = await api.register("", u, e, p, d).catch(() => api.login("", u, p).catch(() => null));
          const account: Account = cloudAccount ?? local!;
          if (cloudToken) account.syncToken = cloudToken;
          set({ account });
          void get().sync();
          return;
        }

        const account = await api.register("", u, e, p, d);
        set({ account });
        void get().sync();
      },

      login: async (l, p) => {
        await initRuntimeSupabaseConfig();
        if (isTauri()) {
          if (isSupabaseConfigured()) {
            try {
              const sess = await sbLogin(l, p);
              // Keep local SQLite mirrored so offline mode works too
              await api.login("", sess.user.username, p)
                .catch(() => api.register("", sess.user.username, sess.user.email, p, sess.user.displayName))
                .catch(() => null);
              const account: Account = {
                id: sess.user.id,
                username: sess.user.username,
                email: sess.user.email,
                displayName: sess.user.displayName,
                isGuest: false,
                syncToken: sess.accessToken,
                syncServerUrl: "cloud",
                createdAt: Date.now(),
              };
              set({ account });
              void get().sync();
              return;
            } catch (cloudErr) {
              // If offline, try local SQLite account; otherwise show the real auth error
              if (navigator.onLine) {
                const localFallback = await api.login("", l, p).catch(() => null);
                if (!localFallback) throw cloudErr;
                set({ account: localFallback });
                return;
              }
            }
          }
          const local = await api.login("", l, p);
          set({ account: local });
          return;
        }

        const account = await api.login("", l, p);
        set({ account });
        void get().sync();
      },

      logout: async () => {
        await api.logout().catch(() => {});
        await sbLogout().catch(() => {});
        set({ account: null, localAvatar: null, syncMsg: null, lastSync: null });
      },

      updatePassword: async (newPassword) => {
        if (newPassword.length < 6) throw new Error("Password must be at least 6 characters");
        await initRuntimeSupabaseConfig();
        if (!isSupabaseConfigured()) throw new Error("Cloud account required to change password");
        await sbUpdatePassword(newPassword);
      },

      updateProfilePhoto: async (avatarUrl) => {
        const cur = get().account;
        set({ localAvatar: avatarUrl, account: cur ? { ...cur, avatarUrl } : null });
        if (cur && !cur.isGuest && isSupabaseConfigured()) {
          await sbUpdateProfile({ avatarUrl }).catch(() => {});
        }
      },

      deleteAccount: async () => {
        await initRuntimeSupabaseConfig();
        if (isSupabaseConfigured()) {
          await sbDeleteAccount();
        }
        await api.logout().catch(() => {});
        try { localStorage.removeItem("spotcopy_web_store_v1"); } catch { /* ignore */ }
        set({ account: null, localAvatar: null, syncMsg: null, lastSync: null });
      },

      sync: async (onDone) => {
        const a = get().account;
        if (!a || a.isGuest || get().syncing) return;
        set({ syncing: true });
        try {
          const r = await syncAllWithSupabase();
          set({ lastSync: Date.now(), syncMsg: `Synced · ↑${r.pushed} ↓${r.pulled}` });
          onDone?.();
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e).replace(/^Error:\s*/i, "");
          set({ syncMsg: msg });
        } finally {
          set({ syncing: false });
        }
      },
    }),
    { name: "spotcopy-auth", partialize: (s) => ({ serverUrl: s.serverUrl, lastSync: s.lastSync, localAvatar: s.localAvatar }) }
  )
);
