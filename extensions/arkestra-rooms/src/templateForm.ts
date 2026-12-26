/*---------------------------------------------------------------------------------------------
 *  Arkestra. The templates page (Templates in the left bar, /template, a board's "coding room"):
 *  the saved templates and a new room from one. templatePage draws it; here its answers are
 *  checked (templateSpec), a room starts, a template is saved, started or deleted.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { AgentChoices, AgentRegistry } from './agent';
import { modelName } from './choice';
import { FormRequests } from './pageForm';
import { templatePage, type TemplatePageStrings } from './templatePage';
import { firstId } from './secondSelf';
import { git, githubRepo, pullRequestProblem, repoRoot } from './templates/gitio';
import type { TemplateType } from './templates/types';
import { nextRun, scheduleOf, type Setup } from './templates/schedule';
import { templateFormSpec, templateRequest, type TemplateContext, type TemplateFormStrings, type TemplateRequest } from './templateSpec';
import { FONT_ROOT, pageFonts } from './webviewFonts';

export type { TemplateRequest } from './templateSpec';

const VIEW_TYPE = 'arkestra.templateRoom';
/** A scheduled run is skipped from this much used quota, when the user asked for that. */
const QUOTA_LIMIT = 80;
/** The page does not wait longer than this for an agent's list of models. */
const MODELS_MS = 4_000;

/** The saved setups, which the room engine keeps and starts on their schedule. */
export interface SetupsApi {
	/** The workspaces the threads and saved templates already work in. */
	repos(): Promise<readonly string[]>;
	/** Opens and starts a room without saving its setup. */
	open(request: TemplateRequest, project: string | undefined): Promise<void>;
	list(): Promise<readonly Setup[]>;
	save(setup: Omit<Setup, 'createdAt'>): Promise<void>;
	remove(id: string): Promise<void>;
	/** Starts it now and opens its thread. */
	run(id: string): Promise<void>;
}

