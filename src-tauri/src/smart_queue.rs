//! Pure-Music Sonic DJ & Beat-Flow Queue Engine (ZERO user-history bias):
//! Builds and orders queues strictly from the music itself:
//! 1. Beat & Tempo Pocket: Real BPM analysis + DJ half-time / double-time locking (`min(|a-b|, |a-2b|, |2a-b|)`).
//! 2. Loudness & Energy Contour: Normalized energy derived from BPM, mastering gain (dB), and sonic subgenre intensity.
//! 3. Music Type, Genre & Scene Graph: YouTube Music co-acoustic `RDAMVM` Automix + Deezer Artist Scene Radio + subgenre/language matching.
//! 4. Harmonic Circle-of-Fifths & 2-Opt DJ Sequencing: Camelot wheel key compatibility, energy curves (Beat Flow, Ramp Up, Chill, Wave),
//!    strict artist variety spacing, and 2-opt local optimization so listeners stay locked in without needing to skip.

use crate::db::{now_ms, Db, Track, TrackAudioMeta};
use crate::lyrics::lrclib::{clean_title, split_artists};
use crate::sources;
use crate::state::AppState;
use futures_util::StreamExt;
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
    pub genre: Option<String>,
    pub energy: Option<f64>,
    pub transition: Option<String>, // "perfect" | "smooth" | "groove" | "energy"
    pub bucket: Option<String>,     // "sonic"
}

pub fn artist_key(artist: &str) -> String {
    split_artists(artist)
        .first()
        .map(|s| s.trim().trim_end_matches(" - Topic").to_lowercase())
        .unwrap_or_else(|| artist.trim().to_lowercase())
}

fn norm_sig(title: &str, artist: &str) -> String {
    let t: String = clean_title(title).to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect();
    format!("{}::{}", artist_key(artist), t)
}

pub fn detect_subgenre(t: &Track) -> Option<&'static str> {
    let hay = format!("{} {} {}", t.title, t.artist, t.album).to_lowercase();
    if hay.contains("phonk") || hay.contains("montagem") || hay.contains("funk automotivo") {
        Some("Phonk")
    } else if hay.contains("drill") {
        Some("Drill")
    } else if hay.contains("drum & bass") || hay.contains("drum and bass") || hay.contains(" dnb") || hay.contains("breakcore") {
        Some("Drum & Bass")
    } else if hay.contains("techno") || hay.contains("hardstyle") || hay.contains("rave") {
        Some("Techno")
    } else if hay.contains("house") || hay.contains("amapiano") {
        Some("House")
    } else if hay.contains("trap") || hay.contains("rage") {
        Some("Trap")
    } else if hay.contains("reggaeton") || hay.contains("dembow") {
        Some("Reggaeton")
    } else if hay.contains("lo-fi") || hay.contains("lofi") || hay.contains("chillhop") {
        Some("Lo-Fi")
    } else if hay.contains("acoustic") || hay.contains("unplugged") || hay.contains("piano") {
        Some("Acoustic")
    } else {
        None
    }
}

fn is_style_compatible(seed: &Track, cand: &Track) -> bool {
    let s_hay = format!("{} {}", seed.title, seed.artist).to_lowercase();
    let c_hay = format!("{} {}", cand.title, cand.artist).to_lowercase();

    // Filter out non-song clutter
    for bad in ["karaoke", "tribute to", "ringtone", "8d audio", "reaction", "interview", "full album", "1 hour", "10 hours", "compilation"] {
        if c_hay.contains(bad) {
            return false;
        }
    }
    if cand.duration_ms > 0 && (cand.duration_ms < 65_000 || cand.duration_ms > 540_000) && seed.duration_ms < 480_000 {
        return false;
    }

    let s_live = s_hay.contains("live at") || s_hay.contains("en vivo") || s_hay.contains("concert");
    let c_live = c_hay.contains("live at") || c_hay.contains("en vivo") || c_hay.contains("concert");
    if c_live && !s_live {
        return false;
    }

    let s_slowed = s_hay.contains("slowed") || s_hay.contains("reverb");
    let c_slowed = c_hay.contains("slowed") || c_hay.contains("reverb");
    if s_slowed != c_slowed {
        return false;
    }

    let s_sped = s_hay.contains("sped up") || s_hay.contains("nightcore");
    let c_sped = c_hay.contains("sped up") || c_hay.contains("nightcore");
    if s_sped != c_sped {
        return false;
    }

    true
}

