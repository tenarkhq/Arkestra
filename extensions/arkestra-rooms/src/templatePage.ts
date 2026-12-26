/*---------------------------------------------------------------------------------------------
 *  Arkestra. The templates page: the saved templates, each one press from starting, and under them a
 *  new room on one screen (what kind, the task, the repository, the two agents, its few settings, a
 *  name and a schedule). The page only draws and collects; templateSpec checks what it sends.
 *--------------------------------------------------------------------------------------------*/

import { fontFaces, fontSrc, TYPE_CSS, type PageFonts } from './fonts';

/** The page's words, already translated. */
export interface TemplatePageStrings {
	readonly title: string; readonly saved: string; readonly start: string; readonly remove: string; readonly edit: string;
	readonly newRoom: string; readonly needOne: string; readonly needOneSub: string; readonly connect: string;
	readonly model: string; readonly defaultModel: string; readonly sameQuota: string;
	readonly land: string; readonly landBase: string; readonly landPr: string; readonly landBaseSub: string; readonly landPrSub: string;
	readonly coding: string; readonly codingSub: string; readonly audit: string; readonly auditSub: string; readonly review: string; readonly reviewSub: string;
	readonly task: string; readonly taskHint: string; readonly focus: string; readonly focusHint: string; readonly check: string; readonly checkHint: string;
	readonly source: string; readonly sourceHint: string;
	readonly repo: string; readonly repoHint: string; readonly repoOther: string; readonly repoNone: string; readonly branch: string;
	readonly agents: string; readonly swap: string;
	readonly coordinates: string; readonly works: string; readonly leads: string; readonly audits: string; readonly standsBy: string; readonly reviews: string; readonly fixes: string;
	readonly plan: string; readonly planNone: string; readonly planApprove: string;
	readonly end: string; readonly verifyYes: string; readonly verifyNo: string;
	readonly who: string; readonly both: string; readonly onlyLead: string;
	readonly after: string; readonly afterDoc: string; readonly afterAsk: string; readonly afterFix: string;
	readonly levels: string; readonly all: string;
	readonly scope: string; readonly scopeAll: string; readonly scopeSince: string; readonly sinceHint: string;
	readonly strict: string; readonly strictAll: string; readonly strictMajor: string; readonly strictCritical: string;
	readonly test: string;
	readonly name: string; readonly schedule: string; readonly none: string; readonly once: string; readonly daily: string; readonly days: string;
	readonly dayNames: readonly string[]; readonly time: string; readonly date: string;
	readonly skip: string; readonly skipQuota: string; readonly skipSame: string; readonly next: string;
	readonly save: string; readonly startRoom: string; readonly saveStart: string; readonly working: string;
}

export interface TemplatePageData {
	readonly agents: readonly { readonly id: string; readonly name: string; readonly models?: readonly { readonly id: string; readonly label: string }[] }[];
	readonly repos: readonly string[];
	/** What the form opens with: a saved template's values, or the few the page knows (type, agents, repo, base, brief). */
	readonly values: Readonly<Record<string, string>>;
	readonly setups: readonly { readonly id: string; readonly name: string; readonly what: string; readonly when: string; readonly timed: boolean }[];
	readonly editing?: string;
	/** Setups can be kept (the room engine is there). */
	readonly saving: boolean;
}

const esc = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]!));

const segment = (name: string, label: string, kinds: string, options: readonly (readonly [string, string])[]) =>
	`<div class="f" data-for="${kinds}" data-row="${name}"><span class="l">${esc(label)}</span><div class="seg" role="radiogroup" aria-label="${esc(label)}" data-name="${name}">${options.map(([v, text]) => `<button type="button" role="radio" data-v="${v}">${esc(text)}</button>`).join('')}</div></div>`;