function strings(): TemplateFormStrings {
	return {
		formTitle: vscode.l10n.t('New room from a template'),
		intro: vscode.l10n.t('Two agents work on one task together; the room hands the work between them until it is done.'),
		start: vscode.l10n.t('Start the room'),
		cancel: vscode.l10n.t('Cancel'),
		type: vscode.l10n.t('What kind of room'),
		coding: vscode.l10n.t('Coding'), codingDetail: vscode.l10n.t('The coordinator splits the brief into slices; both agents work in parallel on their own branches, and the coordinator merges.'),
		audit: vscode.l10n.t('Code audit'), auditDetail: vscode.l10n.t('A complete audit of the repository with evidence, by one agent or by both independently and merged; fixes optional.'),
		review: vscode.l10n.t('Brief check'), reviewDetail: vscode.l10n.t('One agent reviews a document (a brief), the other fixes it, round after round, until the reviewer says PASS.'),
		first: vscode.l10n.t('First agent'), second: vscode.l10n.t('Second agent'),
		noAgent: vscode.l10n.t('Pick an agent that is ready.'),
		reviewPrompt: vscode.l10n.t('What should be checked, and against what?'),
		reviewSource: vscode.l10n.t('The document'),
		reviewSourceHint: vscode.l10n.t('A file path, or a GitHub file, issue or PR link. Empty: the task names it, or the fixer writes it.'),
		reviewer: vscode.l10n.t('Who reviews?'), firstReviews: vscode.l10n.t('{@first} reviews, {@second} fixes'), secondReviews: vscode.l10n.t('{@second} reviews, {@first} fixes'),
		strict: vscode.l10n.t('What blocks a PASS?'), strictAll: vscode.l10n.t('Every open finding'), strictMajor: vscode.l10n.t('Only P0 and P1 findings'), strictCritical: vscode.l10n.t('Only P0 findings'),
		base: vscode.l10n.t('Base branch'),
		repo: vscode.l10n.t('Repository'), repoHint: vscode.l10n.t('A folder on this machine, or a GitHub link: Arkestra clones it.'),
		noRepo: vscode.l10n.t('Give a folder’s full path or a GitHub link.'),
		brief: vscode.l10n.t('The brief'),
		briefHint: vscode.l10n.t('Text, or an issue or PR link, #123 or a task number on the first line (the agents read it themselves).'),
		coordinator: vscode.l10n.t('Who coordinates?'), firstCoordinates: vscode.l10n.t('The first agent coordinates'), secondCoordinates: vscode.l10n.t('The second agent coordinates'),
		plan: vscode.l10n.t('Slice plan'), planNone: vscode.l10n.t('Start at once'), planApprove: vscode.l10n.t('The slice plan waits for my approval'),
		codeTest: vscode.l10n.t('Test command run at the end'), testHint: vscode.l10n.t('Empty: none.'),
		verify: vscode.l10n.t('At the end'), verifyYes: vscode.l10n.t('The other agent verifies the whole change'), verifyNo: vscode.l10n.t('No verification'),
		land: vscode.l10n.t('Where does the finished work go?'), landBase: vscode.l10n.t('Into the base branch'), landPr: vscode.l10n.t('Into a pull request'),
		auditors: vscode.l10n.t('Who audits?'), auditorsBoth: vscode.l10n.t('Both ({@first} and {@second}), independently, then merged'), auditorsFirst: vscode.l10n.t('Only {@first}'), auditorsSecond: vscode.l10n.t('Only {@second}'),
		lead: vscode.l10n.t('Who leads (merges, then fixes)?'), leadFirst: vscode.l10n.t('The first agent'), leadSecond: vscode.l10n.t('The second agent'),
		since: vscode.l10n.t('Scope: changes since a branch, tag or commit'), sinceHint: vscode.l10n.t('Empty: the whole repository.'),
		focus: vscode.l10n.t('Focus (optional)'),
		goal: vscode.l10n.t('After the audit'), goalDoc: vscode.l10n.t('Audit document only'), goalApprove: vscode.l10n.t('Fixes after my approval'),
		goalP0: vscode.l10n.t('Fix P0 at once'), goalP1: vscode.l10n.t('Fix P0–P1 at once'), goalP2: vscode.l10n.t('Fix P0–P2 at once'), goalP3: vscode.l10n.t('Fix everything at once'),
		auditTest: vscode.l10n.t('Test command run at the end of the fix'),
		reviewTitle: vscode.l10n.t('Brief check · {0}'), codingTitle: vscode.l10n.t('Coding · {0}'), auditTitle: vscode.l10n.t('Code audit · {0}'), sinceTitle: vscode.l10n.t('since {0}'),
	};
}

