// The phone page: the same threads and rooms as the editor, without the editor. The room engine makes what is
// shown (phone.* in engine/src/phone.ts); this page draws it, and asks again when the engine's news come in.
"use strict";
const API = "/_arkestra";
const app = document.getElementById("app");
const HU = {
  search: "Keresés", searchHint: "Keresés a szálakban", notices: "Értesítések", byAgent: "Ügynökönként", sections: "Szekcióim", pinned: "Kitűzve", rooms: "Szobák", other: "Egyéb",
  older: "Régebbiek ({0})", newThread: "Új szál", none: "Még nincs szál.", noMatch: "Nincs találat.", noSections: "Még nincs szekciód. A gépen, a bal sávban hozhatsz létre.", back: "Vissza", details: "Részletek", close: "Bezárás",
  run: "dolgozik", wait: "rád vár", err: "hiba", done: "kész", idle: "tétlen", working: "dolgozik", waiting: "rád vár", queued: "sorra vár", error: "hiba",
  you: "Te", system: "{0} rendszerüzenet", asks: "Engedélyt kér: {0}", allow: "Engedem", always: "Mindig", deny: "Nem", decision: "{0} a döntésedre vár", planReady: "A szeletterv jóváhagyásra vár.", approve: "Jóváhagyom",
  paused: "Megállt: {0}", ended: "Vége: {0}", held: "A szoba elérte a beállított max. kört.", talk: "Beszélgetés", maxRounds: "Max. kör", oneRound: "1 kör: mindenki egyszer szól", rounds: "{0} kör", round: "{0} kör", noLimit: "nincs korlát", fewer: "Kevesebb kör", moreRounds: "Több kör", resume: "Folytatás", write: "Írj az ügynököknek…", writeTo: "Írj neki: {0}…", send: "Küldés", stop: "Kör leállítása", attach: "Kép vagy fájl csatolása", remove: "Eltávolítás: {0}",
  who: "Kivel?", here: "ezen a szerveren", ssh: "SSH-gép", template: "Vagy szoba sablonból", review: "Átnézés", coding: "Kódolás", audit: "Kód audit", first: { review: "Bíráló", coding: "Koordinátor", audit: "Vezető auditor" }, second: { review: "Javító", coding: "Végrehajtó", audit: "Másik auditor" },
  repo: "Munkaterület (workspace)", noRepo: "Nincs ismert git-repó. Előbb nyiss meg egyet a gépen.", twoAgents: "Szobához két különböző, használható ügynök kell.", task: "Mi legyen a feladat?", focus: "Mire figyeljenek? (elhagyható)", start: "Indítás", tooBig: "{0} nagyobb 25 MB-nál.",
  thisPhone: "Ezen a készüléken", evenClosed: "Akkor is szól, ha az Arkestra nincs nyitva.", when: "Mikor szóljon?", kWait: "Egy szál rád vár (döntés, engedély)", kDone: "Egy szoba végzett", kError: "Hiba miatt megállt",
  ios: "iPhone-on az értesítés csak a főképernyőre tett Arkestrából működik (Megosztás → Főképernyőhöz adás). A beállítás eszközönként külön van.", perDevice: "A beállítás eszközönként külön van.", denied: "Az értesítés le van tiltva ezen a készüléken; a böngésző beállításaiban engedélyezheted.", noPush: "Ez a böngésző itt nem tud értesítést fogadni.",
  savedSetups: "Mentett sablonok", repoHint: "GitHub-link vagy mappa", goSetup: "Indítás: {0}", manual: "kézi indítás", del: "Szál törlése", delSure: "Biztosan törlöd? Az üzenetei nem hozhatók vissza.", delYes: "Törlöm", delNo: "Mégse",
  agents: "Ügynökök", context: "kontextus {0}%", offline: "Nincs kapcsolat a szerverrel.", busy: "Még fut egy kör ebben a szálban.", yesterday: "tegnap", now: "most", more: "A régebbi üzeneteket a gépen látod.",
};
const EN = {
  search: "Search", searchHint: "Search the threads", notices: "Notifications", byAgent: "By agent", sections: "My sections", pinned: "Pinned", rooms: "Rooms", other: "Other",
  older: "Older ({0})", newThread: "New thread", none: "No threads yet.", noMatch: "Nothing matches.", noSections: "No sections yet. Make one in the left bar on the computer.", back: "Back", details: "Details", close: "Close",
  run: "working", wait: "waits for you", err: "error", done: "done", idle: "idle", working: "working", waiting: "waits for you", queued: "waits for its turn", error: "error",
  you: "You", system: "{0} system messages", asks: "Asks for permission: {0}", allow: "Allow", always: "Always", deny: "No", decision: "{0} waits for your decision", planReady: "The slice plan waits for your approval.", approve: "Approve",
  paused: "Stopped: {0}", ended: "Ended: {0}", held: "The room reached the most rounds you set.", talk: "Conversation", maxRounds: "Max. rounds", oneRound: "1 round: each speaks once", rounds: "{0} rounds", round: "{0} round", noLimit: "no limit", fewer: "Fewer rounds", moreRounds: "More rounds", resume: "Continue", write: "Write to the agents…", writeTo: "Write to {0}…", send: "Send", stop: "Stop the turn", attach: "Attach a picture or file", remove: "Remove {0}",
  who: "With whom?", here: "on this server", ssh: "SSH machine", template: "Or a room from a template", review: "Brief check", coding: "Coding", audit: "Code audit", first: { review: "Reviewer", coding: "Coordinator", audit: "Lead auditor" }, second: { review: "Fixer", coding: "Second agent", audit: "Second auditor" },
  repo: "Workspace", noRepo: "No git repository is known yet. Open one on the computer first.", twoAgents: "A room needs two different ready agents.", task: "What is the task?", focus: "What should they focus on? (optional)", start: "Start", tooBig: "{0} is larger than 25 MB.",
  thisPhone: "On this device", evenClosed: "Also when Arkestra is not open.", when: "When?", kWait: "A thread waits for you (a decision, a permission)", kDone: "A room is done", kError: "Stopped on an error",
  ios: "On an iPhone notifications work only from Arkestra on the home screen (Share → Add to Home Screen). Each device has its own setting.", perDevice: "Each device has its own setting.", denied: "Notifications are blocked on this device; allow them in the browser's settings.", noPush: "This browser cannot receive notifications here.",
  savedSetups: "Saved templates", repoHint: "GitHub link or folder", goSetup: "Start: {0}", manual: "started by hand", del: "Delete the thread", delSure: "Delete it for good? Its messages cannot be brought back.", delYes: "Delete", delNo: "Keep",
  agents: "Agents", context: "context {0}%", offline: "No connection to the server.", busy: "A turn is still running in this thread.", yesterday: "yesterday", now: "now", more: "Older messages are on the computer.",
};
let T = EN, LANG = "en";
const t = (key, v) => String(T[key] ?? key).replace("{0}", v ?? "");
const ICON = {
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>', bell: '<path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 7H4s2-1 2-7"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>', back: '<path d="M15 5l-7 7 7 7"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.2"/>', plus: '<path d="M12 5v14M5 12h14"/>', up: '<path d="M12 19V5M6 11l6-6 6 6"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
};
const icon = (name) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.innerHTML = ICON[name]; return s; };
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v; // only the engine's rendered Markdown, which escapes every character
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat(Infinity)) if (kid !== undefined && kid !== null && kid !== false) el.append(kid);
  return el;
}
const ib = (name, label, onclick, cls = "ib") => h("button", { class: cls, type: "button", "aria-label": label, onclick }, icon(name));

