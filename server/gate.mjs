// The Arkestra server's front door: the login (server/auth.mjs, passkey first, password + TOTP as the
// fallback) in front of the editor server. Every request and every WebSocket upgrade needs a session; a
// request that changes something, and every upgrade, must also come from the Arkestra page itself (Origin).
// The editor server listens on a unix socket in a folder only this account can open, so nothing on the
// machine reaches it around this gate. No dependencies.
//
// Environment:
//   ARKESTRA_ORIGIN         the address the browser sees, e.g. https://arkestra.example.com (required)
//   ARKESTRA_EDITOR_SOCKET  the editor server's unix socket (required)
//   ARKESTRA_PORT           loopback port of the gate (default 7850); ARKESTRA_HOST (default 127.0.0.1)
//   ARKESTRA_AUTH_FILE      the login record (default ~/.config/arkestra/auth.json, see auth-setup.mjs)
//   ARKESTRA_KEY_FILE       the secret the editor's key storage is sealed with (default beside the login record)
//   ARKESTRA_LANG           the notices' language: en (default) or hu
//   ARKESTRA_ENGINE_SOCKET  the room engine's socket: its news (a room waits, is done, stopped) becomes a push
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { createHmac, randomBytes } from "node:crypto";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AuthStore, checkPassword, createSession, sessionFor, endSession, sessionId, onSessionEnd,
  passkeyChallenge, passkeyLogin, passkeyRegistrationOptions, passkeyRegister, confirmPassword, publicState,
} from "./auth.mjs";
import { PushHub, PUSH_KINDS } from "./push.mjs";

const ORIGIN = new URL(required("ARKESTRA_ORIGIN")).origin;
const RP_ID = new URL(ORIGIN).hostname;
const HOST_HEADER = new URL(ORIGIN).host;
const SOCKET = required("ARKESTRA_EDITOR_SOCKET");
const PORT = Number(process.env.ARKESTRA_PORT ?? 7850);
const HOST = process.env.ARKESTRA_HOST ?? "127.0.0.1";
const AUTH_FILE = process.env.ARKESTRA_AUTH_FILE ?? path.join(homedir(), ".config/arkestra/auth.json");
const KEY_FILE = process.env.ARKESTRA_KEY_FILE ?? path.join(path.dirname(AUTH_FILE), "storage.key");
const SECURE = ORIGIN.startsWith("https:");
const COOKIE = "arkestra_session";
const BASE = "/_arkestra";
const PAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "login");
const PHONE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "m");
const MAX_BODY = 64 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
// The webview frame's own program files (VS Code's pre/ folder: the frame page and its service worker). They hold
// no data, and the browser fetches the service worker without the login cookie, so these alone need no session.
const FRAME_FILES = /^\/[a-z]+-[0-9a-f]{40}\/static\/out\/vs\/workbench\/contrib\/webview\/browser\/pre\/(index\.html|fake\.html|service-worker\.js)$/;

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
if (!LOOPBACK.has(HOST)) throw new Error(`ARKESTRA_HOST must be loopback (a TLS proxy on this machine connects here), got ${HOST}`);

const auth = new AuthStore(AUTH_FILE);
await auth.load();
// auth-setup.mjs may replace the record while the gate runs: a login reads the newest file, no restart needed.
let authStamp = (await stat(AUTH_FILE).catch(() => null))?.mtimeMs ?? 0;
async function freshAuth() {
  const stamp = (await stat(AUTH_FILE).catch(() => null))?.mtimeMs ?? 0;
  if (stamp !== authStamp) {
    authStamp = stamp;
    await auth.load();
  }
}
const storageSecret = await loadOrCreateSecret(KEY_FILE);

