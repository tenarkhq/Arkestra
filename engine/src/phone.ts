/*---------------------------------------------------------------------------------------------
 *  Arkestra. What the phone page (server/m) shows, made here from the rooms the engine owns: the
 *  thread list as the desktop's left bar groups it, one thread as ready HTML, and starting or
 *  continuing a thread. The login gate passes the page's calls on; nothing here trusts them.
 *--------------------------------------------------------------------------------------------*/

import { tr } from '../../extensions/arkestra-rooms/src/language';
import { existsSync } from 'node:fs';
import { version } from '../../extensions/arkestra-rooms/package.json';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ActivityBoard } from '../../extensions/arkestra-rooms/src/activity';
import type { Agent, AgentChoices, AgentEvent, AgentRegistry, ExistingSession } from '../../extensions/arkestra-rooms/src/agent';
import { attachmentName } from '../../extensions/arkestra-rooms/src/images';
import { agentGroups, rowState, withoutHidden, type AgentListing, type GroupItem, type HiddenSessions } from '../../extensions/arkestra-rooms/src/leftBar';
import { importedRoomState, newRoomState, type Room, type RoomState } from '../../extensions/arkestra-rooms/src/room';
import { matches, parseSections } from '../../extensions/arkestra-rooms/src/sections';
import { effortsFor, fitChoice, modelName } from '../../extensions/arkestra-rooms/src/choice';
import { knownLimits, lastQuotaStep } from '../../extensions/arkestra-rooms/src/quotaStop';
import { lastStep, roundsOf } from '../../extensions/arkestra-rooms/src/rounds';
import { SessionFollow } from '../../extensions/arkestra-rooms/src/sessionFollow';
import { agentKind } from '../../extensions/arkestra-rooms/src/sessionHome';
import { stepParts, stepsLabel } from '../../extensions/arkestra-rooms/src/steps';
import { briefReference, type TemplateRequest } from '../../extensions/arkestra-rooms/src/templateSpec';
import { nextRun, type Setup } from '../../extensions/arkestra-rooms/src/templates/schedule';
import { git, githubRepo, repoRoot } from '../../extensions/arkestra-rooms/src/templates/gitio';
import { DEFAULT_MAX, type TemplateType } from '../../extensions/arkestra-rooms/src/templates/types';
import { userWords } from '../../extensions/arkestra-rooms/src/threadModel';
import { renderMarkdown } from '../../extensions/arkestra-rooms/src/threadHtml';
import { summarize, titleFrom, type ThreadSummary } from '../../extensions/arkestra-rooms/src/threads';
import { contextPercent, tightestLimit } from '../../extensions/arkestra-rooms/src/usage';
import { turnState } from '../../extensions/arkestra-rooms/src/work';
import { changesOf, diffOf } from './changes';

export interface Question { readonly id: number; readonly roomId: string; readonly agent: string; readonly title: string }

/** What the phone's calls need of the engine. */
export interface PhoneHost {
	readonly registry: AgentRegistry;
	states(): Promise<RoomState[]>;
	room(id: string): Promise<Room>;
	/** Keeps a new room and saves it. */
	add(state: RoomState): Promise<Room>;
	say(roomId: string, text: string): Promise<void>;
	/** Continue in a free thread that was stopped. */
	goOn(roomId: string): void;
	stop(roomId: string): void;
	busy(roomId: string): boolean;
	paused(roomId: string): string | undefined;
	word(roomId: string, word: { command?: string; prompt: string; raw: string; continueText: string }): Promise<void>;
	openTemplate(req: TemplateRequest, project: string | undefined): Promise<string>;
	sections(): unknown;
	questions(): readonly Question[];
	/** The sessions deleted from the lists. */
	hidden(): HiddenSessions;
	remove(roomId: string): Promise<void>;
	setups(): readonly Setup[];
	runSetup(id: string): Promise<string>;
	/** The folder an agent on this machine works in. */
	cwd(agentId: string): string | undefined;
	/** A room's own folder (attachments, a template's documents). */
	folder(roomId: string): string;
}

