/*---------------------------------------------------------------------------------------------
 *  Arkestra. The contract every agent in a room fulfils, whatever its provider.
 *--------------------------------------------------------------------------------------------*/

import type { Message } from './room';
import { firstId, secondId, secondSelf } from './secondSelf';

/** Why an agent cannot be invited right now, and what fixes it. */
export type ReadinessFix = 'install' | 'signIn' | 'quota' | 'retry';

export interface Readiness {
	readonly ready: boolean;
	/** Shown in the invite list when the agent is not ready. */
	readonly reason?: string;
	readonly fix?: ReadinessFix;
	/** What the user can do about it right there: sign in, set a key, open the install guide. */
	readonly actions?: readonly ReadinessAction[];
}

export interface ReadinessAction {
	readonly title: string;
	/** A line under the title in the page's popover. */
	readonly detail?: string;
	/** The palette's way (and the way for an action without `secret`). */
	run(): Thenable<unknown> | Promise<unknown>;
	/**
	 * The action needs one secret (an API key): the page asks for it in its own password field
	 * and hands it here, instead of `run` prompting at the top of the window.
	 */
	readonly secret?: {
		readonly label: string;
		readonly placeholder?: string;
		save(value: string): Thenable<unknown> | Promise<unknown>;
	};
}

export type AgentEvent =
	| { readonly kind: 'text'; readonly text: string }
	| { readonly kind: 'tool'; readonly text: string }
	| { readonly kind: 'error'; readonly text: string }
	| { readonly kind: 'usage'; readonly usage: Usage }
	| { readonly kind: 'work'; readonly work: WorkUpdate }
	/**
	 * One raw line of the agent's own output (Claude Code's stream-json, a Codex rollout line), for
	 * what it produced with its tools (AR26): files written, artifacts published. Optional.
	 */
	| { readonly kind: 'line'; readonly line: string };

/**
 * What an agent does beside its answer (AR37), as the vendors' desktop apps show it: its task
 * list, sub-agents, background commands, chapters, and when it waits for the user.
 * `finished` ends the sub-agent or background command with that id; `poll` says that a later
 * `finished` with this id reports the state of the background command `target`.
 */
export type WorkUpdate =
	| { readonly type: 'todos'; readonly items: readonly { readonly text: string; readonly status: 'pending' | 'in_progress' | 'completed' }[] }
	| { readonly type: 'subagent'; readonly id: string; readonly name: string; readonly task?: string; readonly status: 'running' | 'done' | 'error'; readonly result?: string }
	| { readonly type: 'background'; readonly id: string; readonly command: string; readonly status: 'running' | 'done' | 'error'; readonly output?: string }
	| { readonly type: 'finished'; readonly id: string; readonly ok: boolean; readonly text?: string }
	| { readonly type: 'poll'; readonly id: string; readonly target: string; readonly kill?: boolean }
	| { readonly type: 'chapter'; readonly title: string; readonly summary?: string }
	| { readonly type: 'waiting'; readonly reason?: string };

/** Token, context and quota figures an agent reports (AR25); every field is optional. */
export interface Usage {
	/** Tokens of this turn so far (increments: the room adds them up). */
	readonly input?: number;
	readonly output?: number;
	readonly cached?: number;
	/** How full the agent's context is now. */
	readonly context?: { readonly used: number; readonly window?: number };
	/** Cost of this turn in USD, when the agent knows it. */
	readonly costUsd?: number;
	/** The account's quota windows (for example 5 hours, a week): how much is used. */
	readonly limits?: readonly { readonly label: string; readonly usedPercent: number; readonly resetsAt?: string }[];
}


export interface TurnInput {
	readonly roomId: string;
	/** The whole thread from its first message, every author included. */
	readonly transcript: readonly Message[];
	/** 'plan': the room is in Plan mode; the agent may read but must not change anything. */
	readonly mode?: 'plan';
	/** The shared rules and memory (AR23): sent when a session has not seen this version yet. */
	readonly shared?: { readonly text: string; readonly version: string };
	/** The folder this turn works in, when not the project (a Best-of-N attempt's work tree). Local agents only. */
	readonly cwd?: string;
	/** The room's own folder outside the project (a template room's documents): the agent may write there too. Local agents only. */
	readonly folder?: string;
	/** The model and reasoning effort chosen for this agent in this thread (AR38); unset: the agent's own default. */
	readonly model?: string;
	readonly effort?: string;
	/** The name it goes by in this room when that is not its own (Claude 2, beside Claude). */
	readonly self?: string;
}

