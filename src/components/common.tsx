import { Music2, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { usePlayer } from "../store/usePlayer";
import type { Track } from "../types/music";

export function useIsMobile() {
  const [m, setM] = useState(() => window.matchMedia("(max-width: 767px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const h = () => setM(mq.matches);
    mq.addEventListener("change", h);
    return () => mq.removeEventListener("change", h);
  }, []);
  return m;
}

export function Artwork({ track, src, size = 48, round = false, className = "" }: {
  track?: Track | null; src?: string | null; size?: number; round?: boolean; className?: string;
}) {
  const art = usePlayer((s) => s.artUrl);
  const url = src ?? (track ? art(track) : null);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [url]);
  const shape = round ? "rounded-full" : "rounded-lg";
  return url && !failed ? (
    <img src={url} onError={() => setFailed(true)} width={size} height={size} loading="lazy"
      className={`${shape} object-cover bg-white/10 shrink-0 ${className}`} style={{ width: size, height: size }} alt="" />
  ) : (
    <div className={`${shape} bg-gradient-to-br from-indigo-500/30 via-fuchsia-500/20 to-slate-900 border border-white/10 flex items-center justify-center shrink-0 text-white/60 ${className}`}
      style={{ width: size, height: size }}>
      <Music2 size={Math.max(14, size / 2.6)} />
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-md flex items-end md:items-center justify-center p-0 md:p-6" onClick={onClose}>
      <div className={`bg-[#0e122c]/95 backdrop-blur-2xl w-full ${wide ? "md:max-w-3xl" : "md:max-w-lg"} max-h-[92vh] overflow-y-auto rounded-t-2xl md:rounded-2xl p-6 shadow-2xl border border-white/10`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-5">
          <h2 className="text-lg font-bold tracking-tight text-white">{title}</h2>
          <button onClick={onClose} className="p-1.5 rounded-full text-muted hover:text-white hover:bg-white/10 transition"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Badge({ children, tone = "gray" }: { children: ReactNode; tone?: "gray" | "green" | "red" | "yellow" | "violet" }) {
  const c = {
    gray: "bg-white/10 text-white/70",
    green: "bg-emerald-400/20 text-emerald-300",
    violet: "bg-fuchsia-500/20 text-fuchsia-300",
    red: "bg-rose-500/20 text-rose-300",
    yellow: "bg-amber-400/20 text-amber-200",
  }[tone];
  return <span className={`text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full ${c}`}>{children}</span>;
}

export function Button({ children, onClick, variant = "primary", disabled, className = "", type = "button" }: {
  children: ReactNode; onClick?: () => void; variant?: "primary" | "ghost" | "danger"; disabled?: boolean; className?: string; type?: "button" | "submit";
}) {
  const v = {
    primary: "bg-gradient-to-r from-fuchsia-500 via-violet-500 to-indigo-500 text-white hover:brightness-110 font-semibold shadow-lg shadow-fuchsia-600/20",
    ghost: "bg-white/[0.08] text-white/90 hover:bg-white/[0.15] border border-white/[0.08] font-medium",
    danger: "bg-rose-500/85 text-white hover:bg-rose-500 font-semibold",
  }[variant];
  return (
    <button type={type} disabled={disabled} onClick={onClick}
      className={`px-4 py-2 rounded-full text-sm transition disabled:opacity-40 ${v} ${className}`}>{children}</button>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block mb-3">
      <span className="block text-xs text-muted mb-1.5 font-medium">{label}</span>
      {children}
    </label>
  );
}

export const inputCls = "w-full bg-white/[0.06] border border-white/10 rounded-xl px-3.5 py-2.5 text-sm text-white placeholder:text-white/35 outline-none focus:border-fuchsia-400/60 focus:bg-white/[0.09] transition select-text";
