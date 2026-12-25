// The room engine as its own process, with a stand-in Claude CLI: what a restart does to a running turn, and a
// permission question answered from the phone. scripts/test.mjs builds the engine and names it in ARKESTRA_TEST_ENGINE.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const skip = process.platform === "win32" || !process.env.ARKESTRA_TEST_ENGINE;
const dir = mkdtempSync(path.join(tmpdir(), "arkestra-engine-"));
const [socketPath, rooms, log] = [path.join(dir, "e.sock"), path.join(dir, "data/rooms"), path.join(dir, "log")];
mkdirSync(path.join(dir, "home"));
writeFileSync(path.join(dir, "claude"), `#!${process.execPath}
const args = process.argv.slice(2), say = (m) => console.log(JSON.stringify(m));
if (args[0] === '--version') { console.log('1'); process.exit(0); }
if (args[0] === 'auth') { console.log('{"loggedIn":true}'); process.exit(0); }
const text = (t) => say({ type: 'assistant', message: { content: [{ type: 'text', text: t }] } });
const done = () => say({ type: 'result', is_error: false, result: 'x' });
let buffer = '';
process.stdin.on('data', (d) => { buffer += d; let i; while ((i = buffer.indexOf('\\n')) >= 0) { const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1);
  if (m.type === 'control_response') { text('answer: ' + m.response.response.behavior); done(); continue; }
  const prompt = m.message.content;
  require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, prompt }) + '\\n');
  say({ type: 'system', session_id: '11111111-1111-4111-8111-111111111111' });
  if (prompt.includes('LONG')) { text('half of it'); }
  else if (prompt.includes('ASK')) { say({ type: 'control_request', request_id: 'q', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'npm publish' } } }); }
  else { text('whole'); done(); }
} });
`);
chmodSync(path.join(dir, "claude"), 0o755);

let engine;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(check) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await wait(100);
  }
  throw new Error("nothing came of it in ten seconds");
}
async function start() {
  engine = spawn(process.execPath, [process.env.ARKESTRA_TEST_ENGINE], { env: { ...process.env, HOME: path.join(dir, "home"), ARKESTRA_ENGINE_SOCKET: socketPath, ARKESTRA_ROOMS_DIR: rooms, ARKESTRA_LANG: "en" }, stdio: ["ignore", "ignore", "inherit"] });
  const socket = await until(() => new Promise((resolve) => { const s = connect(socketPath, () => resolve(s)); s.on("error", () => resolve(undefined)); }));
  const waiting = new Map();
  let buffer = "", next = 1;
  socket.on("data", (d) => { buffer += d; let i; while ((i = buffer.indexOf("\n")) >= 0) { const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1); if (!m.event && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } } });
  const call = (method, params) => new Promise((resolve, reject) => { waiting.set(next, (m) => ("error" in m ? reject(new Error(m.error)) : resolve(m.result))); socket.write(`${JSON.stringify({ id: next++, method, params })}\n`); });
  await call("peer.observe");
  await call("config.set", { owner: "claude", agents: [{ id: "claude", type: "claude", name: "Claude", command: path.join(dir, "claude"), auth: "subscription", cwd: dir }] });
  return call;
}
const stop = () => new Promise((resolve) => { engine.once("exit", resolve); engine.kill("SIGTERM"); });
after(() => { engine?.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });
const words = (thread) => thread.messages.map((m) => m.text ?? m.parts.map((p) => p.html).join(""));

test("a restart keeps what the agent wrote so far, says who was cut, and the next message goes on in the same session", { skip }, async () => {
  let call = await start();
  const id = await call("phone.new", { agentIds: ["claude"], text: "LONG job" });
  await until(async () => (await call("phone.thread", { id })).live.some((l) => l.html.includes("half")));
  await assert.rejects(call("phone.say", { id, text: "and this" }), /busy/);
  await stop();

  call = await start();
  const thread = await until(async () => { const t = await call("phone.thread", { id }); return t.messages.length >= 4 && t; });
  assert.equal(thread.busy, false);
  assert.match(words(thread)[2], /half of it/);
  assert.match(words(thread)[3], /Arkestra restarted and cut the work of Claude/);

  await call("phone.say", { id, text: "go on" });
  await until(async () => words(await call("phone.thread", { id })).some((w) => w.includes("whole")));
  const last = JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1));
  assert.ok(last.args.includes("--resume"));
  assert.ok(last.prompt.includes("go on") && !last.prompt.includes("LONG"));
  await stop();
});

test("Claude's question reaches the phone, and the answer goes back to it", { skip }, async () => {
  const call = await start();
  const id = await call("phone.new", { agentIds: ["claude"], text: "ASK me" });
  const [q] = await until(async () => { const t = await call("phone.thread", { id }); return t.questions.length && t.questions; });
  assert.deepEqual([q.agent, q.title], ["Claude", "Run: npm publish"]);
  await call("permission.answer", { id: q.id, decision: "always" });
  await until(async () => words(await call("phone.thread", { id })).some((w) => w.includes("answer: allow")));
  const again = await call("phone.new", { agentIds: ["claude"], text: "ASK again" });
  await until(async () => words(await call("phone.thread", { id: again })).some((w) => w.includes("answer: allow")));
  await stop();
});
