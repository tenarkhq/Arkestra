/*---------------------------------------------------------------------------------------------
 *  Arkestra. A room: one thread that any number of agents share, joinable mid-run.
 *--------------------------------------------------------------------------------------------*/

import type { TemplateState } from './templates/types';
import type { BestRun } from './best';
import type { Agent, AgentEvent, AgentRegistry, ExistingSession, Readiness, SessionEntry, SessionHistory, SessionMeta } from './agent';
import { readableAgentError } from './agentErrors';
import { artifactsFromSessionLines, mergeProduced, type ProducedArtifact } from './produced';
import { handedTo, handoverRule } from './handover';
import { tr } from './language';
import { noteLimits, passQuota, quotaHit, stepQuota, type QuotaHit } from './quotaStop';
import { stepRounds } from './rounds';
import { withoutSteps } from './steps';

export type AuthorKind = 'user' | 'agent' | 'system';

export interface Author {
	readonly kind: AuthorKind;
	readonly id: string;
	readonly name: string;
}

export interface Message {
	readonly id: string;
	readonly at: string;
	readonly author: Author;
	readonly text: string;
	/** Agent ids this message is for (a template's instruction); absent: everyone. */
	readonly to?: readonly string[];
	/** The entry of an adopted session it came from (AR39): that agent's session holds it already. */
	readonly source?: { readonly agent: string; readonly entry: string };
}

export interface RoomState {
	readonly id: string;
	title: string;
	/** Project folder or repository the room belongs to, if any. */
	project?: string;
	/** Agent ids in the order they answer. */
	roster: string[];
	messages: Message[];
	/** Category the user filed the thread under, if any (left column). */
	category?: string;
	/** Pinned threads come first in their project. */
	pinned?: boolean;
	/** Archived threads leave the lists; the Archived group keeps them until restored or deleted. */
	archived?: boolean;
	/** A template room's state (review, coding, audit), when the room runs one. */
	template?: TemplateState;
	/** Plan mode: the agents read and plan, nothing is changed until the user executes the plan. */
	mode?: 'plan';
	/** Best-of-N runs of this room (AR24). */
	best?: BestRun[];
	/** The model and effort chosen per agent in this thread (AR38). */
	choices?: Record<string, { model?: string; effort?: string }>;
	/**
	 * Existing CLI sessions this thread continues (AR39), per agent: the session, its folder, the
	 * last message imported from it (everything up to there the session already holds), and
	 * where the live follow goes on (the agent's own cursor).
	 */
	adopted?: Record<string, AdoptedSession>;
	/** The session each agent works in here, the last message it was given and the shared rules' version it has: kept, so a restart goes on in it. */
	sessions?: Record<string, { readonly id: string; readonly upTo: string; readonly shared?: string }>;
	/** What the agents produced with their tools (AR26): files they wrote, artifacts they published. */
	produced?: ProducedArtifact[];
	/** The user named the thread here: the name of the session it continues no longer replaces it. */
	renamed?: boolean;
	/** The most rounds the agents may go on among themselves after one message, set by the user; absent: no limit. */
	maxRounds?: number;
	/** The share (percent) of any agent's limit at which the agents stop going on among themselves, set by the user; absent: off. */
	quotaStop?: number;
	/** The limits the user let them go on over (`agent|window`), and until when. */
	quotaPass?: Record<string, string>;
	/** Why a free thread stopped halfway, whose turn comes, and the line (`at`) that says so; gone with the next message or Continue. */
	held?: { readonly kind: 'quota' | 'restart'; readonly text: string; readonly next: readonly string[]; readonly at: string; readonly passes?: Readonly<Record<string, string>>; readonly resetsAt?: string };
}

/**
 * A thread that continues a CLI session carries the session's name (the one Claude Code, the
 * desktop app and the phone show) until the user names the thread here. True when it changed.
 */
export function followSessionName(state: RoomState, sessions: readonly { readonly id: string; readonly title: string }[]): boolean {
	if (state.renamed) {
		return false;
	}
	const own = new Set(Object.values(state.adopted ?? {}).map(link => link.session));
	const session = sessions.find(s => own.has(s.id));
	const title = session?.title.trim();
	// A session with no name and no message shows its id's start: that is no name.
	if (!session || !title || title === session.id.slice(0, 8) || title === state.title) {
		return false;
	}
	state.title = title;
	return true;
}