export interface Agent {
	/** Stable id, unique in the registry, for example `claude` or `codex@dev-szerver`. */
	readonly id: string;
	readonly name: string;
	/** Provider and where it runs, for the invite list: `Claude Code · helyi`. */
	readonly detail: string;
	readiness(): Promise<Readiness>;
	/** One turn: reads the transcript, streams events, resolves when the turn ends. */
	turn(input: TurnInput, onEvent: (event: AgentEvent) => void, signal: AbortSignal): Promise<void>;
	/** The models and efforts the user can choose from (AR38); an agent without it offers no choice. */
	choices?(): Promise<AgentChoices>;
	/** The sessions its CLI already has on its machine (AR39); an agent without it has none to offer. */
	existingSessions?(): Promise<readonly ExistingSession[]>;
	/** The sessions of the agent's claude.ai account (the desktop app's and the phone's list); none: it has none. */
	readonly cloud?: CloudSessions;
	/**
	 * The messages of one of those sessions. With a cursor (the one `watchSession` takes), the
	 * live follow goes on exactly after what was read, so nothing written in between is lost.
	 */
	sessionHistory?(sessionId: string): Promise<readonly SessionEntry[] | SessionHistory>;
	/**
	 * Goes up when the agent reads more out of its session files than before (a kind of line it
	 * used to skip): a thread imported with an older reader reads its session once more.
	 */
	readonly historyVersion?: number;
	/**
	 * Binds the room to an existing session: the next turn continues it (in its folder) and sends
	 * only the messages not in `seen`. Does nothing while the room already has a session here.
	 */
	adoptSession?(roomId: string, session: { readonly id: string; readonly cwd?: string }, seen: readonly string[]): void;
	/** The session this room's turns go on in, the messages and the shared rules' version it has; none yet: undefined. */
	sessionOf?(roomId: string): { readonly id: string; readonly seen: ReadonlySet<string>; readonly shared?: string } | undefined;
	/** Takes that session up again after a restart, with the messages it has; one that is gone is started anew. */
	resumeSession?(roomId: string, session: { readonly id: string; readonly shared?: string }, seen: readonly string[]): void;
	/**
	 * Follows one of those sessions live (it goes on in a terminal or the vendor's app): the
	 * entries appended (or an answer grown) after `cursor`, each with its id, and the cursor to
	 * go on from later. No cursor: from now on. The first call comes once it has caught up.
	 * The turns the room itself sent into the session are left out. `lines`: the session file's
	 * raw lines read for these entries, tool uses included, for the artifacts (AR26); optional.
	 */
	watchSession?(sessionId: string, onEntries: (entries: readonly SessionEntry[], cursor: string, meta?: SessionMeta, lines?: readonly string[]) => void, cursor?: string): { dispose(): void };
	/** The account's quota windows now (the share used of a week, of five hours), as its vendor's app shows them; none: not known. */
	quota?(): Promise<readonly { readonly label: string; readonly usedPercent: number; readonly resetsAt?: string }[]>;
	/** What a session's folder on the agent's machine has changed in git (files, added and removed lines; `?`: new), as the apps count it. */
	worktreeChanges?(cwd: string): Promise<readonly { readonly path: string; readonly added?: number; readonly removed?: number; readonly status: 'M' | '?' }[]>;
	/** Live: each session on its machine as it starts and ends a turn (its file's writes); none: not known live. */
	watchStates?(onState: (s: { readonly id: string; readonly state: 'run' | 'idle'; readonly at: number; readonly doing?: string; readonly bg?: readonly { readonly id: string; readonly name: string; readonly since: string }[]; readonly done?: number }) => void): { dispose(): void };
}

/** A session the agent's own CLI already has on its machine (AR39): started in a terminal, an IDE, or earlier. */
export interface ExistingSession {
	readonly id: string;
	readonly title: string;
	/** The folder the session worked in, on the agent's machine. */
	readonly cwd?: string;
	/** ISO time of its last activity. */
	readonly updatedAt: string;
	/** Its id in the claude.ai account (`cse_…`) when the desktop app or the phone has it too. */
	readonly bridge?: string;
	/** The session that started this one (a Codex sub-agent thread's parent thread), same CLI. */
	readonly parent?: string;
	/** Its id in the Claude desktop app (`local_…`), read while the session runs. */
	readonly host?: string;
	/** The desktop-app id (`local_…`) of the session that started this one (a linked session). */
	readonly parentHost?: string;
}

/** A session's messages as read, and where the live follow goes on from. */
export interface SessionHistory {
	readonly entries: readonly SessionEntry[];
	readonly cursor?: string;
	/** The session file's raw lines read, tool uses included, for the artifacts (AR26); optional. */
	readonly lines?: readonly string[];
	/** What the session file says about the session itself, when it says it. */
	readonly meta?: SessionMeta;
}