type Turn = AgentEvent | { kind: 'start' } | { kind: 'end' };
type State = 'run' | 'wait' | 'err' | 'done' | 'idle';
interface Row { readonly id?: string; readonly session?: { readonly agentId: string; readonly id: string }; readonly title: string; readonly state: State; readonly at: string; readonly detail?: string }

const SESSIONS_FRESH_MS = 30_000;
const MESSAGES = 60;
const MOST_MESSAGES = 3000;
const CHOICES_FRESH_MS = 10 * 60_000;
const MAX_FILE = 25 * 1024 * 1024;

export class Phone {
	private readonly activity = new ActivityBoard();
	/** The running turns' words so far: they join the thread when the turn ends. */
	private readonly live = new Map<string, Map<string, { tools: string[]; texts: string[] }>>();
	private readonly listings = new Map<string, { at: number; sessions: readonly ExistingSession[] }>();
	private readonly reading = new Map<string, Promise<void>>();
	private readonly follow: SessionFollow;

	constructor(private readonly host: PhoneHost, private readonly changed: () => void) {
		this.follow = new SessionFollow(host.registry);
	}

	/** One live turn event, as the pages get it. */
	feed(roomId: string, agentId: string, event: Turn): void {
		const room = this.live.get(roomId) ?? new Map<string, { tools: string[]; texts: string[] }>();
		this.live.set(roomId, room);
		switch (event.kind) {
			case 'start': this.activity.start(roomId, agentId); room.set(agentId, { tools: [], texts: [] }); break;
			case 'tool': this.activity.tool(roomId, agentId, event.text); room.get(agentId)?.tools.push(event.text); break;
			case 'text': room.get(agentId)?.texts.push(event.text); break;
			case 'error': this.activity.error(roomId, agentId, event.text); break;
			case 'usage': this.activity.usage(roomId, agentId, event.usage); break;
			case 'work': this.activity.work(roomId, agentId, event.work); break;
			case 'end': this.activity.end(roomId, agentId); room.delete(agentId); break;
		}
	}

	/** A deleted room: nothing of it is followed or kept. */
	forget(roomId: string): void {
		this.follow.detach(roomId);
		this.live.delete(roomId);
	}

	async call(method: string, p: any): Promise<unknown> {
		switch (method) {
			case 'phone.home': return await this.home(String(p?.query ?? '').slice(0, 200));
			case 'phone.thread': return await this.thread(String(p.id), Number(p.count) || MESSAGES);
			case 'phone.open': return await this.adopt(String(p.agentId), String(p.session));
			case 'phone.say': return await this.say(String(p.id), String(p.text ?? ''), p.command === 'approve' || p.command === 'continue' ? p.command : undefined, p.files);
			case 'phone.rounds': (await this.host.room(String(p.id))).stepRounds(p.up === true); return true;
			case 'phone.quota': (await this.host.room(String(p.id))).stepQuota(p.up === true); return true;
			case 'phone.details': return await this.details(await this.host.room(String(p.id)));
			case 'phone.rename': return await this.rename(await this.host.room(String(p.id)), String(p.title ?? '').trim().slice(0, 200));
			case 'phone.flag': return await this.flag(await this.host.room(String(p.id)), p);
			case 'phone.choose': return await this.choose(await this.host.room(String(p.id)), String(p.agentId), { ...(p.model ? { model: String(p.model) } : {}), ...(p.effort ? { effort: String(p.effort) } : {}) });
			case 'phone.invite': {
				const room = await this.host.room(String(p.id));
				if (p.agentId !== undefined) {
					await room.invite(this.agent(String(p.agentId)).id);
					return true;
				}
				return (await this.host.registry.inviteList(room.state.roster)).map(e => ({ id: e.agent.id, name: e.agent.name, ready: e.readiness.ready, ...(e.readiness.reason ? { reason: e.readiness.reason } : {}) }));
			}
			case 'phone.changes': { const s = (await this.host.room(String(p.id))).state; return await changesOf(s, this.folderOf(s)); }
			case 'phone.diff': { const s = (await this.host.room(String(p.id))).state; return await diffOf(s, this.folderOf(s), Number(p.tree) || 0, String(p.path)); }
			case 'phone.stop': this.host.stop(String(p.id)); return true;
			case 'phone.new': return await this.start((Array.isArray(p.agentIds) ? p.agentIds : [p.agentId]).slice(0, 20).map(String), String(p.text ?? ''), p.files);
			case 'phone.template': return await this.template(p);
			case 'phone.options': return await this.options();
			case 'phone.delete': await this.host.remove(String(p.id)); return true;
			case 'phone.setup': return await this.host.runSetup(String(p.id));
		}
		throw new Error(`unknown method: ${method}`);
	}