/// Normalize musical key notation (Camelot `8A`, standard `Am`, `C major`, `F#m`, etc.) -> `(1..=12, 'A'|'B')`.
pub fn standardize_key(raw: &str) -> Option<(u8, char)> {
    let s = raw.trim().to_uppercase().replace("MAJOR", "MAJ").replace("MINOR", "MIN");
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
    let (Some((n1, l1)), Some((n2, l2))) = (k1, k2) else { return 2 };
    let diff = (n1 as i64 - n2 as i64).abs();
    let num_diff = diff.min(12 - diff);
    if num_diff == 0 && l1 != l2 { return 1; }
    if l1 == l2 { num_diff } else { num_diff + 1 }
}

/// DJ tempo distance supporting exact BPM AND half-time / double-time beat pockets (e.g. 70 BPM <-> 140 BPM).
pub fn dj_tempo_delta(a: f64, b: f64) -> f64 {
    (a - b)
        .abs()
        .min((a - b * 2.0).abs() + 2.0)
        .min((a * 2.0 - b).abs() + 2.0)
}

/// Kept for Stats/analytics tracking only — does NOT bias the Sonic Queue.
pub fn record_listening_signal(db: &Db, track: &Track, listened_ms: i64, duration_ms: i64, skipped: bool) -> anyhow::Result<f64> {
    let dur = if duration_ms > 0 { duration_ms } else { track.duration_ms.max(1) };
    let ratio = (listened_ms as f64 / dur as f64).clamp(0.0, 1.0);
    let (delta, is_play, is_skip, is_early) = if skipped {
        if ratio < 0.25 { (-2.0, false, true, true) }
        else if ratio < 0.75 { (-1.0, false, true, false) }
        else { (-0.5, false, true, false) }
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

pub fn record_favorite_signal(db: &Db, track: &Track, favored: bool) {
    let delta = if favored { 1.5 } else { -0.75 };
    for artist in split_artists(&track.artist) {
        let key = artist.trim().to_lowercase();
        if key.is_empty() || key == "unknown artist" { continue; }
        let _ = db.update_artist_tier(&key, &artist, delta, false, false, false);
    }
}

/// Enrich BPM / Key / Loudness Gain metadata from local audio tags or Deezer's keyless API (cached in SQLite).
pub async fn enrich_track_meta(http: &reqwest::Client, db: &Db, t: &Track) -> Option<TrackAudioMeta> {
    if let Ok(Some(m)) = db.get_track_meta(&t.id) {
        if m.bpm.is_some() || m.camelot_key.is_some() { return Some(m); }
    }
    let mut bpm: Option<f64> = None;
    let mut key: Option<String> = None;
    let mut gain: Option<f64> = None;

    // 1. Local file audio tags (TBPM / TKEY)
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

    // 2. Deezer keyless Track API for real BPM & loudness gain
    if bpm.is_none() {
        let mut deezer_id: Option<String> = if t.source_type == "deezer" { t.source_id.clone() } else { None };
        if deezer_id.is_none() {
            let primary = split_artists(&t.artist).first().cloned().unwrap_or_default();
            let q = format!("{primary} {}", clean_title(&t.title));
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

    let energy = match (bpm, gain) {
        (Some(b), Some(g)) => {
            let b_norm = ((b - 68.0) / 110.0).clamp(0.0, 1.0);
            let g_norm = ((g + 16.0) / 13.5).clamp(0.0, 1.0);
            Some((b_norm * 0.6 + g_norm * 0.4).clamp(0.05, 0.99))
        }
        (Some(b), None) => Some(((b - 68.0) / 110.0).clamp(0.08, 0.96)),
        (None, Some(g)) => Some(((g + 16.0) / 13.5).clamp(0.08, 0.96)),
        _ => None,
    };

    let meta = TrackAudioMeta { track_id: t.id.clone(), bpm, camelot_key: key, energy, gain };
    let _ = db.upsert_track_meta(&meta);
    Some(meta)
}

fn estimated_bpm(t: &Track, meta: Option<&TrackAudioMeta>) -> f64 {
    if let Some(b) = meta.and_then(|m| m.bpm).filter(|&b| b > 30.0) { return b; }
    match detect_subgenre(t) {
        Some("Drum & Bass") => 172.0,
        Some("Drill") => 142.0,
        Some("Trap") => 140.0,
        Some("Techno") => 138.0,
        Some("Phonk") => 132.0,
        Some("House") => 124.0,
        Some("Reggaeton") => 96.0,
        Some("Lo-Fi") | Some("Acoustic") => 82.0,
        _ => {
            let dur_s = (t.duration_ms as f64 / 1000.0).clamp(90.0, 360.0);
            (128.0 - ((dur_s - 155.0) / 9.0).clamp(-22.0, 35.0)).clamp(75.0, 165.0)
        }
    }
}

fn estimated_energy(t: &Track, meta: Option<&TrackAudioMeta>) -> f64 {
    if let Some(e) = meta.and_then(|m| m.energy) { return e; }
    match detect_subgenre(t) {
        Some("Phonk") | Some("Techno") | Some("Drum & Bass") | Some("Drill") => 0.84,
        Some("Trap") | Some("House") | Some("Reggaeton") => 0.74,
        Some("Lo-Fi") | Some("Acoustic") => 0.34,
        _ => ((estimated_bpm(t, meta) - 68.0) / 110.0).clamp(0.18, 0.90),
    }
}

/// Pure Sonic Pairwise Transition Cost (lower = tighter beat, energy, genre & harmonic continuity; ZERO history bias).
fn transition_cost(
    a: &Track,
    b: &Track,
    meta: &HashMap<String, TrackAudioMeta>,
    mode: &str,
    step_idx: usize,
) -> f64 {
    let ma = meta.get(&a.id);
    let mb = meta.get(&b.id);
    let bpm_a = estimated_bpm(a, ma);
    let bpm_b = estimated_bpm(b, mb);
    let raw_delta = bpm_b - bpm_a;
    let dj_delta = dj_tempo_delta(bpm_a, bpm_b);
    let ea = estimated_energy(a, ma);
    let eb = estimated_energy(b, mb);
    let energy_diff = (ea - eb).abs();

    let ka = ma.and_then(|m| m.camelot_key.as_deref()).and_then(standardize_key);
    let kb = mb.and_then(|m| m.camelot_key.as_deref()).and_then(standardize_key);
    let harm = camelot_distance(ka, kb) as f64;

    let same_artist_pen = if !artist_key(&a.artist).is_empty() && artist_key(&a.artist) == artist_key(&b.artist) {
        35.0
    } else {
        0.0
    };
    let subgenre_bonus = match (detect_subgenre(a), detect_subgenre(b)) {
        (Some(ga), Some(gb)) if ga == gb => -2.5,
        (Some(_), Some(_)) => 3.5,
        _ => 0.0,
    };

    match mode {
        "harmonic" => harm * 2.4 + (dj_delta / 9.0) + energy_diff * 8.0 + same_artist_pen + subgenre_bonus,
        "ramp_up" => {
            let dir_pen = if raw_delta < -3.0 { raw_delta.abs() * 0.45 } else if raw_delta > 18.0 { (raw_delta - 18.0) * 0.25 } else { 0.0 };
            harm * 0.8 + dir_pen + energy_diff * 6.0 + same_artist_pen + subgenre_bonus
        }
        "chill_down" => {
            let dir_pen = if raw_delta > 3.0 { raw_delta * 0.45 } else if raw_delta < -18.0 { (-raw_delta - 18.0) * 0.25 } else { 0.0 };
            harm * 0.8 + dir_pen + energy_diff * 6.0 + same_artist_pen + subgenre_bonus
        }
        "wave" => {
            let want_up = (step_idx / 2) % 2 == 0;
            let dir_pen = if want_up && raw_delta < 0.0 { raw_delta.abs() * 0.30 }
                else if !want_up && raw_delta > 0.0 { raw_delta * 0.30 }
                else { (dj_delta - 12.0).max(0.0) * 0.18 };
            harm * 0.9 + dir_pen + energy_diff * 8.0 + same_artist_pen + subgenre_bonus
        }
        _ => {
            // "adaptive" & "vibe": pure Sonic Beat Lock + Energy Pocket + Harmonic + Subgenre Continuity
            (dj_delta * 0.42) + (energy_diff * 14.0) + (harm * 0.75) + same_artist_pen + subgenre_bonus
        }
    }
}

/// Sequence upcoming tracks strictly by Sonic Beat, Energy, Genre & Harmonic flow while keeping `lock_count` fixed.
pub fn optimize_queue(
    db: &Db,
    tracks: &[Track],
    seed: Option<&Track>,
    mode: &str,
    lock_count: usize,
) -> SmartQueueResult {
    let meta_rows = db.all_track_meta().unwrap_or_default();
    let meta: HashMap<String, TrackAudioMeta> = meta_rows.into_iter().map(|m| (m.track_id.clone(), m)).collect();

    let effective_lock = lock_count.min(tracks.len());
    let locked: Vec<Track> = tracks[..effective_lock].to_vec();
    let mut pool: Vec<Track> = tracks[effective_lock..].to_vec();

    let mut ordered: Vec<Track> = locked.clone();
    let mut current_ref: Option<Track> = locked.last().cloned().or_else(|| seed.cloned());

    let mut rest: Vec<Track> = Vec::with_capacity(pool.len());
    if current_ref.is_none() && !pool.is_empty() {
        let start_idx = match mode {
            "ramp_up" => pool
                .iter()
                .enumerate()
                .min_by(|(_, a), (_, b)| estimated_bpm(a, meta.get(&a.id)).partial_cmp(&estimated_bpm(b, meta.get(&b.id))).unwrap_or(std::cmp::Ordering::Equal))
                .map(|(i, _)| i)
                .unwrap_or(0),
            "chill_down" => pool
                .iter()
                .enumerate()
                .max_by(|(_, a), (_, b)| estimated_bpm(a, meta.get(&a.id)).partial_cmp(&estimated_bpm(b, meta.get(&b.id))).unwrap_or(std::cmp::Ordering::Equal))
                .map(|(i, _)| i)
                .unwrap_or(0),
            _ => 0,
        };
        let first = pool.remove(start_idx);
        current_ref = Some(first.clone());
        rest.push(first);
    }

    let mut recent_artists: Vec<String> = ordered.iter().chain(rest.iter()).map(|t| artist_key(&t.artist)).collect();
    let mut step = 0usize;

    while !pool.is_empty() {
        let prev = current_ref.as_ref().unwrap();
        let best_idx = pool
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| {
                let window_pen = |t: &Track| -> f64 {
                    let ak = artist_key(&t.artist);
                    if ak.is_empty() { return 0.0; }
                    recent_artists.iter().rev().take(5).filter(|r| *r == &ak).count() as f64 * 6.0
                };
                let ca = transition_cost(prev, a, &meta, mode, step) + window_pen(a);
                let cb = transition_cost(prev, b, &meta, mode, step) + window_pen(b);
                ca.partial_cmp(&cb).unwrap_or(std::cmp::Ordering::Equal)
            })
            .map(|(i, _)| i)
            .unwrap_or(0);
        let chosen = pool.remove(best_idx);
        recent_artists.push(artist_key(&chosen.artist));
        current_ref = Some(chosen.clone());
        rest.push(chosen);
        step += 1;
    }

    // 2-opt local refinement for Beat Flow / Harmonic / Vibe (up to 60 items for sub-millisecond latency)
    if matches!(mode, "adaptive" | "harmonic" | "vibe") && rest.len() >= 4 && rest.len() <= 60 {
        let mut improved = true;
        let mut passes = 0;
        while improved && passes < 6 {
            improved = false;
            passes += 1;
            for i in 0..rest.len() - 2 {
                for j in i + 2..rest.len() {
                    let c_before = transition_cost(&rest[i], &rest[i + 1], &meta, mode, i)
                        + if j + 1 < rest.len() { transition_cost(&rest[j], &rest[j + 1], &meta, mode, j) } else { 0.0 };
                    let c_after = transition_cost(&rest[i], &rest[j], &meta, mode, i)
                        + if j + 1 < rest.len() { transition_cost(&rest[i + 1], &rest[j + 1], &meta, mode, j) } else { 0.0 };
                    if c_after + 0.08 < c_before {
                        rest[i + 1..=j].reverse();
                        improved = true;
                    }
                }
            }
        }
    }
    ordered.extend(rest);

    let mut badges: HashMap<String, TrackQueueBadge> = HashMap::new();
    let mut trans_scores = vec![];
    for (i, t) in ordered.iter().enumerate() {
        let m = meta.get(&t.id);
        let bpm_val = estimated_bpm(t, m).round() as i64;
        let key = m.and_then(|x| x.camelot_key.clone());
        let energy = Some((estimated_energy(t, m) * 100.0).round() / 100.0);
        let genre = detect_subgenre(t).map(String::from);
        let transition = if i == 0 && seed.is_none() {
            None
        } else {
            let prev = if i == 0 { seed.unwrap() } else { &ordered[i - 1] };
            let ka = meta.get(&prev.id).and_then(|x| x.camelot_key.as_deref()).and_then(standardize_key);
            let kb = key.as_deref().and_then(standardize_key);
            let hd = camelot_distance(ka, kb);
            let bd = dj_tempo_delta(estimated_bpm(prev, meta.get(&prev.id)), estimated_bpm(t, m));
            let ed = (estimated_energy(prev, meta.get(&prev.id)) - estimated_energy(t, m)).abs();
            let same_art = !artist_key(&prev.artist).is_empty() && artist_key(&prev.artist) == artist_key(&t.artist);
            let mut sc = 100.0 - (bd * 1.1).min(30.0) - (ed * 28.0).min(20.0) - if same_art { 20.0 } else { 0.0 };
            if ka.is_some() && kb.is_some() {
                sc = (sc * 0.55 + (100.0 - (hd as f64 / 6.0) * 100.0).max(0.0) * 0.45).clamp(35.0, 100.0);
            }
            trans_scores.push(sc.clamp(40.0, 100.0));
            Some(if bd <= 5.0 && !same_art {
                "perfect".into()
            } else if bd <= 13.0 && !same_art {
                "smooth".into()
            } else {
                "groove".into()
            })
        };
        badges.insert(
            t.id.clone(),
            TrackQueueBadge {
                tier: 0.0,
                bpm: Some(bpm_val),
                key,
                genre,
                energy,
                transition,
                bucket: Some("sonic".into()),
            },
        );
    }
    let flow_score = if trans_scores.is_empty() {
        94
    } else {
        (trans_scores.iter().sum::<f64>() / trans_scores.len() as f64).round() as i64
    };
    let summary = match mode {
        "harmonic" => format!("Harmonic Camelot Flow • {flow_score}% beat & key lock"),
        "ramp_up" => format!("Energy Ramp Up • {flow_score}% tempo build"),
        "chill_down" => format!("Chill Wind Down • {flow_score}% smooth cooldown"),
        "wave" => format!("DJ Energy Wave • {flow_score}% groove"),
        _ => format!("Sonic Beat Flow • {flow_score}% beat & vibe match"),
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

/// Fetch Deezer Artist Scene Radio tracks + genre label for pure music-DNA queue generation.
async fn fetch_deezer_scene_radio(http: &reqwest::Client, seed: &Track) -> (Vec<sources::OnlineTrack>, Option<String>) {
    let primary = split_artists(&seed.artist).first().cloned().unwrap_or_else(|| seed.artist.clone());
    let q = format!("{primary} {}", clean_title(&seed.title));
    let url = format!("https://api.deezer.com/search?q={}&limit=3", urlencoding::encode(q.trim()));
    let Ok(resp) = http.get(&url).send().await else { return (vec![], None) };
    let Ok(v) = resp.json::<serde_json::Value>().await else { return (vec![], None) };
    let Some(hit) = v["data"].as_array().and_then(|a| a.first()) else { return (vec![], None) };

    let artist_id = hit["artist"]["id"].as_i64();
    let album_id = hit["album"]["id"].as_i64();

    let mut genre_name: Option<String> = detect_subgenre(seed).map(String::from);
    if genre_name.is_none() {
        if let Some(aid) = album_id {
            if let Ok(ar) = http.get(format!("https://api.deezer.com/album/{aid}")).send().await {
                if let Ok(aj) = ar.json::<serde_json::Value>().await {
                    genre_name = aj["genres"]["data"]
                        .as_array()
                        .and_then(|g| g.first())
                        .and_then(|g| g["name"].as_str())
                        .map(String::from);
                }
            }
        }
    }

    let mut out = vec![];
    if let Some(art_id) = artist_id {
        if let Ok(rr) = http.get(format!("https://api.deezer.com/artist/{art_id}/radio?limit=25")).send().await {
            if let Ok(rj) = rr.json::<serde_json::Value>().await {
                if let Some(arr) = rj["data"].as_array() {
                    for t in arr {
                        let title = t["title"].as_str().unwrap_or("").to_string();
                        let artist = t["artist"]["name"].as_str().unwrap_or("").to_string();
                        if title.is_empty() || artist.is_empty() { continue; }
                        out.push(sources::OnlineTrack {
                            title,
                            artist,
                            album: t["album"]["title"].as_str().unwrap_or("").to_string(),
                            duration_ms: t["duration"].as_i64().unwrap_or(0) * 1000,
                            artwork_url: t["album"]["cover_big"].as_str().or_else(|| t["album"]["cover_medium"].as_str()).map(String::from),
                            source: "deezer".into(),
                            source_id: t["id"].as_i64().map(|i| i.to_string()).unwrap_or_default(),
                            youtube_id: None,
                            isrc: t["isrc"].as_str().map(String::from),
                        });
                    }
                }
            }
        }
    }
    (out, genre_name)
}

/// Pure-Music Sonic Flow Builder: builds a cohesive DJ queue strictly from the seed track's
/// Genre/Scene, Beat/BPM, Loudness/Energy & Harmonic feel — ZERO user-history or unrelated library injection.
pub async fn build_smart_flow(st: &AppState, seed: Option<&Track>, exclude_ids: &[String], limit: usize) -> anyhow::Result<SmartQueueResult> {
    let limit = limit.clamp(6, 35);
    let mut seen_ids: HashSet<String> = exclude_ids.iter().cloned().collect();
    let mut seen_sigs: HashSet<String> = HashSet::new();

    let lib_tracks = st.db.list_tracks().unwrap_or_default();
    let resolved_seed: Option<Track> = seed.cloned().or_else(|| lib_tracks.first().cloned());
    let Some(ref s) = resolved_seed else {
        return Ok(SmartQueueResult {
            tracks: vec![],
            flow_score: 90,
            mode: "flow".into(),
            locked_count: 0,
            summary: "Pick any track to start Sonic Flow".into(),
            track_badges: HashMap::new(),
        });
    };

    seen_ids.insert(s.id.clone());
    seen_sigs.insert(norm_sig(&s.title, &s.artist));

    let seed_meta = enrich_track_meta(&st.http, &st.db, s).await;
    let seed_bpm = estimated_bpm(s, seed_meta.as_ref());
    let seed_energy = estimated_energy(s, seed_meta.as_ref());
    let seed_artist = artist_key(&s.artist);

    // 1. Gather pure music-graph candidates in parallel: YouTube Music Automix (RDAMVM) + Deezer Scene Radio
    let vid = match s.youtube_id.clone() {
        Some(v) => Some(v),
        None => {
            let want = sources::OnlineTrack { title: s.title.clone(), artist: s.artist.clone(), duration_ms: s.duration_ms, ..Default::default() };
            sources::match_track_to_stream(&st.http, &want).await.ok().and_then(|m| m.youtube_id)
        }
    };

    let ytm_fut = async {
        match vid.as_deref() {
            Some(v) => sources::youtube::fetch_related_radio(&st.http, v).await.unwrap_or_default(),
            None => vec![],
        }
    };
    let dz_fut = fetch_deezer_scene_radio(&st.http, s);
    let (ytm_rel, (dz_rel, detected_genre)) = tokio::join!(ytm_fut, dz_fut);

    let mut raw_pool: Vec<Track> = vec![];
    for o in ytm_rel.into_iter().chain(dz_rel.into_iter()) {
        let sig = norm_sig(&o.title, &o.artist);
        if seen_sigs.contains(&sig) { continue; }
        if let Ok(tr) = upsert_flow_track(st, &o) {
            if seen_ids.contains(&tr.id) || !is_style_compatible(s, &tr) { continue; }
            seen_sigs.insert(sig);
            seen_ids.insert(tr.id.clone());
            raw_pool.push(tr);
            if raw_pool.len() >= 34 { break; }
        }
    }

    // Offline fallback ONLY if online music graphs returned fewer than `limit` tracks
    if raw_pool.len() < limit {
        for lt in &lib_tracks {
            let sig = norm_sig(&lt.title, &lt.artist);
            if !seen_ids.contains(&lt.id) && !seen_sigs.contains(&sig) && is_style_compatible(s, lt) {
                seen_ids.insert(lt.id.clone());
                seen_sigs.insert(sig);
                raw_pool.push(lt.clone());
            }
        }
    }

    // 2. Parallel BPM & Loudness enrichment for top candidates so beat-matching is exact
    let enrich_slice: Vec<Track> = raw_pool.iter().take(20).cloned().collect();
    futures_util::stream::iter(enrich_slice)
        .for_each_concurrent(8, |t| {
            let http = st.http.clone();
            let db = st.db.clone();
            async move { let _ = enrich_track_meta(&http, &db, &t).await; }
        })
        .await;

    let meta_map: HashMap<String, TrackAudioMeta> = st
        .db
        .all_track_meta()
        .unwrap_or_default()
        .into_iter()
        .map(|m| (m.track_id.clone(), m))
        .collect();

    // 3. Rank candidates by Sonic Distance to Seed (BPM pocket + Energy contour + Subgenre) & enforce artist diversity
    raw_pool.sort_by(|a, b| {
        let dist = |t: &Track| -> f64 {
            let m = meta_map.get(&t.id);
            let td = dj_tempo_delta(seed_bpm, estimated_bpm(t, m));
            let ed = (seed_energy - estimated_energy(t, m)).abs();
            let same_seed_art = if !seed_artist.is_empty() && artist_key(&t.artist) == seed_artist { 12.0 } else { 0.0 };
            td * 0.75 + ed * 28.0 + same_seed_art
        };
        dist(a).partial_cmp(&dist(b)).unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut diverse_pool: Vec<Track> = Vec::with_capacity(limit);
    let mut artist_counts: HashMap<String, usize> = HashMap::new();
    for t in raw_pool {
        if diverse_pool.len() >= limit { break; }
        let ak = artist_key(&t.artist);
        let cap = if !seed_artist.is_empty() && ak == seed_artist { 1 } else { 2 };
        let c = *artist_counts.get(&ak).unwrap_or(&0);
        if !ak.is_empty() && c >= cap { continue; }
        if !ak.is_empty() { artist_counts.insert(ak, c + 1); }
        diverse_pool.push(t);
    }

    // 4. Sequence via 2-Opt Beat & Energy Optimizer
    let mut res = optimize_queue(&st.db, &diverse_pool, Some(s), "adaptive", 0);
    res.mode = "flow".into();
    let genre_str = detected_genre.or_else(|| detect_subgenre(s).map(String::from));
    for badge in res.track_badges.values_mut() {
        if badge.genre.is_none() {
            badge.genre = genre_str.clone();
        }
    }
    res.summary = match genre_str {
        Some(g) => format!("Sonic Flow • {g} • ~{} BPM • {}% Beat Match", seed_bpm.round() as i64, res.flow_score),
        None => format!("Sonic Flow • ~{} BPM • {}% Beat Match", seed_bpm.round() as i64, res.flow_score),
    };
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

    fn mk(id: &str, title: &str, artist: &str) -> Track {
        Track { id: id.into(), title: title.into(), artist: artist.into(), duration_ms: 180_000, in_library: true, ..Default::default() }
    }

    #[test]
    fn camelot_and_dj_half_time_tempo() {
        assert_eq!(standardize_key("Am"), Some((8, 'A')));
        assert_eq!(standardize_key("C major"), Some((8, 'B')));
        assert_eq!(camelot_distance(Some((8, 'A')), Some((8, 'B'))), 1);
        assert_eq!(camelot_distance(Some((12, 'A')), Some((1, 'A'))), 1);
        // 70 BPM half-time locks cleanly with 140 BPM!
        assert!(dj_tempo_delta(70.0, 140.0) <= 3.0);
        assert!(dj_tempo_delta(128.0, 126.0) <= 2.5);
    }

    #[test]
    fn sonic_queue_matches_beat_not_user_history() {
        let db = Db::open_memory().unwrap();
        // Even if user played slow Artist "Ballad" 100 times in the past, a 140 BPM seed picks the 142 BPM track next!
        db.update_artist_tier("ballad", "Ballad", 5.0, true, false, false).unwrap();
        let seed = mk("seed", "Club Starter", "DJ Seed");
        let slow = mk("slow", "Piano Tears", "Ballad");
        let beat_match = mk("beat", "Midnight Groove", "Synth Peer");
        db.upsert_track_meta(&TrackAudioMeta { track_id: "seed".into(), bpm: Some(140.0), camelot_key: Some("8A".into()), energy: Some(0.82), gain: None }).unwrap();
        db.upsert_track_meta(&TrackAudioMeta { track_id: "slow".into(), bpm: Some(78.0), camelot_key: Some("3B".into()), energy: Some(0.22), gain: None }).unwrap();
        db.upsert_track_meta(&TrackAudioMeta { track_id: "beat".into(), bpm: Some(141.0), camelot_key: Some("8A".into()), energy: Some(0.80), gain: None }).unwrap();

        let res = optimize_queue(&db, &[slow, beat_match], Some(&seed), "adaptive", 0);
        assert_eq!(res.tracks[0].id, "beat");
        assert_eq!(res.tracks[1].id, "slow");
    }

    #[test]
    fn ramp_up_orders_by_bpm() {
        let db = Db::open_memory().unwrap();
        let list = vec![mk("a", "Fast", "A"), mk("b", "Slow", "B"), mk("c", "Mid", "C")];
        db.upsert_track_meta(&TrackAudioMeta { track_id: "a".into(), bpm: Some(150.0), camelot_key: Some("8A".into()), energy: Some(0.9), gain: None }).unwrap();
        db.upsert_track_meta(&TrackAudioMeta { track_id: "b".into(), bpm: Some(85.0), camelot_key: Some("8A".into()), energy: Some(0.3), gain: None }).unwrap();
        db.upsert_track_meta(&TrackAudioMeta { track_id: "c".into(), bpm: Some(118.0), camelot_key: Some("8A".into()), energy: Some(0.6), gain: None }).unwrap();
        let res = optimize_queue(&db, &list, None, "ramp_up", 0);
        assert_eq!(res.tracks.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), vec!["b", "c", "a"]);
    }
}
