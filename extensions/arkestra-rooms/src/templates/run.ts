/*---------------------------------------------------------------------------------------------
 *  Arkestra. Runs a template engine in a room: every delivery becomes an instruction for one
 *  agent in the thread, each agent works through its own queue (the two work in parallel,
 *  as in every room), and every answer goes back to the engine.
 *--------------------------------------------------------------------------------------------*/

import { tr } from '../language';
import type { AgentEvent } from '../agent';
import { passQuota, type QuotaHit } from '../quotaStop';
import type { Room } from '../room';
import { TemplateEngine, type TemplateIO } from './engine';
import { other, type Role } from './signals';
import type { TemplateState } from './types';

export type RunEvent =
	| { readonly kind: 'start'; readonly role: Role; readonly name: string }
	| { readonly kind: 'agent'; readonly role: Role; readonly name: string; readonly event: AgentEvent }
	| { readonly kind: 'answer'; readonly role: Role; readonly name: string; readonly text: string }
	| { readonly kind: 'notice'; readonly text: string }
	| { readonly kind: 'wait'; readonly role: Role; readonly name: string; readonly question: string }
	| { readonly kind: 'end'; readonly reason: string }
	| { readonly kind: 'paused'; readonly reason: string }
	| { readonly kind: 'settled' };

export type RunOutcome = 'ended' | 'waiting' | 'paused' | 'idle';

/** What a page needs of a template run: the run itself, or the room engine's run seen from a page (RemoteRun). */
export type RunHandle = Pick<TemplateRun, 'state' | 'busy' | 'paused' | 'on' | 'settled' | 'pause' | 'start' | 'word'>;

/** Why a run stopped, from its state. */
export function outcomeOf(state: TemplateState, paused: string | undefined): RunOutcome {
	if (state.ended) {
		return 'ended';
	}
	if (paused) {
		return 'paused';
	}
	return Object.keys(state.waiting).length ? 'waiting' : 'idle';
}

export class TemplateRun {
	readonly engine: TemplateEngine;
	private readonly pending: Record<Role, boolean> = { A: false, B: false };
	private readonly running: Partial<Record<Role, Promise<void>>> = {};
	private readonly listeners = new Set<(e: RunEvent) => void>();
	private abort = new AbortController();
	private pausedWith: string | undefined;
	/** Whose turn was cut or failed: a bare Continue gives it to them again. */
	private readonly cut = new Set<Role>();
	/** The limit that paused the room (quotaStop.ts); going on lets it pass. */
	private quota: QuotaHit | undefined;

	constructor(private readonly room: Room, readonly state: TemplateState, io: TemplateIO, private readonly onActivity?: (role: Role, agentId: string, event: AgentEvent | { kind: 'start' } | { kind: 'end' }) => void) {
		this.engine = new TemplateEngine(state, io, {
			deliver: (role, text) => {
				this.room.post(text, [state.members[role].id], `Arkestra → ${state.members[role].name}`);
				this.pending[role] = true;
				this.kick(role);
			},
			notice: text => {
				this.room.post(text);
				this.emit({ kind: 'notice', text });
			},
			wait: (role, question) => this.emit({ kind: 'wait', role, name: state.members[role].name, question }),
			end: reason => {
				this.room.post(tr(`Vége: ${reason}`, `Ended: ${reason}`));
				this.emit({ kind: 'end', reason });
			},
			changed: () => {
				this.room.state.template = state;
				this.room.touch();
			},
		});
	}

	get busy(): boolean {
		return !!(this.running.A || this.running.B);
	}

	get paused(): string | undefined {
		return this.pausedWith;
	}

	/** Starts the template: its first deliveries. */
	async start(): Promise<void> {
		this.engine.start();
	}

	/** The user's word to the room. */
	async word(word: TemplateWord): Promise<void> {
		await templateWord(this, this.room, word);
	}

	/** The running turns' signal: the room engine finds a turn's room by it. */
	get signal(): AbortSignal {
		return this.abort.signal;
	}

	on(listener: (e: RunEvent) => void): { dispose(): void } {
		this.listeners.add(listener);
		return { dispose: () => { this.listeners.delete(listener); } };
	}

	/** Resolves when no agent works or waits for a turn: why it stopped. */
	settled(): Promise<RunOutcome> {
		if (!this.busy) {
			return Promise.resolve(this.outcome());
		}
		return new Promise(resolve => {
			const sub = this.on(e => {
				if (e.kind === 'settled') {
					sub.dispose();
					resolve(this.outcome());
				}
			});
		});
	}

	/** Stops the running turns; the room keeps its state, and the user's next word resumes it. */
	pause(reason: string): void {
		this.pausedWith = reason;
		this.abort.abort();
		this.emit({ kind: 'paused', reason });
	}

