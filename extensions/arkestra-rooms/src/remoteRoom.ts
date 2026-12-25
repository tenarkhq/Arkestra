/*---------------------------------------------------------------------------------------------
 *  Arkestra. A page's side of the room engine (docs/engine.md): the rooms live in the engine process,
 *  and RemoteRoom and EngineStore give the views the same surface as Room and RoomStore.
 *--------------------------------------------------------------------------------------------*/

import { connect } from 'node:net';
import { Room, type RoomState, type TurnSink } from './room';
import type { Agent, AgentEvent, AgentRegistry } from './agent';
import { Peer, type Notice } from './engineWire';
import type { HiddenSessions } from './leftBar';
import { outcomeOf, type RunEvent, type RunHandle, type RunOutcome, type TemplateWord } from './templates/run';
import type { TemplateState } from './templates/types';

/** A template run's news from the engine: the event, and whether the run still works or is paused after it. */
export interface RunNotice { readonly roomId: string; readonly run: RunEvent; readonly busy: boolean; readonly paused?: string }

type Hook = (params: any) => Promise<unknown>;

export class EngineClient {
	private readonly roomListeners = new Set<(state: RoomState) => void>();
	private readonly turnListeners = new Set<(roomId: string, agentId: string, event: AgentEvent | { kind: 'start' } | { kind: 'end' }) => void>();
	private readonly runningListeners = new Set<(roomId: string, running: boolean) => void>();
	private readonly hiddenListeners = new Set<(hidden: HiddenSessions) => void>();
	private readonly removedListeners = new Set<(roomId: string) => void>();
	private readonly sectionListeners = new Set<(sections: unknown) => void>();
	private readonly doneListeners = new Set<(id: number) => void>();
	private readonly runListeners = new Set<(notice: RunNotice) => void>();
	readonly hooks = new Map<string, Hook>();
	private constructor(readonly peer: Peer) { }

	/** The engine at `socketPath`, or undefined when none listens there. */
	static connect(socketPath: string): Promise<EngineClient | undefined> {
		return new Promise(resolve => {
			const socket = connect(socketPath);
			socket.once('error', () => resolve(undefined));
			socket.once('connect', () => {
				let client: EngineClient;
				const peer = new Peer(socket, (method, params) => {
					const hook = client.hooks.get(method);
					return hook ? hook(params) : Promise.reject(new Error(`no hook: ${method}`));
				}, notice => client.notice(notice), () => { });
				client = new EngineClient(peer);
				resolve(client);
			});
		});
	}

	request<T = unknown>(method: string, params?: unknown): Promise<T> {
		return this.peer.request<T>(method, params);
	}

	onRoom(listener: (state: RoomState) => void): { dispose(): void } {
		this.roomListeners.add(listener);
		return { dispose: () => this.roomListeners.delete(listener) };
	}

	onTurn(listener: (roomId: string, agentId: string, event: AgentEvent | { kind: 'start' } | { kind: 'end' }) => void): { dispose(): void } {
		this.turnListeners.add(listener);
		return { dispose: () => this.turnListeners.delete(listener) };
	}

	onRunning(listener: (roomId: string, running: boolean) => void): { dispose(): void } {
		this.runningListeners.add(listener);
		return { dispose: () => this.runningListeners.delete(listener) };
	}

	/** The sessions deleted from the lists changed. */
	onHidden(listener: (hidden: HiddenSessions) => void): { dispose(): void } {
		this.hiddenListeners.add(listener);
		return { dispose: () => this.hiddenListeners.delete(listener) };
	}

	/** A room was deleted, on this page or another. */
	onRemoved(listener: (roomId: string) => void): { dispose(): void } {
		this.removedListeners.add(listener);
		return { dispose: () => this.removedListeners.delete(listener) };
	}

	/** The left bar's sections changed on another page. */
	onSections(listener: (sections: unknown) => void): { dispose(): void } {
		this.sectionListeners.add(listener);
		return { dispose: () => this.sectionListeners.delete(listener) };
	}

	/** A permission question was answered (on this page or another) or its turn stopped. */
	onPermissionDone(listener: (id: number) => void): { dispose(): void } {
		this.doneListeners.add(listener);
		return { dispose: () => this.doneListeners.delete(listener) };
	}

