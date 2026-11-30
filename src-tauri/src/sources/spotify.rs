use crate::sources::{OnlineTrack, PlaylistPreview};
use anyhow::{anyhow, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde_json::Value;

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/// Extract the JSON in `<script id="__NEXT_DATA__" ...>…</script>`.
pub fn extract_next_data(html: &str) -> Option<Value> {
    let start_marker = "id=\"__NEXT_DATA__\"";
    let i = html.find(start_marker)?;
    let rest = &html[i..];
    let s = rest.find('>')? + 1;
    let e = rest[s..].find("</script>")?;
    serde_json::from_str(&rest[s..s + e]).ok()
}

pub fn parse_embed_entity(entity: &Value, kind: &str, id: &str) -> Result<PlaylistPreview> {
    let title = entity["name"].as_str().or_else(|| entity["title"].as_str()).unwrap_or("Spotify").to_string();
    let cover = entity["coverArt"]["extractedColors"]
        .as_null()
        .and(None)
        .or_else(|| {
            entity["coverArt"]["sources"].as_array().and_then(|a| a.iter().max_by_key(|s| s["width"].as_i64().unwrap_or(0))).and_then(|s| s["url"].as_str()).map(String::from)
        })
        .or_else(|| entity["visualIdentity"]["image"].as_array().and_then(|a| a.last()).and_then(|s| s["url"].as_str()).map(String::from));
    let mut tracks = vec![];
    if let Some(list) = entity["trackList"].as_array() {
        for t in list {
            let uri = t["uri"].as_str().unwrap_or("");
            tracks.push(OnlineTrack {
                title: t["title"].as_str().unwrap_or("").into(),
                artist: t["subtitle"].as_str().unwrap_or("").replace('\u{a0}', " "),
                album: if kind == "album" { title.clone() } else { String::new() },
                duration_ms: t["duration"].as_i64().unwrap_or(0),
                // Only inherit entity cover for albums; playlists have per-track album art!
                artwork_url: if kind == "album" { cover.clone() } else { None },
                source: "spotify".into(),
                source_id: uri.rsplit(':').next().unwrap_or("").into(),
                youtube_id: None,
                isrc: None,
            });
        }
    } else if kind == "track" {
        let artists = entity["artists"]
            .as_array()
            .map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", "))
            .unwrap_or_default();
        tracks.push(OnlineTrack {
            title: title.clone(),
            artist: artists,
            album: String::new(),
            duration_ms: entity["duration"].as_i64().unwrap_or(0),
            artwork_url: cover.clone(),
            source: "spotify".into(),
            source_id: id.into(),
            youtube_id: None,
            isrc: None,
        });
    }
    if tracks.is_empty() { return Err(anyhow!("no tracks found in Spotify embed")); }
    Ok(PlaylistPreview {
        title,
        description: entity["subtitle"].as_str().unwrap_or("").into(),
        cover_url: cover,
        source: "spotify".into(),
        source_url: format!("https://open.spotify.com/{kind}/{id}"),
        tracks,
    })
}

/// Fetch official per-track Spotify album cover via keyless oEmbed, upgraded to 640x640 HD.
pub async fn fetch_track_cover(http: &reqwest::Client, track_id: &str) -> Option<String> {
    if track_id.is_empty() { return None; }
    let url = format!("https://open.spotify.com/oembed?url=https://open.spotify.com/track/{track_id}");
    let v: Value = http.get(url).header("User-Agent", UA).send().await.ok()?.json().await.ok()?;
    let thumb = v["thumbnail_url"].as_str()?;
    Some(thumb.replace("ab67616d00001e02", "ab67616d0000b273"))
}

pub async fn fetch_embed(http: &reqwest::Client, kind: &str, id: &str) -> Result<PlaylistPreview> {
    let html = http.get(format!("https://open.spotify.com/embed/{kind}/{id}")).header("User-Agent", UA).send().await?.text().await?;
    let data = extract_next_data(&html).ok_or_else(|| anyhow!("Spotify embed data not found"))?;
    let entity = &data["props"]["pageProps"]["state"]["data"]["entity"];
    if entity.is_null() { return Err(anyhow!("Spotify entity missing")); }
    let mut preview = parse_embed_entity(entity, kind, id)?;
    if kind == "playlist" {
        use futures_util::StreamExt;
        let ids: Vec<(usize, String)> = preview
            .tracks
            .iter()
            .enumerate()
            .filter(|(_, t)| t.artwork_url.is_none() && !t.source_id.is_empty())
            .map(|(i, t)| (i, t.source_id.clone()))
            .collect();
        let covers: Vec<(usize, Option<String>)> = futures_util::stream::iter(ids)
            .map(|(i, tid)| {
                let http = http.clone();
                async move { (i, fetch_track_cover(&http, &tid).await) }
            })
            .buffer_unordered(16)
            .collect()
            .await;
        for (i, c) in covers {
            if let Some(c) = c {
                preview.tracks[i].artwork_url = Some(c);
            }
        }
    }
    Ok(preview)
}