// ---- push: the devices that asked for notices, and the room engine's news that becomes one
const push = new PushHub({ file: path.join(path.dirname(AUTH_FILE), "push.json"), subject: ORIGIN, onError: (err) => console.error(`Arkestra gate: ${err.message}`) });
try { await push.load(); } catch (err) { console.error(`Arkestra gate: notifications unavailable: ${err.message}`); }
// The open phone pages (server-sent events): each hears that something changed and asks for what it shows.
const listeners = new Set();
const engine = followEngine(process.env.ARKESTRA_ENGINE_SOCKET);
setInterval(() => { for (const res of listeners) res.write(": alive\n\n"); }, 25_000).unref();

// The notices' own words, in the install's language (ARKESTRA_LANG: en, hu).
const TEXT = { en: { turnDone: "The agents finished their turn." }, hu: { turnDone: "Az ügynökök befejezték a kört." } }[process.env.ARKESTRA_LANG === "hu" ? "hu" : "en"];

function followEngine(socketPath) {
  const unreachable = () => Promise.reject(Object.assign(new Error("engine unavailable"), { status: 502 }));
  if (!socketPath) return { request: unreachable };
  let live = null;
  let nextId = 10;
  const waiting = new Map();
  const rooms = new Map();
  const title = (id) => rooms.get(id)?.title || "Arkestra";
  // One notice per room and kind until the user writes in that room again (as 2ARK did).
  const told = new Set();
  const tell = (kind, roomId, body) => {
    if (told.has(`${roomId}\n${kind}`)) return;
    told.add(`${roomId}\n${kind}`);
    push.notify({ kind, room: roomId, title: title(roomId), body }).catch(() => {});
  };
  const wrote = (state) => state.messages?.at(-1)?.author?.kind === "user";
  const onNotice = (n) => {
    const news = JSON.stringify({ event: n.event, room: n.roomId ?? n.state?.id ?? null });
    for (const res of listeners) res.write(`data: ${news}\n\n`);
    // An answered question makes room for the next one's push.
    if (n.event === "permission.done") told.delete(`${n.roomId}\nwait`);
    if (n.event === "room" && n.state?.id) {
      rooms.set(n.state.id, n.state);
      if (wrote(n.state)) for (const kind of PUSH_KINDS) told.delete(`${n.state.id}\n${kind}`);
    }
    else if (n.event === "removed") rooms.delete(n.roomId);
    else if (n.event === "attention") tell(n.kind, n.roomId, n.text);
    else if (n.event === "running" && n.running === false && !rooms.get(n.roomId)?.template && !rooms.get(n.roomId)?.held) tell("done", n.roomId, TEXT.turnDone);
    else if (n.event === "template") {
      const run = n.run ?? {};
      const members = Object.values(rooms.get(n.roomId)?.template?.members ?? {}).map((m) => m.name);
      if (run.kind === "wait") tell("wait", n.roomId, `${run.name}: ${run.question}`);
      else if (run.kind === "end") tell("done", n.roomId, run.reason);
      // A pause the agents caused (an error, no answer) is news; one the user made is not.
      else if (run.kind === "paused" && members.some((name) => String(run.reason).startsWith(name))) tell("error", n.roomId, run.reason);
    }
  };
  const open = () => {
    const socket = connect(socketPath);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => {
      live = socket;
      // Only a follower: the engine asks the open pages, never the gate, what a turn needs.
      socket.write(`${JSON.stringify({ id: 2, method: "peer.observe" })}\n`);
      socket.write(`${JSON.stringify({ id: 1, method: "rooms.list" })}\n`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        let m;
        try { m = JSON.parse(line); } catch { continue; }
        const call = m.event || m.method ? undefined : waiting.get(m.id);
        if (call) {
          waiting.delete(m.id);
          "error" in m ? call.reject(Object.assign(new Error(String(m.error)), { status: 409 })) : call.resolve(m.result);
        }
        else if (m.id === 1 && Array.isArray(m.result)) for (const state of m.result) rooms.set(state.id, state);
        else if (m.method) socket.write(`${JSON.stringify({ id: m.id, error: "the gate answers no hooks" })}\n`);
        else if (m.event) onNotice(m);
      }
    });
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      if (live === socket) live = null;
      for (const call of waiting.values()) call.reject(Object.assign(new Error("engine unavailable"), { status: 502 }));
      waiting.clear();
      setTimeout(open, 5000).unref();
    });
  };
  open();
  return {
    request(method, params) {
      if (!live) return unreachable();
      const id = nextId++;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        live.write(`${JSON.stringify({ id, method, params })}\n`);
      });
    },
  };
}