function pageStrings(): TemplatePageStrings {
	return {
		title: vscode.l10n.t('Templates'), saved: vscode.l10n.t('Saved templates'), start: vscode.l10n.t('Start'), remove: vscode.l10n.t('Delete'), edit: vscode.l10n.t('Open in the form'),
		newRoom: vscode.l10n.t('New room'), needOne: vscode.l10n.t('Connect an agent first'), needOneSub: vscode.l10n.t('One is enough, for example Claude Code or Codex.'), connect: vscode.l10n.t('Connect an agent'),
		model: vscode.l10n.t('Model'), defaultModel: vscode.l10n.t('Default model'), sameQuota: vscode.l10n.t('Both work from the same {0} quota.', '{0}'),
		land: vscode.l10n.t('Where does the finished work go?'), landBase: vscode.l10n.t('Into {0}', '{0}'), landPr: vscode.l10n.t('Pull request'),
		landBaseSub: vscode.l10n.t('The finished, checked work goes straight into {0}.', '{0}'), landPrSub: vscode.l10n.t('{0} does not change. It uses your GitHub sign-in (gh).', '{0}'),
		coding: vscode.l10n.t('Coding'), codingSub: vscode.l10n.t('Two in parallel, each on its own branch'),
		audit: vscode.l10n.t('Code audit'), auditSub: vscode.l10n.t('With evidence, fixes if you want'),
		review: vscode.l10n.t('Brief check'), reviewSub: vscode.l10n.t('One reviews, the other fixes'),
		task: vscode.l10n.t('What is the task?'), taskHint: vscode.l10n.t('Text, or an issue or PR link, #123'),
		focus: vscode.l10n.t('What should they focus on? (optional)'), focusHint: vscode.l10n.t('Empty: the whole repository'),
		check: vscode.l10n.t('What should be checked, and against what?'), checkHint: vscode.l10n.t('The brief itself, or what to look for in the document below'),
		source: vscode.l10n.t('The document (optional)'), sourceHint: vscode.l10n.t('A file path, or a GitHub file, issue or PR link'),
		repo: vscode.l10n.t('Workspace'), repoHint: vscode.l10n.t('A folder’s full path, or a GitHub link'), repoOther: vscode.l10n.t('Another folder or a GitHub link…'), repoNone: vscode.l10n.t('None'), branch: vscode.l10n.t('Branch'),
		agents: vscode.l10n.t('Agents'), swap: vscode.l10n.t('Swap the roles'),
		coordinates: vscode.l10n.t('coordinates and merges'), works: vscode.l10n.t('works on slices'), leads: vscode.l10n.t('leads the audit'), audits: vscode.l10n.t('audits on its own'), standsBy: vscode.l10n.t('helps with the fixes'), reviews: vscode.l10n.t('reviews'), fixes: vscode.l10n.t('fixes'),
		plan: vscode.l10n.t('Slice plan'), planNone: vscode.l10n.t('Starts at once'), planApprove: vscode.l10n.t('I approve it first'),
		end: vscode.l10n.t('At the end'), verifyYes: vscode.l10n.t('The other verifies'), verifyNo: vscode.l10n.t('No verification'),
		who: vscode.l10n.t('Who audits?'), both: vscode.l10n.t('Both'), onlyLead: vscode.l10n.t('Only the lead'),
		after: vscode.l10n.t('After the audit'), afterDoc: vscode.l10n.t('Document'), afterAsk: vscode.l10n.t('Asks me'), afterFix: vscode.l10n.t('Fixes too'),
		levels: vscode.l10n.t('What should it fix?'), all: vscode.l10n.t('Everything'),
		scope: vscode.l10n.t('Scope'), scopeAll: vscode.l10n.t('Whole repository'), scopeSince: vscode.l10n.t('Changes since'), sinceHint: vscode.l10n.t('A branch, tag or commit'),
		strict: vscode.l10n.t('What blocks a PASS?'), strictAll: vscode.l10n.t('Any finding'), strictMajor: vscode.l10n.t('P0 and P1'), strictCritical: vscode.l10n.t('Only P0'),
		test: vscode.l10n.t('Test command at the end (optional)'),
		name: vscode.l10n.t('A name, to keep it as a template'), schedule: vscode.l10n.t('Schedule'), none: vscode.l10n.t('none'), once: vscode.l10n.t('once'), daily: vscode.l10n.t('daily'), days: vscode.l10n.t('on days'),
		dayNames: [vscode.l10n.t('Mon'), vscode.l10n.t('Tue'), vscode.l10n.t('Wed'), vscode.l10n.t('Thu'), vscode.l10n.t('Fri'), vscode.l10n.t('Sat'), vscode.l10n.t('Sun')],
		time: vscode.l10n.t('Time'), date: vscode.l10n.t('Date'),
		skip: vscode.l10n.t('Skip it when'), skipQuota: vscode.l10n.t('more than {0}% of an agent\'s quota is used', QUOTA_LIMIT), skipSame: vscode.l10n.t('there is no new commit since the last run'), next: vscode.l10n.t('Next start: {0}', '{0}'),
		save: vscode.l10n.t('Save'), startRoom: vscode.l10n.t('Start the room'), saveStart: vscode.l10n.t('Save and start'), working: vscode.l10n.t('Working…'),
	};
}

/** The template page: one at a time; opening it again shows it with the new preset. */
export class TemplateFormPage implements vscode.Disposable {
	private panel: vscode.WebviewPanel | undefined;
	private forms: FormRequests | undefined;

	constructor(private readonly registry: AgentRegistry, private readonly start: (req: TemplateRequest) => Promise<void>, private readonly setups?: SetupsApi, private readonly models?: (agentId: string) => Promise<AgentChoices | undefined>) { }

	dispose(): void {
		this.panel?.dispose();
	}

