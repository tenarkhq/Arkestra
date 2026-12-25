// Web Push: the sealed notice (RFC 8291's own example), and what a device gets with and without its keys.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createECDH, createHmac, randomBytes } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PushHub, encryptPush } from "./push.mjs";

const raw = (s) => Buffer.from(s, "base64url");

test("the example of RFC 8291 comes out byte by byte", () => {
  const body = encryptPush("When I grow up, I want to be a watermelon",
    { p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg" },
    { privateKey: raw("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), salt: raw("DGv6ra1nlYgDCS1FRnbzlw") });
  assert.equal(body.toString("base64url"), "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
});

function open(body, device, auth) {
  const hmac = (key, ...parts) => createHmac("sha256", key).update(Buffer.concat(parts.map((p) => Buffer.from(p)))).digest();
  const salt = body.subarray(0, 16), sender = body.subarray(21, 86), sealed = body.subarray(86);
  const base = hmac(salt, hmac(hmac(auth, device.computeSecret(sender)), "WebPush: info\0", device.getPublicKey(), sender, [1]));
  const d = createDecipheriv("aes-128-gcm", hmac(base, "Content-Encoding: aes128gcm\0", [1]).subarray(0, 16), hmac(base, "Content-Encoding: nonce\0", [1]).subarray(0, 12));
  d.setAuthTag(sealed.subarray(-16));
  return Buffer.concat([d.update(sealed.subarray(0, -16)), d.final()]).subarray(0, -1).toString();
}

test("a device with keys gets the notice in the push, one without an empty push; keys given later keep its choices", async () => {
  const sent = [];
  const file = path.join(await mkdtemp(path.join(tmpdir(), "arkestra-push-")), "push.json");
  const hub = new PushHub({ file, subject: "https://arkestra.example.com", allowHost: () => true, fetchImpl: async (url, init) => { sent.push({ url, ...init }); return { ok: true, status: 201 }; } });
  await hub.load();
  await hub.subscribe({ endpoint: "https://push.example/a", label: "iPhone", kinds: { done: false } });
  await hub.notify({ kind: "wait", room: "r1", title: "Room", body: "Claude: Run: npm publish" });
  assert.equal(sent[0].body, undefined);
  assert.equal(sent[0].headers["Content-Length"], "0");

  const device = createECDH("prime256v1"); device.generateKeys();
  const auth = randomBytes(16);
  await hub.subscribe({ endpoint: "https://push.example/a", keys: { p256dh: device.getPublicKey("base64url"), auth: auth.toString("base64url") } });
  assert.deepEqual(hub.find("https://push.example/a").kinds, { wait: true, done: false, error: true });
  await hub.notify({ kind: "done", room: "r1", title: "Room", body: "not wanted" });
  assert.equal(sent.length, 1);
  await hub.notify({ kind: "wait", room: "r1", title: "Szoba", body: "döntés kell" });
  assert.equal(sent[1].headers["Content-Encoding"], "aes128gcm");
  const notice = JSON.parse(open(sent[1].body, device, auth));
  assert.deepEqual([notice.room, notice.title, notice.body], ["r1", "Szoba", "döntés kell"]);

  await hub.subscribe({ endpoint: "https://push.example/a", keys: { p256dh: "short", auth: "x" } });
  assert.ok(hub.find("https://push.example/a").keys, "a broken key does not replace a good one");
});
