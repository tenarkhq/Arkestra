// Arkestra login: password + TOTP (or recovery code), passkeys (WebAuthn), opaque sessions.
// No dependencies. The auth file holds the password hash, TOTP secret and passkey public keys;
// it is written by server/auth-setup.mjs with owner-only permissions and never committed (server/auth-store.mjs).
// Every change of the record (a TOTP step or recovery code used, a passkey's counter, an account change) is a
// transaction on the newest record, so two logins at once can never both use one code, and a change made meanwhile
// is never written back over. An account change ends the user's other sessions.
import { createHash, createHmac, createPublicKey, createVerify, pbkdf2, randomBytes, timingSafeEqual } from "node:crypto";
import { AuthStore } from "./auth-store.mjs";

export { AuthStore };

const PBKDF2_ITERATIONS = 310000;
const SESSION_MS = 12 * 60 * 60 * 1000;
const CHALLENGE_MS = 5 * 60 * 1000;
const LOCK_FAILURES = 5;
const LOCK_WINDOW_MS = 15 * 60 * 1000;
const RECOVERY_COUNT = 10;
// PBKDF2 runs on libuv's pool of four threads, which also does every file operation: at most two hashes at a time,
// and a short queue. A password check beyond that answers "busy" at once instead of piling up.
const HASH_CONCURRENCY = 2;
const HASH_QUEUE = 16;
// The tables anonymous requests can fill (failed logins per user name, passkey challenges) have a size limit;
// beyond it the oldest entry goes.
const MAX_FAILURE_NAMES = 1000;
const MAX_CHALLENGES = 1000;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const sha256 = (data) => createHash("sha256").update(data).digest();

// ---- password

export function passwordHash(password) {
  const salt = randomBytes(16);
  return new Promise((resolve, reject) =>
    pbkdf2(password, salt, PBKDF2_ITERATIONS, 32, "sha256", (err, key) =>
      err ? reject(err) : resolve(`pbkdf2_sha256$${PBKDF2_ITERATIONS}$${b64u(salt)}$${b64u(key)}`),
    ),
  );
}

export function passwordVerify(password, encoded) {
  const [algo, iters, salt, expected] = String(encoded).split("$");
  if (algo !== "pbkdf2_sha256" || !iters || !salt || !expected) return Promise.resolve(false);
  return new Promise((resolve) =>
    pbkdf2(password, Buffer.from(salt, "base64url"), Number(iters), 32, "sha256", (err, key) => {
      const want = Buffer.from(expected, "base64url");
      resolve(!err && key.length === want.length && timingSafeEqual(key, want));
    }),
  );
}

// ---- TOTP (RFC 6238, SHA-1, 6 digits, 30 s, one step of drift either way)

export function newTotpSecret() {
  const bytes = randomBytes(20);
  let out = "";
  for (const b of bytes) out += B32[b % 32]; // 20 base32 characters, 100 bits of secret
  return out;
}