	/** The engine restarted while these agents worked: the room stands paused, and Continue gives them the turn again. */
	interrupted(agentIds: readonly string[], reason: string): void {
		for (const role of ['A', 'B'] as Role[]) {
			if (agentIds.includes(this.state.members[role].id)) {
				this.cut.add(role);
			}
		}
		this.pausedWith = reason;
	}

	wasCut(role: Role): boolean {
		return this.cut.has(role);
	}

	/** Clears a pause before the user's word or Continue goes to the engine. */
	unpause(): void {
		if (this.abort.signal.aborted) {
			this.abort = new AbortController();
		}
		if (this.quota) {
			passQuota(this.room.state, this.quota);
			this.quota = undefined;
		}
		this.pausedWith = undefined;
	}

	/** Mentions of the members (@Codex) in the user's text: who it is for. */
	addressed(text: string): Role[] {
		const roles: Role[] = [];
		// The longer name first, and out of the text once read: `@Claude 2` does not speak to Claude.
		for (const role of (['A', 'B'] as Role[]).sort((a, b) => this.state.members[b].name.length - this.state.members[a].name.length)) {
			const name = this.state.members[role].name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const said = new RegExp(`(^|[^\\p{L}\\p{N}_@])@${name}`, 'giu');
			if (said.test(text)) {
				roles.push(role);
				text = text.replace(said, '$1');
			}
		}
		return roles.sort();
	}

	private outcome(): RunOutcome {
		return outcomeOf(this.state, this.pausedWith);
	}

	private emit(e: RunEvent): void {
		for (const listener of [...this.listeners]) {
			listener(e);
		}
	}

	private kick(role: Role): void {
		if (this.running[role] || this.pausedWith) {
			return;
		}
		const member = this.state.members[role];
		this.running[role] = (async () => {
			try {
				while (this.pending[role] && !this.pausedWith) {
					const hit = await this.room.overQuota();
					if (this.pausedWith) {
						break;
					}
					if (hit) {
						// The other agent finishes its turn; the room pauses when nobody works.
						this.quota = hit;
						this.cut.add(role);
						break;
					}
					this.pending[role] = false;
					this.cut.delete(role);
					this.emit({ kind: 'start', role, name: member.name });
					const reply = await this.room.turnOf(member.id, (agent, event) => {
						this.onActivity?.(role, agent.id, event);
						if (event.kind !== 'start' && event.kind !== 'end') {
							this.emit({ kind: 'agent', role, name: member.name, event });
						}
					}, this.abort.signal);
					if (this.pausedWith) {
						break;
					}
					this.emit({ kind: 'answer', role, name: member.name, text: reply });
					if (!reply.trim() || /^\[error\]/.test(reply.trim())) {
						// An agent that failed or said nothing stops the room; the user's word resumes it.
						this.pause(reply.trim() ? `${member.name}: ${reply.trim().replace(/^\[error\]\s*/, '')}` : tr(`${member.name} nem válaszolt.`, `${member.name} gave no answer.`));
						break;
					}
					await this.engine.answer(role, reply);
				}
			} catch (error) {
				this.pause(`${member.name}: ${error instanceof Error ? error.message : String(error)}`);
			} finally {
				if (this.pausedWith) {
					this.cut.add(role);
				}
				this.running[role] = undefined;
				if (!this.running[other(role)]) {
					if (this.quota && !this.pausedWith && !this.state.ended) {
						this.pause(this.quota.text);
					}
					this.emit({ kind: 'settled' });
				}
			}
		})();
	}
}

/** The user's word to a template room: a plain message, /continue or /approve. */
export interface TemplateWord {
	readonly command?: string;
	/** The message with its @-referenced material. */
	readonly prompt: string;
	/** The user's own text: addressing (@Codex) and "is there a message" read it. */
	readonly raw: string;
	/** What a bare /continue tells a waiting agent. */
	readonly continueText: string;
}

/** Hands the user's word to the template; the page and the room engine both send through here. */
export async function templateWord(run: TemplateRun, room: Room, word: TemplateWord): Promise<void> {
	run.unpause();
	if (word.command === 'continue') {
		if (run.state.pending) {
			run.engine.resume();
		} else if (word.raw.trim()) {
			room.addUser(word.prompt);
			await run.engine.user(word.prompt, run.addressed(word.raw));
		} else {
			run.state.ended = undefined;
			for (const role of ['A', 'B'] as Role[]) {
				if (run.state.waiting[role] === undefined && !run.wasCut(role)) {
					continue;
				}
				await run.engine.user(word.continueText, [role]);
			}
		}
	} else if (word.command === 'approve') {
		if (word.raw.trim()) {
			room.addUser(word.prompt);
		}
		run.engine.approvePlan(word.prompt.trim());
	} else {
		room.addUser(word.prompt);
		await run.engine.user(word.prompt, run.addressed(word.raw));
	}
}