	async open(preset?: readonly string[], task?: { type?: TemplateType; brief?: string }, editing?: Setup): Promise<void> {
		const saved = await this.setups?.list().catch(() => []) ?? [];
		const ctx: TemplateContext = { ...await this.context(preset, task), ...(this.setups ? { saving: true, repos: await this.setups.repos().catch(() => []) } : {}) };
		const t = strings();
		if (!this.panel) {
			this.panel = vscode.window.createWebviewPanel(VIEW_TYPE, vscode.l10n.t('Templates'), vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [FONT_ROOT] });
			this.panel.iconPath = new vscode.ThemeIcon('organization');
			const panel = this.panel;
			const forms = new FormRequests(message => void panel.webview.postMessage(message), vscode.l10n.t('Required'));
			this.forms = forms;
			panel.webview.onDidReceiveMessage(message => void (message?.type === 'connect' ? vscode.commands.executeCommand('arkestra.rooms.newChat') : message?.type === 'row' ? this.row(String(message.id), String(message.act)) : forms.receive(message)));
			panel.onDidDispose(() => {
				forms.cancelAll();
				if (this.panel === panel) {
					this.panel = undefined;
					this.forms = undefined;
				}
			});
		} else {
			this.panel.reveal();
		}
		const panel = this.panel;
		const spec = templateFormSpec(ctx, t);
		const two = [...new Set([...(ctx.preset ?? []).map(firstId).filter(id => ctx.agents.some(a => a.id === id)), ...ctx.agents.map(a => a.id)])];
		panel.webview.html = templatePage({
			nonce: randomBytes(16).toString('base64'),
			fonts: pageFonts(panel.webview),
			t: pageStrings(),
			data: {
				agents: ctx.agents, repos: ctx.repos ?? [], saving: !!this.setups,
				setups: saved.map(s => ({ id: s.id, name: s.name, what: [kindName(s.request.type), repoName(s)].filter(Boolean).join(' · '), when: setupLine(s), timed: !!s.schedule && nextRun(s.schedule, Date.now()) !== null })),
				...(editing ? { editing: editing.id } : {}),
				values: editing?.values ? { ...chosenModels(editing), ...editing.values } : {
					type: ctx.task?.type ?? 'coding', ...(two[0] ? { first: two[0] } : {}), ...(two[1] ?? two[0] ? { second: two[1] ?? two[0] } : {}),
					...(ctx.repo ? { repo: ctx.repo, base: ctx.branch || 'main' } : ctx.repos?.length ? { repo: ctx.repos[0] } : {}), ...(ctx.task?.brief ? { brief: ctx.task.brief } : {}),
				},
			},
		});
		if (!ctx.agents.length) {
			return;
		}
		const values = await this.forms!.open(spec, async v => {
			const req = templateRequest(v, ctx, t);
			if ('message' in req) {
				return req;
			}
			const name = (v.saveName ?? '').trim();
			const schedule = scheduleOf(v);
			if (schedule && 'field' in schedule) {
				return { field: schedule.field, message: vscode.l10n.t('Required') };
			}
			if (schedule && !name) {
				return { field: 'saveName', message: vscode.l10n.t('A scheduled room needs a name.') };
			}
			const problem = req.code?.land === 'pr' ? await pullRequestProblem(req.code.repo) : undefined;
			if (problem) {
				return { field: 'land', message: problem };
			}
			try {
				if (name && this.setups) {
					const id = editing?.id ?? randomBytes(6).toString('hex');
					const skip = (v.skip ?? '').split(',');
					const { saveOnly, ...values } = v;
					const project = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
					await this.setups.save({ id, name, request: req, values, ...(editing?.choices ? { choices: withEfforts(req.choices, editing.choices) } : {}), ...(project ? { project } : {}), ...(schedule ? { schedule, ...(skip.includes('quota') ? { quotaLimit: QUOTA_LIMIT } : {}), ...(skip.includes('same') ? { onlyNewCommits: true } : {}) } : {}) });
					if (!saveOnly) {
						await this.setups.run(id);
					} else {
						setTimeout(() => void this.open(preset), 0);
					}
					return undefined;
				}
				await (this.setups ? this.setups.open(req, vscode.workspace.workspaceFolders?.[0]?.uri.fsPath) : this.start(req));
				return undefined;
			} catch (error) {
				return { message: vscode.l10n.t('The template room could not start: {0}', error instanceof Error ? error.message : String(error)) };
			}
		});
		// Started (the thread opened) or cancelled: the page has done its work. Only saved: it shows the list again.
		if (this.panel === panel && !values?.saveOnly && (values || !this.forms?.has(spec.id))) {
			panel.dispose();
		}
	}

	/** A saved template's row: open it in the form, start it, or delete it. */
	private async row(id: string, act: string): Promise<void> {
		const setup = (await this.setups!.list()).find(s => s.id === id);
		if (!setup) {
			return;
		}
		try {
			if (act === 'run') {
				await this.setups!.run(id);
				this.panel?.dispose();
			} else if (act === 'delete') {
				const yes = vscode.l10n.t('Delete');
				if (await vscode.window.showWarningMessage(vscode.l10n.t('Delete the saved template {0}? Its rooms stay.', setup.name), { modal: true }, yes) === yes) {
					await this.setups!.remove(id);
					await this.open();
				}
			} else {
				await this.open(undefined, undefined, setup);
			}
		} catch (error) {
			void this.panel?.webview.postMessage({ type: 'rowDone' });
			void vscode.window.showErrorMessage(vscode.l10n.t('The template room could not start: {0}', error instanceof Error ? error.message : String(error)));
		}
	}

	private async context(preset?: readonly string[], task?: { type?: TemplateType; brief?: string }): Promise<TemplateContext> {
		const ready = (await this.registry.inviteList()).filter(e => e.readiness.ready).map(e => ({ id: e.agent.id, name: e.agent.name }));
		const models = await Promise.all(ready.map(a => Promise.race([this.models?.(a.id).catch(() => undefined), new Promise<undefined>(done => setTimeout(() => done(undefined), MODELS_MS))])));
		const agents = ready.map((a, i) => ({ ...a, ...(models[i]?.models.length ? { models: models[i]!.models.map(m => ({ id: m.id, label: modelName(m.id, m.label) })) } : {}) }));
		const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		const repo = folder ? await repoRoot(folder).catch(() => undefined) : undefined;
		const branch = repo ? (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => ({ out: '' }))).out.trim() : '';
		return { agents, ...(preset ? { preset } : {}), ...(task ? { task } : {}), ...(repo ? { repo } : {}), ...(branch && branch !== 'HEAD' ? { branch } : {}) };
	}
}

