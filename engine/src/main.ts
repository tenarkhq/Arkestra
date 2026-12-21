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
import { OpenAIAgent } from '../../extensions/arkestra-openai/src/openaiAgent';
import { AcpAgent } from '../../extensions/arkestra-acp/src/acpAgent';
import { remoteFiles } from '../../extensions/arkestra-acp/src/host';
import { remoteSpawn, type Machine } from '../../extensions/arkestra-connections/src/ssh';
import { decide, fromAcpToolCall, type PermissionRequest } from '../../extensions/arkestra-rooms/src/permissions';
import { homedir } from 'node:os';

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
	if (!peer) {
		return undefined;
	}
	const answer = peer.request<T>(method, params).catch(() => undefined);
	// A permission waits for the user; the page's other answers come at once, and a page that hangs does not stop the turn.
	return method === 'hook.permission' ? await answer : await Promise.race([answer, new Promise<undefined>(r => setTimeout(r, 30_000).unref())]);
}

/** One room's saves one after another: two at once would race over the same temporary file. */
const saving = new Map<string, Promise<void>>();
function save(room: Room): void {
	const next = (saving.get(room.id) ?? Promise.resolve()).then(() => store.save(room.state)).catch(e => console.error(`arkestra-engine: saving ${room.id}: ${(e as Error).message}`));
	saving.set(room.id, next);
	void next.finally(() => saving.get(room.id) === next && saving.delete(room.id));
}

// A failure in one turn or one save is logged; the engine and the other rooms go on.
process.on('unhandledRejection', e => console.error('arkestra-engine:', e));

