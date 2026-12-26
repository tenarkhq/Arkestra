/*---------------------------------------------------------------------------------------------
 *  Arkestra. The new-room form of the room templates as one page: the type, the two agents and
 *  what each type asks for, with the usual defaults; and the request built from what came back.
 *  No VS Code here, so it is testable; the texts come in already translated.
 *--------------------------------------------------------------------------------------------*/

import type { FormSpec } from './pageForm';
import { secondId, secondName } from './secondSelf';
import { githubRepo } from './templates/gitio';
import type { Role } from './templates/signals';
import { DEFAULT_MAX, type AuditState, type Member, type TemplateType } from './templates/types';

export interface TemplateRequest {
	readonly type: TemplateType;
	readonly members: Record<Role, Member>;
	readonly title: string;
	readonly max: number;
	/** The model each member (by id) starts with; none: its own default. */
	readonly choices?: Readonly<Record<string, { model?: string; effort?: string }>>;
	/** Where a review room works: a folder here, or a GitHub link; coding and audit rooms work in `code.repo`. */
	readonly workspace?: string;
	readonly review?: { reviewer: Role; prompt: string; source?: string; strict: 'all' | 'major' | 'critical' };
	readonly code?: { repo: string; base: string; coordinator: Role; prompt: string; issue?: string; plan: 'approve' | 'none'; test?: string; verify: boolean; land?: 'pr' };
	readonly audit?: Pick<AuditState, 'auditors' | 'lead' | 'since' | 'focus' | 'goal' | 'fix' | 'levels'>;
}

/** A brief that is a reference the agents read themselves: an issue or PR link, #123, or a task number. */
export function briefReference(text: string): { issue?: string; prompt: string } {
	const [first, ...rest] = text.trim().split('\n');
	const ref = first.trim();
	if (/^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+|#\d+|T\d+(·\d+)?)$/.test(ref)) {
		return { issue: ref, prompt: rest.join('\n').trim() };
	}
	return { prompt: text.trim() };
}

/** The form's words, already translated. */
export interface TemplateFormStrings {
	readonly formTitle: string;
	readonly intro: string;
	readonly start: string;
	readonly cancel: string;
	readonly type: string;
	readonly coding: string; readonly codingDetail: string;
	readonly audit: string; readonly auditDetail: string;
	readonly review: string; readonly reviewDetail: string;
	readonly first: string; readonly second: string;
	readonly noAgent: string;
	readonly reviewPrompt: string; readonly reviewSource: string; readonly reviewSourceHint: string;
	readonly reviewer: string; readonly firstReviews: string; readonly secondReviews: string;
	readonly strict: string; readonly strictAll: string; readonly strictMajor: string; readonly strictCritical: string;
	readonly base: string; readonly repo: string; readonly repoHint: string; readonly noRepo: string;
	readonly brief: string; readonly briefHint: string;
	readonly coordinator: string; readonly firstCoordinates: string; readonly secondCoordinates: string;
	readonly plan: string; readonly planNone: string; readonly planApprove: string;
	readonly land: string; readonly landBase: string; readonly landPr: string;
	readonly codeTest: string; readonly testHint: string;
	readonly verify: string; readonly verifyYes: string; readonly verifyNo: string;
	readonly auditors: string; readonly auditorsBoth: string; readonly auditorsFirst: string; readonly auditorsSecond: string;
	readonly lead: string; readonly leadFirst: string; readonly leadSecond: string;
	readonly since: string; readonly sinceHint: string;
	readonly focus: string;
	readonly goal: string; readonly goalDoc: string; readonly goalApprove: string; readonly goalP0: string; readonly goalP1: string; readonly goalP2: string; readonly goalP3: string;
	readonly auditTest: string;
	/** Titles of the new room: `{0}` is the brief's first line, the scope or the base branch. */
	readonly reviewTitle: string; readonly codingTitle: string; readonly auditTitle: string; readonly sinceTitle: string;
}

export interface TemplateContext {
	/** The ready agents, each with the models it offers. One is enough: it can take both roles. */
	readonly agents: readonly (Member & { readonly models?: readonly { readonly id: string; readonly label: string }[] })[];
	/** The agents of the thread used last: the first two come chosen. */
	readonly preset?: readonly string[];
	/** From a project view: the type and the task's link as the brief. */
	readonly task?: { readonly type?: TemplateType; readonly brief?: string };
	/** The workspace's git repository and its current branch: what the form offers first. */
	readonly repo?: string;
	/** The other repositories the threads already work in, offered while typing. */
	readonly repos?: readonly string[];
	readonly branch?: string;
	/** Setups can be saved and scheduled (the room engine keeps them). */
	readonly saving?: boolean;
}

const fill = (text: string, value: string) => text.replace('{0}', value);

