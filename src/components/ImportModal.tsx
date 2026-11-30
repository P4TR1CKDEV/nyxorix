import { useEffect, useState } from "react";
import { scheduleCloudSync } from "../lib/cloudSync";
import { api } from "../lib/tauri";
import { useLibrary } from "../store/useLibrary";
import { useUi } from "../store/useUi";
import type { PlaylistPreview } from "../types/music";
import { Artwork, Button, Modal, inputCls } from "./common";

export function ImportModal() {
  const { importUrl } = useUi();
  const { refresh } = useLibrary();
  const toast = useUi((s) => s.showToast);
  const go = useUi((s) => s.go);
  const [url, setUrl] = useState(importUrl);
  const [preview, setPreview] = useState<PlaylistPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const close = () => useUi.setState({ importOpen: false });

  const inspect = async (u = url) => {
    if (!u.trim()) return;
    setBusy(true); setErr(null); setPreview(null);
    try { setPreview(await api.inspectUrl(u.trim())); } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  };
  useEffect(() => { if (importUrl) void inspect(importUrl); /* eslint-disable-next-line */ }, []);

  const doImport = async (download: boolean) => {
    if (!preview) return;
    setBusy(true);
    try {
      const p = await api.importPlaylist(preview, download);
      await refresh();
      scheduleCloudSync(() => void refresh());
      toast(download ? `Importing “${p.name}” and downloading ${p.trackIds.length} tracks…` : `Imported “${p.name}”`);
      close(); go("playlist", p.id);
    } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  };

  return (
    <Modal title="Import playlist from link" onClose={close} wide>
      <p className="text-xs text-muted mb-3">YouTube / YouTube Music, Spotify, Deezer — plus SoundCloud, Bandcamp and others on desktop (needs yt-dlp). Spotify and Deezer tracks are matched to a playable stream.</p>
      <form className="flex gap-2 mb-3" onSubmit={(e) => { e.preventDefault(); void inspect(); }}>
        <input className={inputCls} placeholder="https://…" value={url} onChange={(e) => setUrl(e.target.value)} autoFocus />
        <Button type="submit" disabled={busy}>{busy ? "…" : "Load"}</Button>
      </form>
      {err && <p className="text-red-400 text-sm mb-3">{err}</p>}
      {preview && (
        <>
          <div className="flex gap-3 items-center mb-3">
            <Artwork src={preview.coverUrl} size={72} />
            <div className="min-w-0"><div className="font-bold truncate">{preview.title}</div>
              <div className="text-sm text-muted">{preview.tracks.length} tracks</div></div>
          </div>
          <div className="max-h-64 overflow-y-auto bg-white/[0.04] border border-white/[0.08] rounded-xl p-1.5 mb-4">
            {preview.tracks.slice(0, 200).map((t, i) => (
              <div key={i} className="flex items-center gap-2 px-2 py-1 text-sm"><span className="w-6 text-muted text-xs">{i + 1}</span>
                <span className="truncate flex-1">{t.title}</span><span className="truncate text-xs text-muted max-w-[40%]">{t.artist}</span></div>
            ))}
          </div>
          <div className="flex gap-2 flex-wrap justify-end">
            <Button variant="ghost" disabled={busy} onClick={() => void doImport(false)}>Import playlist</Button>
            <Button disabled={busy} onClick={() => void doImport(true)}>Import & download all (with lyrics)</Button>
          </div>
        </>
      )}
    </Modal>
  );
}