let toastTimer;
function toast(text) {
  const el = document.getElementById("toast");
  el.textContent = text; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}
async function post(route, body) {
  let res;
  try { res = await fetch(API + route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin" }); } catch { throw new Error(t("offline")); }
  if (res.status === 401) { location.replace(`${API}/login/`); throw new Error("login"); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error === "busy" ? t("busy") : res.status === 502 ? t("offline") : data.error ?? "error");
  return data;
}
const call = async (method, params) => (await post("/call", { method, params })).result;
const act = async (method, params) => { try { return await call(method, params) ?? true; } catch (e) { toast(e.message); return null; } };

function when(iso, ahead) {
  const at = new Date(iso), now = new Date();
  if (ahead) return at.toLocaleString(LANG, { weekday: "long", hour: "2-digit", minute: "2-digit" });
  if (!iso || Number.isNaN(at.getTime())) return "";
  if (now - at < 60_000) return t("now");
  const day = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return at.toLocaleTimeString(LANG, { hour: "2-digit", minute: "2-digit" });
  if (days === 1) return t("yesterday");
  return days < 7 ? at.toLocaleDateString(LANG, { weekday: "long" }) : at.toLocaleDateString(LANG, { month: "short", day: "numeric" });
}

// ---- the views: each draws itself into #app and says what to do when the engine has news
let view = { refresh() { }, room: null };
let homeTab = "agent", query = "", homeScroll = 0;
const drafts = new Map(); // a thread's unsent words and files, kept while the page is open

function go(hash) { if (location.hash === hash) route(); else location.hash = hash; }
function route() {
  const q = new URLSearchParams(location.hash.slice(1));
  if (q.get("t")) threadView(q.get("t"));
  else if (q.has("new")) newView();
  else if (q.has("notices")) noticesView();
  else homeView();
}

// ---- the list
function homeView() {
  const main = h("main", {});
  let searching = Boolean(query), data = null;
  const openOlder = new Set();
  const input = h("input", { type: "search", placeholder: t("searchHint"), "aria-label": t("searchHint"), value: query, oninput: () => { query = input.value; clearTimeout(timer); timer = setTimeout(load, 250); } });
  const find = h("div", { class: "find", hidden: !searching }, input);
  let timer;
  const tab = (id, label) => h("button", { class: "chip" + (homeTab === id ? " on" : ""), type: "button", "aria-pressed": homeTab === id, onclick: () => { homeTab = id; draw(); } }, label);
  const tabs = h("div", { class: "tabs" });
  app.replaceChildren(
    h("header", { class: "home" }, h("img", { src: "../login/mark.svg", alt: "" }), h("h1", {}, "Arkestra"),
      ib("bell", t("notices"), () => go("#notices"), "ib fill"),
      ib("search", t("search"), () => { searching = !searching; find.hidden = !searching; if (searching) input.focus(); else { query = input.value = ""; load(); } }, "ib fill")),
    find, tabs, main, h("div", { class: "foot" }, h("button", { class: "big", type: "button", onclick: () => go("#new") }, icon("plus"), t("newThread"))));
  const row = (r) => h("button", { class: `row ${r.state}`, type: "button", onclick: async () => {
    homeScroll = main.scrollTop;
    const id = r.id ?? await act("phone.open", { agentId: r.session.agentId, session: r.session.id });
    if (id) go(`#t=${encodeURIComponent(id)}`);
  } }, h("span", { class: `dot ${r.state}` }), h("span", { class: "t" }, h("b", {}, r.title), h("span", {}, [t(r.state), r.detail].filter(Boolean).join(" · "))), h("time", {}, when(r.at)));
  const block = (id, name, items, older = []) => [h("div", { class: "cap" }, name), items.map(row),
    older.length ? openOlder.has(id) || query ? older.map(row) : h("button", { class: "more", type: "button", onclick: () => { openOlder.add(id); draw(); } }, t("older", older.length)) : null];
  function draw() {
    tabs.replaceChildren(tab("agent", t("byAgent")), tab("sections", t("sections")));
    if (!data) return;
    const label = (g) => g.id === "several" ? t("rooms") : g.id === "other" ? t("other") : g.name ?? g.id;
    const parts = homeTab === "agent" ? [data.pinned.length ? block("pinned", t("pinned"), data.pinned) : null, data.groups.map((g) => block(g.id, label(g), g.items, g.older))]
      : data.sections.filter((s) => s.items.length || !query).map((s) => block(s.id, s.name, s.items));
    const list = h("div", { class: "list" }, parts);
    if (!list.childElementCount) list.append(h("p", { class: "empty" }, query ? t("noMatch") : homeTab === "sections" ? t("noSections") : t("none")));
    list.append(h("p", { class: "ver" }, `Arkestra v${data.version}`));
    const top = main.scrollTop || homeScroll;
    main.replaceChildren(list); main.scrollTop = top;
  }
  async function load() { const d = await act("phone.home", { query }); if (d && view === me) { data = d; draw(); } }
  const me = { room: null, refresh: load };
  view = me; draw(); load();
}

// ---- writing: the box under a thread and under a new thread
const readFile = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1] ?? ""); r.onerror = () => reject(r.error); r.readAsDataURL(file); });
function composer({ key, placeholder, rows = 1, attach = true, submit }) {
  const draft = drafts.get(key) ?? { text: "", files: [] }; drafts.set(key, draft);
  const files = h("div", { class: "files" });
  const area = h("textarea", { rows, placeholder, "aria-label": placeholder, enterkeyhint: "enter", oninput: () => { draft.text = area.value; grow(); } });
  area.value = draft.text;
  const grow = () => { area.style.height = "auto"; area.style.height = `${area.scrollHeight + 2}px`; };
  const picker = h("input", { type: "file", multiple: true, hidden: true, onchange: () => {
    for (const f of picker.files) if (f.size > 25 * 1024 * 1024) toast(t("tooBig", f.name)); else draft.files.push(f);
    picker.value = ""; drawFiles();
  } });
  const drawFiles = () => files.replaceChildren(...draft.files.map((f) => h("button", { class: "file", type: "button", "aria-label": t("remove", f.name), onclick: () => { draft.files = draft.files.filter((x) => x !== f); drawFiles(); } }, `${f.name} ✕`)));
  const button = h("button", { class: "go", type: "submit", "aria-label": t("send") }, icon("up"));
  let stopping = null;
  const form = h("form", { onsubmit: async (e) => {
    e.preventDefault();
    if (stopping) return stopping();
    button.disabled = true;
    try {
      const sent = await submit(area.value, await Promise.all(draft.files.map(async (f) => ({ name: f.name, mime: f.type, data: await readFile(f) }))));
      if (sent) { draft.text = area.value = ""; draft.files = []; drawFiles(); grow(); }
    } catch (err) { toast(err.message); }
    button.disabled = false;
  } }, attach ? [ib("plus", t("attach"), () => picker.click(), "ib fill"), picker] : null, area, button);
  drawFiles(); requestAnimationFrame(grow);
  return {
    el: h("div", { class: "write" }, files, form), area,
    /** While a turn runs the button stops it. */
    stop(fn) { stopping = fn; button.className = fn ? "go stop" : "go"; button.setAttribute("aria-label", t(fn ? "stop" : "send")); button.replaceChildren(icon(fn ? "stop" : "up")); },
  };
}