/** The last part: a name keeps the setup, and a kept one can start by itself (scheduleOf reads the values). */
function saveFields(): FormSpec['fields'] {
	const options = (...values: string[]) => values.map(value => ({ value, label: value }));
	return [
		{ kind: 'text', id: 'saveName', label: '', optional: true },
		{ kind: 'choice', id: 'schedule', label: '', options: options('none', 'once', 'daily', 'days') },
		{ kind: 'many', id: 'days', label: '', options: options('0', '1', '2', '3', '4', '5', '6') },
		{ kind: 'text', id: 'date', label: '', optional: true },
		{ kind: 'text', id: 'time', label: '', optional: true },
		{ kind: 'text', id: 'timeZone', label: '', optional: true },
		{ kind: 'many', id: 'skip', label: '', options: options('quota', 'same') },
		{ kind: 'text', id: 'saveOnly', label: '', optional: true },
	];
}

/** The whole form: every type's fields, each shown only for its type (and for its choices). */
export function templateFormSpec(ctx: TemplateContext, t: TemplateFormStrings): FormSpec {
	const agents = ctx.agents.map(a => ({ value: a.id, label: a.name }));
	const first = ctx.preset?.[0] && ctx.agents.some(a => a.id === ctx.preset![0]) ? ctx.preset[0] : ctx.agents[0]?.id;
	const second = ctx.preset?.[1] && ctx.preset[1] !== first && ctx.agents.some(a => a.id === ctx.preset![1]) ? ctx.preset[1] : ctx.agents.find(a => a.id !== first)?.id ?? first;
	const review = { field: 'type', in: ['review'] };
	const code = { field: 'type', in: ['coding'] };
	const audit = { field: 'type', in: ['audit'] };
	const repo = { field: 'type', in: ['coding', 'audit'] };
	const brief = ctx.task?.brief ?? '';
	const spec: FormSpec = {
		id: 'template',
		title: t.formTitle,
		intro: t.intro,
		submit: t.start,
		cancel: t.cancel,
		fields: [
			{
				kind: 'choice', id: 'type', label: t.type, value: ctx.task?.type ?? 'coding', options: [
					{ value: 'coding', label: t.coding, detail: t.codingDetail },
					{ value: 'audit', label: t.audit, detail: t.auditDetail },
					{ value: 'review', label: t.review, detail: t.reviewDetail },
				],
			},
			{ kind: 'choice', id: 'first', label: t.first, style: 'select', options: agents, ...(first ? { value: first } : {}) },
			{ kind: 'choice', id: 'second', label: t.second, style: 'select', options: agents, ...(second ? { value: second } : {}) },
			{ kind: 'text', id: 'firstModel', label: '', optional: true },
			{ kind: 'text', id: 'secondModel', label: '', optional: true },
			// Brief check
			{ kind: 'textarea', id: 'reviewPrompt', label: t.reviewPrompt, when: review },
			{ kind: 'text', id: 'workspace', label: t.repo, optional: true, when: review },
			{ kind: 'text', id: 'reviewSource', label: t.reviewSource, hint: t.reviewSourceHint, value: brief, optional: true, when: review },
			{ kind: 'choice', id: 'reviewer', label: t.reviewer, when: review, options: [{ value: 'A', label: t.firstReviews }, { value: 'B', label: t.secondReviews }] },
			{ kind: 'choice', id: 'strict', label: t.strict, when: review, options: [{ value: 'all', label: t.strictAll }, { value: 'major', label: t.strictMajor }, { value: 'critical', label: t.strictCritical }] },
			// Coding and audit work in a repository: a folder here, or a GitHub link Arkestra clones.
			{ kind: 'text', id: 'repo', label: t.repo, hint: t.repoHint, value: ctx.repo ?? '', ...(ctx.repos?.length ? { suggestions: ctx.repos } : {}), when: repo },
			{ kind: 'text', id: 'base', label: t.base, value: ctx.repo ? ctx.branch || 'main' : 'main', when: repo },
			{ kind: 'textarea', id: 'brief', label: t.brief, hint: t.briefHint, value: brief, when: code },
			{ kind: 'choice', id: 'coordinator', label: t.coordinator, when: code, options: [{ value: 'A', label: t.firstCoordinates }, { value: 'B', label: t.secondCoordinates }] },
			{ kind: 'choice', id: 'plan', label: t.plan, when: code, options: [{ value: 'none', label: t.planNone }, { value: 'approve', label: t.planApprove }] },
			{ kind: 'text', id: 'codeTest', label: t.codeTest, hint: t.testHint, optional: true, when: code },
			{ kind: 'choice', id: 'verify', label: t.verify, when: code, options: [{ value: 'yes', label: t.verifyYes }, { value: 'no', label: t.verifyNo }] },
			{ kind: 'choice', id: 'land', label: t.land, when: code, options: [{ value: 'base', label: t.landBase }, { value: 'pr', label: t.landPr }] },
			{ kind: 'choice', id: 'auditors', label: t.auditors, when: audit, options: [{ value: 'both', label: t.auditorsBoth }, { value: 'A', label: t.auditorsFirst }, { value: 'B', label: t.auditorsSecond }] },
			{ kind: 'choice', id: 'lead', label: t.lead, when: { field: 'auditors', in: ['both'] }, options: [{ value: 'A', label: t.leadFirst }, { value: 'B', label: t.leadSecond }] },
			{ kind: 'text', id: 'since', label: t.since, hint: t.sinceHint, optional: true, when: audit },
			{ kind: 'text', id: 'focus', label: t.focus, value: brief, optional: true, when: audit },
			{
				kind: 'choice', id: 'goal', label: t.goal, when: audit, options: [
					{ value: 'doc', label: t.goalDoc }, { value: 'approve', label: t.goalApprove },
					{ value: 'P0', label: t.goalP0 }, { value: 'P1', label: t.goalP1 }, { value: 'P2', label: t.goalP2 }, { value: 'P3', label: t.goalP3 },
				],
			},
			{ kind: 'text', id: 'auditTest', label: t.auditTest, hint: t.testHint, optional: true, when: { field: 'goal', in: ['approve', 'P0', 'P1', 'P2', 'P3'] } },
			...(ctx.saving ? saveFields() : []),
		],
	};
	return spec;
}

