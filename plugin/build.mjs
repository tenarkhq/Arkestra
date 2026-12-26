// Builds the one Arkestra plugin for a stock VS Code and for Cursor from the sources of the editions' own
// extensions (extensions/arkestra-*): one manifest, one bundle, one .vsix. Nothing of their code is copied here.
//
//   node plugin/build.mjs --store marketplace|openvsx [--publisher <id>]     needs esbuild and @vscode/vsce (npm ci in plugin/)
//
// The two differ in one thing: Cursor (served from Open VSX) lets no extension into its right-hand bar, so there the
// thread's details and the tool views stand folded under Arkestra's own bar.
//
// What it changes on the way:
//   - the manifests are merged; their %texts% get the extension's name in front, so equal keys do not meet
//   - VS Code's unpublished APIs and the chat contributions that need them are left out (the stores refuse them)
//   - `vscode.extensions.getExtension('vscode.arkestra-…')` between them answers from inside the bundle (src/main.ts)
import { cp, mkdir, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const store = arg("--store", "marketplace");
if (!["marketplace", "openvsx"].includes(store)) throw new Error(`--store is marketplace or openvsx, not ${store}`);
const out = path.join(root, "build", `plugin-${store}`);
// Rooms first: the others hand it their agents.
export const PARTS = ["rooms", "connections", "claude", "codex", "acp", "openai", "github", "workspace", "themes"];
const json = async (file) => JSON.parse(await readFile(file, "utf8"));

const base = await json(path.join(here, "manifest.json"));
const nls = {};
const contributes = {};
const activation = new Set(["onStartupFinished"]);
let version;
for (const part of PARTS) {
  const dir = path.join(root, "extensions", `arkestra-${part}`);
  const own = await json(path.join(dir, "package.json"));
  if (part === "rooms") version = own.version;
  for (const [key, text] of Object.entries(await json(path.join(dir, "package.nls.json")).catch(() => ({})))) nls[`${part}.${key}`] = text;
  const named = JSON.parse(JSON.stringify(own.contributes ?? {}).replace(/%([\w.-]+)%/g, (all, key) => `%${part}.${key}%`));
  delete named.chatParticipants;
  delete named.chatSessions;
  for (const event of own.activationEvents ?? []) if (!/^onChat/.test(event)) activation.add(event);
  for (const [point, value] of Object.entries(named)) {
    if (point === "configuration") (contributes.configuration ??= []).push(value);
    else if (Array.isArray(value)) (contributes[point] ??= []).push(...value);
    else for (const [slot, list] of Object.entries(value)) ((contributes[point] ??= {})[slot] ??= []).push(...list);
  }
}
// Arkestra's bar has its container to itself; its tool views stand on the right with the thread's details, as in the
// Arkestra editor (which places them itself).
const [bar, ...tools] = contributes.views.arkestra;
const folded = (views) => views.map((v) => ({ ...v, visibility: "collapsed" }));
if (store === "marketplace") {
  contributes.views.arkestra = [bar];
  contributes.views["arkestra-details"].push(...folded(tools));
} else {
  contributes.views.arkestra = [{ ...bar, initialSize: 8 }, ...folded(contributes.views["arkestra-details"].map((v) => ({ icon: bar.icon, ...v }))), ...folded(tools)];
  delete contributes.views["arkestra-details"];
  delete contributes.viewsContainers.secondarySidebar;
}
// The first steps, on the editor's own Get Started page: it opens by itself after the installation.
contributes.walkthroughs = [await json(path.join(here, "walkthrough/walkthrough.json"))];
contributes.commands.push({ command: "arkestra.firstSteps", title: "First steps", category: "Arkestra" });
const twice = (list, key) => list.map((x) => x[key]).filter((x, i, all) => all.indexOf(x) !== i);
const double = [...twice(contributes.commands, "command"), ...twice(contributes.configuration.flatMap((c) => Object.keys(c.properties).map((id) => ({ id }))), "id")];
if (double.length) throw new Error(`contributed twice: ${double.join(", ")}`);

const publisher = arg("--publisher", base.publisher);
const manifest = { ...base, publisher, version, activationEvents: [...activation], main: "./dist/extension.js", contributes };
if (JSON.stringify(manifest).includes("enabledApiProposals")) throw new Error("an unpublished API is still asked for");

await rm(out, { recursive: true, force: true });
await mkdir(path.join(out, "dist"), { recursive: true });
await writeFile(path.join(out, ".vscodeignore"), ".vscodeignore\n");
await writeFile(path.join(out, "package.json"), JSON.stringify(manifest, null, 2));
await writeFile(path.join(out, "package.nls.json"), JSON.stringify(nls, null, 2));
for (const part of ["rooms", "github"]) await cp(path.join(root, "extensions", `arkestra-${part}`, "media"), path.join(out, "media"), { recursive: true });
await cp(path.join(root, "extensions/arkestra-themes/themes"), path.join(out, "themes"), { recursive: true });
await cp(path.join(here, "walkthrough"), path.join(out, "walkthrough"), { recursive: true, filter: (file) => !file.endsWith(".json") });
for (const file of ["README.md", "CHANGELOG.md", "LICENSE", "icon.png"]) await cp(path.join(here, file), path.join(out, file), { recursive: true });

// The extensions' own `import … from 'vscode'` gets the same API with the parts answering for each other.
const vscodeSeam = {
  name: "vscode-seam",
  setup(b) {
    b.onResolve({ filter: /^vscode$/ }, (a) => a.importer.includes(`${path.sep}extensions${path.sep}`) ? { path: path.join(here, "src/vscode.ts") } : { path: "vscode", external: true });
  },
};
await build({
  entryPoints: [path.join(here, "src/main.ts")], outfile: path.join(out, "dist/extension.js"), bundle: true, platform: "node", format: "cjs", target: "node20",
  minify: true, legalComments: "none", tsconfigRaw: "{}", plugins: [vscodeSeam], logLevel: "warning",
});
// The room engine (engine/), a process of its own: rooms go on when the window closes, and every window shows the same.
await build({
  entryPoints: [path.join(root, "engine/src/main.ts")], outfile: path.join(out, "dist/engine.js"), bundle: true, platform: "node", format: "cjs", target: "node20",
  minify: true, legalComments: "none", tsconfigRaw: "{}", logLevel: "warning",
});
const names = await readdir(out);
if (!process.argv.includes("--no-pack")) {
  const file = path.join(root, "build", `arkestra-${version}-${store}.vsix`);
  execFileSync(process.execPath, [path.join(here, "node_modules/@vscode/vsce/vsce"), "package", "--no-dependencies", "--out", file], { cwd: out, stdio: "inherit" });
  console.log(file);
} else console.log(out, names.join(" "));
