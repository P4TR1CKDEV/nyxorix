//! Sync server (embedded, hostable on LAN) — users + last-write-wins entity store.
use super::{AccountInfo, AuthResp, PullResp, PushReq, SyncEntity};
use crate::db::{new_id, now_ms};
use anyhow::{anyhow, Result};
use axum::{
    extract::{Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use jsonwebtoken::{decode, encode, DecodingKey, EncodingKey, Header, Validation};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tower_http::cors::CorsLayer;

pub struct ServerDb {
    conn: Mutex<Connection>,
    secret: String,
}

#[derive(Serialize, Deserialize)]
struct Claims {
    sub: String,
    exp: usize,
}

impl ServerDb {
    pub fn open(path: Option<&std::path::Path>) -> Result<Arc<ServerDb>> {
        let conn = match path { Some(p) => Connection::open(p)?, None => Connection::open_in_memory()? };
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL COLLATE NOCASE, email TEXT UNIQUE COLLATE NOCASE,
               password_hash TEXT NOT NULL, display_name TEXT, created_at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS entities (user_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, json TEXT NOT NULL,
               updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, received_at INTEGER NOT NULL, PRIMARY KEY (user_id, kind, id));
             CREATE INDEX IF NOT EXISTS idx_ent_recv ON entities(user_id, received_at);
             CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);",
        )?;
        let secret: String = match conn.query_row("SELECT value FROM meta WHERE key='jwt'", [], |r| r.get(0)).optional()? {
            Some(s) => s,
            None => {
                let s = format!("{}{}", new_id(), new_id());
                conn.execute("INSERT INTO meta (key,value) VALUES ('jwt',?1)", [&s])?;
                s
            }
        };
        Ok(Arc::new(ServerDb { conn: Mutex::new(conn), secret }))
    }

    pub fn token_for(&self, user_id: &str) -> Result<String> {
        let exp = (chrono::Utc::now().timestamp() + 60 * 60 * 24 * 90) as usize;
        Ok(encode(&Header::default(), &Claims { sub: user_id.into(), exp }, &EncodingKey::from_secret(self.secret.as_bytes()))?)
    }

    pub fn verify_token(&self, token: &str) -> Result<String> {
        let d = decode::<Claims>(token, &DecodingKey::from_secret(self.secret.as_bytes()), &Validation::default())?;
        Ok(d.claims.sub)
    }

    pub fn register(&self, username: &str, email: &str, password: &str, display: &str) -> Result<AuthResp> {
        if username.trim().len() < 3 { return Err(anyhow!("username must be at least 3 characters")); }
        if password.len() < 6 { return Err(anyhow!("password must be at least 6 characters")); }
        let hash = super::hash_password(password)?;
        let id = new_id();
        {
            let c = self.conn.lock().unwrap();
            let r = c.execute(
                "INSERT INTO users (id,username,email,password_hash,display_name,created_at) VALUES (?1,?2,?3,?4,?5,?6)",
                params![id, username.trim(), if email.is_empty() { None } else { Some(email.trim()) }, hash, display, now_ms()],
            );
            if let Err(e) = r {
                if e.to_string().contains("UNIQUE") { return Err(anyhow!("username or email already exists")); }
                return Err(e.into());
            }
        }
        Ok(AuthResp {
            token: self.token_for(&id)?,
            account: AccountInfo { id, username: username.trim().into(), email: email.into(), display_name: display.into() },
        })
    }

    pub fn login(&self, login: &str, password: &str) -> Result<AuthResp> {
        let row = {
            let c = self.conn.lock().unwrap();
            c.query_row(
                "SELECT id,username,COALESCE(email,''),password_hash,COALESCE(display_name,'') FROM users WHERE username=?1 OR email=?1",
                [login.trim()],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?)),
            ).optional()?
        };
        let (id, username, email, hash, display) = row.ok_or_else(|| anyhow!("invalid credentials"))?;
        if !super::verify_password(password, &hash) { return Err(anyhow!("invalid credentials")); }
        Ok(AuthResp { token: self.token_for(&id)?, account: AccountInfo { id, username, email, display_name: display } })
    }

    pub fn me(&self, user_id: &str) -> Result<AccountInfo> {
        let c = self.conn.lock().unwrap();
        Ok(c.query_row(
            "SELECT id,username,COALESCE(email,''),COALESCE(display_name,'') FROM users WHERE id=?1",
            [user_id],
            |r| Ok(AccountInfo { id: r.get(0)?, username: r.get(1)?, email: r.get(2)?, display_name: r.get(3)? }),
        )?)
    }

    /// Last-write-wins: incoming replaces stored only if it is at least as new.
    pub fn push(&self, user_id: &str, entities: &[SyncEntity]) -> Result<usize> {
        let c = self.conn.lock().unwrap();
        let mut accepted = 0;
        for e in entities {
            let existing: Option<i64> = c
                .query_row("SELECT updated_at FROM entities WHERE user_id=?1 AND kind=?2 AND id=?3", params![user_id, e.kind, e.id], |r| r.get(0))
                .optional()?;
            if existing.map(|x| e.updated_at >= x).unwrap_or(true) {
                c.execute(
                    "INSERT OR REPLACE INTO entities (user_id,kind,id,json,updated_at,deleted,received_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
                    params![user_id, e.kind, e.id, e.json, e.updated_at, e.deleted as i64, now_ms()],
                )?;
                accepted += 1;
            }
        }
        Ok(accepted)
    }

    pub fn pull(&self, user_id: &str, since: i64) -> Result<PullResp> {
        let c = self.conn.lock().unwrap();
        let server_time = now_ms();
        let mut s = c.prepare("SELECT kind,id,json,updated_at,deleted FROM entities WHERE user_id=?1 AND received_at>=?2")?;
        let entities = s
            .query_map(params![user_id, since], |r| {
                Ok(SyncEntity { kind: r.get(0)?, id: r.get(1)?, json: r.get(2)?, updated_at: r.get(3)?, deleted: r.get::<_, i64>(4)? != 0 })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(PullResp { entities, server_time })
    }
}

// ---------- HTTP ----------
type Srv = Arc<ServerDb>;

fn err(code: StatusCode, msg: impl ToString) -> Response {
    (code, Json(serde_json::json!({ "error": msg.to_string() }))).into_response()
}

fn auth(db: &ServerDb, h: &HeaderMap) -> std::result::Result<String, Response> {
    let t = h.get("authorization").and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).ok_or_else(|| err(StatusCode::UNAUTHORIZED, "missing token"))?;
    db.verify_token(t).map_err(|_| err(StatusCode::UNAUTHORIZED, "invalid token"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RegisterReq { username: String, #[serde(default)] email: String, password: String, #[serde(default)] display_name: String }
#[derive(Deserialize)]
struct LoginReq { login: String, password: String }
#[derive(Deserialize)]
struct PullQ { #[serde(default)] since: i64 }

async fn h_register(State(db): State<Srv>, Json(r): Json<RegisterReq>) -> Response {
    let display = if r.display_name.is_empty() { r.username.clone() } else { r.display_name.clone() };
    match db.register(&r.username, &r.email, &r.password, &display) { Ok(a) => Json(a).into_response(), Err(e) => err(StatusCode::BAD_REQUEST, e) }
}
async fn h_login(State(db): State<Srv>, Json(r): Json<LoginReq>) -> Response {
    match db.login(&r.login, &r.password) { Ok(a) => Json(a).into_response(), Err(e) => err(StatusCode::UNAUTHORIZED, e) }
}
async fn h_me(State(db): State<Srv>, h: HeaderMap) -> Response {
    match auth(&db, &h) { Ok(uid) => match db.me(&uid) { Ok(a) => Json(a).into_response(), Err(e) => err(StatusCode::NOT_FOUND, e) }, Err(r) => r }
}
async fn h_push(State(db): State<Srv>, h: HeaderMap, Json(r): Json<PushReq>) -> Response {
    match auth(&db, &h) {
        Ok(uid) => match db.push(&uid, &r.entities) { Ok(n) => Json(serde_json::json!({"accepted": n})).into_response(), Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e) },
        Err(r) => r,
    }
}
async fn h_pull(State(db): State<Srv>, h: HeaderMap, Query(q): Query<PullQ>) -> Response {
    match auth(&db, &h) { Ok(uid) => match db.pull(&uid, q.since) { Ok(p) => Json(p).into_response(), Err(e) => err(StatusCode::INTERNAL_SERVER_ERROR, e) }, Err(r) => r }
}

pub fn router(db: Srv) -> Router {
    Router::new()
        .route("/api/health", get(|| async { Json(serde_json::json!({"ok": true, "name": "spotcopy-sync"})) }))
        .route("/api/auth/register", post(h_register))
        .route("/api/auth/login", post(h_login))
        .route("/api/auth/me", get(h_me))
        .route("/api/sync/push", post(h_push))
        .route("/api/sync/pull", get(h_pull))
        .layer(CorsLayer::permissive())
        .with_state(db)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ent(id: &str, json: &str, at: i64) -> SyncEntity { SyncEntity { kind: "track".into(), id: id.into(), json: json.into(), updated_at: at, deleted: false } }

    #[test]
    fn auth_and_jwt() {
        let db = ServerDb::open(None).unwrap();
        let r = db.register("alice", "a@x.com", "secret1", "Alice").unwrap();
        assert!(db.register("alice", "", "secret1", "").is_err());
        let uid = db.verify_token(&r.token).unwrap();
        assert_eq!(uid, r.account.id);
        assert!(db.login("alice", "wrong").is_err());
        assert_eq!(db.login("a@x.com", "secret1").unwrap().account.username, "alice");
        assert!(db.verify_token("garbage").is_err());
    }

    #[test]
    fn lww_merge_and_pull() {
        let db = ServerDb::open(None).unwrap();
        let u = db.register("bob", "", "secret1", "").unwrap().account.id;
        assert_eq!(db.push(&u, &[ent("1", "new", 200)]).unwrap(), 1);
        // older write is rejected
        assert_eq!(db.push(&u, &[ent("1", "old", 100)]).unwrap(), 0);
        let p = db.pull(&u, 0).unwrap();
        assert_eq!(p.entities.len(), 1);
        assert_eq!(p.entities[0].json, "new");
        // nothing new after server_time
        assert!(db.pull(&u, p.server_time + 1000).unwrap().entities.is_empty());
    }
}