/** The room asked for, from the form's checked values (readForm), or what is wrong and where. */
export function templateRequest(values: Readonly<Record<string, string>>, ctx: TemplateContext, t: TemplateFormStrings): TemplateRequest | { readonly field: string; readonly message: string } {
	const member = (id: string) => ctx.agents.find(a => a.id === id);
	const a = member(values.first ?? '');
	const b = member(values.second ?? '');
	if (!a || !b) {
		return { field: a ? 'second' : 'first', message: t.noAgent };
	}
	// The same agent for both roles: the second one is its second self, with a session and a model of its own.
	const members: Record<Role, Member> = { A: { id: a.id, name: a.name }, B: a.id === b.id ? { id: secondId(b.id), name: secondName(b.name) } : { id: b.id, name: b.name } };
	const picked = ([['A', values.firstModel], ['B', values.secondModel]] as const).filter(([, model]) => model).map(([role, model]) => [members[role].id, { model }]);
	const choices = picked.length ? { choices: Object.fromEntries(picked) as Record<string, { model: string }> } : {};
	const role = (v: string | undefined): Role => v === 'B' ? 'B' : 'A';
	const line = (text: string) => text.split('\n')[0].slice(0, 50);
	const type: TemplateType = values.type === 'review' || values.type === 'audit' ? values.type : 'coding';
	if (type === 'review') {
		const prompt = values.reviewPrompt ?? '';
		const source = values.reviewSource ?? '';
		const workspace = (values.workspace ?? '').trim();
		if (workspace && !workspace.startsWith('/') && !githubRepo(workspace)) {
			return { field: 'workspace', message: t.noRepo };
		}
		const strict = values.strict === 'major' || values.strict === 'critical' ? values.strict : 'all';
		return { type, members, ...choices, title: fill(t.reviewTitle, line(prompt)), max: DEFAULT_MAX.review, ...(workspace ? { workspace } : {}), review: { reviewer: role(values.reviewer), prompt, ...(source ? { source } : {}), strict } };
	}
	const repo = (values.repo ?? ctx.repo ?? '').trim();
	if (!repo.startsWith('/') && !githubRepo(repo)) {
		return { field: 'repo', message: t.noRepo };
	}
	const base = values.base || ctx.branch || 'main';
	if (type === 'coding') {
		const brief = values.brief ?? '';
		const ref = briefReference(brief);
		const test = values.codeTest ?? '';
		return {
			type, members, ...choices, title: fill(t.codingTitle, line(brief)), max: DEFAULT_MAX.coding,
			code: { repo, base, coordinator: role(values.coordinator), prompt: ref.prompt, ...(ref.issue ? { issue: ref.issue } : {}), plan: values.plan === 'approve' ? 'approve' : 'none', ...(test ? { test } : {}), verify: values.verify !== 'no', ...(values.land === 'pr' ? { land: 'pr' as const } : {}) },
		};
	}
	const auditors: 'both' | Role = values.auditors === 'A' || values.auditors === 'B' ? values.auditors : 'both';
	const lead = auditors === 'both' ? role(values.lead) : auditors;
	const since = values.since ?? '';
	const focus = values.focus ?? '';
	const goal: Pick<AuditState, 'goal' | 'fix' | 'levels'> = values.goal === 'approve' ? { goal: 'fix', fix: 'approve' }
		: values.goal === 'P0' || values.goal === 'P1' || values.goal === 'P2' || values.goal === 'P3' ? { goal: 'fix', fix: 'auto', levels: values.goal }
			: { goal: 'doc' };
	const test = goal.goal === 'fix' ? values.auditTest ?? '' : '';
	return {
		type, members, ...choices, title: fill(t.auditTitle, since ? fill(t.sinceTitle, since) : base), max: DEFAULT_MAX.audit,
		code: { repo, base, coordinator: lead, prompt: '', plan: 'none', verify: true, ...(test ? { test } : {}) },
		audit: { auditors, lead, ...(since ? { since } : {}), ...(focus ? { focus } : {}), ...goal },
	};
}
