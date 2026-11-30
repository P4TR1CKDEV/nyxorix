pub mod server;

use crate::db::{new_id, now_ms, Account, Db, Playlist, Track};
use anyhow::{anyhow, Result};
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use argon2::Argon2;
use rand_core::OsRng;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncEntity {
    pub kind: String,
    pub id: String,
    pub json: String,
    pub updated_at: i64,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PushReq {
    pub entities: Vec<SyncEntity>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResp {
    pub entities: Vec<SyncEntity>,
    pub server_time: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInfo {
    pub id: String,
    pub username: String,
    pub email: String,
    pub display_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthResp {
    pub token: String,
    pub account: AccountInfo,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub pushed: usize,
    pub pulled: usize,
}

pub fn hash_password(p: &str) -> Result<String> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default().hash_password(p.as_bytes(), &salt).map(|h| h.to_string()).map_err(|e| anyhow!("hash error: {e}"))
}

pub fn verify_password(p: &str, hash: &str) -> bool {
    PasswordHash::new(hash).map(|h| Argon2::default().verify_password(p.as_bytes(), &h).is_ok()).unwrap_or(false)
}

pub fn normalize_url(u: &str) -> String {
    let u = u.trim().trim_end_matches('/');
    if u.starts_with("http://") || u.starts_with("https://") { u.to_string() } else { format!("http://{u}") }
}

// ---------- local ⇄ entities ----------
pub fn collect_changes(db: &Db, since: i64) -> Result<Vec<SyncEntity>> {
    let mut out = vec![];
    for mut t in db.list_tracks()?.into_iter().filter(|t| t.updated_at > since) {
        t.local_path = None;
        t.artwork_local_path = None;
        t.file_size_bytes = None;
        out.push(SyncEntity { kind: "track".into(), id: t.id.clone(), updated_at: t.updated_at, deleted: false, json: serde_json::to_string(&t)? });
    }
    for p in db.list_playlists()?.into_iter().filter(|p| p.updated_at > since) {
        out.push(SyncEntity { kind: "playlist".into(), id: p.id.clone(), updated_at: p.updated_at, deleted: false, json: serde_json::to_string(&p)? });
    }
    for (id, tid, at, ms) in db.history_since(since)? {
        out.push(SyncEntity {
            kind: "history".into(),
            id: id.clone(),
            updated_at: at,
            deleted: false,
            json: serde_json::json!({"id": id, "trackId": tid, "playedAt": at, "ms": ms}).to_string(),
        });
    }
    for (kind, id, at) in db.tombstones()?.into_iter().filter(|t| t.2 > since) {
        out.push(SyncEntity { kind, id, updated_at: at, deleted: true, json: "{}".into() });
    }
    Ok(out)
}

pub fn apply_entities(db: &Db, entities: &[SyncEntity]) -> Result<usize> {
    let mut n = 0;
    // tracks first so playlists can reference them
    let mut sorted: Vec<&SyncEntity> = entities.iter().collect();
    sorted.sort_by_key(|e| match e.kind.as_str() { "track" => 0, "playlist" => 1, _ => 2 });
    for e in sorted {
        match (e.kind.as_str(), e.deleted) {
            ("track", true) => { db.delete_track(&e.id)?; db.remove_tombstone("track", &e.id)?; n += 1; }
            ("playlist", true) => { db.delete_playlist(&e.id)?; db.remove_tombstone("playlist", &e.id)?; n += 1; }
            ("track", false) => {
                let mut t: Track = serde_json::from_str(&e.json)?;
                if let Some(ex) = db.get_track(&t.id)? {
                    if ex.updated_at > t.updated_at { continue; }
                    t.local_path = ex.local_path;
                    t.artwork_local_path = ex.artwork_local_path;
                    t.file_size_bytes = ex.file_size_bytes;
                    t.bitrate_kbps = ex.bitrate_kbps.or(t.bitrate_kbps);
                    t.play_count = t.play_count.max(ex.play_count);
                }
                t.in_library = true;
                db.upsert_track(&t)?;
                n += 1;
            }
            ("playlist", false) => {
                let p: Playlist = serde_json::from_str(&e.json)?;
                if let Some(ex) = db.get_playlist(&p.id)? { if ex.updated_at > p.updated_at { continue; } }
                db.upsert_playlist_meta(&p)?;
                db.set_playlist_tracks(&p.id, &p.track_ids)?;
                n += 1;
            }
            ("history", false) => {
                let v: serde_json::Value = serde_json::from_str(&e.json)?;
                if db.get_track(v["trackId"].as_str().unwrap_or(""))?.is_some() {
                    db.insert_history_if_missing(&e.id, v["trackId"].as_str().unwrap_or(""), v["playedAt"].as_i64().unwrap_or(0), v["ms"].as_i64().unwrap_or(0))?;
                    n += 1;
                }
            }
            _ => {}
        }
    }
    Ok(n)
}

fn num_setting(db: &Db, k: &str) -> i64 {
    db.get_setting(k).ok().flatten().and_then(|s| s.parse().ok()).unwrap_or(0)
}

// ---------- accounts ----------
pub fn continue_as_guest(db: &Db) -> Result<Account> {
    let a = Account { id: new_id(), username: "guest".into(), display_name: "Guest".into(), is_guest: true, created_at: now_ms(), ..Default::default() };
    db.set_active_account(&a, None)?;
    Ok(a)
}

async fn auth_request(http: &reqwest::Client, server: &str, path: &str, body: serde_json::Value) -> Result<AuthResp> {
    let r = http.post(format!("{}{}", normalize_url(server), path)).json(&body).send().await.map_err(|e| anyhow!("cannot reach sync server: {e}"))?;
    let ok = r.status().is_success();
    let v: serde_json::Value = r.json().await?;
    if !ok { return Err(anyhow!(v["error"].as_str().unwrap_or("request failed").to_string())); }
    Ok(serde_json::from_value(v)?)
}

fn account_from(resp: AuthResp, server: &str) -> Account {
    Account {
        id: resp.account.id,
        username: resp.account.username,
        email: resp.account.email,
        display_name: resp.account.display_name,
        is_guest: false,
        sync_token: Some(resp.token),
        sync_server_url: Some(normalize_url(server)),
        created_at: now_ms(),
    }
}

/// Register (works as "upgrade guest" too: local library and playlists are kept and pushed on next sync).
pub async fn register(db: &Db, http: &reqwest::Client, server: &str, username: &str, email: &str, password: &str, display: &str) -> Result<Account> {
    let display = if display.is_empty() { username } else { display };
    if server.trim().is_empty() {
        if username.trim().len() < 3 || password.len() < 6 { return Err(anyhow!("username ≥ 3 chars and password ≥ 6 chars required")); }
        if db.local_account_by_login(username)?.is_some() { return Err(anyhow!("username already exists on this device")); }
        let a = Account { id: new_id(), username: username.into(), email: email.into(), display_name: display.into(), is_guest: false, created_at: now_ms(), ..Default::default() };
        db.set_active_account(&a, Some(&hash_password(password)?))?;
        return Ok(a);
    }
    let resp = auth_request(http, server, "/api/auth/register", serde_json::json!({"username": username, "email": email, "password": password, "displayName": display})).await?;
    let a = account_from(resp, server);
    db.set_active_account(&a, None)?;
    db.set_setting("syncLastPush", "0")?;
    db.set_setting("syncLastPull", "0")?;
    Ok(a)
}

pub async fn login(db: &Db, http: &reqwest::Client, server: &str, login: &str, password: &str) -> Result<Account> {
    if server.trim().is_empty() {
        let (a, hash) = db.local_account_by_login(login)?.ok_or_else(|| anyhow!("account not found on this device"))?;
        if !verify_password(password, &hash) { return Err(anyhow!("invalid credentials")); }
        db.set_active_account(&a, None)?;
        return Ok(a);
    }
    let resp = auth_request(http, server, "/api/auth/login", serde_json::json!({"login": login, "password": password})).await?;
    let a = account_from(resp, server);
    db.set_active_account(&a, None)?;
    db.set_setting("syncLastPush", "0")?;
    db.set_setting("syncLastPull", "0")?;
    Ok(a)
}

pub async fn sync_now(db: &Db, http: &reqwest::Client) -> Result<SyncReport> {
    let a = db.active_account()?.ok_or_else(|| anyhow!("not signed in"))?;
    let (Some(token), Some(server)) = (a.sync_token.clone(), a.sync_server_url.clone()) else {
        return Err(anyhow!("this account has no sync server configured"));
    };
    let last_push = num_setting(db, "syncLastPush");
    let started = now_ms();
    let changes = collect_changes(db, last_push)?;
    let pushed = changes.len();
    if pushed > 0 {
        for chunk in changes.chunks(500) {
            let r = http.post(format!("{server}/api/sync/push")).bearer_auth(&token).json(&PushReq { entities: chunk.to_vec() }).send().await?;
            if !r.status().is_success() { return Err(anyhow!("push failed: HTTP {}", r.status())); }
        }
    }
    db.set_setting("syncLastPush", &started.to_string())?;
    let since = num_setting(db, "syncLastPull");
    let r = http.get(format!("{server}/api/sync/pull?since={since}")).bearer_auth(&token).send().await?;
    if !r.status().is_success() { return Err(anyhow!("pull failed: HTTP {}", r.status())); }
    let resp: PullResp = r.json().await?;
    let pulled = apply_entities(db, &resp.entities)?;
    db.set_setting("syncLastPull", &resp.server_time.to_string())?;
    Ok(SyncReport { pushed, pulled })
}

#[cfg(test)]
mod tests {
    use super::*;
    use server::ServerDb;

    #[test]
    fn password_hashing() {
        let h = hash_password("hunter22").unwrap();
        assert!(verify_password("hunter22", &h));
        assert!(!verify_password("nope", &h));
    }

    #[test]
    fn url_normalizing() {
        assert_eq!(normalize_url("192.168.1.5:8787/"), "http://192.168.1.5:8787");
        assert_eq!(normalize_url("https://x.io"), "https://x.io");
    }

    #[tokio::test]
    async fn local_guest_register_login() {
        let db = Db::open_memory().unwrap();
        let http = reqwest::Client::new();
        let g = continue_as_guest(&db).unwrap();
        assert!(g.is_guest);
        // guest data survives upgrade to a (local) account
        db.upsert_track(&Track { id: "t".into(), title: "Keep".into(), in_library: true, ..Default::default() }).unwrap();
        let a = register(&db, &http, "", "bob", "", "secret1", "Bob").await.unwrap();
        assert!(!a.is_guest);
        assert_eq!(db.list_tracks().unwrap().len(), 1);
        logout_and_login(&db, &http).await;
    }

    async fn logout_and_login(db: &Db, http: &reqwest::Client) {
        db.logout_account().unwrap();
        assert!(db.active_account().unwrap().is_none());
        assert!(login(db, http, "", "bob", "bad").await.is_err());
        assert_eq!(login(db, http, "", "bob", "secret1").await.unwrap().username, "bob");
    }

    #[test]
    fn two_device_sync_roundtrip() {
        let server = ServerDb::open(None).unwrap();
        let uid = server.register("carol", "", "secret1", "").unwrap().account.id;

        // device A
        let a = Db::open_memory().unwrap();
        a.upsert_track(&Track { id: "t1".into(), title: "Song".into(), artist: "Art".into(), youtube_id: Some("yt".into()), local_path: Some("C:/x.mp3".into()), in_library: true, updated_at: 100, added_at: 100, ..Default::default() }).unwrap();
        a.set_favorite("t1", true).unwrap();
        let p = a.create_playlist("Mix", "", None, None).unwrap();
        a.add_tracks_to_playlist(&p.id, &["t1".into()]).unwrap();
        a.record_play("t1", 1000).unwrap();
        let changes = collect_changes(&a, 0).unwrap();
        assert!(changes.iter().any(|c| c.kind == "track" && !c.json.contains("C:/x.mp3")));
        server.push(&uid, &changes).unwrap();

        // device B pulls
        let b = Db::open_memory().unwrap();
        let pulled = server.pull(&uid, 0).unwrap();
        apply_entities(&b, &pulled.entities).unwrap();
        let t = b.get_track("t1").unwrap().unwrap();
        assert!(t.is_favorite);
        assert!(t.local_path.is_none());
        assert_eq!(b.get_playlist(&p.id).unwrap().unwrap().track_ids, vec!["t1".to_string()]);
        assert_eq!(b.stats().unwrap().total_plays, 1);

        // deletion propagates
        a.delete_playlist(&p.id).unwrap();
        server.push(&uid, &collect_changes(&a, 0).unwrap()).unwrap();
        let more = server.pull(&uid, pulled.server_time).unwrap();
        apply_entities(&b, &more.entities).unwrap();
        assert!(b.get_playlist(&p.id).unwrap().is_none());
    }
}
