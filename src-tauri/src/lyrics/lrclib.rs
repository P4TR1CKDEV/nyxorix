use anyhow::{anyhow, Result};
use regex::Regex;
use serde_json::Value;

const UA: &str = "SpotCopy/0.2.0 (https://github.com/P4TR1CKDEV/nyxorix)";

#[derive(Debug, Clone, Default)]
pub struct LrcLibResult {
    pub synced: Option<String>,
    pub plain: Option<String>,
    pub instrumental: bool,
}

fn parse(v: &Value) -> LrcLibResult {
    LrcLibResult {
        synced: v["syncedLyrics"].as_str().filter(|s| !s.is_empty()).map(String::from),
        plain: v["plainLyrics"].as_str().filter(|s| !s.is_empty()).map(String::from),
        instrumental: v["instrumental"].as_bool().unwrap_or(false),
    }
}

fn norm(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

/// Strip `(feat. ...)`, `[Official ...]`, `- Radio Edit`, etc. for resilient matching.
pub fn clean_title(s: &str) -> String {
    let re = Regex::new(r"(?i)\s*(\([^)]*\)|\[[^\]]*\]|-\s*(feat\.?|ft\.?|prod\.?|official|audio|video|lyric|remix|remaster).*)$").unwrap();
    let cleaned = re.replace_all(s, "").trim().to_string();
    if cleaned.is_empty() { s.trim().to_string() } else { cleaned }
}

/// Split Spotify/Deezer multi-artist strings (`"Stormy, Manal"`, `"Najm & ElGrandeToto"`) into individual names.
pub fn split_artists(artist: &str) -> Vec<String> {
    let re = Regex::new(r"(?i)\s*(?:,|&|/|\bfeat\.?\b|\bft\.?\b|\bx\b)\s*").unwrap();
    let v: Vec<String> = re.split(artist).map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    if v.is_empty() && !artist.trim().is_empty() { vec![artist.trim().to_string()] } else { v }
}

/// Score a search candidate: higher is better. Supports multi-artist & `(feat. ...)` variants.
pub fn score(cand: &Value, title: &str, artist: &str, duration_s: Option<i64>) -> i64 {
    let mut s = 0;
    let raw_ct = cand["trackName"].as_str().unwrap_or("");
    let raw_ca = cand["artistName"].as_str().unwrap_or("");
    let want_t = norm(&clean_title(title));
    let cand_t = norm(&clean_title(raw_ct));
    if !want_t.is_empty() && !cand_t.is_empty() {
        if cand_t == want_t {
            s += 55;
        } else if cand_t.contains(&want_t) || want_t.contains(&cand_t) {
            s += 35;
        }
    }
    let cand_artist_norm = norm(raw_ca);
    let cand_full_norm = format!("{} {}", cand_artist_norm, norm(raw_ct));
    let artists = split_artists(artist);
    let any_artist_match = artists.iter().any(|a| {
        let na = norm(a);
        !na.is_empty() && (cand_artist_norm.contains(&na) || na.contains(&cand_artist_norm) || cand_full_norm.contains(&na))
    });
    if any_artist_match {
        s += 35;
    }
    if cand["syncedLyrics"].as_str().map(|x| !x.is_empty()).unwrap_or(false) {
        s += 20;
    }
    if let (Some(d), Some(cd)) = (duration_s.filter(|&d| d > 0), cand["duration"].as_f64()) {
        let diff = (cd - d as f64).abs();
        if diff <= 3.0 {
            s += 30;
        } else if diff <= 8.0 {
            s += 15;
        } else if diff <= 20.0 {
            s += 5;
        } else if diff > 45.0 {
            s -= 30;
        }
    }
    s
}

pub async fn get_lyrics(http: &reqwest::Client, title: &str, artist: &str, album: &str, duration_s: Option<i64>) -> Result<LrcLibResult> {
    let clean_t = clean_title(title);
    let artists = split_artists(artist);
    let primary = artists.first().map(|s| s.as_str()).unwrap_or(artist);

    // 1. Exact /api/get attempts (full metadata, then cleaned title + primary artist)
    for (t_q, a_q, alb_q) in [(title, artist, album), (clean_t.as_str(), primary, "")] {
        if t_q.is_empty() || a_q.is_empty() { continue; }
        let mut url = format!(
            "https://lrclib.net/api/get?track_name={}&artist_name={}",
            urlencoding::encode(t_q),
            urlencoding::encode(a_q)
        );
        if !alb_q.is_empty() { url.push_str(&format!("&album_name={}", urlencoding::encode(alb_q))); }
        if let Some(d) = duration_s.filter(|d| *d > 0) { url.push_str(&format!("&duration={d}")); }
        if let Ok(r) = http.get(&url).header("User-Agent", UA).send().await {
            if r.status().is_success() {
                if let Ok(v) = r.json::<Value>().await {
                    let res = parse(&v);
                    if res.synced.is_some() || res.plain.is_some() || res.instrumental { return Ok(res); }
                }
            }
        }
    }

    // 2. Fuzzy /api/search?q=... across each listed artist (handles "Stormy, Manal" or "Najm, ElGrandeToto")
    let mut queries = vec![];
    for a in artists.iter().take(3) {
        queries.push(format!("{a} {clean_t}"));
    }
    if queries.is_empty() {
        queries.push(format!("{artist} {clean_t}"));
    }
    for q in queries {
        let surl = format!("https://lrclib.net/api/search?q={}", urlencoding::encode(q.trim()));
        let Ok(resp) = http.get(&surl).header("User-Agent", UA).send().await else { continue };
        let Ok(v) = resp.json::<Value>().await else { continue };
        let Some(arr) = v.as_array() else { continue };
        if let Some(best) = arr.iter().max_by_key(|c| score(c, title, artist, duration_s)) {
            if score(best, title, artist, duration_s) >= 55 {
                let parsed = parse(best);
                if parsed.synced.is_some() || parsed.plain.is_some() || parsed.instrumental {
                    return Ok(parsed);
                }
            }
        }
    }
    Err(anyhow!("no good lrclib match"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scoring_prefers_exact_synced_and_multi_artist() {
        let good = serde_json::json!({"trackName":"Skyfall","artistName":"Adele","duration":286.0,"syncedLyrics":"[00:01.00]x"});
        let bad = serde_json::json!({"trackName":"Other","artistName":"Someone","duration":100.0,"syncedLyrics":null});
        assert!(score(&good, "Skyfall", "Adele", Some(286)) > score(&bad, "Skyfall", "Adele", Some(286)));

        // Multi-artist Spotify track matching LRCLIB entry with "(feat. ...)"
        let feat = serde_json::json!({"trackName":"INSOMNIA HOTEL (feat. ElGrandeToto)","artistName":"Najm","duration":159.0,"syncedLyrics":"[00:01.00]x"});
        assert!(score(&feat, "INSOMNIA HOTEL", "Najm, ElGrandeToto", Some(159)) >= 100);
    }
}