/** The latest of the last few messages typed here (no session entry yet) with this text; -1: none. */
export function sentHere(messages: readonly Message[], text: string): number {
	const want = text.trim();
	for (let i = messages.length - 1; i >= 0 && i >= messages.length - 12; i--) {
		const m = messages[i];
		if (m.author.kind === 'user' && !m.source && m.text.trim() === want) {
			return i;
		}
	}
	return -1;
}

/** An existing CLI session a thread continues (AR39). */
export interface AdoptedSession {
	readonly session: string;
	/** The session's id in the claude.ai account (`cse_…`): its name and archive follow the Claude app's. */
	readonly bridge?: string;
	readonly cwd?: string;
	readonly upTo: string;
	readonly cursor?: string;
	/**
	 * The model the session's latest answer came from (`claude-opus-5-5`): the thread's model for
	 * that agent while the user has chosen none (the composer shows it, the next turn runs on it).
	 */
	readonly model?: string;
	/** Tokens in the session's context at its latest answer, as its file tells it. */
	readonly context?: number;
	/** Its context window, when the file tells it (Codex). */
	readonly window?: number;
	/** The agent's history reader the thread was last read with (`Agent.historyVersion`). */
	readonly version?: number;
}

export class AgentNotReadyError extends Error {
	constructor(readonly agentId: string, readonly readiness: Readiness) {
		super(`${agentId} is not ready: ${readiness.reason ?? 'unknown reason'}`);
	}
}

export type TurnSink = (agent: Agent, event: AgentEvent | { kind: 'start' } | { kind: 'end' }) => void;

let counter = 0;
const newId = () => `${Date.now().toString(36)}-${(counter++).toString(36)}`;

export class Room {
	private readonly listeners = new Set<() => void>();
	/** Runs after every agent turn, before the next one starts (checkpoints, shared memory). */
	afterTurn?: (agent: Agent, reply: string) => Promise<void>;
	/** The shared rules and memory every agent gets (AR23). */
	shared?: () => Promise<{ text: string; version: string } | undefined>;
	/** The thread as one agent gets it (files attached here sent to its machine first); throws when that fails. */
	forAgent?: (agent: Agent, messages: readonly Message[]) => Promise<readonly Message[]>;

	constructor(readonly state: RoomState, private readonly registry: AgentRegistry, private readonly now: () => Date = () => new Date()) { }

	get id(): string { return this.state.id; }
	get messages(): readonly Message[] { return this.state.messages; }
	get roster(): readonly string[] { return this.state.roster; }

	onDidChange(listener: () => void): { dispose(): void } {
		this.listeners.add(listener);
		return { dispose: () => { this.listeners.delete(listener); } };
	}

	/**
	 * Adds an agent, also while another agent's turn is running: that turn is not
	 * stopped, and the newcomer answers in the running round with the whole thread.
	 */
	async invite(agentId: string): Promise<void> {
		const agent = this.registry.get(agentId);
		if (!agent) {
			throw new Error(`unknown agent: ${agentId}`);
		}
		if (this.state.roster.includes(agentId)) {
			return;
		}
		const readiness = await agent.readiness();
		if (!readiness.ready) {
			throw new AgentNotReadyError(agentId, readiness);
		}
		this.state.roster.push(agentId);
		this.append({ kind: 'system', id: 'room', name: 'Arkestra' }, `${agent.name} joined and received the thread from the beginning.`);
	}

	remove(agentId: string): void {
		const index = this.state.roster.indexOf(agentId);
		if (index >= 0) {
			this.state.roster.splice(index, 1);
			const agent = this.registry.get(agentId);
			this.append({ kind: 'system', id: 'room', name: 'Arkestra' }, `${agent?.name ?? agentId} left the room.`);
		}
	}

	/** The running exchange of a free thread: who has answered the user's latest message, and the turns since it. */
	private exchange?: { readonly answered: Set<string>; turns: number; readonly signal: AbortSignal };
	/** Messages typed while the agents worked that no turn has been given yet. */
	readonly unread = new Set<string>();

