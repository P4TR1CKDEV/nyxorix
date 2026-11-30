export interface LyricWord {
  start: number;
  text: string;
}
export interface LyricLine {
  time: number;
  end?: number;
  text: string;
  words?: LyricWord[];
}

/** Parse standard LRC: `[mm:ss.xx]`, `[mm:ss.xxx]`, multiple timestamps per line. */
export function parseLrc(text: string): LyricLine[] {
  const out: LyricLine[] = [];
  const tag = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const raw of text.split(/\r?\n/)) {
    const times: number[] = [];
    let m: RegExpExecArray | null;
    tag.lastIndex = 0;
    let lastEnd = 0;
    while ((m = tag.exec(raw)) !== null) {
      const frac = m[3] ? parseInt(m[3].padEnd(3, "0").slice(0, 3), 10) / 1000 : 0;
      times.push(parseInt(m[1], 10) * 60 + parseInt(m[2], 10) + frac);
      lastEnd = tag.lastIndex;
    }
    if (!times.length) continue;
    const body = raw.slice(lastEnd).trim();
    for (const t of times) out.push({ time: t, text: body });
  }
  out.sort((a, b) => a.time - b.time);
  for (let i = 0; i < out.length - 1; i++) out[i].end = out[i + 1].time;
  return out;
}

/** Parse Musixmatch richsync body: [{ts,te,l:[{c,o}],x}] */
export function parseRichsync(json: string): LyricLine[] {
  try {
    const arr = JSON.parse(json) as { ts: number; te: number; l?: { c: string; o: number }[]; x?: string }[];
    return arr.map((l) => ({
      time: l.ts,
      end: l.te,
      text: (l.x ?? (l.l ?? []).map((w) => w.c).join("")).trim(),
      words: (l.l ?? []).filter((w) => w.c.trim().length).map((w) => ({ start: l.ts + w.o, text: w.c })),
    }));
  } catch {
    return [];
  }
}

/** Index of the line active at time t (last line with time <= t), or -1. */
export function activeLine(lines: LyricLine[], t: number): number {
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

export function plainToLines(text: string): LyricLine[] {
  return text.split(/\r?\n/).map((t) => ({ time: -1, text: t }));
}
