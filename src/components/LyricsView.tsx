import { useEffect, useMemo, useRef, useState } from "react";
import { Languages, RefreshCw, Save } from "lucide-react";
import { api } from "../lib/tauri";
import { activeLine, parseLrc, parseRichsync, plainToLines, type LyricLine } from "../lib/lrcParser";
import { usePlayer } from "../store/usePlayer";
import { useSettings } from "../store/useSettings";
import { useUi } from "../store/useUi";
import type { LyricsResult, Translated } from "../types/music";
import { Badge } from "./common";

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function LyricsView({ big = false }: { big?: boolean }) {
  const track = usePlayer((s) => s.current);
  const position = usePlayer((s) => s.position);
  const seek = usePlayer((s) => s.seek);
  const lang = useSettings((s) => s.translateLang);
  const toast = useUi((s) => s.showToast);
  const [res, setRes] = useState<LyricsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [tr, setTr] = useState<Translated[] | null>(null);
  const [showTr, setShowTr] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const load = async (force: boolean) => {
    if (!track) return;
    setLoading(true); setTr(null); setShowTr(false);
    try { setRes(await api.getLyrics(track.id, force)); } catch { setRes(null); } finally { setLoading(false); }
  };
  useEffect(() => { setRes(null); void load(false); /* eslint-disable-next-line */ }, [track?.id]);

  const { lines, synced, rich } = useMemo(() => {
    let l: LyricLine[] = [];
    let rich = false;
    if (res?.richsyncJson) { l = parseRichsync(res.richsyncJson); rich = l.some((x) => x.words?.length); }
    if (!l.length && res?.syncedLrc) l = parseLrc(res.syncedLrc);
    if (l.length) return { lines: l, synced: true, rich };
    if (res?.plainLyrics) return { lines: plainToLines(res.plainLyrics), synced: false, rich: false };
    return { lines: [] as LyricLine[], synced: false, rich: false };
  }, [res]);

  const idx = synced ? activeLine(lines, position) : -1;
  useEffect(() => {
    if (!synced || idx < 0) return;
    const el = boxRef.current?.querySelector<HTMLElement>(`[data-i="${idx}"]`);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [idx, synced]);

  const trMap = useMemo(() => new Map((tr ?? []).map((t) => [norm(t.original), t.translated])), [tr]);

  const translate = async () => {
    if (!track) return;
    if (tr) { setShowTr(!showTr); return; }
    try { const t = await api.lyricsTranslation(track.id, lang); if (!t.length) toast("No translation available"); setTr(t); setShowTr(t.length > 0); }
    catch (e) { toast(`Translation unavailable: ${e}`); }
  };

  const save = async () => {
    if (!track) return;
    try { const p = await api.saveLyricsFile(track.id); toast(`Lyrics saved: ${p}`); } catch (e) { toast(String(e)); }
  };

  if (!track) return <p className="text-muted text-center p-8">Play a track to see lyrics.</p>;
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center gap-2 px-1 pb-2 shrink-0">
        {res && <Badge tone="violet">{res.provider}</Badge>}
        {synced && <Badge>{rich ? "word sync" : "synced"}</Badge>}
        <div className="ml-auto flex gap-1 text-white/50">
          <button aria-label="Translate" onClick={translate} className={`p-1.5 rounded-full hover:bg-white/10 hover:text-white transition ${showTr ? "text-fuchsia-300" : ""}`}><Languages size={16} /></button>
          <button aria-label="Refetch lyrics" onClick={() => void load(true)} className="p-1.5 rounded-full hover:bg-white/10 hover:text-white transition"><RefreshCw size={16} className={loading ? "animate-spin" : ""} /></button>
          {track.localPath && <button aria-label="Save .lrc + embed" onClick={save} className="p-1.5 rounded-full hover:bg-white/10 hover:text-white transition"><Save size={16} /></button>}
        </div>
      </div>
      <div ref={boxRef} className="flex-1 overflow-y-auto px-1 pb-24 select-text">
        {loading && <p className="text-white/45 text-center py-8 text-sm">Searching lyrics…</p>}
        {!loading && res?.isInstrumental && <p className="text-white/55 text-center py-8">♪ Instrumental ♪</p>}
        {!loading && !res && <p className="text-white/45 text-center py-8 text-sm">No lyrics found for this track.</p>}
        {lines.map((l, i) => {
          const active = i === idx;
          const past = synced && i < idx;
          const translated = showTr ? trMap.get(norm(l.text)) : undefined;
          return (
            <div key={i} data-i={i} onClick={() => synced && l.time >= 0 && seek(l.time)}
              className={`lyric-line py-1.5 font-bold leading-tight ${big ? "text-3xl md:text-4xl" : "text-xl"} ${synced ? "cursor-pointer hover:text-white" : ""}
              ${active ? "text-white scale-[1.02] origin-left drop-shadow-[0_0_16px_rgba(217,70,239,0.4)]" : past ? "text-white/35" : synced ? "text-white/45" : "text-white/90"}`}>
              {active && rich && l.words?.length ? (
                l.words.map((w, wi) => <span key={wi} className={position >= w.start ? "text-fuchsia-300" : ""}>{w.text}</span>)
              ) : (l.text || "♪")}
              {translated && <div className="text-sm font-medium text-white/55 mt-0.5">{translated}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