	/**
	 * Adds the user's message; every agent in the roster (or only those in `to`) answers it in
	 * order with the full transcript. After that the agents go on among themselves for as long as
	 * one hands over to another (handover.ts), up to the rounds and the quota the user allows. The
	 * roster is read live, so an agent invited meanwhile still answers.
	 */
	async say(text: string, sink: TurnSink, signal: AbortSignal, to?: readonly string[]): Promise<void> {
		const held = this.takeHeld();
		if (held?.kind === 'quota') {
			passQuota(this.state, held); // they wrote after it stopped here: that is the go-ahead
		}
		this.append({ kind: 'user', id: 'user', name: 'You' }, text);
		await this.converse([], [], sink, signal, to);
	}

	/** A message typed while the agents work: the running turn goes on, and everyone answers it from the next one on. False: nobody works. */
	interject(text: string): boolean {
		if (!this.exchange || this.exchange.signal.aborted) {
			return false;
		}
		this.exchange.answered.clear();
		this.exchange.turns = 0;
		this.append({ kind: 'user', id: 'user', name: 'You' }, text, undefined, id => this.unread.add(id));
		return true;
	}

	/** `interject` wherever the room runs: here, or in the engine (RemoteRoom). */
	async join(text: string): Promise<boolean> {
		return this.interject(text);
	}

	/** The user's Continue in a thread that was stopped: those whose turn it was go on, without a new message. */
	async goOn(sink: TurnSink, signal: AbortSignal): Promise<void> {
		const held = this.takeHeld();
		if (!held) {
			return;
		}
		passQuota(this.state, held);
		this.post(tr('Folytatás: menjetek tovább onnan, ahol abbamaradt.', 'Continue: go on from where it stopped.'));
		await this.converse([...held.next], this.state.roster, sink, signal);
	}

	private takeHeld(): RoomState['held'] {
		const held = this.state.held;
		delete this.state.held;
		return held;
	}

	/** Stops the thread with its reason and whose turn comes; the user's word or Continue lets it go on. */
	hold(kind: 'quota' | 'restart', text: string, next: readonly string[], more: { readonly passes?: Readonly<Record<string, string>>; readonly resetsAt?: string } = {}): void {
		this.post(`${text}. ${tr('Írj, ha folytassák.', 'Write to let them go on.')}`);
		this.state.held = { kind, text, next: [...next], at: this.state.messages.at(-1)!.id, ...more };
		this.touch();
	}

	/** Turn after turn: first those handed over to, then who has not answered yet; `answered` ones speak only when handed over to. */
	private async converse(handed: string[], answered: readonly string[], sink: TurnSink, signal: AbortSignal, to?: readonly string[]): Promise<void> {
		const talk = { answered: new Set(answered), turns: 0, signal };
		this.exchange = talk;
		let last: string | undefined;
		const members = () => this.state.roster.filter(id => (!to?.length || to.includes(id)) && this.registry.get(id));
		try {
			while (!signal.aborted) {
				const all = members();
				handed = handed.filter(id => all.includes(id));
				// In the roster's order from the last speaker on: a message typed meanwhile does not give the word back to the same one.
				const from = last ? all.indexOf(last) + 1 : 0;
				const next = handed[0] ?? [...all.slice(from), ...all.slice(0, from)].find(id => !talk.answered.has(id));
				if (!next) {
					return;
				}
				// A round is one turn of every agent; the first answers to the user always go through.
				const max = this.state.maxRounds;
				if (max && talk.turns >= max * all.length && talk.answered.has(next)) {
					if (all.every(id => talk.answered.has(id))) {
						this.post(tr(`A szál elérte a beállított ${max} kört. Írj, ha folytassák.`, `The thread reached the ${max} ${max === 1 ? 'round' : 'rounds'} you set. Write to let them go on.`));
						return;
					}
					handed.shift();
					continue;
				}
				if (this.state.quotaStop && talk.answered.has(next)) {
					const hit = await quotaHit(this.state, all.map(id => this.registry.get(id)!));
					if (signal.aborted) {
						return;
					}
					// A message typed while the limits were read is answered first.
					if (hit && talk.answered.has(next)) {
						this.hold('quota', hit.text, handed, { passes: hit.passes, ...(hit.resetsAt ? { resetsAt: hit.resetsAt } : {}) });
						return;
					}
				}
				handed.shift();
				talk.answered.add(next);
				talk.turns++;
				last = next;
				const agent = this.registry.get(next)!;
				const reply = await this.runTurn(agent, sink, signal, all.length > 1);
				const others = members().filter(id => id !== next).map(id => ({ id, name: this.registry.get(id)!.name }));
				const wanted = handedTo(reply, others);
				handed = [...wanted, ...handed.filter(id => !wanted.includes(id))];
			}
		} finally {
			if (this.exchange === talk) {
				this.exchange = undefined;
			}
			this.unread.clear();
		}
	}