// ---- one thread
function threadView(id) {
  const main = h("main", {}), talk = h("div", { class: "talk", "aria-live": "off" }); main.append(talk);
  const title = h("b", {}), sub = h("span", {});
  let data = null, details = false, drawn = "", sure = false;
  const box = composer({ key: id, placeholder: t("write"), submit: async (text, files) => { if (!text.trim() && !files.length) return false; await call("phone.say", { id, text, files }); await load(true); return true; } });
  app.replaceChildren(h("header", { class: "line" }, ib("back", t("back"), () => go("#")), h("div", { class: "head" }, title, sub), ib("info", t("details"), () => { details = !details; sure = false; drawn = ""; draw(true); })), main, box.el);
  const steps = (list, running) => h("div", { class: "steps" }, list.map((s, i) => h("div", { class: "s" }, h("span", { class: `dot ${running && i === list.length - 1 ? "run" : "done"}` }), h("span", {}, s))));
  const rounds = (up) => act("phone.rounds", { id, up }).then(() => load());
  const word = (command) => act("phone.say", { id, text: "", command }).then(() => load());
  function message(m) {
    if (m.kind === "user") return h("div", { class: "me" }, m.text);
    return h("div", {}, h("div", { class: "who" }, m.name), m.parts.map((p) => p.steps ? h("details", { class: "sys" }, h("summary", {}, `${p.label} ›`), steps(p.steps)) : h("div", { class: "md", html: p.html })));
  }
  function draw(jump) {
    if (!data) return;
    title.textContent = data.title;
    const state = data.questions.length || data.waiting.length || data.template?.planWaiting ? "wait" : data.busy ? "run" : "";
    sub.className = state;
    sub.textContent = `${data.agents.map((a) => a.name).join(" + ")}${state ? ` · ${t(state)}` : ""}`;
    box.area.placeholder = data.agents.length === 1 ? t("writeTo", data.agents[0].name) : t("write");
    box.stop(data.busy && !data.template ? () => act("phone.stop", { id }) : data.busy && !box.area.value ? () => act("phone.stop", { id }) : null);
    const next = JSON.stringify([data, details]);
    if (next === drawn) return;
    drawn = next;
    const bottom = jump || main.scrollHeight - main.scrollTop - main.clientHeight < 90;
    const open = new Set([...talk.querySelectorAll("details[open]")].map((d) => d.dataset.k));
    if (details) {
      talk.replaceChildren(h("div", { class: "cap" }, t("agents")), ...data.agents.map((a) => h("div", {}, h("div", { class: "kv" }, a.name, h("span", {}, [t(a.turn), a.context === undefined ? null : t("context", a.context)].filter(Boolean).join(" · "))), a.error ? h("p", { class: "note" }, a.error) : null, a.todos ? steps(a.todos.map((x) => `${x.status === "completed" ? "✓ " : ""}${x.text}`)) : null)),
        ...(data.rounds === undefined ? [] : [h("div", { class: "cap" }, t("talk")), h("div", { class: "rk" }, h("div", {}, h("b", {}, t("maxRounds")), h("small", {}, t("oneRound"))),
          h("div", { class: "step" }, h("button", { type: "button", "aria-label": t("fewer"), disabled: !data.rounds, onclick: () => rounds(false) }, "−"), h("output", { class: data.rounds ? "" : "no" }, data.rounds ? t(data.rounds === 1 ? "round" : "rounds", data.rounds) : t("noLimit")), h("button", { type: "button", "aria-label": t("moreRounds"), disabled: data.roundsFull, onclick: () => rounds(true) }, "+")))]),
        sure ? h("div", { class: "ask" }, h("b", {}, t("delSure")), h("div", { class: "bs" }, h("button", { class: "bt danger", type: "button", onclick: async () => { if (await act("phone.delete", { id })) go("#"); } }, t("delYes")), h("button", { class: "bt", type: "button", onclick: () => { sure = false; drawn = ""; draw(); } }, t("delNo"))))
          : h("button", { class: "bt danger", type: "button", onclick: () => { sure = true; drawn = ""; draw(); } }, t("del")));
      main.scrollTop = 0;
      return;
    }
    const out = [data.more ? h("p", { class: "note" }, t("more")) : null];
    for (let i = 0; i < data.messages.length; i++) {
      if (data.messages[i].kind !== "system") { out.push(message(data.messages[i])); continue; }
      const run = [];
      while (data.messages[i]?.kind === "system") run.push(data.messages[i++]);
      i--;
      if (run.length === 1 && !run[0].text.includes("\n") && run[0].text.length < 120) { out.push(h("div", { class: "sys" }, run[0].text)); continue; }
      out.push(h("details", { class: "sys", "data-k": run[0].id, open: open.has(run[0].id) }, h("summary", {}, run.length === 1 ? `${run[0].text.split("\n")[0].slice(0, 70)} ›` : `${t("system", run.length)} ›`), run.map((m) => h("div", {}, m.text))));
    }
    for (const l of data.live) out.push(h("div", {}, h("div", { class: "who" }, l.name), l.html ? h("div", { class: "md", html: l.html }) : null, l.tools.length ? steps(l.tools, true) : h("div", { class: "steps" }, h("div", { class: "s" }, h("span", { class: "dot run" }), `${t("run")}…`))));
    for (const q of data.questions) {
      const answer = (decision) => act("permission.answer", { id: q.id, decision }).then(() => load());
      out.push(h("div", { class: "ask" }, h("b", {}, t("asks", q.agent)), h("code", {}, q.title), h("div", { class: "bs" }, h("button", { class: "bt pri", type: "button", onclick: () => answer("once") }, t("allow")), h("button", { class: "bt", type: "button", onclick: () => answer("always") }, t("always")), h("button", { class: "bt", type: "button", onclick: () => answer("deny") }, t("deny")))));
    }
    const tpl = data.template;
    for (const w of data.waiting) out.push(h("div", { class: "ask" }, h("b", {}, t("decision", w.name)), h("div", { class: "md", html: w.html })));
    if (tpl?.planWaiting && !data.busy) out.push(h("div", { class: "ask" }, h("b", {}, t("planReady")), h("div", { class: "bs" }, h("button", { class: "bt pri", type: "button", onclick: () => word("approve") }, t("approve")))));
    if (tpl && !data.busy && (tpl.paused || tpl.held)) out.push(h("div", { class: "ask" }, h("b", {}, tpl.held ? t("held") : t("paused", tpl.paused)), h("div", { class: "bs" }, h("button", { class: "bt pri", type: "button", onclick: () => word("continue") }, t("resume")))));
    talk.replaceChildren(...out.filter(Boolean));
    if (bottom) main.scrollTop = main.scrollHeight;
  }
  async function load(jump) { try { const d = await call("phone.thread", { id }); if (view === me) { const first = !data; data = d; draw(jump || first); } } catch (e) { toast(e.message); if (!data) go("#"); } }
  const me = { room: id, refresh: load };
  view = me; load();
}

