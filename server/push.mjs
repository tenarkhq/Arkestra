// Web Push to the devices where notifications were turned on (taken over from 2ARK).
// The push carries no payload, so nothing is encrypted here: the page's service worker wakes up, asks the daemon for
// the newest notices (with the login cookie) and shows them. The daemon signs each push with its own VAPID key
// (RFC 8292, ES256), made once and kept beside the room store with the subscriptions.
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";

async function atomicJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value), { mode: 0o600 });
  await rename(tmp, file);
}

export const PUSH_KINDS = ["wait", "done", "error"];
const MAX_SUBSCRIPTIONS = 20;
const MAX_NOTICES = 30; // the newest notices the service worker can fetch
const NOTICE_TTL_MS = 24 * 60 * 60 * 1000;
const SEND_TIMEOUT_MS = 10_000;

const b64url = (buf) => Buffer.from(buf).toString("base64url");

// Push services accept only their own https endpoints; anything else (a local address, plain http) is refused.
const PUSH_HOSTS = [/^web\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^android\.googleapis\.com$/];
function pushEndpoint(raw, allowHost) {
  let url;
  try { url = new URL(String(raw)); } catch { return null; }
  if (allowHost?.(url)) return url.href;
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  return PUSH_HOSTS.some((re) => re.test(url.hostname)) ? url.href : null;
}

export class PushHub {
  // file: where the key and the subscriptions live; allowHost: lets tests send to a local endpoint.
  constructor({ file, subject, fetchImpl = fetch, allowHost = null, onError = () => {} }) {
    Object.assign(this, { file, subject, fetchImpl, allowHost, onError });
    this.subs = [];
    this.notices = [];
    this.key = null;
    this.tail = Promise.resolve();
  }

  async load() {
    let data = null;
    try { data = JSON.parse(await readFile(this.file, "utf8")); } catch (err) { if (err.code !== "ENOENT") throw err; }
    if (data?.vapid?.d) {
      this.key = data.vapid;
      this.subs = Array.isArray(data.subscriptions) ? data.subscriptions.filter((s) => s && pushEndpoint(s.endpoint, this.allowHost)) : [];
    } else {
      const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
      this.key = privateKey.export({ format: "jwk" });
      await this.save();
    }
    this.privateKey = createPrivateKey({ key: this.key, format: "jwk" });
    const pub = createPublicKey(this.privateKey).export({ format: "jwk" });
    this.publicKey = b64url(Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, "base64url"), Buffer.from(pub.y, "base64url")]));
  }

  save() {
    const run = () => atomicJson(this.file, { vapid: this.key, subscriptions: this.subs });
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => {});
    return result;
  }

  find(endpoint) {
    return this.subs.find((s) => s.endpoint === endpoint) ?? null;
  }

  // One device: its endpoint, a name to tell it apart, and which kinds of notice it wants.
  async subscribe({ endpoint, label, kinds }) {
    const href = pushEndpoint(endpoint, this.allowHost);
    if (!href) throw Object.assign(new Error("unknown push service"), { status: 400 });
    const wanted = Object.fromEntries(PUSH_KINDS.map((k) => [k, kinds?.[k] !== false]));
    const old = this.find(href);
    if (old) Object.assign(old, { label: String(label ?? old.label).slice(0, 60), kinds: wanted });
    else {
      if (this.subs.length >= MAX_SUBSCRIPTIONS) this.subs.shift(); // the oldest device makes room
      this.subs.push({ endpoint: href, label: String(label ?? "").slice(0, 60), kinds: wanted, at: Date.now() });
    }
    await this.save();
    return this.find(href);
  }

  async unsubscribe(endpoint) {
    const before = this.subs.length;
    this.subs = this.subs.filter((s) => s.endpoint !== endpoint);
    if (this.subs.length !== before) await this.save();
  }

  // A notice for the devices that want its kind: kept for the service worker, then one empty push per device.
  notify({ kind, room, title, body }) {
    const notice = { id: randomUUID(), kind, room: room ?? null, title: String(title).slice(0, 120), body: String(body ?? "").slice(0, 300), at: Date.now() };
    this.notices = [...this.notices.filter((n) => Date.now() - n.at < NOTICE_TTL_MS), notice].slice(-MAX_NOTICES);
    const targets = this.subs.filter((s) => s.kinds?.[kind] !== false);
    return Promise.allSettled(targets.map((s) => this.send(s, kind === "done" ? "normal" : "high")));
  }

  // The newest notices, for the service worker that woke up on a push.
  latest(since = 0) {
    return this.notices.filter((n) => n.at > since).slice(-5);
  }

  vapidHeader(endpoint) {
    const aud = new URL(endpoint).origin;
    const header = b64url(JSON.stringify({ typ: "JWT", alg: "ES256" }));
    const claims = b64url(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: this.subject }));
    const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: this.privateKey, dsaEncoding: "ieee-p1363" });
    return `vapid t=${header}.${claims}.${b64url(signature)}, k=${this.publicKey}`;
  }

  async send(sub, urgency) {
    try {
      const res = await this.fetchImpl(sub.endpoint, {
        method: "POST",
        headers: { Authorization: this.vapidHeader(sub.endpoint), TTL: "86400", Urgency: urgency, "Content-Length": "0" },
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      // 404/410: the device unsubscribed or the browser dropped it; it is forgotten here too.
      if (res.status === 404 || res.status === 410) await this.unsubscribe(sub.endpoint);
      else if (!res.ok) this.onError(new Error(`push: ${res.status} (${new URL(sub.endpoint).hostname})`));
      return res.status;
    } catch (err) {
      this.onError(new Error(`push: ${err.message} (${new URL(sub.endpoint).hostname})`));
      return 0;
    }
  }
}