// What the phone page may ask of the engine; everything else stays between the engine and the editor's pages.
const PHONE_METHODS = /^(phone\.(home|thread|open|say|stop|new|template|options|delete|setup|rounds|quota|details|rename|flag|choose|invite|changes|diff)|permission\.answer)$/;
const PHONE = /iPhone|iPod|Android.+Mobile/;
const MAX_FILES_BODY = 80 * 1024 * 1024;

async function loadOrCreateSecret(file) {
  try {
    return Buffer.from((await readFile(file, "utf8")).trim(), "base64url");
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  const secret = randomBytes(32);
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, secret.toString("base64url"), { mode: 0o600, flag: "wx" });
  return secret;
}

// The open answers and WebSockets of each session, closed the moment its session ends (logout, expiry, an account
// change). Answers, not their connections: the proxy in front sends many sessions' requests over one of those.
const live = new Map();
onSessionEnd(({ id }) => {
  for (const open of live.get(id) ?? []) open.destroy();
  live.delete(id);
});
function track(token, open) {
  const id = sessionId(token);
  if (!live.has(id)) live.set(id, new Set());
  live.get(id).add(open);
  open.once("close", () => live.get(id)?.delete(open));
}

function cookieValue(req, name) {
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}
const sessionCookie = (token, maxAge) => `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${SECURE ? "; Secure" : ""}`;
// The editor seals what extensions store (API keys) with a key from this route (VS Code's vscode-secret-key-path).
const keyCookie = `vscode-secret-key-path=${BASE}/key; Path=/; SameSite=Strict${SECURE ? "; Secure" : ""}`;

function send(res, status, body, headers = {}) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  res.writeHead(status, { "Content-Type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json", "Cache-Control": "no-store", "Content-Length": data.length, ...headers });
  res.end(data);
}

async function readJson(req, max = MAX_BODY) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw Object.assign(new Error("too large"), { status: 413 });
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw Object.assign(new Error("bad json"), { status: 400 });
  }
}

function login(res, username, status, body) {
  const token = createSession(username);
  return send(res, status, body, { "Set-Cookie": [sessionCookie(token, 12 * 60 * 60), keyCookie] });
}