function base32Decode(text) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of text.toUpperCase().replace(/=+$/, "")) {
    const idx = B32.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function totpCode(secret, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const off = mac[mac.length - 1] & 0x0f;
  const bin = ((mac[off] & 0x7f) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(bin % 1000000).padStart(6, "0");
}

// Returns the matched counter (so a code is never accepted twice), or null.
export function totpMatch(secret, code, lastCounter = -1) {
  const now = Math.floor(Date.now() / 30000);
  for (const c of [now - 1, now, now + 1]) {
    if (c <= lastCounter) continue;
    const want = totpCode(secret, c);
    if (want.length === code.length && timingSafeEqual(Buffer.from(want), Buffer.from(code))) return c;
  }
  return null;
}

export function totpUri(secret, username) {
  return `otpauth://totp/Arkestra:${encodeURIComponent(username)}?secret=${secret}&issuer=Arkestra&algorithm=SHA1&digits=6&period=30`;
}

// ---- recovery codes: shown once at setup, stored as hashes, each usable once

export function newRecoveryCodes() {
  const plain = [];
  for (let i = 0; i < RECOVERY_COUNT; i++) {
    const raw = randomBytes(6).toString("hex"); // 12 hex digits
    plain.push(`${raw.slice(0, 6)}-${raw.slice(6)}`);
  }
  return plain;
}

export const recoveryKey = (code) => sha256(String(code).trim().toLowerCase()).toString("hex");

// ---- the PBKDF2 gate

let hashing = 0;
const hashWaiting = []; // resolvers of the checks waiting for a slot

// Resolves true with a slot (release() gives it back), or false at once when the queue is full.
function acquireHash() {
  if (hashing < HASH_CONCURRENCY) {
    hashing += 1;
    return Promise.resolve(true);
  }
  if (hashWaiting.length >= HASH_QUEUE) return Promise.resolve(false);
  return new Promise((resolve) => hashWaiting.push(resolve));
}

function releaseHash() {
  const next = hashWaiting.shift();
  if (next) next(true); // the slot goes straight to the next one waiting
  else hashing -= 1;
}

// Runs a password hash or check in a slot; returns BUSY when there is none.
const BUSY = Symbol("busy");
async function hashed(work) {
  if (!(await acquireHash())) return BUSY;
  try {
    return await work();
  } finally {
    releaseHash();
  }
}

// ---- sessions and lockout

const sessions = new Map(); // sha256(token) hex -> { username, expires }
// Set when the auth file could neither be saved nor put back (AUTH_STORE_FAILED): what is on disk is not known, so
// until a restart nobody logs in and no session is valid.
let unavailable = null;
const attempts = new Map(); // user name -> { failures: [timestamps], inflight } (bounded, oldest first)
// The configured account's own entry is never dropped for room: otherwise a spray of made-up names would push its
// lockout out of the table.
const accounts = new Set();
const challenges = new Map(); // challenge -> { type, expires } (bounded, oldest first)
const sessionEndListeners = new Set();

// The id the daemon can keep for a session (an SSE connection, say) without keeping its token.
export function sessionId(token) {
  return sha256(String(token)).toString("hex");
}

// listener({ id, username, reason }) runs when a session ends: "logout", "revoked" or "expired".
// Returns a function that removes the listener.
export function onSessionEnd(listener) {
  sessionEndListeners.add(listener);
  return () => sessionEndListeners.delete(listener);
}

function ended(id, session, reason) {
  sessions.delete(id);
  for (const listener of sessionEndListeners) {
    try {
      listener({ id, username: session.username, reason });
    } catch (err) {
      console.error("Arkestra: session end listener failed:", err);
    }
  }
}

function lockdown(err) {
  if (unavailable) return;
  unavailable = err;
  console.error(`Arkestra: ${err.message}`);
  for (const [id, s] of sessions) ended(id, s, "revoked");
}

// A transaction of the store; a store that stopped (AUTH_STORE_FAILED) ends every session and every login.
async function transact(store, change) {
  try {
    return await store.update(change);
  } catch (err) {
    if (err.code === "AUTH_STORE_FAILED") lockdown(err);
    throw err;
  }
}

export function createSession(username) {
  if (unavailable) throw Object.assign(new Error(unavailable.message), { status: 503, code: "AUTH_STORE_FAILED" });
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expires < now) ended(id, s, "expired");
  const token = b64u(randomBytes(32));
  sessions.set(sessionId(token), { username, expires: now + SESSION_MS });
  return token;
}

// The session of a token: { username, expires }, or null when there is none or it has expired.
export function sessionFor(token) {
  if (!token || unavailable) return null;
  const id = sessionId(token);
  const s = sessions.get(id);
  if (!s) return null;
  if (s.expires < Date.now()) {
    ended(id, s, "expired");
    return null;
  }
  return s;
}

export function endSession(token) {
  if (!token) return;
  const id = sessionId(token);
  const s = sessions.get(id);
  if (s) ended(id, s, "logout");
}

// Ends every session of the user; returns how many ended. The account changes below call it once the change is on
// disk; the daemon then gives the request that made the change a new session.
export function revokeSessions(username) {
  let count = 0;
  for (const [id, s] of sessions) {
    if (s.username !== username) continue;
    ended(id, s, "revoked");
    count += 1;
  }
  return count;
}

function attemptsOf(username, create) {
  const now = Date.now();
  let entry = attempts.get(username);
  if (entry) entry.failures = entry.failures.filter((t) => now - t < LOCK_WINDOW_MS);
  if (!entry && create) {
    if (attempts.size >= MAX_FAILURE_NAMES) {
      for (const [name, e] of attempts) if (!e.inflight && !e.failures.length && !accounts.has(name)) attempts.delete(name);
      for (const name of attempts.keys()) {
        if (attempts.size < MAX_FAILURE_NAMES) break;
        if (!accounts.has(name)) attempts.delete(name);
      }
    }
    entry = { failures: [], inflight: 0 };
    attempts.set(username, entry);
  }
  return entry;
}

// Locked: five failures in the window, counting the checks still running, so a burst at once cannot try more.
export function isLocked(username) {
  const entry = attemptsOf(username, false);
  return Boolean(entry) && entry.failures.length + entry.inflight >= LOCK_FAILURES;
}

export function recordFailure(username) {
  const entry = attemptsOf(username, true);
  entry.failures = [...entry.failures, Date.now()].slice(-LOCK_FAILURES);
}

export function clearFailures(username) {
  const entry = attempts.get(username);
  if (entry && !entry.inflight && !accounts.has(username)) attempts.delete(username);
  else if (entry) entry.failures = [];
}

// Runs one password check for username: refused when locked, counted while it runs, recorded when it fails.
// check() returns true or false; the result is { ok } or { ok: false, reason: "locked" | "busy" | "invalid" }.
async function guarded(store, username, check) {
  if (store.data?.username) accounts.add(store.data.username);
  if (isLocked(username)) return { ok: false, reason: "locked" };
  const entry = attemptsOf(username, true);
  entry.inflight += 1;
  let outcome;
  try {
    outcome = await check();
  } finally {
    entry.inflight -= 1;
  }
  if (outcome === BUSY) return { ok: false, reason: "busy" };
  if (!outcome) {
    recordFailure(username);
    return { ok: false, reason: "invalid" };
  }
  clearFailures(username);
  return { ok: true };
}

// Sizes of the in-memory tables and the hash gate, for logs and checks.
export function authStats() {
  return { sessions: sessions.size, failureNames: attempts.size, challenges: challenges.size, hashing, hashWaiting: hashWaiting.length, unavailable: Boolean(unavailable) };
}

function newChallenge(type) {
  const now = Date.now();
  for (const [k, v] of challenges) if (v.expires < now) challenges.delete(k);
  while (challenges.size >= MAX_CHALLENGES) challenges.delete(challenges.keys().next().value);
  const c = b64u(randomBytes(32));
  challenges.set(c, { type, expires: now + CHALLENGE_MS });
  return c;
}

function takeChallenge(c, type) {
  const v = challenges.get(c);
  challenges.delete(c);
  if (!v || v.type !== type || v.expires < Date.now()) return false;
  return true;
}

// ---- login with password, then TOTP or a recovery code

// Returns { ok: true, username } or { ok: false, reason: "not-configured" | "locked" | "busy" | "invalid" | "unavailable" }
// ("unavailable": the auth file could not be saved nor put back; nobody logs in until a restart).
// The hash is checked first, outside the transaction; the code is checked and used up inside it, on the newest
// record, and only if the password hash is still the one just checked.
export async function checkPassword(store, username, password, code) {
  if (unavailable || store.failed) return { ok: false, reason: "unavailable" };
  const snapshot = store.data;
  if (!snapshot) return { ok: false, reason: "not-configured" };
  const result = await guarded(store, username, async () => {
    // The hash runs for every name, so a wrong name takes as long as a wrong password.
    const okPass = await hashed(() => passwordVerify(password, snapshot.passwordHash));
    if (okPass === BUSY) return BUSY;
    if (!okPass || username !== snapshot.username) return false;
    return transact(store, (cur) => {
      if (!cur || cur.username !== username || cur.passwordHash !== snapshot.passwordHash) return { result: false };
      const counter = totpMatch(cur.totpSecret, String(code ?? ""), cur.totpCounter ?? -1);
      if (counter !== null) return { data: { ...cur, totpCounter: counter }, result: true };
      const idx = (cur.recoveryHashes ?? []).indexOf(recoveryKey(code ?? ""));
      if (idx >= 0) return { data: { ...cur, recoveryHashes: cur.recoveryHashes.filter((_, i) => i !== idx) }, result: true };
      return { result: false };
    });
  });
  return result.ok ? { ok: true, username } : result;
}

// ---- WebAuthn (passkeys)

export function passkeyChallenge(type) {
  return newChallenge(type);
}

// Minimal CBOR decoder: enough for attestationObject and COSE keys (maps, arrays, byte/text strings, ints, bools, null).
function cborDecode(buf) {
  let pos = 0;
  function read() {
    const first = buf[pos++];
    const major = first >> 5;
    let info = first & 0x1f;
    let len = info;
    if (info === 24) len = buf[pos++];
    else if (info === 25) { len = buf.readUInt16BE(pos); pos += 2; }
    else if (info === 26) { len = buf.readUInt32BE(pos); pos += 4; }
    else if (info === 27) { len = Number(buf.readBigUInt64BE(pos)); pos += 8; }
    switch (major) {
      case 0: return len;
      case 1: return -1 - len;
      case 2: { const v = buf.subarray(pos, pos + len); pos += len; return Buffer.from(v); }
      case 3: { const v = buf.subarray(pos, pos + len).toString("utf8"); pos += len; return v; }
      case 4: { const arr = []; for (let i = 0; i < len; i++) arr.push(read()); return arr; }
      case 5: {
        const map = new Map();
        for (let i = 0; i < len; i++) { const k = read(); map.set(k, read()); }
        return map;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new Error("unsupported CBOR simple value");
      default: throw new Error("unsupported CBOR major type");
    }
  }
  return read();
}

function jwkFromCose(cose) {
  const kty = cose.get(1);
  if (kty === 2 && cose.get(-1) === 1) {
    return { alg: cose.get(3), jwk: { kty: "EC", crv: "P-256", x: b64u(cose.get(-2)), y: b64u(cose.get(-3)) } };
  }
  if (kty === 3) {
    return { alg: cose.get(3), jwk: { kty: "RSA", n: b64u(cose.get(-1)), e: b64u(cose.get(-2)) } };
  }
  throw new Error("unsupported passkey key type");
}

function parseClientData(b64, type, challengeOk) {
  const data = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
  if (data.type !== type) throw new Error("wrong ceremony type");
  if (!challengeOk(data.challenge)) throw new Error("challenge mismatch or expired");
  return { data, hash: sha256(Buffer.from(b64, "base64url")) };
}

export function passkeyRegistrationOptions(store, rpId, userName) {
  const challenge = passkeyChallenge("create");
  const existing = store.data?.passkeys ?? [];
  return {
    challenge,
    rp: { id: rpId, name: "Arkestra" },
    user: { id: b64u(sha256(`user:${userName}`)), name: userName, displayName: userName },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    timeout: 300000,
    attestation: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: existing.map((p) => ({ type: "public-key", id: p.id })),
  };
}

export async function passkeyRegister(store, body, { rpId, origins, name }) {
  const cred = body.response ?? {};
  const { data, hash } = parseClientData(cred.clientDataJSON, "webauthn.create", (c) => takeChallenge(c, "create"));
  if (!origins.includes(data.origin)) throw new Error("origin not allowed");
  const att = cborDecode(Buffer.from(cred.attestationObject, "base64url"));
  const authData = att.get("authData");
  if (!authData.subarray(0, 32).equals(sha256(rpId))) throw new Error("rpId mismatch");
  const flags = authData[32];
  if (!(flags & 0x01)) throw new Error("user presence missing");
  if (!(flags & 0x04)) throw new Error("user verification missing");
  if (!(flags & 0x40)) throw new Error("no credential data");
  const credLen = authData.readUInt16BE(53);
  const credId = authData.subarray(55, 55 + credLen);
  const coseKey = cborDecode(authData.subarray(55 + credLen)); // key sits at the end; trailing extensions are ignored
  const { alg, jwk } = jwkFromCose(coseKey);
  const id = b64u(credId);
  const entry = { id, alg, jwk, signCount: 0, name: name || "Passkey", createdAt: Date.now() };
  const username = await transact(store, (cur) => {
    if (!cur) throw new Error("a login még nincs beállítva");
    return { data: { ...cur, passkeys: [...(cur.passkeys ?? []).filter((p) => p.id !== id), entry] }, result: cur.username };
  });
  revokeSessions(username);
  return { id, name: entry.name, hash };
}

export async function passkeyLogin(store, body, { rpId, origins }) {
  const cred = body.response ?? {};
  const { data } = parseClientData(cred.clientDataJSON, "webauthn.get", (c) => takeChallenge(c, "get"));
  if (!origins.includes(data.origin)) throw new Error("origin not allowed");
  const passkey = (store.data?.passkeys ?? []).find((p) => p.id === body.id);
  if (!passkey) throw new Error("unknown passkey");
  const authData = Buffer.from(cred.authenticatorData, "base64url");
  if (!authData.subarray(0, 32).equals(sha256(rpId))) throw new Error("rpId mismatch");
  const flags = authData[32];
  if (!(flags & 0x01) || !(flags & 0x04)) throw new Error("user verification missing");
  const signed = Buffer.concat([authData, sha256(Buffer.from(cred.clientDataJSON, "base64url"))]);
  const key = createPublicKey({ key: passkey.jwk, format: "jwk" });
  const verifier = createVerify("sha256");
  verifier.update(signed);
  if (!verifier.verify(key, Buffer.from(cred.signature, "base64url"))) throw new Error("bad signature");
  const count = authData.readUInt32BE(33);
  // The counter is compared with the newest record, and the passkey must still be there (not removed meanwhile).
  return transact(store, (cur) => {
    const now = (cur?.passkeys ?? []).find((p) => p.id === passkey.id);
    if (!now) throw new Error("unknown passkey");
    if (now.signCount > 0 && count <= now.signCount) throw new Error("possible cloned authenticator");
    const passkeys = cur.passkeys.map((p) => (p.id === passkey.id ? { ...p, signCount: count } : p));
    return { data: { ...cur, passkeys }, result: { ok: true, username: cur.username } };
  });
}

// ---- account changes from the settings page. Each one asks for the current password; a failed try
// counts towards the same lockout as a failed login. Each change, once on disk, ends the user's sessions
// (revokeSessions); the daemon gives the request that made it a new one.

// Returns { ok: true } or { ok: false, reason: "locked" | "busy" | "invalid" | "unavailable" }.
export async function confirmPassword(store, username, password) {
  if (unavailable || store.failed) return { ok: false, reason: "unavailable" };
  return guarded(store, username, async () => {
    const data = store.data;
    if (username !== data?.username) {
      // Same work as a real check, so the answer does not tell a wrong name from a wrong password.
      const done = await hashed(() => passwordVerify(String(password ?? ""), data?.passwordHash ?? "pbkdf2_sha256$1$AA$AA"));
      return done === BUSY ? BUSY : false;
    }
    return hashed(() => passwordVerify(String(password ?? ""), data.passwordHash));
  });
}

// Throws (status 429) when no hash slot is free.
export async function changePassword(store, next) {
  const encoded = await hashed(() => passwordHash(next));
  if (encoded === BUSY) throw Object.assign(new Error("túl sok egyidejű jelszó-ellenőrzés, próbáld újra"), { status: 429, reason: "busy" });
  const username = await transact(store, (cur) => ({ data: { ...cur, passwordHash: encoded }, result: cur.username }));
  revokeSessions(username);
}

// A new TOTP key is only kept once a code from it has been accepted; until then the old one stays.
const pendingTotp = new Map(); // username -> { secret, expires }

export function startTotp(username) {
  const secret = newTotpSecret();
  pendingTotp.set(username, { secret, expires: Date.now() + CHALLENGE_MS * 2 });
  return { secret, uri: totpUri(secret, username) };
}

export async function confirmTotp(store, username, code) {
  const pending = pendingTotp.get(username);
  if (!pending || pending.expires < Date.now()) return false;
  const counter = totpMatch(pending.secret, String(code ?? "").trim());
  if (counter === null) return false;
  await transact(store, (cur) => ({ data: { ...cur, totpSecret: pending.secret, totpCounter: counter } }));
  if (pendingTotp.get(username) === pending) pendingTotp.delete(username);
  revokeSessions(username);
  return true;
}

export async function replaceRecoveryCodes(store) {
  const codes = newRecoveryCodes();
  const username = await transact(store, (cur) => ({ data: { ...cur, recoveryHashes: codes.map(recoveryKey) }, result: cur.username }));
  revokeSessions(username);
  return codes;
}

export async function removePasskey(store, id) {
  const username = await transact(store, (cur) => {
    const passkeys = cur?.passkeys ?? [];
    if (!passkeys.some((p) => p.id === id)) return { result: null };
    return { data: { ...cur, passkeys: passkeys.filter((p) => p.id !== id) }, result: cur.username };
  });
  if (!username) return false;
  revokeSessions(username);
  return true;
}

export function accountState(store) {
  return {
    username: store.data?.username ?? null,
    recoveryLeft: (store.data?.recoveryHashes ?? []).length,
    recoveryTotal: RECOVERY_COUNT,
    passkeys: (store.data?.passkeys ?? []).map((p) => ({ id: p.id, name: p.name, createdAt: p.createdAt ?? null })),
  };
}

// What anyone may know before logging in. The passkeys are listed only in accountState, after login.
export function publicState(store, session) {
  return {
    configured: store.configured,
    authenticated: Boolean(session),
    username: session?.username ?? null,
  };
}