	// ---- the list

	private summary(state: RoomState): ThreadSummary {
		return summarize(state);
	}

	private stateOf(t: ThreadSummary, state: RoomState | undefined, running: boolean): State {
		const asks = this.host.questions().some(q => q.roomId === t.id) || (!!state?.held && !running) || (!!state?.template && !state.template.ended && !this.host.busy(t.id) && Object.keys(state.template.waiting).length > 0);
		if (asks) {
			return 'wait';
		}
		return rowState({ running, ...(t.failed ? { failed: true } : {}), ...(t.planWaiting ? { planWaiting: true } : {}), selected: true }) ?? (t.answeredAt ? 'done' : 'idle');
	}

	/** The CLI sessions of every agent, read again in the background when they are old. */
	private sessions(): AgentListing[] {
		for (const agent of this.host.registry.all()) {
			const had = this.listings.get(agent.id);
			if (!agent.existingSessions || (had && Date.now() - had.at < SESSIONS_FRESH_MS) || this.reading.has(agent.id)) {
				continue;
			}
			this.reading.set(agent.id, agent.existingSessions()
				.then(sessions => { this.listings.set(agent.id, { at: Date.now(), sessions }); this.changed(); }, () => { this.listings.set(agent.id, { at: Date.now(), sessions: had?.sessions ?? [] }); })
				.finally(() => this.reading.delete(agent.id)));
		}
		return [...this.listings].filter(([id]) => this.host.registry.get(id)).map(([agentId, l]) => ({ agentId, sessions: withoutHidden(agentId, l.sessions, this.host.hidden()).filter(s => !s.parent && !s.parentHost) }));
	}

	private async home(query: string): Promise<unknown> {
		const states = new Map((await this.host.states()).map(s => [s.id, s]));
		const all = [...states.values()].map(s => this.summary(s));
		const live = all.filter(t => !t.archived);
		const hits = query.trim() ? new Set([...states.values()].filter(s => s.messages.some(m => m.text && matches(m.text, query))).map(s => s.id)) : undefined;
		const listings = this.sessions();
		const several = new Set(listings.map(l => l.agentId)).size > new Set(listings.map(l => agentKind(l.agentId))).size;
		const name = (id: string) => this.host.registry.get(id)?.name ?? id;
		const thread = (t: ThreadSummary, running = this.host.busy(t.id)): Row => {
			const state = states.get(t.id);
			const many = (t.roster?.length ?? 0) > 1;
			return { id: t.id, title: t.title, state: this.stateOf(t, state, running || this.host.busy(t.id)), at: t.lastAt, ...(many ? { detail: t.roster!.map(name).join(' + ') } : several && t.roster?.[0]?.includes('@') ? { detail: name(t.roster[0]) } : {}) };
		};
		const item = (i: GroupItem): Row => i.kind === 'thread' ? { ...thread(i.thread, i.running), at: i.at }
			: { session: { agentId: i.entry.agentId, id: i.entry.session.id }, title: i.entry.session.title, state: i.running ? 'run' : 'idle', at: i.at, ...(several && i.entry.agentId.includes('@') ? { detail: name(i.entry.agentId) } : {}) };
		const groups = agentGroups({ threads: live, all, listings, query, now: Date.now(), busy: id => this.host.busy(id), label: id => id, ...(hits ? { textHit: (id: string) => hits.has(id) } : {}) })
			.map(g => ({ id: g.id, name: this.host.registry.all().find(a => agentKind(a.id) === g.id)?.name.split(' · ')[0], items: g.items.map(item), older: g.older.slice(0, 100).map(item) }));
		const shown = (t: ThreadSummary) => matches(t.title, query) || !!hits?.has(t.id);
		const byId = new Map(live.map(t => [t.id, t]));
		const newest = (a: ThreadSummary, b: ThreadSummary) => b.lastAt.localeCompare(a.lastAt);
		const sections = parseSections(this.host.sections()).map(s => ({ id: s.id, name: s.name, items: s.threadIds.map(id => byId.get(id)).filter((t): t is ThreadSummary => !!t && shown(t)).sort(newest).map(t => thread(t)) }));
		const pinned = live.filter(t => t.pinned && shown(t)).sort(newest).map(t => thread(t));
		return { groups, sections, pinned, version };
	}

