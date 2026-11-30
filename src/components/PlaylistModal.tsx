import { Music2, Trash2 } from "lucide-react";
import { useState } from "react";
import { scheduleCloudSync } from "../lib/cloudSync";
import { api } from "../lib/tauri";
import { useLibrary } from "../store/useLibrary";
import { useUi } from "../store/useUi";
import { Button, Field, Modal, inputCls } from "./common";

export function PlaylistModal() {
  const modal = useUi((s) => s.playlistModal);
  const close = useUi((s) => s.closePlaylistModal);
  const go = useUi((s) => s.go);
  const toast = useUi((s) => s.showToast);
  const { playlists, refresh } = useLibrary();

  const defaultName = modal?.mode === "create" ? `My Playlist #${playlists.length + 1}` : modal?.initialName ?? "";
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);

  if (!modal) return null;

  const submit = async () => {
    const trimmed = name.trim();
    if (modal.mode !== "delete" && !trimmed) return;
    setBusy(true);
    try {
      if (modal.mode === "create") {
        const p = await api.createPlaylist(trimmed);
        if (modal.addTrackId) {
          await api.addToPlaylist(p.id, [modal.addTrackId]);
          await refresh();
          toast(`Created “${p.name}” and added song`);
        } else {
          await refresh();
          go("playlist", p.id);
          toast(`Created “${p.name}”`);
        }
      } else if (modal.mode === "rename" && modal.playlistId) {
        await api.renamePlaylist(modal.playlistId, trimmed);
        await refresh();
        toast("Playlist renamed");
      } else if (modal.mode === "delete" && modal.playlistId) {
        await api.deletePlaylist(modal.playlistId);
        await refresh();
        go("library");
        toast(`Deleted “${modal.initialName}”`);
      }
      scheduleCloudSync(() => void refresh());
      close();
    } catch (e) {
      toast(String(e));
    } finally {
      setBusy(false);
    }
  };

  const title = modal.mode === "create" ? "Create playlist" : modal.mode === "rename" ? "Edit playlist name" : "Delete playlist?";

  return (
    <Modal title={title} onClose={close}>
      {modal.mode === "delete" ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3 glass-card rounded-xl p-4">
            <div className="w-12 h-12 rounded-xl bg-rose-500/20 text-rose-400 flex items-center justify-center shrink-0">
              <Trash2 size={22} />
            </div>
            <p className="text-sm text-white/60">
              Remove <span className="text-white font-semibold">“{modal.initialName}”</span> from your library? Downloaded audio files stay on your device.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button variant="danger" disabled={busy} onClick={() => void submit()}>
              {busy ? "Deleting…" : "Delete"}
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="space-y-4">
          <div className="flex items-center gap-4">
            <div className="w-20 h-20 rounded-2xl aurora-hero border border-white/15 flex items-center justify-center text-white shrink-0 shadow-lg">
              <Music2 size={32} />
            </div>
            <div className="flex-1 min-w-0">
              <Field label="Playlist name">
                <input
                  autoFocus
                  className={inputCls}
                  placeholder="Give your playlist a name"
                  value={name}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" onClick={close}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              {busy ? "Saving…" : modal.mode === "create" ? "Create" : "Save"}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
