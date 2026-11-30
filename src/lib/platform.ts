/** Detects whether SpotCopy is running inside the native Tauri desktop/Android app or as a Web Player. */
export function isTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}
