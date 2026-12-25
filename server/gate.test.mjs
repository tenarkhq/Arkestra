// The login gate as its own process, between a stand-in editor and a stand-in engine: who gets in, and what passes.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as createSocketServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(path.join(tmpdir(), "arkestra-gate-"));
const port = 20000 + (process.pid % 20000), host = `localhost:${port}`, origin = `http://${host}`;
const skip = process.platform === "win32";
let gate, editor, engine, secret;
const asked = [];

function code(at = Date.now()) {
  const bits = [...secret].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const mac = createHmac("sha1", key).update(counter).digest(), o = mac[19] & 15;
  return String((mac.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}
const ask = (method, url, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = request({ host: "127.0.0.1", port, method, path: url, headers: { host, ...(method === "POST" ? { origin } : {}), ...headers } }, (res) => {
    let text = ""; res.on("data", (d) => { text += d; }); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
  });
  req.on("error", reject); req.end(body === undefined ? undefined : JSON.stringify(body));
});

before(async () => {
  if (skip) return;
  const env = { ...process.env, ARKESTRA_AUTH_FILE: path.join(dir, "auth.json"), ARKESTRA_ORIGIN: origin, ARKESTRA_PORT: String(port), ARKESTRA_EDITOR_SOCKET: path.join(dir, "editor.sock"), ARKESTRA_ENGINE_SOCKET: path.join(dir, "engine.sock") };
  secret = /secret=([A-Z2-7]+)/.exec(execFileSync(process.execPath, [path.join(here, "auth-setup.mjs"), "--user", "probe"], { env, input: "probe-password-123\n" }).toString())[1];
  editor = createServer((_req, res) => res.end("the editor")).listen(path.join(dir, "editor.sock"));
  engine = createSocketServer((s) => { let b = ""; s.on("data", (d) => { b += d; let i; while ((i = b.indexOf("\n")) >= 0) { const m = JSON.parse(b.slice(0, i)); b = b.slice(i + 1); asked.push(m.method); s.write(`${JSON.stringify({ id: m.id, result: m.method === "rooms.list" ? [] : "from the engine" })}\n`); } }); s.on("error", () => {}); }).listen(path.join(dir, "engine.sock"));
  gate = spawn(process.execPath, [path.join(here, "gate.mjs")], { env, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => gate.stdout.once("data", resolve));
});
after(() => { gate?.kill(); editor?.close(); engine?.close(); rmSync(dir, { recursive: true, force: true }); setTimeout(() => process.exit(), 200).unref(); });

test("without a login nothing passes: the editor, the phone page, the calls, the news and the storage key", { skip }, async () => {
  const page = await ask("GET", "/", { headers: { accept: "text/html" } });
  assert.deepEqual([page.status, page.headers.location], [302, "/_arkestra/login/"]);
  assert.equal((await ask("GET", "/any/file.js")).status, 401);
  assert.equal((await ask("GET", "/_arkestra/m/")).status, 302);
  assert.equal((await ask("POST", "/_arkestra/call", { body: { method: "phone.home" } })).status, 401);
  assert.equal((await ask("GET", "/_arkestra/events")).status, 401);
  assert.equal((await ask("GET", "/_arkestra/push/latest")).status, 401);
  assert.equal((await ask("POST", "/_arkestra/key", { body: {} })).status, 401);
  assert.equal((await ask("GET", "/_arkestra/login/")).status, 200);
});

test("another host name, another site's request, a wrong password and a wrong code are refused", { skip }, async () => {
  assert.equal((await ask("GET", "/", { headers: { host: "evil.example" } })).status, 421);
  const login = (password, c, headers) => ask("POST", "/_arkestra/login", { headers, body: { username: "probe", password, code: c } });
  assert.equal((await login("probe-password-123", code(), { origin: "https://evil.example" })).status, 403);
  assert.equal((await login("wrong-password-123", code())).status, 401);
  assert.equal((await login("probe-password-123", code(Date.now() - 3600_000))).status, 401);
});

test("with a login the editor and the phone's own calls pass, no other engine method does; logout ends it", { skip }, async () => {
  const res = await ask("POST", "/_arkestra/login", { body: { username: "probe", password: "probe-password-123", code: code() } });
  assert.equal(res.status, 200, res.text);
  const session = res.headers["set-cookie"][0];
  assert.match(session, /HttpOnly; SameSite=Strict/);
  const headers = { cookie: session.split(";")[0] };
  assert.equal((await ask("GET", "/", { headers })).text, "the editor");
  assert.equal((await ask("GET", "/", { headers: { ...headers, "user-agent": "iPhone" } })).headers.location, "/_arkestra/m/");
  const call = (method, extra) => ask("POST", "/_arkestra/call", { headers: { ...headers, ...extra }, body: { method, params: {} } });
  assert.equal(JSON.parse((await call("phone.home")).text).result, "from the engine");
  for (const method of ["room.delete", "config.set", "engine.quit", "rooms.list", "phone.homes"]) assert.equal((await call(method)).status, 400, method);
  assert.equal((await call("phone.home", { origin: "https://evil.example" })).status, 403);
  assert.ok(!asked.includes("room.delete") && !asked.includes("config.set"));
  await ask("POST", "/_arkestra/logout", { headers, body: {} });
  assert.equal((await call("phone.home")).status, 401);
});