// ---- a new thread, with any number of agents or as a template room
function newView() {
  const pad = h("div", { class: "pad" });
  let options = null, picked = [], type = null, setup = null;
  const sel = { first: null, second: null, repo: null };
  const ready = () => options.agents.filter((a) => a.ready);
  const box = composer({ key: "new", placeholder: t("task"), rows: 2, submit: async (text, files) => {
    if (!options) return false;
    if (setup) {
      const id = await call("phone.setup", { id: setup });
      setTimeout(() => go(`#t=${encodeURIComponent(id)}`)); return true;
    }
    if (type) {
      if (!sel.first || !sel.second || sel.first === sel.second) throw new Error(t("twoAgents"));
      if (!text.trim() && type !== "audit") return false;
      const id = await call("phone.template", { type, label: t(type), first: sel.first, second: sel.second, repo: sel.repo, text });
      setTimeout(() => go(`#t=${encodeURIComponent(id)}`)); return true;
    }
    if (!picked.length || (!text.trim() && !files.length)) return false;
    const id = await call("phone.new", { agentIds: picked, text, files });
    setTimeout(() => go(`#t=${encodeURIComponent(id)}`)); return true;
  } });
  app.replaceChildren(h("header", {}, ib("x", t("close"), () => go("#")), h("h1", {}, t("newThread"))), h("main", {}, pad), box.el);
  const select = (label, key, items) => h("label", { class: "pick" }, label, h("select", { onchange: (e) => { sel[key] = e.target.value; } }, items.map((i) => h("option", { value: i.value, selected: sel[key] === i.value }, i.label))));
  function draw() {
    box.area.placeholder = setup ? t("goSetup", options.setups.find((s) => s.id === setup)?.name) : t(type === "audit" ? "focus" : "task");
    box.area.disabled = Boolean(setup);
    const agents = options.agents.map((a) => {
      const kind = a.id.split("@")[0], on = picked.includes(a.id) && !type && !setup;
      // A tap adds or takes away an agent; one always stays. They answer in the order they were chosen.
      const tap = () => {
        if (!on) picked = [...picked.filter((id) => id !== a.id), a.id];
        else if (picked.length > 1) picked = picked.filter((id) => id !== a.id);
        type = setup = null; draw();
      };
      return h("button", { class: "agent" + (on ? " on" : ""), type: "button", disabled: !a.ready, "aria-pressed": on, onclick: tap },
        h("i", { class: kind }, kind === "codex" ? "X" : a.name.slice(0, 1).toUpperCase()), h("span", {}, h("b", {}, a.name), h("small", {}, a.ready ? t(a.remote ? "ssh" : "here") : a.reason ?? "")));
    });
    const chip = (id) => h("button", { class: "chip" + (type === id ? " on" : ""), type: "button", "aria-pressed": type === id, onclick: () => { type = type === id ? null : id; setup = null; draw(); pad.lastElementChild.scrollIntoView({ block: "end" }); } }, t(id));
    const list = ready().map((a) => ({ value: a.id, label: a.name }));
    const extra = !type ? null : list.length < 2 ? h("p", { class: "note" }, t("twoAgents")) : [
      h("div", { class: "pick" }, select(T.first[type], "first", list)), h("div", { class: "pick" }, select(T.second[type], "second", list)),
      h("label", { class: "pick" }, t("repo"), h("input", { list: "repos", value: sel.repo ?? "", placeholder: t("repoHint"), autocapitalize: "none", autocorrect: "off", spellcheck: "false", oninput: (e) => { sel.repo = e.target.value; } }), h("datalist", { id: "repos" }, options.repos.map((r) => h("option", { value: r }))))];
    const saved = options.setups.map((s) => h("button", { class: "agent" + (setup === s.id ? " on" : ""), type: "button", "aria-pressed": setup === s.id, onclick: () => { setup = setup === s.id ? null : s.id; type = null; draw(); } },
      h("span", {}, h("b", {}, s.name), h("small", {}, [t(s.type), s.repo, s.next ? when(new Date(s.next).toISOString(), true) : t("manual")].filter(Boolean).join(" · ")))));
    pad.replaceChildren(...[h("div", { class: "cap" }, t("who")), agents, saved.length ? [h("div", { class: "cap" }, t("savedSetups")), saved] : null, h("div", { class: "cap" }, t("template")), h("div", { class: "chips" }, chip("review"), chip("coding"), chip("audit")), extra].flat(Infinity).filter(Boolean));
  }
  view = { room: null, refresh() { } };
  act("phone.options", {}).then((o) => {
    if (!o) return;
    options = o; picked = ready().slice(0, 1).map((a) => a.id); sel.first = ready()[0]?.id ?? null; sel.second = ready()[1]?.id ?? null; sel.repo = o.repos[0] ?? null;
    draw();
  });
}

