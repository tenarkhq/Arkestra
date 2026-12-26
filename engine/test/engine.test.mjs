// The room engine as its own process, with a stand-in Claude CLI: what a restart does to a running turn, and a
// permission question answered from the phone. scripts/test.mjs builds the engine and names it in ARKESTRA_TEST_ENGINE.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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

// "ssh" that runs the remote script here.
writeFileSync(path.join(dir, "ssh"), "#!/bin/sh\nfor last; do :; done\nexec sh -c \"$last\"\n", { mode: 0o755 });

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
  await call("phone.say", { id, text: "and this" });
  const typed = (await call("phone.thread", { id })).messages.at(-1);
  assert.deepEqual([typed.text, typed.later], ["and this", true]);
  await stop();

  call = await start();
  const thread = await until(async () => { const t = await call("phone.thread", { id }); return t.held && t; });
  assert.equal(thread.busy, false);
  assert.match(words(thread).at(-1), /half of it/);
  assert.equal(thread.held.kind, "restart");
  assert.match(thread.held.text, /^Arkestra restarted and cut the work of Claude$/);

  await call("phone.say", { id, text: "", command: "continue" });
  await until(async () => words(await call("phone.thread", { id })).some((w) => w.includes("whole")));
  const last = JSON.parse(readFileSync(log, "utf8").trim().split("\n").at(-1));
  assert.ok(last.args.includes("--resume"));
  assert.ok(last.prompt.includes("go on from where it stopped") && last.prompt.includes("and this") && !last.prompt.includes("LONG"), last.prompt);
  assert.equal((await call("phone.thread", { id })).held, undefined);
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

test("the phone names, pins and archives a thread, chooses a model, invites an agent, and shows what changed", { skip }, async () => {
  const call = await start();
  const repo = path.join(dir, "repo");
  const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  mkdirSync(repo);
  git("init", "-q", "-b", "main");
  writeFileSync(path.join(repo, "a b.txt"), "one\ntwo\n");
  git("add", "."); git("commit", "-q", "-m", "first");
  writeFileSync(path.join(repo, "a b.txt"), "one\n2\nthree\n");
  writeFileSync(path.join(repo, "új.txt"), "fresh\n");
  await call("config.set", { owner: "claude", agents: [{ id: "claude" }, { id: "claude@two", machine: { id: "two", name: "two", host: "two.example" }, sshCommand: path.join(dir, "ssh") }].map((a) => ({ type: "claude", name: a.id, command: path.join(dir, "claude"), auth: "subscription", cwd: repo, ...a })) });
  const id = await call("phone.new", { agentIds: ["claude"], text: "hello" });
  await until(async () => !(await call("phone.thread", { id })).busy);

  await call("phone.rename", { id, title: " New name " });
  await call("phone.flag", { id, pinned: true });
  await call("phone.choose", { id, agentId: "claude", model: "opus", effort: "high" });
  await call("phone.quota", { id, up: true });
  let info = await call("phone.details", { id });
  assert.deepEqual([info.title, info.pinned, info.archived, info.quotaStop, info.changes, info.canInvite], ["New name", true, false, 50, 2, true]);
  assert.deepEqual([info.agents[0].model, info.agents[0].effort, info.agents[0].efforts.includes("max")], ["opus", "high", true]);
  await call("phone.choose", { id, agentId: "claude", model: "opus", effort: "nonsense" });
  assert.equal((await call("phone.details", { id })).agents[0].effort, "");
  await call("phone.flag", { id, archived: true });
  assert.ok(!(await call("phone.home", {})).pinned.length);
  info = await call("phone.details", { id });
  assert.deepEqual([info.archived, info.pinned], [true, false]);

  assert.deepEqual((await call("phone.invite", { id })).map((a) => [a.id, a.ready]).filter(([x]) => x.startsWith("claude")).sort(), [["claude@two", true], ["claude~2", true]]);
  await call("phone.invite", { id, agentId: "claude@two" });
  assert.equal((await call("phone.thread", { id })).agents.length, 2);

  const files = await call("phone.changes", { id });
  assert.deepEqual(files, [{ tree: 0, path: "a b.txt", added: 2, removed: 1 }, { tree: 0, path: "új.txt", fresh: true }]);
  assert.match((await call("phone.diff", { id, tree: 0, path: "a b.txt" })).text, /^@@.*\n one\n-two\n\+2\n\+three\n$/);
  assert.match((await call("phone.diff", { id, tree: 0, path: "új.txt" })).text, /^@@.*\n\+fresh\n$/);
  await assert.rejects(call("phone.diff", { id, tree: 0, path: "../log" }), /no change/);
  await stop();
});
