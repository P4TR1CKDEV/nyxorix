# Nyxorix — Open-Source Cross-Platform Music Player (`v0.2.0`)

An Aurora Midnight Glass music player for **Web (Cloudflare Pages)**, **Windows**, and **Android** built with **React 18 + TypeScript + Tailwind CSS v4 + Rust (Tauri v2)**.

## Features
- **Aurora Midnight Glass UI** — Borderless translucent glass desktop window + true pop-out Always-On-Top Mini-Player (native OS window on desktop, Document Picture-in-Picture on web).
- **Web MP3 & Playlist ZIP Downloads** — Download any track in the browser as a tagged 192 kbps `.mp3` (WASM LAME + ID3v2.3 + cover art) or bundle entire playlists into a `.zip` of `.mp3` files.
- **Auto-Adaptive Smart Queue** — Behavioral artist affinity, Camelot harmonic mixing, 40/30/30 discovery flow & anti-repetition spacing.
- **Sound Booster (up to 300%) & 10-Band EQ** — Anti-clipping soft-knee limiter, crossfade, gapless playback & SponsorBlock.
- **Synced Lyrics** — Timed `.lrc` & word-sync lyrics with multi-artist matching.
- **Multi-Device Live Presence & Control** — See what your other logged-in devices are playing and pause, skip, or take over playback remotely.
- **100% Serverless Web Hosting** — Runs free on Cloudflare Pages + Pages Functions + Supabase (PostgreSQL + RLS), including a hidden server-authenticated `/godmode` owner console.
- **Native Desktop & Android Engine** — Offline library scanning, local SQLite storage & single-file Windows installer.

## Quick Setup

### 1. Database (Supabase — Optional for Cloud Accounts & Multi-Device)
1. Create a free project at [supabase.com](https://supabase.com).
2. Run [`supabase/schema.sql`](supabase/schema.sql) in the Supabase SQL Editor.
3. Copy `.env.example` to `.env.local` and fill in your project URL & publishable key.

### 2. Run Locally
```bash
npm install
npm run dev
```

### 3. Deploy Web Player to Cloudflare Pages
1. Build with `npm run build` (`dist/` output + `functions/api/` edge functions).
2. Add `SUPABASE_URL` and `SUPABASE_ANON_KEY` in Cloudflare Pages → Settings → Environment Variables / Secrets.
3. Deploy with `npx wrangler pages deploy dist`.

### 4. Build Windows Single-File EXE & Setup Installer
```powershell
.\scripts\build-exe.ps1
```
Produces a self-contained single `Nyxorix.exe` (zero external DLLs) and `Nyxorix_0.2.0_Setup.exe` in `Nyxorix-Release\`.

---

© 2026 Nyxorix · Made with love by **P4TR1CK** · Licensed under [MIT](LICENSE)
