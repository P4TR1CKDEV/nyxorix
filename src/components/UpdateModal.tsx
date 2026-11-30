import { Download, Sparkles } from "lucide-react";
import { useState } from "react";
import { APP_VERSION } from "../lib/runtime";
import { installAppUpdate, type UpdateManifest } from "../lib/updater";
import { useUi } from "../store/useUi";
import { Button, Modal } from "./common";

export function UpdateModal({ update, onClose }: { update: UpdateManifest; onClose: () => void }) {
  const toast = useUi((s) => s.showToast);
  const [busy, setBusy] = useState(false);

  const download = async () => {
    setBusy(true);
    try {
      toast(`Downloading Nyxorix v${update.version}…`);
      await installAppUpdate(update);
      toast("Installer launched! Follow the setup wizard to finish updating.");
      onClose();
    } catch (e) {
      toast(`Update failed: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Update Available — Nyxorix v${update.version}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex items-center gap-3 glass-card rounded-xl p-3.5">
          <div className="w-11 h-11 rounded-xl aurora-hero flex items-center justify-center text-white shrink-0 shadow-lg">
            <Sparkles size={20} />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-white">A new version of Nyxorix is ready</div>
            <div className="text-xs text-white/50">Current: v{APP_VERSION} → Latest: v{update.version}</div>
          </div>
        </div>
        {update.notes && (
          <div className="rounded-xl bg-white/[0.04] border border-white/[0.08] p-3.5 text-xs text-white/75 whitespace-pre-line leading-relaxed max-h-48 overflow-y-auto">
            {update.notes}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>Later</Button>
          <Button disabled={busy} onClick={() => void download()}>
            <Download size={14} className="inline mr-1.5" />
            {busy ? "Downloading…" : "Download & Install"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