	// ---- one thread

	private async thread(id: string, count: number): Promise<unknown> {
		const room = await this.host.room(id);
		this.follow.attach(room); // a session that goes on elsewhere (a terminal, the vendor's app) keeps coming in
		const s = room.state;
		const agents = s.roster.map(agentId => {
			const a = this.activity.get(id, agentId);
			return { id: agentId, name: this.host.registry.get(agentId)?.name ?? agentId, turn: turnState(a.state, a.work, a.error, !!a.ran), ...(a.error ? { error: a.error.slice(0, 300) } : {}), ...(contextPercent(a.usage) !== undefined ? { context: contextPercent(a.usage) } : {}), ...(a.work?.todos.length ? { todos: a.work.todos.map(t => ({ text: t.text, status: t.status })) } : {}) };
		});
		const shown = Math.min(MOST_MESSAGES, Math.max(MESSAGES, Math.floor(count)));
		const held = this.host.busy(id) ? undefined : s.held;
		// The line that says why the thread stopped is the held block itself.
		const messages = s.messages.slice(-shown).filter(m => m.id !== held?.at).map(m => ({
			id: m.id, at: m.at, kind: m.author.kind, name: m.author.name, ...(room.unread.has(m.id) ? { later: true } : {}),
			...(m.author.kind === 'agent' ? { parts: stepParts(m.text).map(p => 'md' in p ? { html: renderMarkdown(p.md) } : { steps: p.steps.map(x => x.label), label: stepsLabel(p.steps) }) }
				: { text: (m.author.kind === 'user' ? userWords(m.text).replaceAll(`${this.host.folder(id)}${path.sep}`, '') : m.text).slice(0, 8000) }),
		}));
		const live = [...this.live.get(id) ?? []].map(([agentId, l]) => ({ name: this.host.registry.get(agentId)?.name ?? agentId, tools: l.tools.slice(-3), html: l.texts.map(t => renderMarkdown(t)).join('') }));
		const t = s.template;
		const rounds = roundsOf(s);
		const waiting = t && !t.ended && !this.host.busy(id) ? Object.entries(t.waiting).map(([role, question]) => ({ name: t.members[role as 'A' | 'B'].name, html: renderMarkdown(question ?? '') })) : [];
		return {
			id, title: s.title, busy: this.host.busy(id), agents, messages, more: s.messages.length > shown && shown < MOST_MESSAGES, live, ...(held ? { held: { kind: held.kind, text: held.text, ...(held.resetsAt ? { resetsAt: held.resetsAt } : {}) } } : {}),
			questions: this.host.questions().filter(q => q.roomId === id),
			...(t ? { template: { type: t.type, ...(t.ended ? { ended: t.ended } : {}), ...(this.host.paused(id) ? { paused: this.host.paused(id) } : {}), planWaiting: t.code?.planState === 'waiting', held: !!t.pending } } : {}),
			waiting,
			...(rounds !== undefined ? { rounds, roundsFull: rounds >= lastStep } : {}),
		};
	}

	/** Where the thread's local agents work. */
	private folderOf(s: RoomState): string | undefined {
		return s.project?.startsWith('file:') ? fileURLToPath(s.project) : s.roster.filter(id => !id.includes('@')).map(id => this.host.cwd(id)).find(Boolean);
	}

