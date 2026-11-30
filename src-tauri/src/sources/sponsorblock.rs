use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub category: String,
    pub start: f64,
    pub end: f64,
}

pub fn parse_segments(v: &Value) -> Vec<Segment> {
    v.as_array()
        .map(|a| {
            a.iter()
                .filter_map(|s| {
                    let seg = s["segment"].as_array()?;
                    Some(Segment {
                        category: s["category"].as_str()?.to_string(),
                        start: seg.first()?.as_f64()?,
                        end: seg.get(1)?.as_f64()?,
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Returns JSON text of `[Segment]`; empty list when none exist (HTTP 404).
pub async fn fetch(http: &reqwest::Client, video_id: &str) -> Result<String> {
    let cats = urlencoding::encode(r#"["music_offtopic","intro","outro","sponsor","selfpromo"]"#).to_string();
    let url = format!("https://sponsor.ajay.app/api/skipSegments?videoID={video_id}&categories={cats}");
    let r = http.get(url).send().await?;
    if r.status().as_u16() == 404 { return Ok("[]".into()); }
    let v: Value = r.error_for_status()?.json().await?;
    Ok(serde_json::to_string(&parse_segments(&v))?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses() {
        let v = serde_json::json!([{"category":"intro","segment":[0.0,5.5]}]);
        let s = parse_segments(&v);
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].end, 5.5);
    }
}