	onRun(listener: (notice: RunNotice) => void): { dispose(): void } {
		this.runListeners.add(listener);
		return { dispose: () => this.runListeners.delete(listener) };
	}

	private notice(notice: Notice): void {
		if (notice.event === 'room') {
			this.roomListeners.forEach(l => l(notice.state as RoomState));
		} else if (notice.event === 'turn') {
			this.turnListeners.forEach(l => l(notice.roomId as string, notice.agentId as string, notice.turn as AgentEvent));
		} else if (notice.event === 'running') {
			this.runningListeners.forEach(l => l(notice.roomId as string, notice.running as boolean));
		} else if (notice.event === 'hidden') {
			this.hiddenListeners.forEach(l => l(notice.hidden as HiddenSessions));
		} else if (notice.event === 'removed') {
			this.removedListeners.forEach(l => l(notice.roomId as string));
		} else if (notice.event === 'sections') {
			this.sectionListeners.forEach(l => l(notice.sections));
		} else if (notice.event === 'permission.done') {
			this.doneListeners.forEach(l => l(notice.id as number));
		} else if (notice.event === 'template') {
			this.runListeners.forEach(l => l(notice as unknown as RunNotice));
		}
	}
}

/** A room whose state is the engine's: every change goes to the engine, and the engine's changes come back here. */
export class RemoteRoom extends Room {
	constructor(state: RoomState, private readonly agents: AgentRegistry, private readonly engine: EngineClient) {
		super(state, agents);
	}

	/** The engine's newest state, written into the same object (the views keep references to it). */
	mirror(state: RoomState): void {
		const target = this.state as unknown as Record<string, unknown>;
		for (const key of Object.keys(target)) {
			if (!(key in state)) {
				delete target[key];
			}
		}
		Object.assign(target, state);
		Room.prototype.touch.call(this);
	}

	private fire(method: string, params: Record<string, unknown>): void {
		void this.engine.request(method, { id: this.id, ...params }).catch(() => undefined);
	}

	override async invite(agentId: string): Promise<void> {
		await this.engine.request('room.invite', { id: this.id, agentId });
	}

	override remove(agentId: string): void {
		this.fire('room.remove', { agentId });
	}

	override addUser(text: string): void {
		this.fire('room.addUser', { text });
	}

	override post(text: string, to?: readonly string[], name?: string): void {
		this.fire('room.post', { text, to, name });
	}

	override followed(agentId: string, entries: readonly unknown[], cursor?: string, meta?: unknown, lines?: readonly string[]): void {
		this.fire('room.followed', { agentId, entries, cursor, meta, lines });
	}

	override stepRounds(up: boolean): void {
		this.fire('room.rounds', { up });
	}

	override stepQuota(up: boolean): void {
		this.fire('room.quota', { up });
	}

	/** A message typed while the agents work; false: nobody works any more, so it goes as a new one. */
	override async join(text: string): Promise<boolean> {
		return await this.engine.request<boolean>('room.interject', { id: this.id, text });
	}

	override produce(agentId: string, lines: readonly string[]): boolean {
		this.fire('room.produce', { agentId, lines });
		return false;
	}

	/** The views changed this room's fields (mode, choices, links, ...): the engine takes them and tells every page. */
	override touch(): void {
		void this.engine.request('room.update', { state: this.state }).catch(() => undefined);
	}

	override async say(text: string, sink: TurnSink, signal: AbortSignal, to?: readonly string[]): Promise<void> {
		await this.streamed(sink, signal, () => this.engine.request('room.say', { id: this.id, text, to }));
	}

	override async turnOf(agentId: string, sink: TurnSink, signal: AbortSignal): Promise<string> {
		return await this.streamed(sink, signal, () => this.engine.request<string>('room.turnOf', { id: this.id, agentId }));
	}

	/** Runs one engine turn of this room with its live events going to `sink`; the signal stops it in the engine. */
	/** True while this page runs one of the room's turns (it shows the turn itself; other pages follow the engine's notices). */
	streaming = 0;

	private async streamed<T>(sink: TurnSink, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
		this.streaming++;
		try {
			return await this.streamedHere(sink, signal, run);
		} finally {
			this.streaming--;
		}
	}

