import { Camera, KeyRound, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useAuth } from "../store/useAuth";
import { useLibrary } from "../store/useLibrary";
import { useUi } from "../store/useUi";
import { Button, Field, Modal, inputCls } from "./common";

/** Center-crops and compresses any chosen profile picture to a crisp 160x160 JPEG/WebP data URL. */
function compressAvatar(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read image"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Unsupported image format"));
      img.onload = () => {
        const size = 160;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        if (!ctx) return reject(new Error("Canvas unavailable"));
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.84));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

export function AccountModal() {
  const auth = useAuth();
  const { refresh } = useLibrary();
  const toast = useUi((s) => s.showToast);
  const openLegal = useUi((s) => s.openLegal);
  const fileRef = useRef<HTMLInputElement>(null);

  const [mode, setMode] = useState<"login" | "register">("login");
  const [f, setF] = useState({ username: "", email: "", password: "", display: "" });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Account management sub-panels
  const [pwOpen, setPwOpen] = useState(false);
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [delConfirm, setDelConfirm] = useState(false);

  const close = () => useUi.setState({ accountOpen: false });
  const a = auth.account;

  const submit = async () => {
    setBusy(true); setErr(null);
    try {
      if (mode === "register") await auth.register(f.username, f.email, f.password, f.display);
      else await auth.login(f.username, f.password);
      await refresh();
      close();
    } catch (e) { setErr(String(e)); } finally { setBusy(false); }
  };

  const onPickPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true); setErr(null);
    try {
      const dataUrl = await compressAvatar(file);
      await auth.updateProfilePhoto(dataUrl);
      toast("Profile photo updated");
    } catch (ex) {
      setErr(String(ex));
    } finally {
      setBusy(false);
    }
  };

  const onSavePassword = async () => {
    if (newPw.length < 6) { setErr("New password must be at least 6 characters"); return; }
    if (newPw !== confirmPw) { setErr("Passwords do not match"); return; }
    setBusy(true); setErr(null);
    try {
      await auth.updatePassword(newPw);
      setNewPw(""); setConfirmPw(""); setPwOpen(false);
      toast("Password updated successfully");
    } catch (ex) {
      setErr(String(ex));
    } finally {
      setBusy(false);
    }
  };

  const onDeleteAccount = async () => {
    setBusy(true); setErr(null);
    try {
      await auth.deleteAccount();
      await refresh();
      setDelConfirm(false);
      toast("Account permanently deleted");
      close();
    } catch (ex) {
      setErr(String(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={a && !a.isGuest ? "Your Account" : "Sign in to Nyxorix"} onClose={close}>
      {a && !a.isGuest ? (
        <div className="space-y-4">
          {/* Profile Card + Click-to-Change Avatar */}
          <div className="flex items-center gap-3.5 glass-card rounded-2xl p-4">
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => void onPickPhoto(e)} />
            <button
              type="button"
              disabled={busy}
              onClick={() => fileRef.current?.click()}
              className="relative group w-14 h-14 rounded-full bg-gradient-to-tr from-indigo-500 via-fuchsia-500 to-rose-500 p-[2px] shrink-0 shadow-lg shadow-fuchsia-500/25"
            >
              {a.avatarUrl ? (
                <img src={a.avatarUrl} alt="" className="w-full h-full rounded-full object-cover" />
              ) : (
                <div className="w-full h-full rounded-full bg-[#121633] text-white font-extrabold text-lg flex items-center justify-center uppercase">
                  {(a.displayName || a.username || "U").slice(0, 1)}
                </div>
              )}
              <div className="absolute inset-0 rounded-full bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition">
                <Camera size={16} className="text-white" />
              </div>
            </button>

            <div className="min-w-0 flex-1">
              <div className="text-base font-bold truncate">{a.displayName || a.username}</div>
              <div className="text-xs text-white/50 truncate">@{a.username}{a.email ? ` · ${a.email}` : ""}</div>
              <div className="flex items-center gap-2 mt-1.5">
                <button type="button" onClick={() => fileRef.current?.click()}
                  className="text-[11px] font-semibold text-fuchsia-300 hover:text-white transition">
                  Change photo
                </button>
                {a.avatarUrl && (
                  <button type="button" onClick={() => void auth.updateProfilePhoto(null).then(() => toast("Photo removed"))}
                    className="text-[11px] text-white/45 hover:text-rose-300 transition">
                    Remove
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Cloud Sync Status */}
          <div className="flex items-center justify-between gap-2 bg-white/[0.04] border border-white/[0.08] rounded-xl p-3">
            <span className="text-xs text-white/60 leading-snug">
              {auth.syncMsg ?? (auth.lastSync ? `Last synced ${new Date(auth.lastSync).toLocaleTimeString()}` : "Cloud sync ready")}
            </span>
            <Button variant="ghost" disabled={auth.syncing} onClick={() => void auth.sync(() => void refresh())}>
              {auth.syncing ? "Syncing…" : "Sync now"}
            </Button>
          </div>

          {/* Change Password Accordion */}
          <div className="bg-white/[0.03] border border-white/[0.07] rounded-xl p-3 space-y-2.5">
            <button type="button" onClick={() => { setPwOpen(!pwOpen); setErr(null); }}
              className="w-full flex items-center justify-between text-xs font-semibold text-white/80 hover:text-white">
              <span className="flex items-center gap-2"><KeyRound size={14} className="text-fuchsia-300" />Change password</span>
              <span className="text-white/45">{pwOpen ? "Hide" : "Edit"}</span>
            </button>
            {pwOpen && (
              <div className="pt-1 space-y-2">
                <input type="password" className={inputCls} placeholder="New password (min 6 chars)" value={newPw} onChange={(e) => setNewPw(e.target.value)} />
                <input type="password" className={inputCls} placeholder="Confirm new password" value={confirmPw} onChange={(e) => setConfirmPw(e.target.value)} />
                <div className="flex justify-end">
                  <Button disabled={busy} onClick={() => void onSavePassword()}>
                    {busy ? "Saving…" : "Update password"}
                  </Button>
                </div>
              </div>
            )}
          </div>

          {err && <p className="text-rose-400 text-xs">{err}</p>}

          {/* Delete Account + Sign Out */}
          {!delConfirm ? (
            <div className="flex items-center justify-between pt-1">
              <button type="button" onClick={() => { setDelConfirm(true); setErr(null); }}
                className="flex items-center gap-1.5 text-xs font-semibold text-rose-400/85 hover:text-rose-300 transition">
                <Trash2 size={13} />Delete account
              </button>
              <Button variant="ghost" onClick={() => void auth.logout()}>Sign out</Button>
            </div>
          ) : (
            <div className="rounded-xl bg-rose-500/10 border border-rose-400/30 p-3 space-y-2.5">
              <p className="text-xs text-rose-200 leading-relaxed">
                Permanently delete your account, synced playlists, liked songs, and cloud profile? This cannot be undone.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" disabled={busy} onClick={() => setDelConfirm(false)}>Cancel</Button>
                <Button variant="danger" disabled={busy} onClick={() => void onDeleteAccount()}>
                  {busy ? "Deleting…" : "Confirm delete"}
                </Button>
              </div>
            </div>
          )}

          {/* Legal Links */}
          <div className="flex justify-center gap-3 pt-2 border-t border-white/[0.06] text-[11px] text-white/40">
            <button type="button" onClick={() => openLegal("terms")} className="hover:text-white transition">Terms of Service</button>
            <span>·</span>
            <button type="button" onClick={() => openLegal("privacy")} className="hover:text-white transition">Privacy Policy</button>
            <span>·</span>
            <button type="button" onClick={() => openLegal("license")} className="hover:text-white transition">MIT License</button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex gap-2 mb-4 bg-white/[0.04] p-1 rounded-full border border-white/[0.08]">
            {(["login", "register"] as const).map((m) => (
              <button key={m} onClick={() => { setMode(m); setErr(null); }}
                className={`flex-1 py-2 rounded-full text-sm font-semibold transition ${mode === m ? "bg-gradient-to-r from-indigo-500 via-fuchsia-500 to-rose-500 text-white shadow" : "text-white/55 hover:text-white"}`}>
                {m === "login" ? "Login" : "Register"}
              </button>
            ))}
          </div>
          <Field label={mode === "login" ? "Username or email" : "Username"}>
            <input className={inputCls} autoFocus placeholder={mode === "login" ? "Enter username or email" : "Choose a username"}
              value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
          </Field>
          {mode === "register" && (
            <>
              <Field label="Email (optional)">
                <input type="email" className={inputCls} placeholder="you@example.com"
                  value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
              </Field>
              <Field label="Display name (optional)">
                <input className={inputCls} placeholder="Your display name"
                  value={f.display} onChange={(e) => setF({ ...f, display: e.target.value })} />
              </Field>
            </>
          )}
          <Field label="Password">
            <input type="password" className={inputCls} placeholder="••••••••"
              value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && void submit()} />
          </Field>
          {err && <p className="text-rose-400 text-sm mb-3">{err}</p>}
          <div className="flex flex-col gap-2 mt-4">
            <Button disabled={busy} onClick={() => void submit()} className="w-full py-2.5">
              {busy ? "Please wait…" : mode === "login" ? "Login" : "Create account"}
            </Button>
            {!a && (
              <Button variant="ghost" onClick={async () => { await auth.guest(); close(); }} className="w-full">
                Continue as guest
              </Button>
            )}
          </div>
          {a?.isGuest && (
            <p className="text-xs text-white/45 text-center mt-3">
              Signing in or registering keeps your current guest playlists, tracks, and favorites.
            </p>
          )}
          <div className="flex justify-center gap-3 pt-4 mt-4 border-t border-white/[0.06] text-[11px] text-white/40">
            <button type="button" onClick={() => openLegal("terms")} className="hover:text-white transition">Terms</button>
            <span>·</span>
            <button type="button" onClick={() => openLegal("privacy")} className="hover:text-white transition">Privacy</button>
            <span>·</span>
            <button type="button" onClick={() => openLegal("license")} className="hover:text-white transition">License</button>
          </div>
        </>
      )}
    </Modal>
  );
}