function track(room: Room): Room {
	rooms.set(room.id, room);
	room.shared = () => ask(room.id, 'hook.shared', { roomId: room.id });
	room.forAgent = async (agent, messages) => await ask<Message[]>(room.id, 'hook.forAgent', { roomId: room.id, agentId: agent.id, messages }) ?? messages;
	room.afterTurn = async (agent, reply) => { await ask(room.id, 'hook.afterTurn', { roomId: room.id, agentId: agent.id, reply }); };
	room.onDidChange(() => {
		save(room);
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

type CodexSandbox = 'read-only' | 'workspace-write' | 'danger-full-access';
type Rules = { allow: string[]; deny: string[] };
/** One agent as an adapter describes it: its kind, where it runs (an SSH machine, or here) and its settings. */
interface AgentSpec {
	readonly id: string;
	readonly type: 'claude' | 'codex' | 'acp' | 'openai';
	readonly name?: string; readonly where?: string;
	readonly machine?: Machine; readonly sshCommand?: string;
	readonly command?: string; readonly args?: string[]; readonly env?: Record<string, string>;
	readonly model?: string; readonly permissionMode?: string; readonly sandbox?: CodexSandbox; readonly auth?: string; readonly apiKey?: string;
	readonly cwd?: string; readonly apiKeyHome?: string; readonly rules?: Rules; readonly root?: string;
	readonly baseUrl?: string; readonly reasoningEffort?: 'low' | 'medium' | 'high';
}
/** Each adapter's agents (its owner name: claude, codex, acp, openai), as sent and as built. */
const owners = new Map<string, Map<string, { json: string; registration: { dispose(): void }; agent: Agent }>>();

const roomOfSignal = (signal: AbortSignal) => [...running.entries()].find(([, a]) => a.signal === signal)?.[0] ?? '';
const askPage = async (signal: AbortSignal, agent: string, machine: string, request: PermissionRequest) =>
	await ask<'allow' | 'deny'>(roomOfSignal(signal), 'hook.permission', { agent, machine, request }) ?? undefined;

function build(s: AgentSpec): Agent {
	const machineId = s.machine?.id ?? 'local';
	const spawn = s.machine ? remoteSpawn(s.machine, { ssh: s.sshCommand || 'ssh' }) : undefined;
	const identity = s.machine ? { id: s.id, name: s.name ?? s.id, where: s.where ?? s.machine.name } : undefined;
	const rules = s.rules ?? { allow: [], deny: [] };
	switch (s.type) {
		case 'claude':
			return new ClaudeCodeAgent({
				command: s.command || 'claude', model: s.model, permissionMode: s.permissionMode || 'acceptEdits', cwd: () => s.machine ? undefined : s.cwd,
				permissionRules: () => rules, apiKey: async () => s.auth === 'apiKey' || (!s.machine && s.auth !== 'subscription') ? s.apiKey : undefined,
				...(spawn ? { spawn, identity } : {}),
			});
		case 'codex':
			return new CodexAgent({
				command: s.command || 'codex', model: s.model, sandbox: s.sandbox || 'workspace-write', cwd: () => s.machine ? undefined : s.cwd,
				apiKeyHome: s.machine ? '~/.arkestra/codex-home' : s.apiKeyHome || path.join(ROOMS!, '..', 'codex-home'),
				auth: async () => s.auth === 'apiKey' && s.apiKey ? { mode: 'apiKey', key: s.apiKey } : { mode: 'subscription' },
				permissions: { active: () => rules.allow.length + rules.deny.length > 0, ask: (request, signal) => askPage(signal, s.name ?? 'Codex', machineId, request) },
				...(spawn ? { spawn, identity } : {}),
			});
		case 'openai':
			return new OpenAIAgent({ model: s.model || 'gpt-6.2-astra', baseUrl: s.baseUrl || 'https://api.openai.com/v1', reasoningEffort: s.reasoningEffort, apiKey: async () => s.apiKey });
		case 'acp': {
			let remoteCwd: Promise<string> | undefined;
			return new AcpAgent({
				id: s.id, name: s.name ?? s.id, command: s.command ?? '', args: s.args ?? [], env: s.env, where: s.where ?? machineId,
				cwd: async () => !spawn ? s.cwd || homedir() : await (remoteCwd ??= new Promise<string>((resolve, reject) => {
					const child = spawn('pwd', [], { stdio: ['ignore', 'pipe', 'pipe'] });
					let out = '';
					child.stdout?.on('data', d => out += d);
					child.on('error', reject);
					child.on('close', code => code === 0 && out.trim() ? resolve(out.trim()) : reject(new Error('pwd failed')));
				})),
				...(spawn ? { spawn, remote: true, files: remoteFiles(spawn) } : {}),
				askPermission: async (agentName, _title, options, signal, toolCall) => {
					const decision = await askPage(signal, agentName, machineId, fromAcpToolCall(toolCall as Parameters<typeof fromAcpToolCall>[0]));
					const kinds = decision === 'allow' ? ['allow_once', 'allow_always'] : decision === 'deny' ? ['reject_once', 'reject_always'] : [];
					return kinds.map(k => options.find(o => o.kind === k)).find(Boolean)?.optionId;
				},
				refuses: request => decide(rules, request, s.root) === 'deny',
			});
		}
	}
}

/** An adapter's whole list: changed agents are built again, the ones it no longer sends go. */
function configure(owner: string, specs: AgentSpec[]): void {
	const mine = owners.get(owner) ?? new Map();
	owners.set(owner, mine);
	const keep = new Set(specs.map(s => s.id));
	for (const [id, b] of mine) {
		if (!keep.has(id)) {
			b.registration.dispose();
			(b.agent as { dispose?(): void }).dispose?.();
			mine.delete(id);
		}
	}
	for (const spec of specs) {
		const json = JSON.stringify(spec);
		const old = mine.get(spec.id);
		if (old?.json === json) {
			continue;
		}
		if (old) {
			old.registration.dispose();
			(old.agent as { dispose?(): void }).dispose?.();
		}
		try {
			const agent = build(spec);
			mine.set(spec.id, { json, agent, registration: registry.register(agent) });
		} catch (e) {
			console.error(`arkestra-engine: agent ${spec.id}: ${(e as Error).message}`);
			mine.delete(spec.id);
		}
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
		case 'config.set': configure(p.owner, p.agents ?? []); return true;
		case 'rooms.list': {
			const saved = await store.list();
			return saved.map(s => rooms.get(s.id)?.state ?? s);
		}
		case 'rooms.running': return [...running.keys()];
		case 'room.get': return (await roomOf(p.id).catch(() => undefined))?.state ?? null;
		case 'room.create': {
			const room = rooms.get(p.state.id) ?? track(new Room(p.state, registry));
			save(room);
			await saving.get(room.id);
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
				save(room);
				await saving.get(room.id);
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