	private readonly choices = new Map<string, { at: number; choices: AgentChoices }>();
	private async choicesOf(agent: Agent | undefined): Promise<AgentChoices | undefined> {
		const known = agent && this.choices.get(agent.id);
		if (!agent?.choices || (known && Date.now() - known.at < CHOICES_FRESH_MS)) {
			return known?.choices;
		}
		const choices = await agent.choices().catch(() => undefined);
		if (choices?.models.length) {
			this.choices.set(agent.id, { at: Date.now(), choices });
		}
		return choices;
	}

	/** What the thread's own page sets beside the conversation: its name and place, each agent's model, who may join, the limits, the changes. */
	private async details(room: Room): Promise<unknown> {
		const s = room.state;
		const [agents, changes] = await Promise.all([
			Promise.all(s.roster.map(async id => {
				const agent = this.host.registry.get(id);
				const choices = await this.choicesOf(agent);
				const chosen = s.choices?.[id];
				const own = s.adopted?.[id]?.model;
				const limit = agent && tightestLimit({ input: 0, output: 0, cached: 0, limits: knownLimits(agent, this.changed) });
				return {
					id, ...(limit ? { limit: { label: limit.label, percent: Math.round(limit.usedPercent) } } : {}),
					...(choices ? {
						model: chosen?.model ?? '', effort: chosen?.effort ?? '', ...(own ? { own: modelName(own) } : {}),
						models: choices.models.map(m => ({ id: m.id, label: modelName(m.id, m.label) })), efforts: effortsFor(choices, chosen?.model),
					} : {}),
				};
			})),
			changesOf(s, this.folderOf(s)).catch(() => []),
		]);
		return {
			title: s.title, pinned: !!s.pinned, archived: !!s.archived, agents, changes: changes.length, quotaStop: s.quotaStop ?? 0, quotaFull: (s.quotaStop ?? 0) >= lastQuotaStep, canInvite: !s.template,
		};
	}

	/** The same in the claude.ai account, for a thread that continues one of its sessions; what went wrong there, or nothing. */
	private async inAccount(s: RoomState, act: (c: NonNullable<Agent['cloud']>, id: string) => Promise<void>): Promise<string | undefined> {
		for (const [id, link] of Object.entries(s.adopted ?? {})) {
			const cloud = this.host.registry.get(id)?.cloud;
			if (link.bridge && cloud) {
				try {
					await act(cloud, link.bridge);
				} catch (e) {
					return e instanceof Error ? e.message : String(e);
				}
			}
		}
		return undefined;
	}

	private async rename(room: Room, title: string): Promise<unknown> {
		if (!title || title === room.state.title) {
			return {};
		}
		const failed = await this.inAccount(room.state, (c, id) => c.rename(id, title));
		room.state.title = title;
		room.state.renamed = true;
		room.touch();
		return failed ? { failed } : {};
	}

	private async flag(room: Room, p: { pinned?: unknown; archived?: unknown }): Promise<unknown> {
		const s = room.state;
		let failed: string | undefined;
		if (typeof p.archived === 'boolean') {
			const on = p.archived;
			failed = await this.inAccount(s, (c, id) => on ? c.archive(id) : c.unarchive(id));
			if (failed && !on) {
				throw new Error(failed); // still archived there: it would come back archived
			}
			if (on) {
				s.archived = true;
				delete s.pinned;
			} else {
				delete s.archived;
			}
		}
		if (typeof p.pinned === 'boolean') {
			if (p.pinned) {
				s.pinned = true;
			} else {
				delete s.pinned;
			}
		}
		room.touch();
		return failed ? { failed } : {};
	}

	private async choose(room: Room, agentId: string, choice: { model?: string; effort?: string }): Promise<boolean> {
		const fitted = fitChoice(choice, await this.choicesOf(this.agent(agentId)));
		const { [agentId]: _old, ...others } = room.state.choices ?? {};
		room.state.choices = { ...others, ...(fitted.model || fitted.effort ? { [agentId]: fitted } : {}) };
		room.touch();
		return true;
	}

