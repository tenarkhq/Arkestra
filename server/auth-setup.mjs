// One-time login setup for the Arkestra server. Writes the auth file (owner-only) and prints the TOTP secret
// and the recovery codes once. Usage on the server:
//   printf '%s\n' "$ARKESTRA_PASSWORD" | node server/auth-setup.mjs --user <name>
// Add --force to replace an existing login (this also removes its passkeys), or an auth file that cannot be read:
// the damaged file is moved aside, not deleted. Best with the daemon stopped; a running daemon reads the new file
// before its next change.
import { rename, rm } from "node:fs/promises";
import { createInterface } from "node:readline";
import { homedir } from "node:os";
import path from "node:path";
import { AuthStore, passwordHash, newTotpSecret, totpUri, newRecoveryCodes, recoveryKey } from "./auth.mjs";

const AUTH_FILE = process.env.ARKESTRA_AUTH_FILE ?? path.join(homedir(), ".config/arkestra/auth.json");
const args = process.argv.slice(2);
const userIdx = args.indexOf("--user");
const username = userIdx >= 0 ? args[userIdx + 1] : null;
const force = args.includes("--force");

if (!username || !/^[\p{L}\p{N}._-]{1,64}$/u.test(username)) {
  console.error("usage: node server/auth-setup.mjs --user <name> [--force] < password");
  process.exit(2);
}

const store = new AuthStore(AUTH_FILE);
try {
  await store.load();
} catch (err) {
  if (err.code !== "AUTH_CORRUPT") throw err;
  if (!force) {
    console.error(`${err.message}\nÚj login beállításához add meg a --force kapcsolót (a sérült fájl félrekerül).`);
    process.exit(1);
  }
  const aside = `${AUTH_FILE}.corrupt-${Date.now()}`;
  await rename(AUTH_FILE, aside).catch((e) => (e.code === "ENOENT" ? null : Promise.reject(e)));
  console.error(`A sérült auth fájl félrekerült: ${aside}`);
}
if (store.recovered) console.error(`Figyelem: az auth fájlt a tartalékból kellett helyreállítani (${store.recovered.reason}).`);
if (store.configured && !force) {
  console.error(`A login már be van állítva (${AUTH_FILE}). Újrabeállításhoz add meg a --force kapcsolót.`);
  process.exit(1);
}

const rl = createInterface({ input: process.stdin });
const lines = [];
for await (const line of rl) lines.push(line);
const password = lines[0] ?? "";
if (password.length < 12) {
  console.error("A jelszó legalább 12 karakter legyen (az első sor a stdin-ből).");
  process.exit(2);
}

// The login being replaced does not stay behind as the fallback of the new one.
if (force) {
  store.data = null;
  await rm(store.backup, { force: true });
}

const totpSecret = newTotpSecret();
const recovery = newRecoveryCodes();
const hashes = recovery.map(recoveryKey);

await store.save({
  username,
  passwordHash: await passwordHash(password),
  totpSecret,
  totpCounter: -1,
  recoveryHashes: hashes,
  passkeys: [],
});

console.log(`Login beállítva: ${AUTH_FILE}`);
console.log(`TOTP titkos kulcs (authenticator appba): ${totpSecret}`);
console.log(`TOTP URI: ${totpUri(totpSecret, username)}`);
console.log("Helyreállító kódok (egyszer használhatók, most mentsd el):");
for (const c of recovery) console.log(`  ${c}`);