// ---- notifications of this device
const SW = "../login/push-sw.js";
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const registration = () => navigator.serviceWorker.register(SW);
const deviceLabel = () => /iPhone|iPad|iPod/.test(navigator.userAgent) ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android" : navigator.platform || "browser";
// A device that already gets notices gives its keys again: the notice then travels in the push, and shows without a login too.
async function renewPush() {
  if (!("serviceWorker" in navigator && "PushManager" in window)) return;
  const sub = await (await registration()).pushManager.getSubscription();
  if (!sub) return;
  const { device } = await (await fetch(`${API}/push/device?endpoint=${encodeURIComponent(sub.endpoint)}`)).json();
  if (device && !device.keys) await post("/push/subscribe", { endpoint: sub.endpoint, label: device.label, keys: sub.toJSON().keys });
}
async function noticesView() {
  view = { room: null, refresh() { } };
  const pad = h("div", { class: "pad" });
  app.replaceChildren(h("header", {}, ib("back", t("back"), () => go("#")), h("h1", {}, t("notices"))), h("main", {}, pad));
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const can = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  let sub = null, kinds = { wait: true, done: true, error: true };
  if (can) {
    try {
      sub = await (await registration()).pushManager.getSubscription();
      if (sub) {
        const { device } = await (await fetch(`${API}/push/device?endpoint=${encodeURIComponent(sub.endpoint)}`)).json();
        if (device) kinds = { ...kinds, ...device.kinds }; else sub = null;
      }
    } catch { /* drawn as off */ }
  }
  const save = () => post("/push/subscribe", { endpoint: sub.endpoint, label: deviceLabel(), kinds, keys: sub.toJSON().keys });
  async function toggle() {
    try {
      if (sub) { await post("/push/unsubscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); sub = null; }
      else {
        if (await Notification.requestPermission() !== "granted") return toast(t("denied"));
        const { publicKey } = await (await fetch(`${API}/push/key`)).json();
        const reg = await registration();
        await new Promise((ok) => { if (reg.active) return ok(); const w = reg.installing ?? reg.waiting; w.addEventListener("statechange", () => w.state === "activated" && ok()); });
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(publicKey) });
        await save();
      }
    } catch (e) { toast(e.message); }
    draw();
  }
  const check = (kind, text) => h("label", {}, h("input", { type: "checkbox", checked: kinds[kind], onchange: async (e) => { kinds[kind] = e.target.checked; if (sub) await save().catch((err) => toast(err.message)); } }), text);
  function draw() {
    pad.replaceChildren(...[
      can ? h("button", { class: "sw", type: "button", role: "switch", "aria-checked": String(Boolean(sub)), onclick: toggle }, h("span", { class: "t" }, h("b", {}, t("thisPhone")), h("small", {}, t("evenClosed"))), h("span", { class: "k" })) : h("p", {}, t("noPush")),
      can ? h("div", { class: "cap" }, t("when")) : null, can ? h("div", { class: "checks" }, check("wait", t("kWait")), check("done", t("kDone")), check("error", t("kError"))) : null,
      h("p", { class: "note" }, t(ios ? "ios" : "perDevice"))].filter(Boolean));
  }
  draw();
}

// ---- the engine's news: the open view asks again, at most every 700 ms
let source, due = 0, timer;
function changed(news) {
  if (view.room && news.room && news.room !== view.room) return;
  clearTimeout(timer);
  timer = setTimeout(() => { due = Date.now() + (view.room ? 700 : 2000); view.refresh(); }, Math.max(150, due - Date.now()));
}
function listen() {
  source?.close();
  source = new EventSource(`${API}/events`);
  source.onmessage = (e) => changed(JSON.parse(e.data));
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { listen(); view.refresh(); } else source?.close(); });
navigator.serviceWorker?.addEventListener("message", (e) => { if (e.data?.type === "open-room") go(`#t=${encodeURIComponent(e.data.room)}`); });
window.addEventListener("hashchange", route);
fetch(`${API}/state`).then((r) => r.json()).then((s) => { if (s.lang === "hu") { T = HU; LANG = "hu"; document.documentElement.lang = "hu"; } }).catch(() => { }).then(() => { listen(); route(); renewPush().catch(() => { }); });