	/** The limit that reached the share the user set, for a template room's next turn; none: undefined. */
	overQuota(): Promise<QuotaHit | undefined> {
		return quotaHit(this.state, this.state.roster.map(id => this.registry.get(id)).filter((a): a is Agent => !!a));
	}

	/** The user raised or lowered the share of a limit the agents stop at, by one step. */
	stepQuota(up: boolean): void {
		stepQuota(this.state, up);
		this.touch();
	}

	/** The user raised or lowered the most rounds by one step; a running exchange follows it at once. */
	stepRounds(up: boolean): void {
		stepRounds(this.state, up);
		this.touch();
	}

	/** The user's message without a round: a template room routes it itself. */
	addUser(text: string): void {
		this.append({ kind: 'user', id: 'user', name: 'You' }, text);
	}

	/** A room line, for everyone or only for the agents in `to` (a template's instruction). */
	post(text: string, to?: readonly string[], name = 'Arkestra'): void {
		this.append({ kind: 'system', id: 'room', name }, text, to);
	}

	/** One turn of one agent with the transcript; resolves to what it wrote. */
	async turnOf(agentId: string, sink: TurnSink, signal: AbortSignal): Promise<string> {
		const agent = this.registry.get(agentId);
		if (!agent) {
			throw new Error(`unknown agent: ${agentId}`);
		}
		return this.runTurn(agent, sink, signal);
	}

	/**
	 * What an adopted session (AR39) wrote elsewhere since (a terminal, the vendor's app): new
	 * entries are appended, an answer that grew is updated in place, an entry the thread already
	 * has is not added again (by its id). The cursor is kept for the next follow.
	 */
	followed(agentId: string, entries: readonly SessionEntry[], cursor?: string, meta?: SessionMeta, lines?: readonly string[]): void {
		const adopted = this.state.adopted?.[agentId];
		if (!adopted) {
			return;
		}
		const producedSome = !!lines?.length && this.produce(agentId, lines);
		const name = this.registry.get(agentId)?.name ?? this.state.messages.find(m => m.author.kind === 'agent' && m.author.id === agentId)?.author.name ?? agentId;
		const index = new Map<string, number>();
		this.state.messages.forEach((m, i) => { if (m.source?.agent === agentId) { index.set(m.source.entry, i); } });
		let changed = false;
		for (const e of entries) {
			const at = e.id ? index.get(e.id) : undefined;
			if (at !== undefined) {
				const old = this.state.messages[at];
				if (old.text !== e.text) {
					this.state.messages[at] = { ...old, text: e.text };
					changed = true;
				}
				continue;
			}
			// A message typed here and sent into the session through the Claude app's account comes
			// back from the session file: it is the one already here, now tied to its entry.
			const typed = e.role === 'user' && e.id ? sentHere(this.state.messages, e.text) : -1;
			if (typed >= 0) {
				this.state.messages[typed] = { ...this.state.messages[typed], source: { agent: agentId, entry: e.id! } };
				index.set(e.id!, typed);
				changed = true;
				continue;
			}
			const message = sessionMessage({ id: agentId, name }, e, this.now);
			this.state.messages.push(message);
			if (e.id) {
				index.set(e.id, this.state.messages.length - 1);
			}
			changed = true;
		}
		const next = withMeta(cursor !== undefined && cursor !== adopted.cursor ? { ...adopted, cursor } : adopted, meta);
		if (next !== adopted) {
			this.state.adopted = { ...this.state.adopted, [agentId]: next };
			changed = true;
		}
		if (changed || producedSome) {
			this.touch();
		}
	}