async fn client_token(http: &reqwest::Client, cid: &str, secret: &str) -> Result<String> {
    let basic = B64.encode(format!("{cid}:{secret}"));
    let v: Value = http
        .post("https://accounts.spotify.com/api/token")
        .header("Authorization", format!("Basic {basic}"))
        .form(&[("grant_type", "client_credentials")])
        .send()
        .await?
        .json()
        .await?;
    v["access_token"].as_str().map(String::from).ok_or_else(|| anyhow!("spotify auth failed"))
}

fn map_api_track(t: &Value) -> Option<OnlineTrack> {
    let name = t["name"].as_str()?;
    Some(OnlineTrack {
        title: name.into(),
        artist: t["artists"].as_array().map(|a| a.iter().filter_map(|x| x["name"].as_str()).collect::<Vec<_>>().join(", ")).unwrap_or_default(),
        album: t["album"]["name"].as_str().unwrap_or("").into(),
        duration_ms: t["duration_ms"].as_i64().unwrap_or(0),
        artwork_url: t["album"]["images"][0]["url"].as_str().map(String::from),
        source: "spotify".into(),
        source_id: t["id"].as_str().unwrap_or("").into(),
        youtube_id: None,
        isrc: t["external_ids"]["isrc"].as_str().map(String::from),
    })
}

/// Full playlist/album/track through the official Web API (needs the user's own client id/secret).
pub async fn fetch_api(http: &reqwest::Client, kind: &str, id: &str, cid: &str, secret: &str) -> Result<PlaylistPreview> {
    let token = client_token(http, cid, secret).await?;
    let get = |url: String| {
        let http = http.clone();
        let token = token.clone();
        async move { http.get(url).bearer_auth(token).send().await?.json::<Value>().await }
    };
    let (title, desc, cover, mut tracks) = match kind {
        "playlist" => {
            let meta = get(format!("https://api.spotify.com/v1/playlists/{id}?fields=name,description,images")).await?;
            let mut tracks = vec![];
            let mut url = Some(format!("https://api.spotify.com/v1/playlists/{id}/tracks?limit=100"));
            while let Some(u) = url {
                let v = get(u).await?;
                if let Some(items) = v["items"].as_array() {
                    tracks.extend(items.iter().filter_map(|i| map_api_track(&i["track"])));
                }
                url = v["next"].as_str().map(String::from);
            }
            (
                meta["name"].as_str().unwrap_or("Spotify Playlist").to_string(),
                meta["description"].as_str().unwrap_or("").to_string(),
                meta["images"][0]["url"].as_str().map(String::from),
                tracks,
            )
        }
        "album" => {
            let meta = get(format!("https://api.spotify.com/v1/albums/{id}")).await?;
            let cover = meta["images"][0]["url"].as_str().map(String::from);
            let album = meta["name"].as_str().unwrap_or("").to_string();
            let tracks = meta["tracks"]["items"]
                .as_array()
                .map(|a| a.iter().filter_map(|t| map_api_track(t)).map(|mut t| { t.album = album.clone(); t.artwork_url = cover.clone(); t }).collect())
                .unwrap_or_default();
            (album, String::new(), cover, tracks)
        }
        _ => {
            let t = get(format!("https://api.spotify.com/v1/tracks/{id}")).await?;
            let tr = map_api_track(&t).ok_or_else(|| anyhow!("track not found"))?;
            (tr.title.clone(), tr.artist.clone(), tr.artwork_url.clone(), vec![tr])
        }
    };
    if tracks.is_empty() { return Err(anyhow!("no tracks")); }
    if kind == "album" {
        for t in tracks.iter_mut() { if t.artwork_url.is_none() { t.artwork_url = cover.clone(); } }
    }
    Ok(PlaylistPreview {
        title,
        description: desc,
        cover_url: cover,
        source: "spotify".into(),
        source_url: format!("https://open.spotify.com/{kind}/{id}"),
        tracks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn next_data_and_entity() {
        let data = json!({"props":{"pageProps":{"state":{"data":{"entity":{
            "name":"My List","subtitle":"me",
            "coverArt":{"sources":[{"url":"http://a/small","width":64},{"url":"http://a/big","width":640}]},
            "trackList":[{"uri":"spotify:track:abc","title":"Song","subtitle":"Band","duration":123000}]
        }}}}}});
        let html = format!("<html><script id=\"__NEXT_DATA__\" type=\"application/json\">{}</script></html>", data);
        let parsed = extract_next_data(&html).unwrap();
        let ent = &parsed["props"]["pageProps"]["state"]["data"]["entity"];
        let p = parse_embed_entity(ent, "playlist", "xyz").unwrap();
        assert_eq!(p.title, "My List");
        assert_eq!(p.cover_url.as_deref(), Some("http://a/big"));
        assert_eq!(p.tracks[0].source_id, "abc");
        assert_eq!(p.tracks[0].artist, "Band");
        assert_eq!(p.tracks[0].duration_ms, 123000);
    }
}