// The login page's files: plain names in server/login and its fonts folder, nothing else.
const TYPES = { ".webmanifest": "application/manifest+json", ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2" };
async function page(res, rel, dir = PAGE_DIR) {
  const name = rel === "/" ? "index.html" : rel.slice(1);
  const type = TYPES[path.extname(name)];
  if (!type || !/^(fonts\/)?[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return send(res, 404, { error: "not found" });
  try {
    const data = await readFile(path.join(dir, name));
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache", "Content-Security-Policy": "default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'", "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff" });
    res.end(data);
  } catch {
    send(res, 404, { error: "not found" });
  }
}

// The gate's own routes; true when the request was one of them.
async function gateRoute(req, res, url, token, session) {
  const route = url.pathname.slice(BASE.length) || "/";
  if (req.method === "GET" && url.pathname === `${BASE}/login`) {
    res.writeHead(301, { Location: `${BASE}/login/` });
    return res.end(), true;
  }
  if (req.method === "GET" && url.pathname.startsWith(`${BASE}/login/`)) {
    const rel = url.pathname.slice(`${BASE}/login`.length) || "/";
    await page(res, rel);
    return true;
  }
  // The phone page: the same rooms without the editor. Without a session it goes to the login like the editor does.
  if (req.method === "GET" && (url.pathname === `${BASE}/m` || url.pathname.startsWith(`${BASE}/m/`))) {
    if (!session) {
      res.writeHead(302, { Location: `${BASE}/login/`, "Cache-Control": "no-store" });
      return res.end(), true;
    }
    if (url.pathname === `${BASE}/m`) {
      res.writeHead(301, { Location: `${BASE}/m/` });
      return res.end(), true;
    }
    await page(res, url.pathname.slice(`${BASE}/m`.length), PHONE_DIR);
    return true;
  }
  if (!url.pathname.startsWith(`${BASE}/`)) return false;
  if (req.method === "GET" && route === "/events") {
    if (!session) return send(res, 401, { error: "login required" }), true;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" });
    res.write("retry: 3000\n\n");
    track(token, res);
    listeners.add(res);
    res.on("close", () => listeners.delete(res));
    return true;
  }
  if (req.method === "GET" && route === "/state") return send(res, 200, { ...publicState(auth, session), lang: process.env.ARKESTRA_LANG === "hu" ? "hu" : "en" }), true;
  if (req.method === "GET" && route.startsWith("/push/")) {
    if (!session) return send(res, 401, { error: "login required" }), true;
    if (route === "/push/key") return send(res, 200, { publicKey: push.publicKey ?? null, kinds: PUSH_KINDS }), true;
    if (route === "/push/latest") return send(res, 200, { notices: push.latest(Number(url.searchParams.get("since")) || 0) }), true;
    if (route === "/push/device") return send(res, 200, { device: push.find(String(url.searchParams.get("endpoint") ?? "")) }), true;
    return send(res, 404, { error: "not found" }), true;
  }
  if (req.method !== "POST") return send(res, 405, { error: "method not allowed" }), true;
  await freshAuth();
  if (route === "/login") {
    const body = await readJson(req);
    const username = String(body.username ?? "").slice(0, 64);
    const result = await checkPassword(auth, username, String(body.password ?? ""), String(body.code ?? "").trim());
    if (result.ok) return login(res, result.username, 200, { username: result.username }), true;
    const status = { "not-configured": 503, unavailable: 503, locked: 429, busy: 429 }[result.reason] ?? 401;
    return send(res, status, { error: result.reason }), true;
  }
  if (route === "/logout") {
    endSession(token);
    return send(res, 200, { ok: true }, { "Set-Cookie": sessionCookie("", 0) }), true;
  }
  if (route === "/passkey/login/options") {
    return send(res, 200, { challenge: passkeyChallenge("get"), rpId: RP_ID, allowCredentials: [], userVerification: "required", timeout: 300000 }), true;
  }
  if (route === "/passkey/login/verify") {
    try {
      const result = await passkeyLogin(auth, await readJson(req), { rpId: RP_ID, origins: [ORIGIN] });
      return login(res, result.username, 200, { username: result.username }), true;
    } catch {
      return send(res, 401, { error: "passkey" }), true;
    }
  }
  if (!session) return send(res, 401, { error: "login required" }), true;
  if (route === "/call") {
    const body = await readJson(req, MAX_FILES_BODY);
    if (!PHONE_METHODS.test(String(body.method))) return send(res, 400, { error: "unknown method" }), true;
    try {
      return send(res, 200, { result: await engine.request(body.method, body.params ?? {}) ?? null }), true;
    } catch (err) {
      return send(res, err.status ?? 500, { error: err.message }), true;
    }
  }
  if (route === "/key") {
    // Per account: the same key in every browser of the account, never stored in one.
    return send(res, 200, createHmac("sha256", storageSecret).update(`storage:${session.username}`).digest()), true;
  }
  if (route === "/push/subscribe") {
    const body = await readJson(req);
    try {
      return send(res, 200, { device: await push.subscribe({ endpoint: body.endpoint, label: body.label, kinds: body.kinds, keys: body.keys }) }), true;
    } catch (err) {
      return send(res, err.status ?? 500, { error: err.message }), true;
    }
  }
  if (route === "/push/unsubscribe") {
    await push.unsubscribe(String((await readJson(req)).endpoint ?? ""));
    return send(res, 200, { ok: true }), true;
  }
  if (route === "/passkey/register/options" || route === "/passkey/register/verify") {
    const body = await readJson(req);
    const check = await confirmPassword(auth, session.username, String(body.current ?? ""));
    if (!check.ok) return send(res, check.reason === "invalid" ? 403 : 429, { error: check.reason }), true;
    if (route.endsWith("/options")) return send(res, 200, passkeyRegistrationOptions(auth, RP_ID, session.username)), true;
    try {
      const saved = await passkeyRegister(auth, body, { rpId: RP_ID, origins: [ORIGIN], name: String(body.name ?? "Passkey").slice(0, 100) });
      return login(res, session.username, 201, { id: saved.id, name: saved.name }), true;
    } catch (err) {
      return send(res, 400, { error: err.message }), true;
    }
  }
  return send(res, 404, { error: "not found" }), true;
}

// Which requests pass: the right Host always; a session for everything but the login; the page's own Origin for
// every request that is not a plain read, and for every upgrade.
function refuse(req, upgrade) {
  if (req.headers.host !== HOST_HEADER) return 421;
  const reading = req.method === "GET" || req.method === "HEAD";
  if ((upgrade || !reading) && req.headers.origin !== ORIGIN) return 403;
  return 0;
}

const server = createServer(async (req, res) => {
  try {
    const refused = refuse(req, false);
    if (refused) return send(res, refused, { error: "refused" });
    const url = new URL(req.url, ORIGIN);
    const token = cookieValue(req, COOKIE);
    const session = sessionFor(token);
    if (await gateRoute(req, res, url, token, session)) return;
    const frameFile = (req.method === "GET" || req.method === "HEAD") && FRAME_FILES.test(url.pathname) && req.url === url.pathname + url.search;
    if (!session && !frameFile) {
      const wantsPage = req.method === "GET" && String(req.headers.accept ?? "").includes("text/html") && req.headers["sec-fetch-dest"] !== "iframe";
      if (wantsPage) {
        res.writeHead(302, { Location: `${BASE}/login/`, "Cache-Control": "no-store" });
        return res.end();
      }
      return send(res, 401, { error: "login required" });
    }
    // The editor is not made for a phone: its address there is the phone page.
    if (session && req.method === "GET" && url.pathname === "/" && PHONE.test(String(req.headers["user-agent"] ?? ""))) {
      res.writeHead(302, { Location: `${BASE}/m/`, "Cache-Control": "no-store" });
      return res.end();
    }
    if (session) track(token, res);
    const upstream = request({ socketPath: SOCKET, method: req.method, path: req.url, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on("error", () => (res.headersSent ? res.destroy() : send(res, 502, { error: "editor unavailable" })));
    req.pipe(upstream);
  } catch (err) {
    if (!res.headersSent) send(res, err.status ?? 500, { error: err.status ? err.message : "internal error" });
    if (!err.status) console.error(`Arkestra gate: ${err.stack ?? err}`);
  }
});

server.on("upgrade", (req, socket, head) => {
  const token = cookieValue(req, COOKIE);
  if (refuse(req, true) || !sessionFor(token)) {
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    return;
  }
  track(token, socket);
  const upstream = connect(SOCKET, () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    upstream.pipe(socket).pipe(upstream);
  });
  const close = () => { upstream.destroy(); socket.destroy(); };
  upstream.on("error", close);
  socket.on("error", close);
  socket.on("close", close);
});

server.listen(PORT, HOST, () => console.log(`Arkestra gate on ${HOST}:${PORT} for ${ORIGIN}${auth.configured ? "" : " (no login yet: run server/auth-setup.mjs)"}`));
