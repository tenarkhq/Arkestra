/*---------------------------------------------------------------------------------------------
 *  Arkestra. The room engine: one process that owns the rooms and runs the agents' turns, so a
 *  turn goes on when its page is closed and every page sees the same rooms (docs/engine.md).
 *--------------------------------------------------------------------------------------------*/

import { createServer, type Socket } from 'node:net';
import { mkdirSync, rmSync, chmodSync } from 'node:fs';
import * as path from 'node:path';
import { Room, type RoomState, type Message } from '../../extensions/arkestra-rooms/src/room';
import { RoomStore } from '../../extensions/arkestra-rooms/src/store';
import { AgentRegistry, type Agent, type AgentEvent } from '../../extensions/arkestra-rooms/src/agent';
import { Peer } from '../../extensions/arkestra-rooms/src/engineWire';
import { ClaudeCodeAgent } from '../../extensions/arkestra-claude/src/claudeCode';
import { CodexAgent } from '../../extensions/arkestra-codex/src/codexAgent';

const SOCKET = process.env.ARKESTRA_ENGINE_SOCKET;
const ROOMS = process.env.ARKESTRA_ROOMS_DIR;
if (!SOCKET || !ROOMS) {
	console.error('arkestra-engine: set ARKESTRA_ENGINE_SOCKET and ARKESTRA_ROOMS_DIR');
	process.exit(2);
}

const store = new RoomStore(ROOMS);
const registry = new AgentRegistry();
const rooms = new Map<string, Room>();
const running = new Map<string, AbortController>();
const pages = new Set<Peer>();
/** The page that started each room's running turn: its hooks (checkpoints, memory, attachments) are asked there. */
const owner = new Map<string, Peer>();

const broadcast = (notice: { event: string; [key: string]: unknown }) => pages.forEach(p => p.notify(notice));

/** One page's answer, or undefined when no page is there to answer (the page was closed mid-turn). */
async function ask<T>(roomId: string, method: string, params: unknown): Promise<T | undefined> {
	const peer = [owner.get(roomId), ...pages].find(p => p && !p.closed);
	return peer ? await peer.request<T>(method, params).catch(() => undefined) : undefined;
}

function track(room: Room): Room {
	rooms.set(room.id, room);
	room.shared = () => ask(room.id, 'hook.shared', { roomId: room.id });
	room.forAgent = async (agent, messages) => await ask<Message[]>(room.id, 'hook.forAgent', { roomId: room.id, agentId: agent.id, messages }) ?? messages;
	room.afterTurn = async (agent, reply) => { await ask(room.id, 'hook.afterTurn', { roomId: room.id, agentId: agent.id, reply }); };
	room.onDidChange(() => {
		void store.save(room.state);
		broadcast({ event: 'room', state: room.state });
	});
	return room;
}

async function roomOf(id: string): Promise<Room> {
	const known = rooms.get(id);
	if (known) {
		return known;
	}
	const state = await store.load(id);
	if (!state) {
		throw new Error(`no such room: ${id}`);
	}
	return rooms.get(id) ?? track(new Room(state, registry));
}

// ---- the agents, built from what the pages' adapters send (their settings and keys live in the editor)

interface AgentConfig { readonly command?: string; readonly model?: string; readonly permissionMode?: string; readonly sandbox?: CodexSandbox; readonly auth?: string; readonly apiKey?: string; readonly cwd?: string; readonly apiKeyHome?: string; readonly rules?: { allow: string[]; deny: string[] } }
type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access';
const configs = new Map<string, AgentConfig>();
const built = new Map<string, { dispose(): void }>();

function build(kind: string, c: AgentConfig): Agent | undefined {
	const cwd = () => c.cwd;
	if (kind === 'claude') {
		return new ClaudeCodeAgent({
			command: c.command || 'claude', model: c.model, permissionMode: c.permissionMode || 'acceptEdits', cwd,
			permissionRules: () => c.rules ?? { allow: [], deny: [] },
			apiKey: async () => c.auth === 'subscription' ? undefined : c.apiKey,
		});
	}
	if (kind === 'codex') {
		return new CodexAgent({
			command: c.command || 'codex', model: c.model, sandbox: c.sandbox || 'workspace-write', cwd,
			apiKeyHome: c.apiKeyHome || path.join(ROOMS!, '..', 'codex-home'),
			auth: async () => c.auth === 'subscription' ? { mode: 'subscription' } : (c.auth === 'apiKey' || c.apiKey) ? { mode: 'apiKey', key: c.apiKey } : { mode: 'subscription' },
			permissions: {
				active: () => !!c.rules && c.rules.allow.length + c.rules.deny.length > 0,
				ask: async (request, signal) => {
					const roomId = [...running.entries()].find(([, a]) => a.signal === signal)?.[0] ?? '';
					return await ask<'allow' | 'deny'>(roomId, 'hook.permission', { agent: 'Codex', machine: 'local', request }) ?? undefined;
				},
			},
		});
	}
	return undefined;
}

