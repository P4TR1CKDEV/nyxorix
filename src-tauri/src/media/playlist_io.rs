use crate::db::{Playlist, Track};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq)]
pub struct M3uEntry {
    pub path: String,
    pub title: String,
    pub artist: String,
    pub duration_s: i64,
}

pub fn export_m3u8(name: &str, tracks: &[Track]) -> String {
    let mut s = format!("#EXTM3U\n#PLAYLIST:{name}\n");
    for t in tracks {
        let loc = t.local_path.clone().or_else(|| t.youtube_id.as_ref().map(|y| format!("https://www.youtube.com/watch?v={y}"))).unwrap_or_default();
        s.push_str(&format!("#EXTINF:{},{} - {}\n{}\n", t.duration_ms / 1000, t.artist, t.title, loc));
    }
    s
}

pub fn parse_m3u8(text: &str) -> Vec<M3uEntry> {
    let mut out = vec![];
    let mut pending: Option<(i64, String, String)> = None;
    for line in text.lines().map(|l| l.trim()).filter(|l| !l.is_empty()) {
        if let Some(rest) = line.strip_prefix("#EXTINF:") {
            let (d, name) = rest.split_once(',').unwrap_or((rest, ""));
            let (artist, title) = name.split_once(" - ").map(|(a, t)| (a.trim().to_string(), t.trim().to_string())).unwrap_or((String::new(), name.trim().to_string()));
            pending = Some((d.trim().parse().unwrap_or(0), artist, title));
        } else if !line.starts_with('#') {
            let (d, a, t) = pending.take().unwrap_or((0, String::new(), String::new()));
            out.push(M3uEntry { path: line.to_string(), title: t, artist: a, duration_s: d });
        }
    }
    out
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaylistFile {
    pub version: u32,
    pub playlist: Playlist,
    pub tracks: Vec<Track>,
}

pub fn export_json(p: &Playlist, tracks: &[Track]) -> anyhow::Result<String> {
    let mut tracks = tracks.to_vec();
    for t in tracks.iter_mut() { t.local_path = None; t.artwork_local_path = None; }
    Ok(serde_json::to_string_pretty(&PlaylistFile { version: 1, playlist: p.clone(), tracks })?)
}

pub fn parse_json(text: &str) -> anyhow::Result<PlaylistFile> {
    Ok(serde_json::from_str(text)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn m3u8_roundtrip() {
        let t = Track { id: "1".into(), title: "Skyfall".into(), artist: "Adele".into(), duration_ms: 286_000, local_path: Some("C:\\m\\a.mp3".into()), ..Default::default() };
        let text = export_m3u8("Mix", &[t]);
        let e = parse_m3u8(&text);
        assert_eq!(e, vec![M3uEntry { path: "C:\\m\\a.mp3".into(), title: "Skyfall".into(), artist: "Adele".into(), duration_s: 286 }]);
    }

    #[test]
    fn json_roundtrip() {
        let p = Playlist { id: "p".into(), name: "Mix".into(), ..Default::default() };
        let t = Track { id: "1".into(), title: "A".into(), local_path: Some("x".into()), ..Default::default() };
        let s = export_json(&p, &[t]).unwrap();
        let f = parse_json(&s).unwrap();
        assert_eq!(f.playlist.name, "Mix");
        assert!(f.tracks[0].local_path.is_none());
    }
}