	/** An agent's raw session or output lines: what it produced in them is kept (AR26). True: something new. */
	produce(agentId: string, lines: readonly string[]): boolean {
		const merged = mergeProduced(this.state.produced, artifactsFromSessionLines(lines, agentId));
		if (merged) {
			this.state.produced = merged;
		}
		return !!merged;
	}

	/** The room saved the template state in place; listeners save the room. */
	touch(): void {
		for (const listener of this.listeners) {
			listener();
		}
	}

	/** Where a local agent's turn works (the room engine: the thread's own project) and the room's own folder; none: the agent's own setting. */
	where?: () => { readonly cwd?: string; readonly folder?: string };

	/** The last shared block: with no page open nobody can read the rules, and the agents keep the ones they have. */
	private lastShared?: { text: string; version: string };

	/** What goes with the turn beside the thread: the shared rules, and how to hand over when several agents talk freely. */
	private async sharedFor(agent: Agent, free: boolean): Promise<{ text: string; version: string } | undefined> {
		this.lastShared = await this.shared?.().catch(() => undefined) ?? this.lastShared;
		if (!free) {
			return this.lastShared;
		}
		const rule = handoverRule(this.state.roster.map(id => this.registry.get(id)?.name ?? id), agent.name);
		return { text: this.lastShared ? `${this.lastShared.text}\n\n${rule}` : rule, version: `${this.lastShared?.version ?? ''}|${rule}` };
	}

	private async runTurn(agent: Agent, sink: TurnSink, signal: AbortSignal, free = false): Promise<string> {
		let reply = '';
		let given: string | undefined;
		const lines: string[] = [];
		const shared = await this.sharedFor(agent, free);
		sink(agent, { kind: 'start' });
		try {
			const adopted = this.state.adopted?.[agent.id];
			if (adopted && agent.adoptSession) {
				agent.adoptSession(this.id, { id: adopted.session, ...(adopted.cwd ? { cwd: adopted.cwd } : {}) }, seenBy(this.state.messages, agent.id, adopted.upTo));
			}
			const kept = adopted ? undefined : this.state.sessions?.[agent.id];
			if (kept) {
				const upTo = this.state.messages.findIndex(m => m.id === kept.upTo);
				agent.resumeSession?.(this.id, kept, this.state.messages.slice(0, upTo + 1).map(m => m.id));
			}
			const choice = this.state.choices?.[agent.id];
			// No model chosen here: an adopted session goes on with the model it has been running.
			const model = choice?.model ?? adopted?.model;
			// The step lines of adopted sessions are for the eye: the agents get the answers' words.
			const messages = this.state.messages.map(m => m.text.includes('<arkestra-step') ? { ...m, text: withoutSteps(m.text) } : m);
			given = messages.at(-1)?.id;
			this.unread.clear();
			const transcript = this.forAgent ? [...await this.forAgent(agent, messages)] : [...messages];
			const where = agent.id.includes('@') ? undefined : this.where?.();
			const folder = this.state.template?.folder ?? where?.folder;
			await agent.turn({ roomId: this.id, transcript, ...(this.state.mode === 'plan' ? { mode: 'plan' as const } : {}), ...(where?.cwd ? { cwd: where.cwd } : {}), ...(folder ? { folder } : {}), ...(shared ? { shared } : {}), ...(model ? { model } : {}), ...(choice?.effort ? { effort: choice.effort } : {}) }, event => {
				if (event.kind === 'line') {
					lines.push(event.line);
					return;
				}
				if (event.kind === 'text') {
					reply += reply ? `\n\n${event.text}` : event.text;
				}
				if (event.kind === 'usage' && event.usage.limits?.length) {
					noteLimits(agent, event.usage.limits);
				}
				sink(agent, event);
			}, signal);
		} catch (error) {
			// A CLI that is not there says so in plain words (`spawn claude ENOENT` is not for the user).
			const machine = agent.id.includes('@') ? agent.name.split(' · ')[1] || agent.id.slice(agent.id.indexOf('@') + 1) : undefined;
			const text = readableAgentError(error instanceof Error ? error.message : String(error), agent.id, machine).text;
			// A turn the user or the engine stopped did not fail: its agent only broke off.
			if (!signal.aborted) {
				sink(agent, { kind: 'error', text });
				reply += reply ? `\n\n[error] ${text}` : `[error] ${text}`;
			}
		}
		sink(agent, { kind: 'end' });
		this.keepSession(agent, given);
		const producedSome = lines.length > 0 && this.produce(agent.id, lines);
		if (reply) {
			this.append({ kind: 'agent', id: agent.id, name: agent.name }, reply);
		} else if (producedSome) {
			this.touch();
		}
		await this.afterTurn?.(agent, reply).catch(() => undefined);
		return reply;
	}

