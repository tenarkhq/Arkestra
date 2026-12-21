// The auth file: the one copy of the password hash, TOTP secret, recovery code hashes and passkey public keys.
// - Every write goes to a new temporary file, is flushed to disk and renamed over the file, then the folder is
//   flushed: a crash or a full disk leaves either the old file or the new one, never half of one.
// - The previous good version is kept beside it (<file>.bak). When the file cannot be read or is not a valid record,
//   the backup is used and written back; when neither can be used, load() throws an error with code AUTH_CORRUPT.
// - Changes are transactions run one after the other on the newest record (update()). The record in memory
//   changes only after the new file is safely on disk, so a failed save leaves the old account active. When the
//   new file was already in place (a failed fsync of the folder), the previous record is written back; when even
//   that fails, the store stops: every later transaction fails with code AUTH_STORE_FAILED until a restart reads
//   the file again (server/auth.mjs then refuses logins and ends every session).
// - A change made by another process (server/auth-setup.mjs while the daemon runs) is read before the next transaction.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

const FILE_MODE = 0o600;

function corrupt(file, reason) {
  return Object.assign(new Error(`az auth fájl nem használható (${file}): ${reason}`), { code: "AUTH_CORRUPT", reason });
}

// The record's shape; returns a reason when it is not one Arkestra can use. A stored record is always a whole login:
// user name, password hash and TOTP secret (an empty {} is a damaged file, not "no login").
function invalid(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return "nem objektum";
  for (const key of ["username", "passwordHash", "totpSecret"]) {
    if (typeof data[key] !== "string" || !data[key]) return `${key}: hiányzik vagy nem szöveg`;
  }
  if (!data.passwordHash.startsWith("pbkdf2_sha256$")) return "passwordHash: ismeretlen formátum";
  if (!/^[A-Z2-7]+=*$/i.test(data.totpSecret)) return "totpSecret: nem base32";
  if (data.recoveryHashes !== undefined && !(Array.isArray(data.recoveryHashes) && data.recoveryHashes.every((h) => typeof h === "string"))) return "recoveryHashes: nem szöveglista";
  if (data.passkeys !== undefined && !(Array.isArray(data.passkeys) && data.passkeys.every((p) => p && typeof p.id === "string" && p.jwk && typeof p.jwk === "object"))) return "passkeys: hibás elem";
  if (data.totpCounter !== undefined && !Number.isInteger(data.totpCounter)) return "totpCounter: nem egész";
  return null;
}

async function readRecord(file) {
  const text = await readFile(file, "utf8");
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw corrupt(file, `nem JSON (${err.message})`);
  }
  const why = invalid(data);
  if (why) throw corrupt(file, why);
  return data;
}

// Writes text to file durably: temporary file, fsync, rename, fsync of the folder. onReplaced runs right after the
// rename: from then on the new content is the file, even if the folder's fsync fails.
async function writeDurable(file, text, onReplaced = () => {}) {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  const handle = await open(tmp, "wx", FILE_MODE);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } catch (err) {
    await handle.close().catch(() => {});
    await rm(tmp, { force: true });
    throw err;
  }
  await handle.close();
  try {
    await chmod(tmp, FILE_MODE);
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
  onReplaced();
  const folder = await open(dir, "r");
  try {
    await folder.sync();
  } finally {
    await folder.close();
  }
}

// What identifies the file's content on disk, to notice a change made by another process.
async function fingerprint(file) {
  const st = await stat(file).catch(() => null);
  return st ? `${st.ino}:${st.size}:${st.mtimeMs}` : "none";
}

export class AuthStore {
  constructor(file) {
    this.file = file;
    this.backup = `${file}.bak`;
    this.data = null;
    this.recovered = null; // { from, reason } when load() had to use the backup
    this.seen = "none"; // the fingerprint of the file as last read or written here
    this.failed = null; // set when a save could neither finish nor be undone: the store takes no more changes
    this.queue = Promise.resolve();
  }

  // Reads the file (or its backup). Returns the record, or null when there is no login yet.
  async load() {
    let data = null;
    try {
      data = await readRecord(this.file);
      this.recovered = null;
    } catch (err) {
      if (err.code === "ENOENT") {
        // No file, but a backup: a crash between writing the backup and the file. The backup is the last good one.
        data = await readRecord(this.backup).catch((e) => (e.code === "ENOENT" ? null : Promise.reject(corrupt(this.file, `hiányzik, és a tartalék is hibás: ${e.reason ?? e.message}`))));
        if (data) this.recovered = { from: this.backup, reason: "a fájl hiányzott" };
      } else if (err.code === "AUTH_CORRUPT" || err.code === "EISDIR") {
        data = await readRecord(this.backup).catch((e) => Promise.reject(corrupt(this.file, `${err.reason ?? err.message}; a tartalék sem használható: ${e.code === "ENOENT" ? "nincs" : e.reason ?? e.message}`)));
        this.recovered = { from: this.backup, reason: err.reason ?? err.message };
      } else {
        throw err;
      }
      if (data) await writeDurable(this.file, JSON.stringify(data, null, 2));
    }
    this.data = data;
    this.failed = null;
    this.seen = await fingerprint(this.file);
    return data;
  }

  // Saves a whole new record. The backup gets the record it replaces; memory changes only once both are on disk.
  async save(next) {
    if (this.failed) throw this.failed;
    const why = invalid(next);
    if (why) throw new Error(`érvénytelen auth rekord: ${why}`);
    const prev = this.data;
    if (prev) await writeDurable(this.backup, JSON.stringify(prev, null, 2));
    let replaced = false;
    try {
      await writeDurable(this.file, JSON.stringify(next, null, 2), () => (replaced = true));
    } catch (err) {
      if (!replaced) throw err; // the old file is still the file
      // The new record is the file but not known to be on disk: the previous one goes back, memory stays as it was.
      try {
        if (prev) await writeDurable(this.file, JSON.stringify(prev, null, 2));
        else await rm(this.file, { force: true });
        this.seen = await fingerprint(this.file);
      } catch (undo) {
        this.failed = Object.assign(new Error(`az auth fájl mentése félbemaradt, és nem állítható vissza (${err.message}; ${undo.message}); a 2ARK újraindításáig nincs belépés`), { code: "AUTH_STORE_FAILED" });
        throw this.failed;
      }
      throw Object.assign(err, { rolledBack: true });
    }
    this.data = next;
    this.seen = await fingerprint(this.file);
  }

  // Runs change(current) after every earlier transaction, on the newest record. change returns
  // { data, result }: data (when given and different) is saved first, then result is returned.
  // A failed change or save leaves the record as it was; the next transaction still runs.
  update(change) {
    const run = this.queue.then(async () => {
      if (this.failed) throw this.failed;
      if ((await fingerprint(this.file)) !== this.seen) await this.load();
      const { data, result } = (await change(this.data)) ?? {};
      if (data && data !== this.data) await this.save(data);
      return result;
    });
    this.queue = run.catch(() => {});
    return run;
  }

  get configured() {
    return Boolean(this.data?.username && this.data?.passwordHash && this.data?.totpSecret);
  }
}
