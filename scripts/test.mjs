// Every test of the repository, without a VS Code tree: the extensions' tests are bundled with esbuild (as the
// server and the plugin are) and run with node --test, then the tests of the engine, the gate and the scripts.
//   ESBUILD=<path to esbuild> node scripts/test.mjs      (without it: npx esbuild)
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "build/test-out");
const [command, first] = process.env.ESBUILD ? [process.env.ESBUILD, []] : ["npx", ["--yes", "esbuild@0.25.12"]];
const esbuild = (...args) => execFileSync(command, [...first, ...args, "--bundle", "--platform=node", "--tsconfig-raw={}", "--log-level=error"], { cwd: root, stdio: "inherit" });

rmSync(out, { recursive: true, force: true });
const files = [];
for (const name of readdirSync(path.join(root, "extensions")).sort()) {
  const src = path.join(root, "extensions", name, "src");
  if (!existsSync(path.join(src, "test"))) continue;
  const to = path.join(out, name);
  mkdirSync(to, { recursive: true });
  cpSync(src, path.join(to, "src"), { recursive: true }); // the tests read their fixtures from there
  const entries = readdirSync(path.join(src, "test")).filter((f) => f.endsWith(".ts"));
  esbuild(...entries.map((f) => path.join(src, "test", f)), "--format=cjs", "--external:vscode", `--outdir=${path.join(to, "out/test")}`);
  files.push(...entries.filter((f) => f.endsWith(".test.ts")).map((f) => path.join(to, "out/test", f.replace(/ts$/, "js"))));
}
esbuild("engine/src/main.ts", "--format=esm", "--target=node22", `--outfile=${path.join(out, "engine.mjs")}`);
for (const dir of ["engine/test", "server", "relay", "scripts"]) {
  files.push(...readdirSync(path.join(root, dir)).filter((f) => f.endsWith(".test.mjs")).map((f) => path.join(root, dir, f)));
}
process.exit(spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit", env: { ...process.env, ARKESTRA_TEST_ENGINE: path.join(out, "engine.mjs") } }).status ?? 1);
