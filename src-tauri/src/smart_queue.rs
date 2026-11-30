//! Unified Smart Queue & Flow Engine synthesizing 4 algorithms:
//! 1. Adaptive Behavioral Artist Tiering (LuizCauet/smart-queue):
//!    skip-timing learning (early -2, mid -1, late -0.5, full listen +1, favorite +1.5) + locked "Up Next" prefix.
//! 2. Harmonic Circle-of-Fifths & Energy Curves (roneni/harmonic-flow):
//!    Camelot wheel distance + BPM/energy progression (Ramp Up, Chill Down, Wave) + 2-opt TSP + 0-100 Cohesion Score.
//! 3. Multi-Bucket Flow Mixing & Artist Spacing (adityavermaa-dev/null-music):
//!    40% current vibe/related + 30% top-tier taste + 30% discovery, max 2 tracks/artist per window, no back-to-back artist.
//! 4. Vibe kNN Chaining (istepka/intelligent-spotify-queue-builder):
//!    normalized multi-dimensional vibe feature vector chaining nearest neighbors from the seed track.

use crate::db::{now_ms, Db, Track, TrackAudioMeta};
use crate::lyrics::lrclib::split_artists;
use crate::sources;
use crate::state::AppState;
use lofty::prelude::*;
use lofty::tag::ItemKey;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmartQueueResult {
    pub tracks: Vec<Track>,
    pub flow_score: i64,
    pub mode: String,
    pub locked_count: usize,
    pub summary: String,
    pub track_badges: HashMap<String, TrackQueueBadge>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TrackQueueBadge {
    pub tier: f64,
    pub bpm: Option<i64>,
    pub key: Option<String>,
    pub transition: Option<String>, // "perfect" | "good" | "smooth" | "energy"
    pub bucket: Option<String>,     // "vibe" | "favorite" | "discovery"
}

pub fn artist_key(artist: &str) -> String {
    split_artists(artist)
        .first()
        .map(|s| s.trim().to_lowercase())
        .unwrap_or_else(|| artist.trim().to_lowercase())
}

/// Normalize musical key notation (Camelot `8A`, Open Key `1m`, standard `Am`, `C major`, `F#m`, etc.) -> `(1..=12, 'A'|'B')`.
pub fn standardize_key(raw: &str) -> Option<(u8, char)> {
    let s = raw.trim().to_uppercase().replace("MAJOR", "MAJ").replace("MINOR", "MIN");
    // Direct Camelot: 1A..12B
    if s.len() >= 2 && s.len() <= 3 && (s.ends_with('A') || s.ends_with('B')) {
        if let Ok(n) = s[..s.len() - 1].parse::<u8>() {
            if (1..=12).contains(&n) {
                return Some((n, s.chars().last().unwrap()));
            }
        }
    }
    let clean = s.replace(" ", "").replace("MAJ", "").replace("MIN", "M");
    let map: &[(&str, (u8, char))] = &[
        ("ABM", (1, 'A')), ("G#M", (1, 'A')), ("B", (1, 'B')),
        ("EBM", (2, 'A')), ("D#M", (2, 'A')), ("F#", (2, 'B')), ("GB", (2, 'B')),
        ("BBM", (3, 'A')), ("A#M", (3, 'A')), ("DB", (3, 'B')), ("C#", (3, 'B')),
        ("FM", (4, 'A')), ("AB", (4, 'B')), ("G#", (4, 'B')),
        ("CM", (5, 'A')), ("EB", (5, 'B')), ("D#", (5, 'B')),
        ("GM", (6, 'A')), ("BB", (6, 'B')), ("A#", (6, 'B')),
        ("DM", (7, 'A')), ("F", (7, 'B')),
        ("AM", (8, 'A')), ("C", (8, 'B')),
        ("EM", (9, 'A')), ("G", (9, 'B')),
        ("BM", (10, 'A')), ("D", (10, 'B')),
        ("F#M", (11, 'A')), ("GBM", (11, 'A')), ("A", (11, 'B')),
        ("C#M", (12, 'A')), ("DBM", (12, 'A')), ("E", (12, 'B')),
    ];
    for (k, val) in map {
        if clean == *k { return Some(*val); }
    }
    None
}

/// Exact Circle-of-Fifths Camelot wheel distance (0 = identical, 1 = perfect harmonic mix, up to 7).
pub fn camelot_distance(k1: Option<(u8, char)>, k2: Option<(u8, char)>) -> i64 {
    let (Some((n1, l1)), Some((n2, l2))) = (k1, k2) else { return 3 };
    let diff = (n1 as i64 - n2 as i64).abs();
    let num_diff = diff.min(12 - diff);
    if num_diff == 0 && l1 != l2 { return 1; }
    if l1 == l2 { num_diff } else { num_diff + 1 }
}

/// Record user listening behavior to adapt artist tiers (1.0..=10.0) in real time.
pub fn record_listening_signal(db: &Db, track: &Track, listened_ms: i64, duration_ms: i64, skipped: bool) -> anyhow::Result<f64> {
    let dur = if duration_ms > 0 { duration_ms } else { track.duration_ms.max(1) };
    let ratio = (listened_ms as f64 / dur as f64).clamp(0.0, 1.0);
    let (delta, is_play, is_skip, is_early) = if skipped {
        if ratio < 0.25 {
            (-2.0, false, true, true)
        } else if ratio < 0.75 {
            (-1.0, false, true, false)
        } else {
            (-0.5, false, true, false)
        }
    } else if ratio >= 0.65 {
        (if track.is_favorite { 1.5 } else { 1.0 }, true, false, false)
    } else {
        (0.25, true, false, false)
    };
    let mut last_tier = 5.0;
    for artist in split_artists(&track.artist) {
        let key = artist.trim().to_lowercase();
        if key.is_empty() || key == "unknown artist" { continue; }
        last_tier = db.update_artist_tier(&key, &artist, delta, is_play, is_skip, is_early)?;
    }
    Ok(last_tier)
}

/// Boost artist tier when the user likes a track.
pub fn record_favorite_signal(db: &Db, track: &Track, favored: bool) {
    let delta = if favored { 1.5 } else { -0.75 };
    for artist in split_artists(&track.artist) {
        let key = artist.trim().to_lowercase();
        if key.is_empty() || key == "unknown artist" { continue; }
        let _ = db.update_artist_tier(&key, &artist, delta, false, false, false);
    }
}

/// Enrich BPM / Key / Gain metadata from local audio tags or Deezer's free keyless API (cached in SQLite).
pub async fn enrich_track_meta(http: &reqwest::Client, db: &Db, t: &Track) -> Option<TrackAudioMeta> {
    if let Ok(Some(m)) = db.get_track_meta(&t.id) {
        if m.bpm.is_some() || m.camelot_key.is_some() { return Some(m); }
    }
    let mut bpm: Option<f64> = None;
    let mut key: Option<String> = None;
    let mut gain: Option<f64> = None;

    // 1. Check local file audio tags (TBPM / TKEY)
    if let Some(lp) = t.local_path.as_deref() {
        if let Ok(tf) = lofty::read_from_path(lp) {
            if let Some(tag) = tf.primary_tag().or_else(|| tf.first_tag()) {
                if let Some(b) = tag.get_string(&ItemKey::Bpm).or_else(|| tag.get_string(&ItemKey::IntegerBpm)) {
                    bpm = b.trim().parse::<f64>().ok().filter(|&v| v > 30.0 && v < 260.0);
                }
                if let Some(k) = tag.get_string(&ItemKey::InitialKey) {
                    if let Some((n, l)) = standardize_key(k) {
                        key = Some(format!("{n}{l}"));
                    }
                }
            }
        }
    }

    // 2. Fallback to Deezer's official keyless Track API for real BPM & loudness gain
    if bpm.is_none() {
        let mut deezer_id: Option<String> = if t.source_type == "deezer" { t.source_id.clone() } else { None };
        if deezer_id.is_none() {
            let primary = split_artists(&t.artist).first().cloned().unwrap_or_default();
            let q = format!("{primary} {}", crate::lyrics::lrclib::clean_title(&t.title));
            if let Ok(cands) = sources::deezer::search(http, &q).await {
                deezer_id = cands.first().map(|c| c.source_id.clone());
            }
        }
        if let Some(did) = deezer_id.filter(|s| !s.is_empty()) {
            if let Ok(resp) = http.get(format!("https://api.deezer.com/track/{did}")).send().await {
                if let Ok(v) = resp.json::<serde_json::Value>().await {
                    if let Some(b) = v["bpm"].as_f64().filter(|&b| b > 30.0 && b < 260.0) { bpm = Some(b); }
                    if let Some(g) = v["gain"].as_f64() { gain = Some(g); }
                }
            }
        }
    }

    // Derive normalized energy proxy [0.0..1.0] from BPM + loudness gain
    let energy = match (bpm, gain) {
        (Some(b), Some(g)) => {
            let b_norm = ((b - 65.0) / 115.0).clamp(0.0, 1.0);
            let g_norm = ((g + 16.0) / 14.0).clamp(0.0, 1.0);
            Some((b_norm * 0.65 + g_norm * 0.35).clamp(0.05, 0.99))
        }
        (Some(b), None) => Some(((b - 65.0) / 115.0).clamp(0.05, 0.99)),
        (None, Some(g)) => Some(((g + 16.0) / 14.0).clamp(0.05, 0.99)),
        _ => None,
    };

    let meta = TrackAudioMeta { track_id: t.id.clone(), bpm, camelot_key: key, energy, gain };
    let _ = db.upsert_track_meta(&meta);
    Some(meta)
}

fn estimated_bpm(t: &Track, meta: Option<&TrackAudioMeta>) -> f64 {
    if let Some(b) = meta.and_then(|m| m.bpm).filter(|&b| b > 30.0) { return b; }
    // Deterministic lightweight fallback derived from duration/title so sorting stays coherent offline
    let dur_s = (t.duration_ms as f64 / 1000.0).clamp(90.0, 360.0);
    let base = 132.0 - ((dur_s - 150.0) / 10.0).clamp(-22.0, 35.0);
    base.clamp(75.0, 165.0)
}

fn estimated_energy(t: &Track, meta: Option<&TrackAudioMeta>) -> f64 {
    if let Some(e) = meta.and_then(|m| m.energy) { return e; }
    ((estimated_bpm(t, meta) - 65.0) / 115.0).clamp(0.15, 0.92)
}

fn track_tier(t: &Track, tiers: &HashMap<String, f64>) -> f64 {
    let artists = split_artists(&t.artist);
    let base = if artists.is_empty() {
        5.0
    } else {
        let sum: f64 = artists.iter().map(|a| *tiers.get(&a.trim().to_lowercase()).unwrap_or(&5.0)).sum();
        sum / artists.len() as f64
    };
    let fav_bonus = if t.is_favorite { 1.4 } else { 0.0 };
    let play_bonus = (t.play_count as f64).min(8.0) * 0.15;
    (base + fav_bonus + play_bonus).clamp(1.0, 12.0)
}

fn recency_penalty(t: &Track, now: i64) -> f64 {
    let Some(last) = t.last_played_at else { return 0.0 };
    let mins = (now - last) as f64 / 60_000.0;
    if mins < 15.0 { 4.5 } else if mins < 45.0 { 2.0 } else if mins < 120.0 { 0.7 } else { 0.0 }
}

/// Pairwise transition cost between two tracks (lower is smoother!).
fn transition_cost(
    a: &Track,
    b: &Track,
    meta: &HashMap<String, TrackAudioMeta>,
    tiers: &HashMap<String, f64>,
    mode: &str,
    step_idx: usize,
) -> f64 {
    let ma = meta.get(&a.id);
    let mb = meta.get(&b.id);
    let bpm_a = estimated_bpm(a, ma);
    let bpm_b = estimated_bpm(b, mb);
    let bpm_delta = bpm_b - bpm_a;
    let ka = ma.and_then(|m| m.camelot_key.as_deref()).and_then(standardize_key);
    let kb = mb.and_then(|m| m.camelot_key.as_deref()).and_then(standardize_key);
    let harm = camelot_distance(ka, kb) as f64;
    let same_artist_pen = if !artist_key(&a.artist).is_empty() && artist_key(&a.artist) == artist_key(&b.artist) { 6.0 } else { 0.0 };
    let tier_bonus = (10.0 - track_tier(b, tiers)).max(0.0) * 0.25;

    match mode {
        "harmonic" => harm * 2.2 + (bpm_delta.abs() / 12.0) + same_artist_pen + tier_bonus,
        "ramp_up" => {
            let dir_pen = if bpm_delta < -4.0 { bpm_delta.abs() * 0.35 } else if bpm_delta > 18.0 { (bpm_delta - 18.0) * 0.2 } else { 0.0 };
            harm * 1.1 + dir_pen + same_artist_pen + tier_bonus
        }
        "chill_down" => {
            let dir_pen = if bpm_delta > 4.0 { bpm_delta * 0.35 } else if bpm_delta < -18.0 { (-bpm_delta - 18.0) * 0.2 } else { 0.0 };
            harm * 1.1 + dir_pen + same_artist_pen + tier_bonus
        }
        "wave" => {
            let want_up = (step_idx / 2) % 2 == 0;
            let dir_pen = if want_up && bpm_delta < 0.0 { bpm_delta.abs() * 0.25 }
                else if !want_up && bpm_delta > 0.0 { bpm_delta * 0.25 }
                else { (bpm_delta.abs() - 12.0).max(0.0) * 0.15 };
            harm * 1.2 + dir_pen + same_artist_pen + tier_bonus
        }
        "vibe" => {
            // kNN normalized Euclidean distance across [bpm, energy, duration, tier]
            let ea = estimated_energy(a, ma);
            let eb = estimated_energy(b, mb);
            let da = (a.duration_ms as f64 / 300_000.0).clamp(0.0, 1.5);
            let db_v = (b.duration_ms as f64 / 300_000.0).clamp(0.0, 1.5);
            let dist = (((bpm_a - bpm_b) / 90.0).powi(2) + (ea - eb).powi(2) + ((da - db_v) * 0.4).powi(2)).sqrt();
            dist * 10.0 + harm * 0.8 + same_artist_pen + tier_bonus
        }
        _ => {
            // "adaptive"
            same_artist_pen + tier_bonus * 2.5 + (bpm_delta.abs() / 25.0)
        }
    }
}

/// Optimize upcoming queue tracks while keeping the first `lock_count` tracks fixed so the UI stays predictable.
pub fn optimize_queue(
    db: &Db,
    tracks: &[Track],
    seed: Option<&Track>,
    mode: &str,
    lock_count: usize,
) -> SmartQueueResult {
    let tier_rows = db.list_artist_tiers().unwrap_or_default();
    let tiers: HashMap<String, f64> = tier_rows.into_iter().map(|r| (r.artist_key, r.tier)).collect();
    let meta_rows = db.all_track_meta().unwrap_or_default();
    let meta: HashMap<String, TrackAudioMeta> = meta_rows.into_iter().map(|m| (m.track_id.clone(), m)).collect();
    let now = now_ms();

    let effective_lock = lock_count.min(tracks.len());
    let locked: Vec<Track> = tracks[..effective_lock].to_vec();
    let mut pool: Vec<Track> = tracks[effective_lock..].to_vec();

    let mut ordered: Vec<Track> = locked.clone();
    let mut current_ref: Option<Track> = locked.last().cloned().or_else(|| seed.cloned());

    if mode == "adaptive" {
        // Weighted tier priority + recency cooldown + strict anti-repetition artist spacing
        let mut recent_artists: Vec<String> = locked.iter().map(|t| artist_key(&t.artist)).collect();
        while !pool.is_empty() {
            let best_idx = pool
                .iter()
                .enumerate()
                .max_by(|(_, a), (_, b)| {
                    let score = |t: &Track| -> f64 {
                        let ak = artist_key(&t.artist);
                        let last_same = recent_artists.last().map(|r| r == &ak && !ak.is_empty()).unwrap_or(false);
                        let window_count = recent_artists.iter().rev().take(6).filter(|r| *r == &ak && !ak.is_empty()).count();
                        let tier = track_tier(t, &tiers);
                        let rec = recency_penalty(t, now);
                        let spacing_pen = if last_same { 8.0 } else { window_count as f64 * 2.5 };
                        let vibe_bonus = current_ref
                            .as_ref()
                            .map(|c| {
                                let d = (estimated_bpm(c, meta.get(&c.id)) - estimated_bpm(t, meta.get(&t.id))).abs();
                                if d <= 15.0 { 1.0 } else { 0.0 }
                            })
                            .unwrap_or(0.0);
                        tier + vibe_bonus - rec - spacing_pen
                    };
                    score(a).partial_cmp(&score(b)).unwrap_or(std::cmp::Ordering::Equal)
                })
                .map(|(i, _)| i)
                .unwrap_or(0);
            let chosen = pool.remove(best_idx);
            recent_artists.push(artist_key(&chosen.artist));
            current_ref = Some(chosen.clone());
            ordered.push(chosen);
        }
    } else {
        // Greedy nearest-neighbor + 2-opt local search for Harmonic / Vibe / Ramp Up / Chill Down / Wave
        let mut rest: Vec<Track> = Vec::with_capacity(pool.len());
        if current_ref.is_none() && !pool.is_empty() {
            // Pick best starting track for curve (lowest BPM for ramp_up, highest for chill_down, top tier otherwise)
            let start_idx = match mode {
                "ramp_up" => pool.iter().enumerate().min_by(|(_, a), (_, b)| estimated_bpm(a, meta.get(&a.id)).partial_cmp(&estimated_bpm(b, meta.get(&b.id))).unwrap_or(std::cmp::Ordering::Equal)).map(|(i, _)| i).unwrap_or(0),
                "chill_down" => pool.iter().enumerate().max_by(|(_, a), (_, b)| estimated_bpm(a, meta.get(&a.id)).partial_cmp(&estimated_bpm(b, meta.get(&b.id))).unwrap_or(std::cmp::Ordering::Equal)).map(|(i, _)| i).unwrap_or(0),
                _ => pool.iter().enumerate().max_by(|(_, a), (_, b)| track_tier(a, &tiers).partial_cmp(&track_tier(b, &tiers)).unwrap_or(std::cmp::Ordering::Equal)).map(|(i, _)| i).unwrap_or(0),
            };
            let first = pool.remove(start_idx);
            current_ref = Some(first.clone());
            rest.push(first);
        }
        let mut step = 0usize;
        while !pool.is_empty() {
            let prev = current_ref.as_ref().unwrap();
            let best_idx = pool
                .iter()
                .enumerate()
                .min_by(|(_, a), (_, b)| {
                    let ca = transition_cost(prev, a, &meta, &tiers, mode, step) + recency_penalty(a, now) * 0.5;
                    let cb = transition_cost(prev, b, &meta, &tiers, mode, step) + recency_penalty(b, now) * 0.5;
                    ca.partial_cmp(&cb).unwrap_or(std::cmp::Ordering::Equal)
                })
                .map(|(i, _)| i)
                .unwrap_or(0);
            let chosen = pool.remove(best_idx);
            current_ref = Some(chosen.clone());
            rest.push(chosen);
            step += 1;
        }

        // 2-opt local refinement for Harmonic / Vibe (up to 60 items for instant latency)
        if matches!(mode, "harmonic" | "vibe") && rest.len() >= 4 && rest.len() <= 60 {
            let mut improved = true;
            let mut passes = 0;
            while improved && passes < 8 {
                improved = false;
                passes += 1;
                for i in 0..rest.len() - 2 {
                    for j in i + 2..rest.len() {
                        let c_before = transition_cost(&rest[i], &rest[i + 1], &meta, &tiers, mode, i)
                            + if j + 1 < rest.len() { transition_cost(&rest[j], &rest[j + 1], &meta, &tiers, mode, j) } else { 0.0 };
                        let c_after = transition_cost(&rest[i], &rest[j], &meta, &tiers, mode, i)
                            + if j + 1 < rest.len() { transition_cost(&rest[i + 1], &rest[j + 1], &meta, &tiers, mode, j) } else { 0.0 };
                        if c_after + 0.05 < c_before {
                            rest[i + 1..=j].reverse();
                            improved = true;
                        }
                    }
                }
            }
        }
        ordered.extend(rest);
    }

    // Score cohesion (0-100) + build per-track visual badges
    let mut badges: HashMap<String, TrackQueueBadge> = HashMap::new();
    let mut trans_scores = vec![];
    for (i, t) in ordered.iter().enumerate() {
        let m = meta.get(&t.id);
        let tier = (track_tier(t, &tiers) * 10.0).round() / 10.0;
        let bpm = m.and_then(|x| x.bpm).map(|b| b.round() as i64);
        let key = m.and_then(|x| x.camelot_key.clone());
        let transition = if i == 0 && seed.is_none() {
            None
        } else {
            let prev = if i == 0 { seed.unwrap() } else { &ordered[i - 1] };
            let ka = meta.get(&prev.id).and_then(|x| x.camelot_key.as_deref()).and_then(standardize_key);
            let kb = key.as_deref().and_then(standardize_key);
            let hd = camelot_distance(ka, kb);
            let bd = (estimated_bpm(prev, meta.get(&prev.id)) - estimated_bpm(t, m)).abs();
            let same_art = !artist_key(&prev.artist).is_empty() && artist_key(&prev.artist) == artist_key(&t.artist);
            let mut sc = 100.0 - (bd * 0.9).min(30.0) - if same_art { 20.0 } else { 0.0 };
            if ka.is_some() && kb.is_some() {
                sc = (sc * 0.5 + (100.0 - (hd as f64 / 6.0) * 100.0).max(0.0) * 0.5).clamp(25.0, 100.0);
            }
            trans_scores.push(sc.clamp(30.0, 100.0));
            Some(if hd <= 1 && bd <= 10.0 { "perfect".into() } else if bd <= 16.0 && !same_art { "smooth".into() } else { "energy".into() })
        };
        badges.insert(t.id.clone(), TrackQueueBadge { tier, bpm, key, transition, bucket: None });
    }
    let flow_score = if trans_scores.is_empty() {
        92
    } else {
        (trans_scores.iter().sum::<f64>() / trans_scores.len() as f64).round() as i64
    };
    let summary = match mode {
        "harmonic" => format!("Harmonic Camelot flow • {flow_score}% cohesion"),
        "ramp_up" => format!("Energy Ramp Up • {flow_score}% smoothness"),
        "chill_down" => format!("Chill Wind Down • {flow_score}% smoothness"),
        "wave" => format!("DJ Energy Wave • {flow_score}% smoothness"),
        "vibe" => format!("kNN Vibe Match • {flow_score}% cohesion"),
        _ => format!("Adaptive Smart Queue • {flow_score}% match"),
    };

    SmartQueueResult {
        tracks: ordered,
        flow_score,
        mode: mode.into(),
        locked_count: effective_lock,
        summary,
        track_badges: badges,
    }
}

/// Deezer-Flow-style 40/30/30 Smart Mix (Same/Related Vibe + Top-Tier Favorites + Online Discovery)
/// with artist diversity cap (max 2 per artist, never consecutive).
pub async fn build_smart_flow(st: &AppState, seed: Option<&Track>, exclude_ids: &[String], limit: usize) -> anyhow::Result<SmartQueueResult> {
    let limit = limit.clamp(6, 40);
    let mut seen: HashSet<String> = exclude_ids.iter().cloned().collect();
    if let Some(s) = seed { seen.insert(s.id.clone()); }

    let tier_rows = st.db.list_artist_tiers().unwrap_or_default();
    let tiers: HashMap<String, f64> = tier_rows.iter().map(|r| (r.artist_key.clone(), r.tier)).collect();
    let lib_tracks = st.db.list_tracks().unwrap_or_default();
    let now = now_ms();

    // Bucket 1 (40%): Same vibe / related online radio tracks from YouTube Music
    let mut vibe_bucket: Vec<Track> = vec![];
    if let Some(s) = seed {
        let vid = match s.youtube_id.clone() {
            Some(v) => Some(v),
            None => {
                let want = sources::OnlineTrack { title: s.title.clone(), artist: s.artist.clone(), duration_ms: s.duration_ms, ..Default::default() };
                sources::match_track_to_stream(&st.http, &want).await.ok().and_then(|m| m.youtube_id)
            }
        };
        if let Some(v) = vid {
            if let Ok(rel) = sources::youtube::fetch_related_radio(&st.http, &v).await {
                for o in rel.into_iter().take(20) {
                    if let Ok(tr) = upsert_flow_track(st, &o) {
                        if !seen.contains(&tr.id) { vibe_bucket.push(tr); }
                    }
                }
            }
        }
    }

    // Bucket 2 (30%): User's highest-tier & favorited library tracks (sorted by affinity - recency)
    let mut taste_bucket: Vec<Track> = lib_tracks
        .iter()
        .filter(|t| !seen.contains(&t.id))
        .cloned()
        .collect();
    taste_bucket.sort_by(|a, b| {
        let sa = track_tier(a, &tiers) - recency_penalty(a, now);
        let sb = track_tier(b, &tiers) - recency_penalty(b, now);
        sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
    });

    // Bucket 3 (30%): Discovery from top-tier artist search or second half of radio
    let mut discovery_bucket: Vec<Track> = vec![];
    if vibe_bucket.len() > 8 {
        discovery_bucket.extend(vibe_bucket.split_off(vibe_bucket.len() / 2));
    }
    if discovery_bucket.len() < limit / 3 {
        if let Some(top_art) = tier_rows.first() {
            if let Ok(found) = sources::youtube::search_music(&st.http, &format!("{} mix", top_art.artist_name)).await {
                for o in found.into_iter().take(12) {
                    if let Ok(tr) = upsert_flow_track(st, &o) {
                        if !seen.contains(&tr.id) { discovery_bucket.push(tr); }
                    }
                }
            }
        }
    }

    // Interleave 40 / 30 / 30 with strict diversity cap (max 2 per artist, never consecutive!)
    let mut picked: Vec<(Track, &'static str)> = vec![];
    let mut artist_counts: HashMap<String, usize> = HashMap::new();
    let mut last_artist = seed.map(|s| artist_key(&s.artist)).unwrap_or_default();
    let max_per_artist = 2usize;

    fn take_from(
        list: &mut Vec<Track>,
        tag: &'static str,
        count_needed: usize,
        strict: bool,
        limit: usize,
        max_per_artist: usize,
        seen: &mut HashSet<String>,
        artist_counts: &mut HashMap<String, usize>,
        last_artist: &mut String,
        picked: &mut Vec<(Track, &'static str)>,
    ) {
        let mut taken = 0;
        let mut idx = 0;
        while idx < list.len() && taken < count_needed && picked.len() < limit {
            let t = &list[idx];
            let ak = artist_key(&t.artist);
            let count = *artist_counts.get(&ak).unwrap_or(&0);
            let ok = !seen.contains(&t.id)
                && (!strict || (count < max_per_artist && (ak.is_empty() || ak != *last_artist)));
            if ok {
                let item = list.remove(idx);
                seen.insert(item.id.clone());
                if !ak.is_empty() {
                    *artist_counts.entry(ak.clone()).or_insert(0) += 1;
                    *last_artist = ak;
                }
                picked.push((item, tag));
                taken += 1;
            } else {
                idx += 1;
            }
        }
    }

    // Interleave round-robin in small chunks (2 vibe -> 1 favorite -> 1 discovery) for a true Deezer Flow feel!
    while picked.len() < limit {
        let before = picked.len();
        take_from(&mut vibe_bucket, "vibe", 2, true, limit, max_per_artist, &mut seen, &mut artist_counts, &mut last_artist, &mut picked);
        take_from(&mut taste_bucket, "favorite", 1, true, limit, max_per_artist, &mut seen, &mut artist_counts, &mut last_artist, &mut picked);
        take_from(&mut discovery_bucket, "discovery", 1, true, limit, max_per_artist, &mut seen, &mut artist_counts, &mut last_artist, &mut picked);
        if picked.len() == before {
            // Relax spacing if pool is small
            take_from(&mut vibe_bucket, "vibe", 2, false, limit, max_per_artist, &mut seen, &mut artist_counts, &mut last_artist, &mut picked);
            take_from(&mut taste_bucket, "favorite", 2, false, limit, max_per_artist, &mut seen, &mut artist_counts, &mut last_artist, &mut picked);
            take_from(&mut discovery_bucket, "discovery", 2, false, limit, max_per_artist, &mut seen, &mut artist_counts, &mut last_artist, &mut picked);
            if picked.len() == before { break; }
        }
    }

    let bucket_map: HashMap<String, String> = picked.iter().map(|(t, b)| (t.id.clone(), (*b).into())).collect();
    let raw_tracks: Vec<Track> = picked.into_iter().map(|(t, _)| t).collect();
    let mut res = optimize_queue(&st.db, &raw_tracks, seed, "adaptive", 0);
    res.mode = "flow".into();
    res.summary = format!("Smart Flow • {} tracks mixed from vibe, favorites & discovery", res.tracks.len());
    for (tid, b) in bucket_map {
        if let Some(badge) = res.track_badges.get_mut(&tid) {
            badge.bucket = Some(b);
        }
    }
    Ok(res)
}

fn upsert_flow_track(st: &AppState, o: &sources::OnlineTrack) -> anyhow::Result<Track> {
    let existing = if let Some(y) = &o.youtube_id {
        st.db.find_track_by_youtube(y)?
    } else {
        st.db.find_track_by_source(&o.source, &o.source_id)?
    };
    if let Some(t) = existing { return Ok(t); }
    let t = Track {
        id: crate::db::new_id(),
        title: o.title.clone(),
        artist: o.artist.clone(),
        album: o.album.clone(),
        duration_ms: o.duration_ms,
        source_type: o.source.clone(),
        source_id: Some(o.source_id.clone()),
        youtube_id: o.youtube_id.clone(),
        isrc: o.isrc.clone(),
        artwork_url: o.artwork_url.clone(),
        added_at: now_ms(),
        updated_at: now_ms(),
        in_library: false,
        ..Default::default()
    };
    st.db.upsert_track(&t)?;
    Ok(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk(id: &str, title: &str, artist: &str, fav: bool) -> Track {
        Track { id: id.into(), title: title.into(), artist: artist.into(), duration_ms: 180_000, is_favorite: fav, in_library: true, ..Default::default() }
    }

    #[test]
    fn camelot_key_and_distance() {
        assert_eq!(standardize_key("Am"), Some((8, 'A')));
        assert_eq!(standardize_key("C major"), Some((8, 'B')));
        assert_eq!(standardize_key("12B"), Some((12, 'B')));
        assert_eq!(standardize_key("F#m"), Some((11, 'A')));
        assert_eq!(camelot_distance(Some((8, 'A')), Some((8, 'B'))), 1); // relative major/minor
        assert_eq!(camelot_distance(Some((12, 'A')), Some((1, 'A'))), 1); // wheel wrap
        assert_eq!(camelot_distance(Some((8, 'A')), Some((8, 'A'))), 0);
    }

    #[test]
    fn skip_timing_updates_artist_tiers() {
        let db = Db::open_memory().unwrap();
        let t = mk("t1", "Song", "Stormy, Manal", false);
        // Early skip (<25%) -> -2.0 from default 5.0 = 3.0
        let tier = record_listening_signal(&db, &t, 10_000, 180_000, true).unwrap();
        assert!((tier - 3.0).abs() < 0.01);
        // Full listen -> +1.0 = 4.0
        let tier2 = record_listening_signal(&db, &t, 175_000, 180_000, false).unwrap();
        assert!((tier2 - 4.0).abs() < 0.01);
    }

    #[test]
    fn adaptive_queue_locks_prefix_and_spaces_artists() {
        let db = Db::open_memory().unwrap();
        db.update_artist_tier("adele", "Adele", 4.0, true, false, false).unwrap(); // tier 9
        db.update_artist_tier("drake", "Drake", -3.0, false, true, true).unwrap(); // tier 2
        let list = vec![
            mk("1", "Locked 1", "Drake", false),
            mk("2", "Locked 2", "Drake", false),
            mk("3", "Adele 1", "Adele", true),
            mk("4", "Adele 2", "Adele", true),
            mk("5", "Stormy 1", "Stormy", false),
            mk("6", "Drake 3", "Drake", false),
        ];
        let res = optimize_queue(&db, &list, None, "adaptive", 2);
        // First 2 tracks stay locked in exact order
        assert_eq!(res.tracks[0].id, "1");
        assert_eq!(res.tracks[1].id, "2");
        // High-tier Adele comes right after locked prefix, but NOT two Adeles back-to-back!
        assert_eq!(res.tracks[2].artist, "Adele");
        assert_ne!(res.tracks[3].artist, "Adele");
    }

    #[test]
    fn ramp_up_orders_by_bpm() {
        let db = Db::open_memory().unwrap();
        let list = vec![mk("a", "Fast", "A", false), mk("b", "Slow", "B", false), mk("c", "Mid", "C", false)];
        db.upsert_track_meta(&TrackAudioMeta { track_id: "a".into(), bpm: Some(150.0), camelot_key: Some("8A".into()), energy: Some(0.9), gain: None }).unwrap();
        db.upsert_track_meta(&TrackAudioMeta { track_id: "b".into(), bpm: Some(85.0), camelot_key: Some("8A".into()), energy: Some(0.3), gain: None }).unwrap();
        db.upsert_track_meta(&TrackAudioMeta { track_id: "c".into(), bpm: Some(118.0), camelot_key: Some("8A".into()), energy: Some(0.6), gain: None }).unwrap();
        let res = optimize_queue(&db, &list, None, "ramp_up", 0);
        assert_eq!(res.tracks.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), vec!["b", "c", "a"]);
    }
}