/** The models a saved template starts its two agents with, for a form that was saved before it asked for them. */
function chosenModels(s: Setup): Record<string, string> {
	const model = (role: 'A' | 'B') => s.choices?.[s.request.members[role].id]?.model ?? '';
	return { firstModel: model('A'), secondModel: model('B') };
}

/** The models the form says now, each with the effort the saved template had for that agent. */
function withEfforts(models: TemplateRequest['choices'], old: NonNullable<Setup['choices']>): NonNullable<Setup['choices']> {
	const out: Record<string, { model?: string; effort?: string }> = { ...models };
	for (const [id, { effort }] of Object.entries(old)) {
		if (effort) {
			out[id] = { ...out[id], effort };
		}
	}
	return out;
}

/** A saved template's line: when it starts next, and what its last scheduled start came to. */
function setupLine(s: Setup): string {
	const at = (ms: number, timeZone?: string) => new Date(ms).toLocaleString(vscode.env.language, { weekday: 'long', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) });
	const next = s.schedule ? nextRun(s.schedule, Math.max(s.lastRun?.slot ?? 0, Date.now())) : null;
	const zone = s.schedule?.timeZone;
	return [
		next ? vscode.l10n.t('next: {0}', at(next, zone)) : vscode.l10n.t('started by hand'),
		...(s.lastRun ? [s.lastRun.started ? vscode.l10n.t('last: {0}', at(s.lastRun.at, zone)) : vscode.l10n.t('last: skipped, {0}', s.lastRun.reason ?? '')] : []),
	].join(' · ');
}

function kindName(type: TemplateType): string {
	return type === 'review' ? vscode.l10n.t('Brief check') : type === 'audit' ? vscode.l10n.t('Code audit') : vscode.l10n.t('Coding');
}

/** `owner/name` of the template's repository, or its folder's last two parts. */
function repoName(s: Setup): string {
	const repo = s.request.code?.repo ?? s.request.workspace;
	return repo ? githubRepo(repo) ?? repo.split('/').slice(-2).join('/') : '';
}
