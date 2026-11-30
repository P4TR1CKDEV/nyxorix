import { AlertCircle, CheckCircle2, Download, FileArchive, Loader2, X } from "lucide-react";
import { useWebDownloads } from "../store/useWebDownloads";

const PHASE_LABEL: Record<string, string> = {
  resolving: "Finding audio stream…",
  downloading: "Downloading audio…",
  converting: "Encoding 192 kbps MP3…",
  zipping: "Building ZIP archive…",
  done: "Saved to Downloads!",
  error: "Download failed",
};

export function WebDownloadToast() {
  const job = useWebDownloads((s) => s.activeJob);
  const cancel = useWebDownloads((s) => s.cancelActive);
  const dismiss = useWebDownloads((s) => s.dismissActive);

  if (!job) return null;

  const pct = Math.max(2, Math.min(100, Math.round(job.progress * 100)));
  const isBusy = job.phase !== "done" && job.phase !== "error";

  return (
    <div className="fixed bottom-24 right-4 z-[78] w-[320px] max-w-[calc(100vw-2rem)] rounded-2xl bg-[#121633]/96 backdrop-blur-2xl border border-white/15 shadow-2xl shadow-black/60 p-3.5 text-white">
      <div className="flex items-start gap-2.5">
        <div className="mt-0.5 shrink-0">
          {job.phase === "done" ? (
            <CheckCircle2 size={17} className="text-emerald-400" />
          ) : job.phase === "error" ? (
            <AlertCircle size={17} className="text-rose-400" />
          ) : (
            <Loader2 size={17} className="text-fuchsia-400 animate-spin" />
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-xs font-bold text-white truncate">
            {job.kind === "zip" ? <FileArchive size={13} className="text-fuchsia-300 shrink-0" /> : <Download size={13} className="text-fuchsia-300 shrink-0" />}
            <span className="truncate">{job.label}</span>
          </div>
          <div className="text-[11px] text-white/60 truncate mt-0.5">
            {job.phase === "error"
              ? (job.error || "Could not convert track")
              : job.kind === "zip" && isBusy
                ? `Track ${job.trackIndex} / ${job.totalTracks} · ${PHASE_LABEL[job.phase] || job.phase}`
                : PHASE_LABEL[job.phase] || job.phase}
          </div>
          {isBusy && (
            <div className="text-[10.5px] text-white/45 truncate mt-0.5">{job.currentTrackTitle}</div>
          )}
          {job.phase === "done" && job.failedCount > 0 && (
            <div className="text-[10.5px] text-amber-300/90 mt-0.5">
              {job.totalTracks - job.failedCount} of {job.totalTracks} tracks included ({job.failedCount} skipped)
            </div>
          )}
        </div>
        <button
          aria-label={isBusy ? "Cancel download" : "Dismiss"}
          title={isBusy ? "Cancel download" : "Dismiss"}
          onClick={isBusy ? cancel : dismiss}
          className="p-1 rounded-lg text-white/45 hover:text-white hover:bg-white/10 transition shrink-0"
        >
          <X size={14} />
        </button>
      </div>

      <div className="mt-2.5 flex items-center gap-2">
        <div className="h-1.5 flex-1 bg-white/10 rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-200 ${
              job.phase === "error"
                ? "bg-rose-500"
                : job.phase === "done"
                  ? "bg-emerald-400"
                  : "bg-gradient-to-r from-indigo-400 via-fuchsia-400 to-rose-400"
            }`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <span className="text-[10.5px] tabular-nums text-white/60 w-8 text-right">{pct}%</span>
      </div>
    </div>
  );
}
