import { Download, Share, X } from "lucide-react";
import { useEffect, useState } from "react";
import { isTauri } from "../lib/platform";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function isStandaloneMode(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function isIosSafari(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  return isIos && isSafari;
}

/**
 * Compact one-click "Install App" PWA button in the TopBar on Web.
 * Uses the native Chromium/Edge/Android install prompt when available,
 * or shows a concise "Share -> Add to Home Screen" guide on iOS Safari.
 */
export function PwaInstallButton() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(() => isStandaloneMode());
  const [iosGuide, setIosGuide] = useState(false);

  const native = isTauri();
  const ios = !native && !installed && isIosSafari();

  useEffect(() => {
    if (native || installed) return;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferred(null);
      setInstalled(true);
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, [native, installed]);

  if (native || installed || (!deferred && !ios)) return null;

  const handleClick = async () => {
    if (deferred) {
      await deferred.prompt();
      const res = await deferred.userChoice.catch(() => ({ outcome: "dismissed" as const }));
      if (res.outcome === "accepted") {
        setDeferred(null);
        setInstalled(true);
      }
      return;
    }
    if (ios) setIosGuide((v) => !v);
  };

  return (
    <div className="relative">
      <button
        onClick={() => void handleClick()}
        title="Install Nyxorix App"
        className="flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-gradient-to-r from-indigo-500/25 to-fuchsia-500/25 hover:from-indigo-500/40 hover:to-fuchsia-500/40 border border-fuchsia-400/35 text-fuchsia-100 transition"
      >
        <Download size={12} />
        <span className="hidden sm:inline">Install App</span>
      </button>

      {iosGuide && (
        <div className="absolute right-0 top-10 z-50 w-64 rounded-2xl bg-[#121633]/96 backdrop-blur-2xl border border-white/15 shadow-2xl p-3.5 text-xs text-white/85">
          <div className="flex items-center justify-between mb-1.5">
            <span className="font-bold text-white">Install Nyxorix on iOS</span>
            <button aria-label="Close" onClick={() => setIosGuide(false)} className="text-white/45 hover:text-white"><X size={13} /></button>
          </div>
          <p className="leading-relaxed text-white/65">
            Tap <Share size={12} className="inline mx-0.5 text-fuchsia-300" /> <strong>Share</strong> in Safari, then choose{" "}
            <strong className="text-white">Add to Home Screen</strong>.
          </p>
        </div>
      )}
    </div>
  );
}
