import { ExternalLink, Megaphone, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { apiBaseUrl } from "../lib/runtime";

export interface AnnouncementItem {
  id: number | string;
  kind: "announcement" | "ad";
  title: string;
  body: string;
  image_url?: string | null;
  cta_label?: string | null;
  cta_url?: string | null;
}

const FALLBACK_ITEM: AnnouncementItem = {
  id: "default-Nyxorix",
  kind: "announcement",
  title: "Welcome to Nyxorix",
  body: "Enjoy lossless-ready playback, synced lyrics & auto-adaptive queues across all your devices.",
  cta_label: "Share Nyxorix",
  cta_url: null,
};

/**
 * Compact square announcement / sponsored ad slot positioned in the upper-right area.
 * Dynamically pulls active items from Cloudflare Pages -> Supabase `announcements` table.
 */
export function AnnouncementSquare() {
  const [items, setItems] = useState<AnnouncementItem[]>([]);
  const [idx, setIdx] = useState(0);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let alive = true;
    const base = apiBaseUrl();
    fetch(`${base}/api/announcements`)
      .then((r) => (r.ok ? r.json() : []))
      .then((list: AnnouncementItem[]) => {
        if (alive && Array.isArray(list) && list.length) setItems(list);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (items.length <= 1) return;
    const h = setInterval(() => setIdx((i) => (i + 1) % items.length), 14_000);
    return () => clearInterval(h);
  }, [items.length]);

  if (dismissed) return null;
  const item = items[idx] ?? FALLBACK_ITEM;
  const isAd = item.kind === "ad";

  return (
    <aside className="hidden xl:flex flex-col w-[212px] h-[212px] shrink-0 rounded-2xl glass-card border border-white/12 p-3.5 relative overflow-hidden shadow-xl shadow-black/35">
      {item.image_url && (
        <img src={item.image_url} alt="" className="pointer-events-none absolute inset-0 w-full h-full object-cover opacity-25" />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#131738]/75 via-[#0d112b]/75 to-[#090c1f]/95" />

      <div className="relative z-10 flex items-center justify-between gap-1 mb-2">
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9.5px] font-bold uppercase tracking-wider ${
          isAd ? "bg-amber-400/20 text-amber-200 border border-amber-300/25" : "bg-fuchsia-500/20 text-fuchsia-200 border border-fuchsia-400/25"
        }`}>
          {isAd ? <Sparkles size={10} /> : <Megaphone size={10} />}
          {isAd ? "Sponsored" : "Update"}
        </span>
        <button aria-label="Hide card" onClick={() => setDismissed(true)} className="p-0.5 rounded-md text-white/40 hover:text-white hover:bg-white/10 transition">
          <X size={12} />
        </button>
      </div>

      <div className="relative z-10 flex-1 min-h-0 flex flex-col justify-between">
        <div className="space-y-1.5 overflow-hidden">
          <h3 className="text-[13px] font-bold text-white leading-snug line-clamp-2">{item.title}</h3>
          <p className="text-[11px] text-white/60 leading-relaxed line-clamp-4">{item.body}</p>
        </div>

        <div className="flex items-center justify-between pt-2">
          {item.cta_url ? (
            <a
              href={item.cta_url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-fuchsia-300 hover:text-white transition"
            >
              {item.cta_label || "Learn more"} <ExternalLink size={11} />
            </a>
          ) : (
            <span className="text-[10px] text-white/35">Nyxorix Spotlight</span>
          )}
          {items.length > 1 && (
            <div className="flex gap-1">
              {items.map((_, i) => (
                <button key={i} aria-label={`Slide ${i + 1}`} onClick={() => setIdx(i)}
                  className={`w-1.5 h-1.5 rounded-full transition ${i === idx ? "bg-white" : "bg-white/25"}`} />
              ))}
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