/** A session's model and context fill, as its file tells them (the latest model call). */
export interface SessionMeta {
	/** The model id of the latest answer, for example `claude-opus-5-5`. */
	readonly model?: string;
	/** Tokens in the context at the latest model call. */
	readonly context?: number;
	/** The size of that context window, when the file tells it (Codex does). */
	readonly window?: number;
}

/** One message of an existing session, as the thread shows it. */
export interface SessionEntry {
	/** `system`: a short line of the session's own (a background task finished). */
	readonly role: 'user' | 'agent' | 'system';
	readonly text: string;
	readonly at?: string;
	/** Stable within the session: the same entry read again (or grown) has the same id. */
	readonly id?: string;
}

/** What an agent can run with: its models, each with the reasoning efforts it knows (none: no effort choice). */
export interface AgentChoices {
	readonly models: readonly { readonly id: string; readonly label: string; readonly detail?: string; readonly efforts?: readonly string[]; readonly defaultEffort?: string }[];
}

export interface InviteEntry {
	readonly agent: Agent;
	readonly readiness: Readiness;
}

/** Every agent Arkestra knows of. Adapters (Claude Code, Codex, OpenAI, ACP) register here. */
export class AgentRegistry {
	private readonly agents = new Map<string, Agent>();
	private readonly listeners = new Set<() => void>();
	/** The second selves handed out: one per agent, for as long as the agent is here. */
	private readonly seconds = new WeakMap<Agent, Agent>();

	/** Called when an agent comes or goes (a machine added or removed). */
	onDidChange(listener: () => void): { dispose(): void } {
		this.listeners.add(listener);
		return { dispose: () => { this.listeners.delete(listener); } };
	}

	register(agent: Agent): { dispose(): void } {
		if (this.agents.has(agent.id)) {
			throw new Error(`agent already registered: ${agent.id}`);
		}
		this.agents.set(agent.id, agent);
		this.listeners.forEach(l => l());
		return { dispose: () => { this.agents.delete(agent.id); this.listeners.forEach(l => l()); } };
	}

	/** The agent with this id; the second self of one that is here too (secondSelf.ts). */
	get(id: string): Agent | undefined {
		const agent = this.agents.get(id);
		const first = agent ? undefined : this.agents.get(firstId(id));
		if (!first) {
			return agent;
		}
		const known = this.seconds.get(first) ?? secondSelf(first);
		this.seconds.set(first, known);
		return known;
	}

	/** Every registered agent. */
	all(): Agent[] {
		return [...this.agents.values()];
	}

	/**
	 * Every known agent with its readiness: ready ones first, each group by name. One that is in the room
	 * already (`exclude`) and ready can come once more, as its second self.
	 */
	async inviteList(exclude: readonly string[] = []): Promise<InviteEntry[]> {
		const candidates = [...this.agents.values()].filter(a => !exclude.includes(a.id));
		const entries = await Promise.all(candidates.map(async agent => {
			let readiness: Readiness;
			try {
				readiness = await agent.readiness();
			} catch (error) {
				readiness = { ready: false, reason: String(error instanceof Error ? error.message : error), fix: 'retry' };
			}
			return { agent, readiness };
		}));
		const again = await Promise.all(exclude.filter(id => this.agents.has(id) && !exclude.includes(secondId(id))).map(async id => {
			const agent = this.get(secondId(id))!;
			return { agent, readiness: await agent.readiness().catch((): Readiness => ({ ready: false })) };
		}));
		entries.push(...again.filter(e => e.readiness.ready));
		return entries.sort((a, b) =>
			Number(b.readiness.ready) - Number(a.readiness.ready) || a.agent.name.localeCompare(b.agent.name));
	}
}

/** A session of the claude.ai account, as the desktop app and the phone list it. */
export interface CloudSession {
	readonly id: string;
	readonly title: string;
	readonly archived: boolean;
	/** ISO time of its last activity, when known. */
	readonly at?: string;
	/** What its Claude does now: `running`, `idle`, or `requires_action` (it waits for the user). */
	readonly worker?: string;
	/** It has an answer the user has not seen in any app. */
	readonly unread?: boolean;
	/** How full its context is, as its Claude last reported it. */
	readonly context?: { readonly used: number; readonly max: number };
}

/** The claude.ai account's sessions: archiving, restoring or renaming one there shows in every app. */
export interface CloudSessions {
	list(): Promise<readonly CloudSession[]>;
	archive(id: string): Promise<void>;
	unarchive(id: string): Promise<void>;
	rename(id: string, title: string): Promise<void>;
	/** Seen here: no app shows it as unread any more. */
	markRead(id: string): Promise<void>;
}