export function templatePage(opts: { readonly nonce: string; readonly fonts?: PageFonts; readonly data: TemplatePageData; readonly t: TemplatePageStrings }): string {
	const { nonce, data, t } = opts;
	const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
	const agent = (slot: string) => `<div class="ag"><i data-letter="${slot}"></i><span><b data-name="${slot}"></b><small data-role="${slot}"></small></span><select data-in="${slot}" aria-label="${esc(t.agents)}">${data.agents.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select><select data-in="${slot}Model" aria-label="${esc(t.model)}"></select></div>`;
	const what = (label: string, sub: string) => `<div><b>${esc(label)}</b><span>${esc(sub)}</span></div>`;
	const kind = (id: string, label: string, sub: string) => `<button type="button" role="tab" data-type="${id}"><b>${esc(label)}</b><span>${esc(sub)}</span></button>`;
	const cards = data.setups.map(s => `<div class="card${s.id === data.editing ? ' on' : ''}" data-id="${esc(s.id)}"><button type="button" class="open" data-act="open" title="${esc(t.edit)}"><b>${esc(s.name)}</b><span>${esc(s.what)}</span><span class="${s.timed ? 'timed' : ''}">${esc(s.when)}</span></button><button type="button" class="del" data-act="delete" title="${esc(t.remove)}" aria-label="${esc(t.remove)}">✕</button><button type="button" class="play" data-act="run" title="${esc(t.start)}" aria-label="${esc(`${t.start}: ${s.name}`)}"><svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 1.5v11l9-5.5z" fill="currentColor"/></svg></button></div>`).join('');
	return `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}';${fontSrc(opts.fonts)} script-src 'nonce-${nonce}';">
<style nonce="${nonce}">${fontFaces(opts.fonts)}
:root {
	--fg: var(--vscode-foreground); --mute: var(--vscode-descriptionForeground); --bg: var(--vscode-editor-background);
	--line: color-mix(in srgb, var(--vscode-foreground) 14%, transparent); --panel: color-mix(in srgb, var(--vscode-foreground) 3%, var(--vscode-editor-background));
	--deep: var(--vscode-input-background); --on: color-mix(in srgb, var(--vscode-foreground) 12%, transparent);
	--accent: var(--vscode-button-background); --accentfg: var(--vscode-button-foreground); --err: var(--vscode-errorForeground);
}
* { box-sizing: border-box; }
body { margin: 0; padding: 0; color: var(--fg); background: var(--bg); ${TYPE_CSS} font-size: 13px; }
button, input, textarea, select { font: inherit; color: inherit; }
button { background: none; border: 0; padding: 0; cursor: pointer; }
:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
[hidden] { display: none !important; }
main { max-width: 1028px; margin: 0 auto; padding: 30px 24px 40px; display: flex; flex-direction: column; gap: 20px; }
h1 { margin: 0; font-size: 22px; font-weight: 600; letter-spacing: -.01em; }
section { display: flex; flex-direction: column; gap: 10px; }
.l { font-size: 12px; font-weight: 500; color: var(--mute); }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; }
.card { position: relative; background: var(--panel); border: 1px solid var(--line); border-radius: 12px; display: flex; align-items: center; padding-right: 14px; }
.card.on { border-color: var(--accent); }
.card .open { flex: 1; min-width: 0; text-align: left; padding: 13px 10px 13px 14px; display: flex; flex-direction: column; gap: 3px; }
.card .open b { font-size: 14px; font-weight: 600; } .card .open span { font-size: 12px; color: var(--mute); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .card .open .timed { color: var(--vscode-charts-green, #5FE0B7); }
.play { width: 36px; height: 36px; border-radius: 10px; background: color-mix(in srgb, var(--accent) 14%, transparent); color: var(--accent); display: flex; align-items: center; justify-content: center; flex: none; }
.play:hover { background: var(--accent); color: var(--accentfg); } .play:disabled { opacity: .4; }
.del { width: 28px; height: 28px; border-radius: 7px; color: var(--mute); font-size: 12px; opacity: 0; flex: none; margin-right: 4px; } .card:hover .del, .del:focus-visible { opacity: 1; } .del:hover { color: var(--err); }
@media (hover: none) { .del { opacity: 1; } }
.box { border: 1px solid var(--line); border-radius: 16px; background: var(--panel); overflow: hidden; }
.tabs { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border-bottom: 1px solid var(--line); }
.tabs > * { text-align: left; padding: 13px 18px 11px; border-bottom: 2px solid transparent; display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.need { padding: 20px 18px; display: flex; flex-wrap: wrap; align-items: center; gap: 12px; } .need p { flex: 1 1 280px; margin: 0; font-size: 14px; } .need b { display: block; font-weight: 600; } .need span { color: var(--mute); }
.note { font-size: 12px; line-height: 1.4; color: var(--mute); } .note:empty { display: none; }
.tabs b { font-size: 14px; font-weight: 600; } .tabs span { font-size: 12px; color: var(--mute); }
.tabs button[aria-selected=true] { background: color-mix(in srgb, var(--fg) 5%, transparent); border-bottom-color: var(--accent); } .tabs button[aria-selected=true] b { color: var(--accent); }
.cols { display: flex; } .left { flex: 1; min-width: 0; padding: 18px; display: flex; flex-direction: column; gap: 14px; border-right: 1px solid var(--line); } .right { width: 390px; flex: none; padding: 18px; display: flex; flex-direction: column; gap: 14px; }
.f { display: flex; flex-direction: column; gap: 7px; min-width: 0; } .two { display: flex; gap: 12px; } .two > :first-child { flex: 1; } .two > :last-child { width: 130px; }
#ws { width: 100%; background: var(--deep); border: 1px solid var(--line); border-radius: 9px; padding: 0 10px; height: 36px; outline: none; color-scheme: light dark; } #ws:focus { border-color: var(--vscode-focusBorder); }
input, textarea { width: 100%; background: var(--deep); border: 1px solid var(--line); border-radius: 9px; padding: 0 12px; height: 36px; outline: none; color-scheme: light dark; }
textarea { height: 148px; resize: vertical; padding: 11px 14px; font-size: 14px; line-height: 1.5; border-radius: 10px; display: block; }
input:focus, textarea:focus { border-color: var(--vscode-focusBorder); } ::placeholder { color: var(--mute); opacity: .8; }
.bad input, .bad textarea { border-color: var(--err); }
.e { color: var(--err); font-size: 12px; line-height: 1.4; } .e:empty { display: none; }
.seg { display: flex; background: var(--deep); border: 1px solid var(--line); border-radius: 9px; padding: 3px; gap: 2px; }
.seg button { flex: 1; min-height: 28px; border-radius: 6px; font-weight: 500; padding: 0 8px; color: var(--mute); white-space: nowrap; }
.seg button:hover { color: var(--fg); } .seg button[aria-checked=true] { background: var(--on); color: var(--fg); }
.lr { display: flex; align-items: center; justify-content: space-between; }
.ag { min-width: 0; min-height: 52px; border-radius: 10px; border: 1px solid var(--line); background: var(--deep); display: flex; flex-wrap: wrap; align-items: center; gap: 8px 10px; padding: 8px 12px; }
.ag i { width: 28px; height: 28px; border-radius: 8px; font-style: normal; font-weight: 700; color: #111723; background: #C9A6FF; display: flex; align-items: center; justify-content: center; flex: none; } .ag i.claude { background: #FF7A59; } .ag i.codex { background: #7FB7FF; }
.ag span { flex: 1 1 130px; min-width: 0; display: flex; flex-direction: column; } .ag b { font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; } .ag small { font-size: 12px; color: var(--mute); }
.ag select { max-width: 100%; height: 32px; padding: 0 8px; border: 0; border-radius: 8px; background: var(--on); color: var(--fg); color-scheme: light dark; cursor: pointer; } .ag option { background: var(--vscode-dropdown-background, var(--bg)); color: var(--vscode-dropdown-foreground, var(--fg)); }
.sw { width: 28px; height: 28px; border-radius: 7px; color: var(--mute); display: flex; align-items: center; justify-content: center; flex: none; } .sw:hover { color: var(--fg); }
.plan { border-top: 1px solid var(--line); padding: 16px 18px; display: flex; flex-wrap: wrap; gap: 16px 22px; align-items: flex-end; } .plan .seg button { padding: 0 12px; } .plan input { width: 130px; }
.dys { display: flex; gap: 4px; } .dys button { min-width: 38px; height: 36px; padding: 0 8px; border-radius: 8px; border: 1px solid var(--line); font-weight: 600; color: var(--mute); } .dys button[aria-checked=true] { background: var(--accent); border-color: var(--accent); color: var(--accentfg); }
.sk { display: flex; flex-direction: column; gap: 6px; } .sk label { display: flex; gap: 8px; align-items: center; cursor: pointer; } .sk input { width: 15px; height: 15px; accent-color: var(--accent); }
.nx { flex-basis: 100%; color: var(--mute); }
.foot { border-top: 1px solid var(--line); padding: 14px 18px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px; } .foot .nm { width: 260px; } .foot .gap { flex: 1; }
.b { height: 36px; padding: 0 14px; border-radius: 9px; border: 1px solid var(--line); font-weight: 500; } .b:hover { background: color-mix(in srgb, var(--fg) 6%, transparent); } .b.pri { background: var(--accent); border-color: var(--accent); color: var(--accentfg); font-weight: 600; padding: 0 18px; } .b.pri:hover { filter: brightness(1.08); } .b:disabled { opacity: .55; cursor: default; } .b[aria-expanded=true] { background: var(--on); }
@media (max-width: 860px) { .cols { flex-direction: column; } .left { border-right: 0; border-bottom: 1px solid var(--line); } .right { width: auto; } .foot .nm { width: 100%; } }
</style></head><body><main>
<h1>${esc(t.title)}</h1>
${cards ? `<section><span class="l">${esc(t.saved)}</span><div class="cards">${cards}</div></section>` : ''}
<section><span class="l">${esc(t.newRoom)}</span>
${!data.agents.length ? `<div class="box"><div class="tabs">${what(t.coding, t.codingSub)}${what(t.audit, t.auditSub)}${what(t.review, t.reviewSub)}</div><div class="need"><p><b>${esc(t.needOne)}</b><span>${esc(t.needOneSub)}</span></p><button type="button" class="b pri" id="connect">${esc(t.connect)}</button></div></div>` : `<form class="box" novalidate>
<div class="tabs" role="tablist">${kind('coding', t.coding, t.codingSub)}${kind('audit', t.audit, t.auditSub)}${kind('review', t.review, t.reviewSub)}</div>
<div class="cols"><div class="left">
<label class="f" data-err="brief focus reviewPrompt"><span class="l" id="taskl"></span><textarea id="task" spellcheck="false"></textarea><span class="e"></span></label>
<label class="f" data-for="review" data-err="reviewSource"><span class="l">${esc(t.source)}</span><input data-in="reviewSource" placeholder="${esc(t.sourceHint)}" autocomplete="off" spellcheck="false"><span class="e"></span></label>
<div class="two"><div class="f" data-err="repo noRepo workspace"><label class="l" for="ws">${esc(t.repo)}</label><select id="ws"></select><input data-in="repo" id="wsother" placeholder="${esc(t.repoHint)}" aria-label="${esc(t.repoHint)}" autocomplete="off" autocapitalize="none" spellcheck="false"><span class="e"></span></div><label class="f" data-for="coding audit" data-err="base"><span class="l">${esc(t.branch)}</span><input data-in="base" autocomplete="off" spellcheck="false"><span class="e"></span></label></div>
<div class="f" data-err="first second"><div class="lr"><span class="l">${esc(t.agents)}</span><button type="button" class="sw" id="swap" title="${esc(t.swap)}" aria-label="${esc(t.swap)}"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M5.5 13V3.5M3 6l2.5-2.5L8 6M10.5 3v9.5M8 10l2.5 2.5L13 10"/></svg></button></div>${agent('first')}${agent('second')}<span class="note" id="same"></span><span class="e"></span></div>
</div><div class="right">
${segment('plan', t.plan, 'coding', [['none', t.planNone], ['approve', t.planApprove]])}
${segment('verify', t.end, 'coding', [['yes', t.verifyYes], ['no', t.verifyNo]])}
<div class="f" data-for="coding" data-err="land">${segment('land', t.land, 'coding', [['base', t.landBase], ['pr', t.landPr]])}<span class="note" id="landsub"></span><span class="e"></span></div>
${segment('auditors', t.who, 'audit', [['both', t.both], ['A', t.onlyLead]])}
${segment('after', t.after, 'audit', [['doc', t.afterDoc], ['approve', t.afterAsk], ['fix', t.afterFix]])}
${segment('level', t.levels, 'audit', [['P0', 'P0'], ['P1', 'P0–P1'], ['P2', 'P0–P2'], ['P3', t.all]])}
${segment('scope', t.scope, 'audit', [['all', t.scopeAll], ['since', t.scopeSince]])}
<label class="f" data-for="audit" data-row="since" data-err="since"><input data-in="since" placeholder="${esc(t.sinceHint)}" aria-label="${esc(t.sinceHint)}" autocomplete="off" spellcheck="false"><span class="e"></span></label>
${segment('strict', t.strict, 'review', [['all', t.strictAll], ['major', t.strictMajor], ['critical', t.strictCritical]])}
<label class="f" data-for="coding audit" data-row="test"><span class="l">${esc(t.test)}</span><input data-in="test" placeholder="npm test" autocomplete="off" spellcheck="false"></label>
</div></div>
<div class="plan" id="plan" hidden data-err="schedule days date time">
<div class="f"><span class="l">${esc(t.schedule)}</span><div class="seg" role="radiogroup" aria-label="${esc(t.schedule)}" data-name="schedule">${[['none', t.none], ['once', t.once], ['daily', t.daily], ['days', t.days]].map(([v, x]) => `<button type="button" role="radio" data-v="${v}">${esc(x)}</button>`).join('')}</div></div>
<div class="f" data-at="days"><div class="dys">${t.dayNames.map((d, i) => `<button type="button" role="checkbox" data-day="${i}">${esc(d)}</button>`).join('')}</div></div>
<label class="f" data-at="once"><span class="l">${esc(t.date)}</span><input type="date" data-in="date"></label>
<label class="f" data-at="once daily days"><span class="l">${esc(t.time)}</span><input type="time" data-in="time"></label>
<div class="f" data-at="once daily days"><span class="l">${esc(t.skip)}</span><div class="sk"><label><input type="checkbox" data-skip="quota">${esc(t.skipQuota)}</label><label data-for="coding audit"><input type="checkbox" data-skip="same">${esc(t.skipSame)}</label></div></div>
<span class="nx" id="next"></span><span class="e"></span></div>
<div class="foot" data-err="*">${data.saving ? `<label class="nm" data-err="saveName"><input data-in="saveName" placeholder="${esc(t.name)}" aria-label="${esc(t.name)}" autocomplete="off" spellcheck="false"></label><button type="button" class="b" id="sched" aria-expanded="false"></button>` : ''}<span class="e"></span><span class="gap"></span>${data.saving ? `<button type="button" class="b" id="save">${esc(t.save)}</button>` : ''}<button type="submit" class="b pri" id="go">${esc(t.startRoom)}</button></div>
</form>`}</section></main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const D = ${json(data)}, T = ${json(t)};
${CLIENT}
vscode.postMessage({ type: 'ready' });
</script></body></html>`;
}

