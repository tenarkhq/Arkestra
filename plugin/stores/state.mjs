// Whether a store wants this version of the plugin:
//   node plugin/stores/state.mjs marketplace|openvsx <publisher.name> <version>    prints new, known or absent
// `absent`: the plugin is not in the store yet. Its first version is uploaded by hand (Open VSX lets a workflow
// publish only what exists), so nothing is tried until then.
const [store, id, version] = process.argv.slice(2);

async function versions() {
  if (store === "openvsx") {
    const res = await fetch(`https://open-vsx.org/api/${id.replace(".", "/")}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Open VSX answered ${res.status}`);
    return Object.keys((await res.json()).allVersions ?? {});
  }
  if (store !== "marketplace") throw new Error(`no such store: ${store}`);
  const res = await fetch("https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json;api-version=7.2-preview.1" },
    // filterType 7: the full name; flag 1: with its versions
    body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: id }] }], flags: 1 }),
  });
  if (!res.ok) throw new Error(`the Marketplace answered ${res.status}`);
  const found = (await res.json()).results?.[0]?.extensions?.[0];
  return found ? found.versions.map((v) => v.version) : null;
}

const known = await versions();
console.log(!known ? "absent" : known.includes(version) ? "known" : "new");
