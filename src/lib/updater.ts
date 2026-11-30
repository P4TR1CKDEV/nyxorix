import { isTauri } from "./platform";
import { apiBaseUrl, APP_VERSION, FALLBACK_PORTAL } from "./runtime";
import { api } from "./tauri";

export interface UpdateManifest {
  version: string;
  notes: string;
  installerUrl?: string;
  downloadUrl?: string;
  publishedAt?: string;
}

export function isNewerVersion(remote: string, current = APP_VERSION): boolean {
  const parse = (v: string) => v.replace(/^v/i, "").split(".").map((n) => parseInt(n, 10) || 0);
  const a = parse(remote);
  const b = parse(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

export async function checkForAppUpdate(): Promise<UpdateManifest | null> {
  if (!isTauri()) return null;
  for (const base of Array.from(new Set([apiBaseUrl(), FALLBACK_PORTAL]))) {
    try {
      const r = await fetch(`${base}/updates/latest.json?t=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) continue;
      const manifest = (await r.json()) as UpdateManifest;
      if (!manifest?.version) continue;
      return isNewerVersion(manifest.version, APP_VERSION) ? manifest : null;
    } catch { /* try fallback */ }
  }
  return null;
}

export async function installAppUpdate(manifest: UpdateManifest): Promise<void> {
  const url = manifest.installerUrl || manifest.downloadUrl;
  if (!url) throw new Error("No installer URL provided in update manifest");
  await api.downloadAndLaunchUpdate(url);
}
