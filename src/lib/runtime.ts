import { isTauri } from "./platform";

/**
 * Public Web Player base URL used by desktop/mobile builds to check for updates,
 * fetch announcements, and load public runtime configuration without embedding
 * any backend keys or secrets inside the compiled executable.
 */
const PRIMARY_PORTAL = "https://player.your-domain.com";
export const FALLBACK_PORTAL = "https://your-app.pages.dev";

export function apiBaseUrl(): string {
  const custom = ((import.meta.env.VITE_PORTAL_URL as string | undefined) ?? "").trim().replace(/\/+$/, "");
  if (custom) return custom;
  return isTauri() ? PRIMARY_PORTAL : "";
}

export const APP_VERSION = "0.1.0";