	/** Opens the thread that continues a CLI session, made now if there is none yet; its room id. */
	private readonly adopting = new Map<string, Promise<string>>();
	private adopt(agentId: string, sessionId: string): Promise<string> {
		const key = `${agentKind(agentId)}\n${sessionId}`;
		const running = this.adopting.get(key);
		if (running) {
			return running;
		}
		const work = (async () => {
			const before = (await this.host.states()).find(s => Object.entries(s.adopted ?? {}).some(([id, link]) => link.session === sessionId && agentKind(id) === agentKind(agentId)));
			if (before) {
				return before.id;
			}
			const agent = this.host.registry.get(agentId);
			const session = this.listings.get(agentId)?.sessions.find(s => s.id === sessionId);
			if (!agent?.sessionHistory || !session) {
				throw new Error('no such session');
			}
			const history = await agent.sessionHistory(sessionId);
			const project = !agentId.includes('@') && session.cwd ? pathToFileURL(session.cwd).toString() : undefined;
			const room = await this.host.add(importedRoomState({ id: agent.id, name: agent.name, ...(agent.historyVersion !== undefined ? { historyVersion: agent.historyVersion } : {}) }, session, history, project));
			return room.id;
		})().finally(() => this.adopting.delete(key));
		this.adopting.set(key, work);
		return work;
	}

	// ---- writing

	/** Keeps the attached files in the room's folder; the message names them by path, which every agent can read. */
	private async withFiles(roomId: string, text: string, files: unknown): Promise<string> {
		const kept: string[] = [];
		for (const f of Array.isArray(files) ? files.slice(0, 10) as { name?: unknown; mime?: unknown; data?: unknown }[] : []) {
			const bytes = Buffer.from(typeof f.data === 'string' ? f.data : '', 'base64');
			if (!bytes.length || bytes.length > MAX_FILE) {
				throw new Error('a file is empty or larger than 25 MB');
			}
			const folder = this.host.folder(roomId);
			await mkdir(folder, { recursive: true });
			const file = path.join(folder, attachmentName(typeof f.name === 'string' ? f.name : '', typeof f.mime === 'string' ? f.mime : '', c => existsSync(path.join(folder, c))));
			await writeFile(file, bytes, { flag: 'wx' });
			kept.push(file);
		}
		return [text.trim(), kept.join('\n')].filter(Boolean).join('\n\n');
	}

	private async say(id: string, text: string, command: 'approve' | 'continue' | undefined, files: unknown): Promise<boolean> {
		const room = await this.host.room(id);
		const full = await this.withFiles(id, text, files);
		if (room.state.template) {
			await this.host.word(id, { ...(command ? { command } : {}), prompt: full, raw: full, continueText: tr('Folytasd.', 'Continue.') });
			return true;
		}
		if (command === 'continue' && !full) {
			if (!room.state.held || this.host.busy(id)) {
				return false;
			}
			this.host.goOn(id);
			return true;
		}
		if (!full) {
			return false;
		}
		if (!room.state.roster.length) {
			throw new Error('there is no agent in this thread yet');
		}
		await this.host.say(id, full);
		return true;
	}

	private agent(id: string): Agent {
		const agent = this.host.registry.get(id);
		if (!agent) {
			throw new Error(`no such agent: ${id}`);
		}
		return agent;
	}

	/** A new thread with these agents, in the order they answer. */
	private async start(agentIds: readonly string[], text: string, files: unknown): Promise<string> {
		const agents = [...new Set(agentIds)].map(id => this.agent(id));
		if (!agents.length || (!text.trim() && !(Array.isArray(files) && files.length))) {
			throw new Error('empty message');
		}
		const cwd = agents.map(a => this.host.cwd(a.id)).find(Boolean);
		const room = await this.host.add(newRoomState(titleFrom(text, agents[0].name), cwd ? pathToFileURL(cwd).toString() : undefined));
		for (const agent of agents) {
			await room.invite(agent.id);
		}
		await this.say(room.id, text, undefined, files);
		return room.id;
	}

