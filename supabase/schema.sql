-- SpotCopy Serverless Database Schema for Supabase (PostgreSQL + Row Level Security)
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> Run.

-- 1. User profiles (extends Supabase auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique not null,
  display_name text not null default '',
  email text not null default '',
  avatar_url text,
  created_at timestamptz not null default now()
);
alter table public.profiles add column if not exists avatar_url text;

-- 2. Shared global track catalog (metadata + stream IDs only, no audio files)
create table if not exists public.tracks (
  id text primary key,
  title text not null,
  artist text not null default '',
  album text not null default '',
  duration_ms bigint not null default 0,
  source_type text not null default 'youtube',
  source_id text,
  youtube_id text,
  isrc text,
  artwork_url text,
  created_at timestamptz not null default now()
);
create index if not exists idx_tracks_youtube_id on public.tracks(youtube_id);

-- 3. Per-user saved library, favorites & play counts
create table if not exists public.user_tracks (
  user_id uuid not null references auth.users(id) on delete cascade,
  track_id text not null references public.tracks(id) on delete cascade,
  in_library boolean not null default true,
  is_favorite boolean not null default false,
  play_count integer not null default 0,
  last_played_at bigint,
  added_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  updated_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  deleted boolean not null default false,
  primary key (user_id, track_id)
);

-- 4. User playlists
create table if not exists public.playlists (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  description text not null default '',
  cover_url text,
  source_url text,
  is_smart boolean not null default false,
  created_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  updated_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  deleted boolean not null default false
);
create index if not exists idx_playlists_user on public.playlists(user_id);

-- 5. Ordered tracks inside each playlist
create table if not exists public.playlist_tracks (
  playlist_id text not null references public.playlists(id) on delete cascade,
  track_id text not null references public.tracks(id) on delete cascade,
  position integer not null default 0,
  added_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  primary key (playlist_id, track_id)
);

-- 6. Smart Queue behavioral artist tiers (1.0 - 10.0) per user
create table if not exists public.artist_tiers (
  user_id uuid not null references auth.users(id) on delete cascade,
  artist_key text not null,
  artist_name text not null,
  tier double precision not null default 5.0,
  plays integer not null default 0,
  skips integer not null default 0,
  early_skips integer not null default 0,
  updated_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  primary key (user_id, artist_key)
);

-- 7. Listening history for stats & Recently Played
create table if not exists public.play_history (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  track_id text not null references public.tracks(id) on delete cascade,
  listened_ms bigint not null default 0,
  played_at bigint not null default (extract(epoch from now()) * 1000)::bigint
);
create index if not exists idx_play_history_user_time on public.play_history(user_id, played_at desc);

-- 8. Shared lyrics cache
create table if not exists public.lyrics_cache (
  track_id text primary key references public.tracks(id) on delete cascade,
  provider text not null,
  synced_lrc text,
  plain_lyrics text,
  richsync_json text,
  is_instrumental boolean not null default false,
  fetched_at bigint not null default (extract(epoch from now()) * 1000)::bigint
);

-- 9. Multi-device live presence & remote playback control
create table if not exists public.device_sessions (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id text not null,
  device_name text not null,
  device_type text not null default 'web',
  track_json jsonb,
  is_playing boolean not null default false,
  position_sec double precision not null default 0,
  command_json jsonb,
  command_id text,
  updated_at bigint not null default (extract(epoch from now()) * 1000)::bigint,
  primary key (user_id, device_id)
);
create index if not exists idx_device_sessions_user on public.device_sessions(user_id, updated_at desc);

-- 10. Announcements & sponsored ads (managed by app owner in Supabase Dashboard)
create table if not exists public.announcements (
  id bigserial primary key,
  kind text not null default 'announcement',
  title text not null,
  body text not null default '',
  image_url text,
  cta_label text,
  cta_url text,
  active boolean not null default true,
  priority integer not null default 0,
  created_at timestamptz not null default now()
);

-- =========================================================
-- Row Level Security (RLS)
-- =========================================================
alter table public.profiles enable row level security;
alter table public.tracks enable row level security;
alter table public.user_tracks enable row level security;
alter table public.playlists enable row level security;
alter table public.playlist_tracks enable row level security;
alter table public.artist_tiers enable row level security;
alter table public.play_history enable row level security;
alter table public.lyrics_cache enable row level security;
alter table public.device_sessions enable row level security;
alter table public.announcements enable row level security;

-- Lock-safe idempotent policy creation (never drops existing policies, preventing deadlocks while apps are connected)
do $$
begin
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='profiles' and policyname='profiles_own') then
    create policy "profiles_own" on public.profiles for all using (auth.uid() = id) with check (auth.uid() = id);
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='tracks' and policyname='tracks_read') then
    create policy "tracks_read" on public.tracks for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='tracks' and policyname='tracks_write') then
    create policy "tracks_write" on public.tracks for insert to authenticated with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='tracks' and policyname='tracks_update') then
    create policy "tracks_update" on public.tracks for update to authenticated using (true);
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='lyrics_cache' and policyname='lyrics_read') then
    create policy "lyrics_read" on public.lyrics_cache for select to authenticated using (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='lyrics_cache' and policyname='lyrics_write') then
    create policy "lyrics_write" on public.lyrics_cache for insert to authenticated with check (true);
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='lyrics_cache' and policyname='lyrics_update') then
    create policy "lyrics_update" on public.lyrics_cache for update to authenticated using (true);
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='user_tracks' and policyname='user_tracks_own') then
    create policy "user_tracks_own" on public.user_tracks for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='playlists' and policyname='playlists_own') then
    create policy "playlists_own" on public.playlists for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='playlist_tracks' and policyname='playlist_tracks_own') then
    create policy "playlist_tracks_own" on public.playlist_tracks
      for all using (exists (select 1 from public.playlists p where p.id = playlist_id and p.user_id = auth.uid()))
      with check (exists (select 1 from public.playlists p where p.id = playlist_id and p.user_id = auth.uid()));
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='artist_tiers' and policyname='artist_tiers_own') then
    create policy "artist_tiers_own" on public.artist_tiers for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='play_history' and policyname='play_history_own') then
    create policy "play_history_own" on public.play_history for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='device_sessions' and policyname='device_sessions_own') then
    create policy "device_sessions_own" on public.device_sessions for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='announcements' and policyname='announcements_public_read') then
    create policy "announcements_public_read" on public.announcements for select using (active = true);
  end if;
end $$;

-- Self-service permanent account deletion RPC (deletes the caller's auth.users row & cascades all user data)
create or replace function public.delete_my_account()
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  delete from auth.users where id = auth.uid();
end;
$$;
revoke all on function public.delete_my_account() from public;
grant execute on function public.delete_my_account() to authenticated;