	private async streamedHere<T>(sink: TurnSink, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
		const events = this.engine.onTurn((roomId, agentId, event) => {
			if (roomId === this.id) {
				const agent: Agent = this.agents.get(agentId) ?? { id: agentId, name: agentId, detail: '', readiness: async () => ({ ready: true }), turn: async () => { } };
				sink(agent, event);
			}
		});
		const stop = () => void this.engine.request('room.stop', { id: this.id }).catch(() => undefined);
		signal.addEventListener('abort', stop);
		try {
			return await run();
		} finally {
			signal.removeEventListener('abort', stop);
			events.dispose();
		}
	}
}

/** RoomStore's surface over the engine: the engine saves, this only asks and tells. */
export class EngineStore {
	constructor(private readonly engine: EngineClient) { }

	async save(state: RoomState): Promise<void> {
		await this.engine.request('room.update', { state });
	}

	async load(id: string): Promise<RoomState | undefined> {
		return await this.engine.request<RoomState | null>('room.get', { id }) ?? undefined;
	}

	async remove(id: string): Promise<void> {
		await this.engine.request('room.delete', { id });
	}

	async list(): Promise<RoomState[]> {
		return await this.engine.request<RoomState[]>('rooms.list');
	}
}

/**
 * The store of a page whose room engine is configured but not reachable. The engine's rooms folder is not
 * written from here, so a page never becomes a second writer beside the engine: nothing is listed, and saving fails.
 */
export class UnreachableStore {
	async save(): Promise<void> {
		throw new Error('the room engine is not reachable');
	}

	async load(): Promise<RoomState | undefined> {
		return undefined;
	}

	async remove(): Promise<void> {
		throw new Error('the room engine is not reachable');
	}

	async list(): Promise<RoomState[]> {
		return [];
	}
}

/**
 * A template room's run as a page sees it: the run itself is in the room engine, so it goes on when the page
 * is closed; the page sends the user's words and follows the run's events.
 */
export class RemoteRun implements RunHandle {
	private readonly listeners = new Set<(e: RunEvent) => void>();
	private working = false;
	private pausedWith: string | undefined;
	private readonly sub: { dispose(): void };

	constructor(private readonly room: Room, private readonly engine: EngineClient) {
		this.sub = engine.onRun(n => {
			if (n.roomId !== room.id) {
				return;
			}
			this.working = n.busy;
			this.pausedWith = n.paused;
			for (const listener of [...this.listeners]) {
				listener(n.run);
			}
		});
	}

	get state(): TemplateState {
		return this.room.state.template!;
	}

	get busy(): boolean {
		return this.working;
	}

	get paused(): string | undefined {
		return this.pausedWith;
	}

	on(listener: (e: RunEvent) => void): { dispose(): void } {
		this.listeners.add(listener);
		return { dispose: () => { this.listeners.delete(listener); } };
	}

	settled(): Promise<RunOutcome> {
		if (!this.working) {
			return Promise.resolve(outcomeOf(this.state, this.pausedWith));
		}
		return new Promise(resolve => {
			const sub = this.on(e => {
				if (e.kind === 'settled') {
					sub.dispose();
					resolve(outcomeOf(this.state, this.pausedWith));
				}
			});
		});
	}

	pause(reason: string): void {
		void this.engine.request('template.pause', { id: this.room.id, reason }).catch(() => undefined);
	}

	async start(): Promise<void> {
		this.take(await this.engine.request<RunStatus>('template.start', { id: this.room.id }));
	}

	async word(word: TemplateWord): Promise<void> {
		this.take(await this.engine.request<RunStatus>('template.word', { id: this.room.id, word }));
	}

	/** Where the run is now, as the page opens a room. */
	async refresh(): Promise<void> {
		this.take(await this.engine.request<RunStatus>('template.status', { id: this.room.id }));
	}

	dispose(): void {
		this.sub.dispose();
	}

	private take(status: RunStatus): void {
		this.working = status.busy;
		this.pausedWith = status.paused;
	}
}

/** A run's answer to the page's request: whether it works, and why it is paused. */
export interface RunStatus { readonly busy: boolean; readonly paused?: string }