/** The page's own script. `v` holds every choice; a kind's fields are built from it on submit. */
const CLIENT = `
document.addEventListener('click', e => {
	const act = e.target.closest('[data-act]');
	if (!act) { return; }
	if (act.dataset.act === 'run') { act.disabled = true; }
	vscode.postMessage({ type: 'row', id: act.closest('.card').dataset.id, act: act.dataset.act });
});
document.getElementById('connect')?.addEventListener('click', () => vscode.postMessage({ type: 'connect' }));
const form = document.querySelector('form');
if (form) {
	const $ = s => form.querySelector(s), $$ = s => [...form.querySelectorAll(s)];
	const d = D.values;
	const v = {
		type: d.type || 'coding', first: d.first || D.agents[0].id, second: d.second || (D.agents[1] || D.agents[0]).id, firstModel: d.firstModel || '', secondModel: d.secondModel || '', land: d.land || 'base',
		task: d.brief || d.focus || d.reviewPrompt || '', reviewSource: d.reviewSource || '', repo: d.repo || d.workspace || '', other: false, base: d.base || 'main',
		plan: d.plan || 'none', verify: d.verify || 'yes', auditors: d.auditors === 'A' || d.auditors === 'B' ? 'A' : 'both',
		after: !d.goal || d.goal === 'doc' ? 'doc' : d.goal === 'approve' ? 'approve' : 'fix', level: /^P/.test(d.goal || '') ? d.goal : 'P1',
		scope: d.since ? 'since' : 'all', since: d.since || '', strict: d.strict || 'all', test: d.codeTest || d.auditTest || '',
		saveName: d.saveName || '', schedule: d.schedule || 'none', days: d.days || '0', date: d.date || '', time: d.time || '06:30', skip: d.skip === undefined ? 'quota,same' : d.skip,
	};
	const swap = () => { [v.first, v.second, v.firstModel, v.secondModel] = [v.second, v.first, v.secondModel, v.firstModel]; };
	// The page's first agent always leads; a template saved the other way round shows the same with the two swapped.
	if ((v.type === 'coding' && d.coordinator === 'B') || (v.type === 'audit' && (d.lead === 'B' || d.auditors === 'B')) || (v.type === 'review' && d.reviewer === 'B')) { swap(); }
	const short = r => { const m = (r.endsWith('.git') ? r.slice(0, -4) : r).split('/').filter(Boolean); return (r.includes('github.com') ? 'GitHub · ' : '') + m.slice(-2).join('/'); };
	const known = [...new Set([...(v.repo ? [v.repo] : []), ...D.repos])];
	v.other = !known.length;
	const spaces = () => {
		const ws = $('#ws'), none = v.type === 'review';
		const list = [...(none ? [['', T.repoNone]] : []), ...known.map(r => [r, short(r)]), ['?', T.repoOther]];
		ws.replaceChildren(...list.map(([value, label]) => { const o = document.createElement('option'); o.value = value; o.textContent = label; o.title = value; return o; }));
		ws.hidden = !known.length;
		ws.value = v.other ? '?' : v.repo;
		if (ws.selectedIndex < 0) { v.repo = known[0] || ''; ws.value = v.repo; }
		$('#wsother').hidden = !v.other;
	};
	const roles = { coding: [T.coordinates, T.works], audit: [T.leads, T.audits], review: [T.reviews, T.fixes] };
	const tasks = { coding: [T.task, T.taskHint], audit: [T.focus, T.focusHint], review: [T.check, T.checkHint] };
	const next = () => {
		const [hh, mm] = v.time.split(':').map(Number);
		if (Number.isNaN(hh) || Number.isNaN(mm)) { return undefined; }
		const now = new Date();
		if (v.schedule === 'once') { const at = new Date(v.date + 'T' + v.time); return at > now ? at : undefined; }
		const days = v.schedule === 'days' ? v.days.split(',') : ['0', '1', '2', '3', '4', '5', '6'];
		for (let i = 0; i < 8; i++) {
			const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, hh, mm);
			if (at > now && days.includes(String((at.getDay() + 6) % 7))) { return at; }
		}
		return undefined;
	};
	const draw = () => {
		for (const b of $$('[data-type]')) { b.setAttribute('aria-selected', String(b.dataset.type === v.type)); }
		for (const el of $$('[data-for]')) { el.hidden = !el.dataset.for.split(' ').includes(v.type); }
		if (v.type === 'audit') {
			$('[data-row=level]').hidden = v.after !== 'fix';
			$('[data-row=since]').hidden = v.scope !== 'since';
			$('[data-row=test]').hidden = v.after === 'doc';
		}
		spaces();
		for (const s of $$('.seg')) { for (const b of s.children) { b.setAttribute('aria-checked', String(v[s.dataset.name] === b.dataset.v)); } }
		$('#taskl').textContent = tasks[v.type][0];
		$('#task').placeholder = tasks[v.type][1];
		['first', 'second'].forEach((slot, i) => {
			const a = D.agents.find(x => x.id === v[slot]) || D.agents[i] || D.agents[0];
			v[slot] = a.id;
			const kind = a.id.split('@')[0], letter = $('[data-letter=' + slot + ']'), models = $('select[data-in=' + slot + 'Model]'), list = a.models || [];
			letter.className = kind;
			letter.textContent = kind === 'codex' ? 'X' : a.name.charAt(0).toUpperCase();
			$('[data-name=' + slot + ']').textContent = i && v.first === a.id ? a.name.replace(/( · |$)/, ' 2$1') : a.name;
			$('[data-role=' + slot + ']').textContent = v.type === 'audit' && v.auditors === 'A' && i ? T.standsBy : roles[v.type][i];
			$('select[data-in=' + slot + ']').value = a.id;
			// A model the agent does not list any more is still what the template was saved with.
			const known = list.some(m => m.id === v[slot + 'Model']) || !v[slot + 'Model'] ? list : [...list, { id: v[slot + 'Model'], label: v[slot + 'Model'] }];
			models.hidden = !known.length;
			models.replaceChildren(...[{ id: '', label: T.defaultModel }, ...known].map(m => { const o = document.createElement('option'); o.value = m.id; o.textContent = m.label; return o; }));
			models.value = v[slot + 'Model'];
		});
		$('#same').textContent = v.first === v.second ? T.sameQuota.replace('{0}', D.agents.find(x => x.id === v.first).name) : '';
		const base = v.base || 'main';
		$('[data-name=land] [data-v=base]').textContent = T.landBase.replace('{0}', base);
		$('#landsub').textContent = (v.land === 'pr' ? T.landPrSub : T.landBaseSub).replace('{0}', base);
		const at = v.schedule === 'none' ? undefined : next();
		if (D.saving) {
			for (const el of $$('[data-at]')) { el.hidden = !el.dataset.at.split(' ').includes(v.schedule); }
			for (const b of $$('[data-day]')) { b.setAttribute('aria-checked', String(v.days.split(',').includes(b.dataset.day))); }
			for (const c of $$('[data-skip]')) { c.checked = v.skip.split(',').includes(c.dataset.skip); }
			const when = at ? at.toLocaleString([], { weekday: 'long', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
			$('#next').textContent = when ? T.next.replace('{0}', when) : '';
			$('#sched').textContent = T.schedule + ': ' + (v.schedule === 'none' ? T.none : when || T[v.schedule]) + ' ' + ($('#plan').hidden ? '▾' : '▴');
			$('#sched').setAttribute('aria-expanded', String(!$('#plan').hidden));
			$('#save').hidden = !v.saveName.trim();
			$('#go').textContent = v.saveName.trim() ? T.saveStart : T.startRoom;
		}
	};
	const clear = () => { for (const e of $$('.e')) { e.textContent = ''; } for (const b of $$('.bad')) { b.classList.remove('bad'); } };
	const fail = (field, message) => {
		clear();
		const box = field && $$('[data-err]').find(x => x.dataset.err.split(' ').includes(field));
		if (box && box.id === 'plan') { box.hidden = false; }
		if (box) { box.classList.add('bad'); }
		((box && box.querySelector('.e')) || $('.foot > .e')).textContent = message || '';
		const input = box && box.querySelector('input, textarea, select');
		if (input) { input.focus(); }
		busy(false); draw();
	};
	const busy = on => { for (const b of $$('.foot .b')) { b.disabled = on; } if (on) { $('#go').textContent = T.working; } };
	const values = () => {
		const out = { type: v.type, first: v.first, second: v.second, firstModel: v.firstModel, secondModel: v.secondModel };
		if (v.type === 'coding') { Object.assign(out, { repo: v.repo, base: v.base, brief: v.task, coordinator: 'A', plan: v.plan, codeTest: v.test, verify: v.verify, land: v.land }); }
		if (v.type === 'audit') { Object.assign(out, { repo: v.repo, base: v.base, auditors: v.auditors, lead: 'A', since: v.scope === 'since' ? v.since : '', focus: v.task.split(String.fromCharCode(10)).join(' '), goal: v.after === 'fix' ? v.level : v.after, auditTest: v.after === 'doc' ? '' : v.test }); }
		if (v.type === 'review') { Object.assign(out, { reviewPrompt: v.task, reviewSource: v.reviewSource, reviewer: 'A', strict: v.strict, workspace: v.repo }); }
		if (D.saving) { Object.assign(out, { saveName: v.saveName, schedule: v.schedule, days: v.days, date: v.date, time: v.time, skip: v.skip, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }); }
		return out;
	};
	const send = only => { clear(); busy(true); vscode.postMessage({ type: 'form', form: 'template', values: { ...values(), ...(only ? { saveOnly: '1' } : {}) } }); };
	form.addEventListener('click', e => {
		const type = e.target.closest('[data-type]'), seg = e.target.closest('.seg button'), day = e.target.closest('[data-day]');
		if (type) { v.type = type.dataset.type; clear(); }
		else if (seg) { v[seg.parentElement.dataset.name] = seg.dataset.v; }
		else if (day) { const s = new Set(v.days.split(',').filter(Boolean)); s.has(day.dataset.day) ? s.delete(day.dataset.day) : s.add(day.dataset.day); v.days = [...s].sort().join(','); }
		else if (e.target.closest('#swap')) { swap(); }
		else if (e.target.closest('#sched')) { $('#plan').hidden = !$('#plan').hidden; }
		else if (e.target.closest('#save')) { send(true); return; }
		else { return; }
		draw();
	});
	form.addEventListener('input', e => {
		const el = e.target;
		if (el.id === 'task') { v.task = el.value; }
		else if (el.id === 'ws') { v.other = el.value === '?'; v.repo = v.other ? '' : el.value; if (v.other) { $('#wsother').value = ''; draw(); $('#wsother').focus(); } }
		else if (el.dataset.skip) { v.skip = $$('[data-skip]').filter(c => c.checked).map(c => c.dataset.skip).join(','); }
		else if (el.dataset.in === 'first' || el.dataset.in === 'second') {
			// Another agent has other models; the same one may stand in both places.
			v[el.dataset.in + 'Model'] = '';
			v[el.dataset.in] = el.value;
		} else if (el.dataset.in) { v[el.dataset.in] = el.value; }
		const bad = el.closest('.bad');
		if (bad) { bad.classList.remove('bad'); const x = bad.querySelector('.e'); if (x) { x.textContent = ''; } }
		draw();
	});
	form.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'task' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); } });
	form.addEventListener('submit', e => { e.preventDefault(); if (!$('#go').disabled) { send(false); } });
	window.addEventListener('message', e => { if (e.data.type === 'formError') { fail(e.data.field, e.data.message); } });
	$('#task').value = v.task;
	for (const i of $$('input[data-in]')) { i.value = v[i.dataset.in]; }
	if (D.saving && v.schedule !== 'none') { $('#plan').hidden = false; }
	draw();
	$('#task').focus({ preventScroll: true });
}
window.addEventListener('message', e => { if (e.data.type === 'rowDone') { for (const b of document.querySelectorAll('.play')) { b.disabled = false; } } });
`;