	/** Who can work, and the repositories the threads and agents already work in. */
	private async options(): Promise<unknown> {
		const entries = await this.host.registry.inviteList();
		const folders = new Set<string>();
		for (const a of this.host.registry.all()) {
			const cwd = this.host.cwd(a.id);
			if (cwd) {
				folders.add(cwd);
			}
		}
		for (const s of await this.host.states()) {
			if (s.template?.code) {
				folders.add(s.template.code.repo);
			} else if (s.project?.startsWith('file:')) {
				folders.add(fileURLToPath(s.project));
			}
		}
		// The GitHub links of the saved templates stay links: choosing one brings its clone up to date.
		const links = this.host.setups().map(s => s.request.code?.repo ?? s.request.workspace ?? '').filter(r => githubRepo(r)).map(r => `https://github.com/${githubRepo(r)}`);
		const clones = new Set(links.map(l => path.join(homedir(), 'repos', githubRepo(l)!)));
		const roots = await Promise.all([...folders].slice(0, 40).map(f => repoRoot(f).catch(() => undefined)));
		return {
			agents: entries.map(e => ({ id: e.agent.id, name: e.agent.name, remote: e.agent.id.includes('@'), ready: e.readiness.ready, ...(e.readiness.reason ? { reason: e.readiness.reason } : {}) })),
			// A work tree of a room is not a repository to start from.
			repos: [...new Set([...links, ...roots.filter((r): r is string => !!r && !clones.has(r) && !r.includes(`${path.sep}.arkestra${path.sep}`))])].sort(),
			setups: this.host.setups().map(s => ({ id: s.id, name: s.name, type: s.request.type, ...(s.request.code ? { repo: githubRepo(s.request.code.repo) ?? path.basename(s.request.code.repo) } : {}), next: s.schedule ? nextRun(s.schedule, Date.now()) : null })),
		};
	}

	private async template(p: any): Promise<string> {
		const type: TemplateType = p.type === 'review' || p.type === 'audit' ? p.type : 'coding';
		const [a, b] = [this.agent(String(p.first)), this.agent(String(p.second))];
		if (a === b) {
			throw new Error('two different agents are needed');
		}
		const text = String(p.text ?? '').trim();
		if (!text && type !== 'audit') {
			throw new Error('empty message');
		}
		const members = { A: { id: a.id, name: a.name }, B: { id: b.id, name: b.name } };
		const title = `${String(p.label ?? type).slice(0, 40)} · `;
		const line = text.split('\n')[0].slice(0, 50);
		if (type === 'review') {
			return await this.host.openTemplate({ type, members, title: title + line, max: DEFAULT_MAX.review, ...(String(p.repo ?? '').trim() ? { workspace: String(p.repo).trim() } : {}), review: { reviewer: 'A', prompt: text, strict: 'all' } }, this.host.cwd(b.id));
		}
		// A GitHub link is cloned when the room opens; its base is then the repository's own default branch.
		const link = githubRepo(String(p.repo ?? ''));
		const repo = link ? `https://github.com/${link}` : await repoRoot(String(p.repo ?? '')).catch(() => undefined);
		if (!repo) {
			throw new Error('no repository');
		}
		const base = link ? '' : (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim() || 'main';
		const project = link ? undefined : repo;
		if (type === 'audit') {
			return await this.host.openTemplate({ type, members, title: title + path.basename(repo), max: DEFAULT_MAX.audit, code: { repo, base, coordinator: 'A', prompt: '', plan: 'none', verify: true }, audit: { auditors: 'both', lead: 'A', goal: 'doc', ...(text ? { focus: text } : {}) } }, project);
		}
		const ref = briefReference(text);
		return await this.host.openTemplate({ type, members, title: title + line, max: DEFAULT_MAX.coding, code: { repo, base, coordinator: 'A', prompt: ref.prompt, ...(ref.issue ? { issue: ref.issue } : {}), plan: 'approve', verify: true } }, project);
	}
}