	/** Keeps the session the turn ran in, with the last message it was given; the room is saved with the answer. */
	private keepSession(agent: Agent, upTo: string | undefined): void {
		const session = this.state.adopted?.[agent.id] ? undefined : agent.sessionOf?.(this.id);
		// A turn that never reached the session (an error, stopped at once) leaves what was kept before.
		if (session && upTo && session.seen.has(upTo)) {
			this.state.sessions = { ...this.state.sessions, [agent.id]: { id: session.id, upTo, ...(session.shared !== undefined ? { shared: session.shared } : {}) } };
		}
	}

	private append(author: Author, text: string, to?: readonly string[], known?: (id: string) => void): void {
		const id = newId();
		known?.(id);
		this.state.messages.push({ id, at: this.now().toISOString(), author, text, ...(to?.length ? { to: [...to] } : {}) });
		for (const listener of this.listeners) {
			listener();
		}
	}
}

export function newRoomState(title: string, project?: string): RoomState {
	return { id: newId(), title, ...(project ? { project } : {}), roster: [], messages: [] };
}

/**
 * What an adopted session already holds: every message up to the later of the last one it came
 * with and the agent's own last answer (after an IDE restart the agent has to be told again).
 */
export function seenBy(messages: readonly Message[], agentId: string, upTo: string): string[] {
	let last = messages.findIndex(m => m.id === upTo);
	messages.forEach((m, i) => { if (m.author.kind === 'agent' && m.author.id === agentId) { last = Math.max(last, i); } });
	// What came in live from the session (AR39) is in it too, wherever it stands in the thread.
	return messages.filter((m, i) => i <= last || m.source?.agent === agentId).map(m => m.id);
}

/** One entry of an agent's session as a thread message, under its author. */
function sessionMessage(agent: { id: string; name: string }, e: SessionEntry, now: () => Date): Message {
	const at = e.at && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : now().toISOString();
	const author: Author = e.role === 'user' ? { kind: 'user', id: 'user', name: 'You' } : e.role === 'system' ? { kind: 'system', id: 'system', name: agent.name } : { kind: 'agent', id: agent.id, name: agent.name };
	return { id: newId(), at, author, text: e.text, ...(e.id ? { source: { agent: agent.id, entry: e.id } } : {}) };
}

/** The adopted session with what its file says now; the same object when nothing changed. */
export function withMeta(adopted: AdoptedSession, meta: SessionMeta | undefined): AdoptedSession {
	const model = meta?.model && meta.model !== adopted.model ? meta.model : undefined;
	const context = meta?.context && meta.context !== adopted.context ? meta.context : undefined;
	const window = meta?.window && meta.window !== adopted.window ? meta.window : undefined;
	return model || context || window ? { ...adopted, ...(model ? { model } : {}), ...(context ? { context } : {}), ...(window ? { window } : {}) } : adopted;
}

/**
 * A session read again (a newer reader, or the machine that really has it) into a thread that
 * already holds part of it: entries it has are brought up to date (an answer split by a message
 * sent mid-turn, a line now read as a notice), those it lacks go in after the entry before them
 * in the session; the thread's own messages stay where they are. True when something changed.
 */
