// Zero-dependency online Auth & Sync API for SpotCopy (deployable to Render, Railway, Fly.io, Koyeb, or any VPS).
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 8787);
const DATA_DIR = process.env.DATA_DIR || path.resolve("./data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_FILE = path.join(DATA_DIR, "spotcopy-cloud.json");

function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    return { jwtSecret: crypto.randomBytes(32).toString("hex"), users: [], entities: {} };
  }
  return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
}
const state = loadDb();
if (process.env.JWT_SECRET) state.jwtSecret = process.env.JWT_SECRET;

function saveDb() {
  const tmp = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, DB_FILE);
}

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function signJwt(sub) {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 90;
  const payload = b64url(JSON.stringify({ sub, exp }));
  const sig = b64url(crypto.createHmac("sha256", state.jwtSecret).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${sig}`;
}

function verifyJwt(token) {
  const parts = (token || "").split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const expected = b64url(crypto.createHmac("sha256", state.jwtSecret).update(`${h}.${p}`).digest());
  if (s !== expected) return null;
  const data = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  if (!data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
  return data.sub;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  const [salt, derived] = (stored || "").split(":");
  if (!salt || !derived) return false;
  const check = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(check, "hex"), Buffer.from(derived, "hex"));
}

function send(res, status, obj) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(JSON.stringify(obj));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch (e) { reject(e); }
    });
    req.on("error", reject);
  });
}

function requireUser(req, res) {
  const auth = req.headers.authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : null;
  const uid = token ? verifyJwt(token) : null;
  if (!uid) { send(res, 401, { error: "unauthorized" }); return null; }
  return uid;
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") return send(res, 200, { ok: true });
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    return send(res, 200, { ok: true, name: "spotcopy-sync" });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/register") {
    const { username = "", email = "", password = "", displayName = "" } = await readJson(req);
    const u = username.trim();
    const em = email.trim();
    if (u.length < 3) return send(res, 400, { error: "username must be at least 3 characters" });
    if (password.length < 6) return send(res, 400, { error: "password must be at least 6 characters" });
    if (state.users.some((x) => x.username.toLowerCase() === u.toLowerCase() || (em && x.email && x.email.toLowerCase() === em.toLowerCase()))) {
      return send(res, 400, { error: "username or email already exists" });
    }
    const user = {
      id: crypto.randomUUID(),
      username: u,
      email: em,
      displayName: (displayName || u).trim(),
      passwordHash: hashPassword(password),
      createdAt: Date.now(),
    };
    state.users.push(user);
    saveDb();
    return send(res, 200, {
      token: signJwt(user.id),
      account: { id: user.id, username: user.username, email: user.email, displayName: user.displayName },
    });
  }

  if (req.method === "POST" && url.pathname === "/api/auth/login") {
    const { login = "", password = "" } = await readJson(req);
    const q = login.trim().toLowerCase();
    const user = state.users.find((x) => x.username.toLowerCase() === q || (x.email && x.email.toLowerCase() === q));
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return send(res, 401, { error: "invalid username or password" });
    }
    return send(res, 200, {
      token: signJwt(user.id),
      account: { id: user.id, username: user.username, email: user.email, displayName: user.displayName },
    });
  }

  if (req.method === "GET" && url.pathname === "/api/auth/me") {
    const uid = requireUser(req, res);
    if (!uid) return;
    const user = state.users.find((x) => x.id === uid);
    if (!user) return send(res, 404, { error: "not found" });
    return send(res, 200, { id: user.id, username: user.username, email: user.email, displayName: user.displayName });
  }

  if (req.method === "POST" && url.pathname === "/api/sync/push") {
    const uid = requireUser(req, res);
    if (!uid) return;
    const { entities = [] } = await readJson(req);
    if (!state.entities[uid]) state.entities[uid] = {};
    const bucket = state.entities[uid];
    let accepted = 0;
    const now = Date.now();
    for (const e of entities) {
      const key = `${e.kind}:${e.id}`;
      if (!bucket[key] || e.updatedAt >= bucket[key].updatedAt) {
        bucket[key] = { kind: e.kind, id: e.id, json: e.json, updatedAt: e.updatedAt, deleted: !!e.deleted, receivedAt: now };
        accepted++;
      }
    }
    if (accepted > 0) saveDb();
    return send(res, 200, { accepted });
  }

  if (req.method === "GET" && url.pathname === "/api/sync/pull") {
    const uid = requireUser(req, res);
    if (!uid) return;
    const since = Number(url.searchParams.get("since") || 0);
    const serverTime = Date.now();
    const bucket = state.entities[uid] || {};
    const entities = Object.values(bucket)
      .filter((e) => e.receivedAt >= since)
      .map(({ kind, id, json, updatedAt, deleted }) => ({ kind, id, json, updatedAt, deleted }));
    return send(res, 200, { entities, serverTime });
  }

  send(res, 404, { error: "not found" });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`SpotCopy online sync server listening on port ${PORT}`);
});
