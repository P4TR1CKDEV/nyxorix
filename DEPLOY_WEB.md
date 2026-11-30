# Deploying SpotCopy Web Player (100% Serverless, $0/month)

Your **Windows (`SpotCopy.exe`)** and **Android** apps keep the full **native Rust audio engine** (direct `IOS_PRODUCER` streams, offline downloads with embedded `.lrc` lyrics, 10-band EQ, crossfade, SponsorBlock, and Rust Smart Queue).

The **Web Player** reuses the exact same Aurora Midnight Glass UI and runs with **zero VPS** on **Cloudflare Pages + Supabase**.

---

## Step 1 — Set up Supabase (Free Auth + PostgreSQL DB)

1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor → New Query**, paste the entire contents of [`supabase/schema.sql`](supabase/schema.sql), and click **Run**.
3. Go to **Authentication → Providers → Email** and optionally disable **Confirm email** if you want instant sign-up without email verification.
4. Copy your **Project URL** and **anon public key** from **Settings → API**.

---

## Step 2 — Deploy to Cloudflare Pages (Free Frontend + Edge API)

1. Push this repository to GitHub (or GitLab).
2. Go to **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
3. Use these build settings:
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
4. Under **Environment Variables**, add:
   - `VITE_SUPABASE_URL` = your Supabase Project URL
   - `VITE_SUPABASE_ANON_KEY` = your Supabase `anon` public key
5. Click **Save and Deploy**.

Cloudflare automatically deploys:
- Your React Web Player (`dist/`) globally with unlimited bandwidth
- All serverless edge functions in [`functions/api/`](functions/api/) (`/api/search`, `/api/import`, `/api/lyrics`, `/api/related`, `/api/sponsorblock`)

---

## Step 3 — Done!

- Open `https://<your-project>.pages.dev` on any browser or phone.
- Register or log in (or use Guest mode) to stream tracks, import Spotify/YouTube/Deezer playlists, view synced lyrics, and run Smart Queue & Smart Flow — with **zero servers to manage**.