export function mergeHistory(state: RoomState, agent: { readonly id: string; readonly name: string }, entries: readonly SessionEntry[], now: () => Date = () => new Date()): boolean {
	const messages = state.messages;
	const indexOf = (entry: string) => messages.findIndex(m => m.source?.agent === agent.id && m.source.entry === entry);
	const first = messages.findIndex(m => m.source?.agent === agent.id);
	// The first entries the thread lacks go before the session's first message in it (after the note that it was continued here).
	let at = first >= 0 ? first - 1 : messages.length - 1;
	let changed = false;
	for (const e of entries) {
		if (!e.id) {
			continue;
		}
		const fresh = sessionMessage(agent, e, now);
		const i = indexOf(e.id);
		if (i < 0) {
			messages.splice(at + 1, 0, fresh);
			at++;
			changed = true;
			continue;
		}
		const old = messages[i];
		if (old.text !== e.text || old.author.kind !== fresh.author.kind) {
			messages[i] = { ...old, text: e.text, author: fresh.author };
			changed = true;
		}
		at = i;
	}
	return changed;
}

/** What an agent's sessionHistory gave: its entries, and the follow cursor when it has one (an older agent gives a list). */
export function sessionHistoryOf(read: readonly SessionEntry[] | SessionHistory | undefined): SessionHistory {
	if (Array.isArray(read)) {
		return { entries: read };
	}
	const h = read as SessionHistory | undefined;
	return { entries: h?.entries ?? [], ...(typeof h?.cursor === 'string' ? { cursor: h.cursor } : {}), ...(h?.meta ? { meta: h.meta } : {}), ...(Array.isArray(h?.lines) ? { lines: h.lines.filter((l): l is string => typeof l === 'string') } : {}) };
}

/**
 * A thread that continues an existing CLI session (AR39): its messages, then the agent goes on
 * in it. The history's cursor is kept for the live follow, which then starts exactly after what
 * was imported; without one it starts at the session's end when the thread is first followed.
 */
export function importedRoomState(agent: { id: string; name: string; historyVersion?: number }, session: ExistingSession, history: readonly SessionEntry[] | SessionHistory, project?: string, now: () => Date = () => new Date()): RoomState {
	const { entries, cursor, meta, lines } = sessionHistoryOf(history);
	const state = newRoomState(session.title, project);
	const at = (e: SessionEntry) => e.at && !Number.isNaN(Date.parse(e.at)) ? new Date(e.at).toISOString() : now().toISOString();
	state.roster.push(agent.id);
	state.messages.push({ id: newId(), at: entries[0] ? at(entries[0]) : now().toISOString(), author: { kind: 'system', id: 'system', name: 'Arkestra' }, text: `${agent.name} session continued here${session.cwd ? ` (${session.cwd})` : ''}.` });
	for (const e of entries) {
		state.messages.push(sessionMessage(agent, e, now));
	}
	const link: AdoptedSession = { session: session.id, ...(session.bridge ? { bridge: session.bridge } : {}), ...(session.cwd ? { cwd: session.cwd } : {}), upTo: state.messages.at(-1)!.id, ...(cursor !== undefined ? { cursor } : {}), ...(agent.historyVersion !== undefined ? { version: agent.historyVersion } : {}) };
	state.adopted = { [agent.id]: withMeta(link, meta) };
	const produced = lines?.length ? artifactsFromSessionLines(lines, agent.id) : [];
	if (produced.length) {
		state.produced = mergeProduced(undefined, produced);
	}
	return state;
}

/**
 * Opens threads so that each has one Room: opens that overlap while the store loads share that
 * load, and a Room made meanwhile elsewhere (an import) is the one returned. Two Rooms of one
 * thread would each save over the other (a live follow into one, the panel showing the other).
 */
export class RoomOpener<R extends { readonly id: string }> {
	private readonly opening = new Map<string, Promise<R | undefined>>();

	constructor(
		private readonly loaded: ReadonlyMap<string, R>,
		private readonly load: (id: string) => Promise<RoomState | undefined>,
		private readonly make: (state: RoomState) => R,
	) { }

	open(id: string | undefined): Promise<R | undefined> {
		if (!id) {
			return Promise.resolve(undefined);
		}
		const known = this.loaded.get(id);
		if (known) {
			return Promise.resolve(known);
		}
		const pending = this.opening.get(id);
		if (pending) {
			return pending;
		}
		const load = this.load(id).then(state => this.loaded.get(id) ?? (state ? this.make(state) : undefined));
		this.opening.set(id, load);
		void load.finally(() => this.opening.delete(id)).catch(() => undefined);
		return load;
	}
}