function configure(kind: string, c: AgentConfig): void {
	if (JSON.stringify(configs.get(kind)) === JSON.stringify(c)) {
		return;
	}
	configs.set(kind, c);
	built.get(kind)?.dispose();
	const agent = build(kind, c);
	if (agent) {
		built.set(kind, registry.register(agent));
	}
}

// ---- the methods a page calls

type Sink = (agent: Agent, event: AgentEvent | { kind: 'start' } | { kind: 'end' }) => void;
const sinkFor = (roomId: string): Sink => (agent, event) => broadcast({ event: 'turn', roomId, agentId: agent.id, turn: event });

async function turn<T>(roomId: string, peer: Peer, run: (room: Room, signal: AbortSignal) => Promise<T>): Promise<T> {
	const room = await roomOf(roomId);
	const abort = new AbortController();
	running.set(roomId, abort);
	owner.set(roomId, peer);
	broadcast({ event: 'running', roomId, running: true });
	try {
		return await run(room, abort.signal);
	} finally {
		if (running.get(roomId) === abort) {
			running.delete(roomId);
			owner.delete(roomId);
		}
		broadcast({ event: 'running', roomId, running: false });
	}
}

/** The fields a page may change itself; the messages are the engine's (they change through post, say, ...). */
function update(room: Room, from: RoomState): void {
	const { messages: _m, id: _i, roster: _r, ...rest } = from;
	for (const key of Object.keys(room.state) as (keyof RoomState)[]) {
		if (key !== 'messages' && key !== 'id' && key !== 'roster' && !(key in rest)) {
			delete (room.state as any)[key];
		}
	}
	Object.assign(room.state, rest);
	room.touch();
}

async function handle(peer: Peer, method: string, p: any): Promise<unknown> {
	switch (method) {
		case 'config.set': configure(p.kind, p.config ?? {}); return true;
		case 'rooms.list': {
			const saved = await store.list();
			return saved.map(s => rooms.get(s.id)?.state ?? s);
		}
		case 'rooms.running': return [...running.keys()];
		case 'room.get': return (await roomOf(p.id).catch(() => undefined))?.state ?? null;
		case 'room.create': {
			const room = rooms.get(p.state.id) ?? track(new Room(p.state, registry));
			await store.save(room.state);
			broadcast({ event: 'room', state: room.state });
			return room.state;
		}
		case 'room.delete': rooms.delete(p.id); await store.remove(p.id); broadcast({ event: 'removed', roomId: p.id }); return true;
		case 'room.update': {
			const known = rooms.get(p.state.id) ?? await roomOf(p.state.id).catch(() => undefined);
			if (known) {
				update(known, p.state);
			} else {
				const room = track(new Room(p.state, registry));
				await store.save(room.state);
				broadcast({ event: 'room', state: room.state });
			}
			return true;
		}
		case 'room.say': await turn(p.id, peer, (room, signal) => room.say(p.text, sinkFor(room.id), signal, p.to)); return true;
		case 'room.turnOf': return await turn(p.id, peer, (room, signal) => room.turnOf(p.agentId, sinkFor(room.id), signal));
		case 'room.stop': running.get(p.id)?.abort(); return true;
		case 'room.invite': await (await roomOf(p.id)).invite(p.agentId); return true;
		case 'room.remove': (await roomOf(p.id)).remove(p.agentId); return true;
		case 'room.post': (await roomOf(p.id)).post(p.text, p.to, p.name); return true;
		case 'room.addUser': (await roomOf(p.id)).addUser(p.text); return true;
		case 'room.followed': (await roomOf(p.id)).followed(p.agentId, p.entries, p.cursor, p.meta, p.lines); return true;
		case 'room.produce': return (await roomOf(p.id)).produce(p.agentId, p.lines);
		case 'room.touch': (await roomOf(p.id)).touch(); return true;
	}
	throw new Error(`unknown method: ${method}`);
}

// ---- the socket, in a folder only this account can open

mkdirSync(path.dirname(SOCKET), { recursive: true, mode: 0o700 });
rmSync(SOCKET, { force: true });
const server = createServer((socket: Socket) => {
	const peer: Peer = new Peer(socket, (method, params) => handle(peer, method, params), () => { }, () => pages.delete(peer));
	pages.add(peer);
});
server.listen(SOCKET, () => {
	chmodSync(SOCKET, 0o600);
	console.log(`arkestra-engine: ${SOCKET}, rooms in ${ROOMS}`);
});
const stop = () => { for (const a of running.values()) { a.abort(); } server.close(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
