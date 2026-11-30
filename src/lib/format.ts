export function fmtTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function fmtDuration(ms: number): string {
  return fmtTime(ms / 1000);
}

export function fmtBytes(n?: number | null): string {
  if (!n) return "0 MB";
  const mb = n / (1024 * 1024);
  return mb > 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

export function fmtListening(ms: number): string {
  const h = Math.floor(ms / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  return h > 0 ? `${h}h ${m}m` : `${m} min`;
}

export function basename(p: string): string {
  return p.split(/[\\/]/).pop() ?? p;
}

export function isUrl(s: string): boolean {
  return /^(https?:\/\/|spotify:)/i.test(s.trim());
}
