//! Native Rust port of https://github.com/Strvm/musicxmatch-api
//! The Python library scrapes the `_app` JS chunk of musixmatch.com to obtain an HMAC secret,
//! then signs every `ws/1.1` request with HMAC-SHA256(url + YYYYMMDD) (base64, url-encoded).
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;
use std::sync::Mutex;

const USER_AGENT: &str = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/113.0.0.0 Safari/537.36";
const BASE_URL: &str = "https://www.musixmatch.com/ws/1.1/";
const APP_ID: &str = "web-desktop-app-v1.0";

pub struct MusixMatchClient {
    http: reqwest::Client,
    secret: Mutex<Option<String>>,
}

/// Decode the secret from the JS bundle: `from("<reversed base64>".split`
pub fn extract_secret(js: &str) -> Result<String> {
    let re = regex::Regex::new(r#"from\(\s*"(.*?)"\s*\.split"#)?;
    let m = re.captures(js).ok_or_else(|| anyhow!("encoded secret not found"))?;
    let reversed: String = m[1].chars().rev().collect();
    let bytes = B64.decode(reversed.as_bytes())?;
    Ok(String::from_utf8(bytes)?)
}

/// Build the signature suffix for a URL on a given date (yyyy, mm, dd).
pub fn signature_suffix(secret: &str, url: &str, y: i32, m: u32, d: u32) -> String {
    let msg = format!("{url}{y}{m:02}{d:02}");
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(msg.as_bytes());
    let out = mac.finalize().into_bytes();
    format!("&signature={}&signature_protocol=sha256", urlencoding::encode(&B64.encode(out)))
}

/// Musixmatch returns a header status_code; anything other than 200 or an empty body is unusable.
pub fn check_response(v: &Value) -> Result<&Value> {
    let status = v["message"]["header"]["status_code"].as_i64().unwrap_or(0);
    if status != 200 {
        return Err(anyhow!("musixmatch status {status}"));
    }
    let body = &v["message"]["body"];
    if body.is_null() || (body.is_array() && body.as_array().map(|a| a.is_empty()).unwrap_or(false)) {
        return Err(anyhow!("musixmatch empty body"));
    }
    Ok(body)
}

impl MusixMatchClient {
    pub fn new(http: reqwest::Client) -> Self {
        Self { http, secret: Mutex::new(None) }
    }

    async fn get_secret(&self) -> Result<String> {
        if let Some(s) = self.secret.lock().unwrap().clone() {
            return Ok(s);
        }
        let html = self
            .http
            .get("https://www.musixmatch.com/search")
            .header("user-agent", USER_AGENT)
            .header("Cookie", "mxm_bab=AB")
            .send()
            .await?
            .text()
            .await?;
        // Musixmatch uses Next.js / Turbopack chunk scripts (`/_next/static/chunks/*.js`).
        let re = regex::Regex::new(r#"src="([^"]*/_next/static/chunks/[^"]+\.js)""#)?;
        let mut urls: Vec<String> = vec![];
        for c in re.captures_iter(&html) {
            let raw = &c[1];
            let full = if raw.starts_with("http") { raw.to_string() } else { format!("https://www.musixmatch.com{raw}") };
            if !urls.contains(&full) { urls.push(full); }
        }
        if urls.is_empty() {
            return Err(anyhow!("musixmatch chunk urls not found"));
        }
        // Prefer `_app` if present, otherwise scan chunks concurrently until extract_secret succeeds.
        urls.sort_by_key(|u| if u.contains("_app") { 0 } else { 1 });
        use futures_util::StreamExt;
        let mut stream = futures_util::stream::iter(urls)
            .map(|u| {
                let http = self.http.clone();
                async move {
                    let js = http.get(&u).header("user-agent", USER_AGENT).send().await.ok()?.text().await.ok()?;
                    extract_secret(&js).ok()
                }
            })
            .buffer_unordered(8);
        while let Some(res) = stream.next().await {
            if let Some(secret) = res {
                *self.secret.lock().unwrap() = Some(secret.clone());
                return Ok(secret);
            }
        }
        Err(anyhow!("musixmatch secret not found in chunks"))
    }

    async fn request(&self, path_and_query: &str) -> Result<Value> {
        let secret = self.get_secret().await?;
        let url = format!("{BASE_URL}{}", path_and_query.replace("%20", "+").replace(' ', "+"));
        let now = chrono::Local::now();
        use chrono::Datelike;
        let signed = format!("{url}{}", signature_suffix(&secret, &url, now.year(), now.month(), now.day()));
        let v: Value = self.http.get(&signed).header("user-agent", USER_AGENT).send().await?.json().await?;
        Ok(v)
    }

    fn q(endpoint: &str, params: &[(&str, &str)]) -> String {
        let mut s = format!("{endpoint}?app_id={APP_ID}&format=json");
        for (k, v) in params {
            s.push_str(&format!("&{k}={}", urlencoding::encode(v)));
        }
        s
    }

    pub async fn search_tracks(&self, query: &str, page: u32) -> Result<Value> {
        let p = page.to_string();
        self.request(&Self::q("track.search", &[("q", query), ("f_has_lyrics", "true"), ("page_size", "100"), ("page", &p)])).await
    }

    pub async fn get_track(&self, track_id: Option<&str>, isrc: Option<&str>) -> Result<Value> {
        let mut p = vec![];
        if let Some(t) = track_id { p.push(("track_id", t)); }
        if let Some(i) = isrc { p.push(("track_isrc", i)); }
        self.request(&Self::q("track.get", &p)).await
    }

    pub async fn get_track_lyrics(&self, track_id: &str) -> Result<Value> {
        self.request(&Self::q("track.lyrics.get", &[("track_id", track_id)])).await
    }

    pub async fn get_track_richsync(&self, track_id: &str) -> Result<Value> {
        self.request(&Self::q("track.richsync.get", &[("track_id", track_id)])).await
    }

    /// Not part of the Python lib, but available on the same signed API (LRC subtitles).
    pub async fn get_track_subtitle(&self, track_id: &str) -> Result<Value> {
        self.request(&Self::q("track.subtitle.get", &[("track_id", track_id), ("subtitle_format", "lrc")])).await
    }

    pub async fn get_translation(&self, track_id: &str, lang: &str) -> Result<Value> {
        self.request(&Self::q("crowd.track.translations.get", &[("track_id", track_id), ("selected_language", lang)])).await
    }

    pub async fn match_track(&self, title: &str, artist: &str) -> Result<Value> {
        self.request(&Self::q("matcher.track.get", &[("q_track", title), ("q_artist", artist)])).await
    }

    /// Find a Musixmatch track id for title/artist (supports comma-separated multi-artist Spotify tracks).
    pub async fn find_track_id(&self, title: &str, artist: &str, isrc: Option<&str>) -> Result<String> {
        if let Some(i) = isrc.filter(|i| !i.is_empty()) {
            if let Ok(v) = self.get_track(None, Some(i)).await {
                if let Ok(b) = check_response(&v) {
                    if let Some(id) = b["track"]["track_id"].as_i64() { return Ok(id.to_string()); }
                }
            }
        }
        let clean_t = super::lrclib::clean_title(title);
        let artists = super::lrclib::split_artists(artist);
        let primary = artists.first().map(|s| s.as_str()).unwrap_or(artist);

        for (t_q, a_q) in [(title, artist), (clean_t.as_str(), primary)] {
            if t_q.is_empty() { continue; }
            if let Ok(v) = self.match_track(t_q, a_q).await {
                if let Ok(b) = check_response(&v) {
                    if let Some(id) = b["track"]["track_id"].as_i64() { return Ok(id.to_string()); }
                }
            }
        }
        for q in [format!("{primary} {clean_t}"), format!("{artist} {title}")] {
            if let Ok(v) = self.search_tracks(&q, 1).await {
                if let Ok(b) = check_response(&v) {
                    if let Some(list) = b["track_list"].as_array() {
                        // Verify candidate matches title and at least one artist
                        for item in list.iter().take(10) {
                            let tr = &item["track"];
                            let ct = super::lrclib::clean_title(tr["track_name"].as_str().unwrap_or(""));
                            let ca = tr["artist_name"].as_str().unwrap_or("").to_lowercase();
                            let t_ok = ct.to_lowercase() == clean_t.to_lowercase()
                                || ct.to_lowercase().contains(&clean_t.to_lowercase())
                                || clean_t.to_lowercase().contains(&ct.to_lowercase());
                            let a_ok = artists.is_empty() || artists.iter().any(|a| {
                                let al = a.to_lowercase();
                                !al.is_empty() && (ca.contains(&al) || al.contains(&ca))
                            });
                            if t_ok && a_ok {
                                if let Some(id) = tr["track_id"].as_i64() { return Ok(id.to_string()); }
                            }
                        }
                    }
                }
            }
        }
        Err(anyhow!("no musixmatch match"))
    }
}

/// Convert Musixmatch richsync JSON (`[{ts,te,l:[{c,o}],x}]`) to LRC lines.
pub fn richsync_to_lrc(richsync_body: &str) -> Option<String> {
    let v: Value = serde_json::from_str(richsync_body).ok()?;
    let arr = v.as_array()?;
    let mut out = String::new();
    for line in arr {
        let ts = line["ts"].as_f64()?;
        let text = line["x"].as_str().map(|s| s.to_string()).unwrap_or_else(|| {
            line["l"].as_array().map(|l| l.iter().filter_map(|w| w["c"].as_str()).collect::<String>()).unwrap_or_default()
        });
        let mins = (ts / 60.0).floor() as i64;
        let secs = ts - (mins as f64) * 60.0;
        out.push_str(&format!("[{mins:02}:{secs:05.2}]{}\n", text.trim()));
    }
    if out.is_empty() { None } else { Some(out) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_roundtrip() {
        let secret = "my-secret-key";
        let enc: String = B64.encode(secret).chars().rev().collect();
        let js = format!(r#"x=Array.from( "{enc}".split("")"#);
        assert_eq!(extract_secret(&js).unwrap(), secret);
    }

    #[test]
    fn signature_is_deterministic() {
        let a = signature_suffix("k", "https://x/y?a=1", 2025, 1, 2);
        let b = signature_suffix("k", "https://x/y?a=1", 2025, 1, 2);
        let c = signature_suffix("k", "https://x/y?a=1", 2025, 1, 3);
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.starts_with("&signature=") && a.ends_with("&signature_protocol=sha256"));
    }

    #[test]
    fn decoy_guard() {
        let ok: Value = serde_json::json!({"message":{"header":{"status_code":200},"body":{"x":1}}});
        let bad: Value = serde_json::json!({"message":{"header":{"status_code":401},"body":[]}});
        let empty: Value = serde_json::json!({"message":{"header":{"status_code":200},"body":[]}});
        assert!(check_response(&ok).is_ok());
        assert!(check_response(&bad).is_err());
        assert!(check_response(&empty).is_err());
    }

    #[test]
    fn richsync_lrc() {
        let body = r#"[{"ts":12.5,"te":15.0,"l":[{"c":"Hel","o":0.0},{"c":"lo","o":0.3}],"x":"Hello"}]"#;
        assert_eq!(richsync_to_lrc(body).unwrap(), "[00:12.50]Hello\n");
    }
}
