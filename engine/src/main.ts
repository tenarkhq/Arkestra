/*---------------------------------------------------------------------------------------------
 *  Arkestra. The room engine: one process that owns the rooms and runs the agents' turns, so a
 *  turn goes on when its page is closed and every page sees the same rooms (docs/engine.md).
 *--------------------------------------------------------------------------------------------*/

import { roomLanguage, setRoomLanguage, tr } from '../../extensions/arkestra-rooms/src/language';
import { connect, createServer, type Socket } from 'node:net';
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
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { TemplateRun, type RunEvent } from '../../extensions/arkestra-rooms/src/templates/run';
import { GitTemplateIO, localRepo, removeWorkTrees } from '../../extensions/arkestra-rooms/src/templates/gitio';
import { templateState } from '../../extensions/arkestra-rooms/src/templates/open';
import { LATE_MS, dueSlot, nextRun, type Setup } from '../../extensions/arkestra-rooms/src/templates/schedule';
import { version } from '../../extensions/arkestra-rooms/package.json';
import { newRoomState } from '../../extensions/arkestra-rooms/src/room';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Phone, type Question } from './phone';
import { firstId } from '../../extensions/arkestra-rooms/src/secondSelf';
import { hiddenKey } from '../../extensions/arkestra-rooms/src/leftBar';
import { suggestRule } from '../../extensions/arkestra-rooms/src/permissions';

const SOCKET = process.env.ARKESTRA_ENGINE_SOCKET;
const ROOMS = process.env.ARKESTRA_ROOMS_DIR;
if (!SOCKET || !ROOMS) {
	console.error('arkestra-engine: set ARKESTRA_ENGINE_SOCKET and ARKESTRA_ROOMS_DIR');
	process.exit(2);
}

// A fresh install has no folder yet; the engine's own files (agents, setups, sections) go beside the rooms.
mkdirSync(ROOMS, { recursive: true, mode: 0o700 });
const store = new RoomStore(ROOMS);
const registry = new AgentRegistry();
const rooms = new Map<string, Room>();
const running = new Map<string, AbortController>();
const pages = new Set<Peer>();
/** Connections that only follow the news (the login gate's push): never asked a page's hooks. */
const observers = new WeakSet<Peer>();
/** The page that started each room's running turn: its hooks (checkpoints, memory, attachments) are asked there. */
const owner = new Map<string, Peer>();

const broadcast = (notice: { event: string; [key: string]: unknown }) => {
	if (notice.event === 'turn') {
		phone.feed(notice.roomId as string, notice.agentId as string, notice.turn as AgentEvent);
		keepWorking(notice.roomId as string, notice.agentId as string, (notice.turn as { kind: string }).kind);
	}
	pages.forEach(p => p.notify(notice));
};
/**
 * Who works where now, kept on disk: what is still in it at the next start was cut by a restart or a crash.
 */
const WORKING_FILE = path.join(ROOMS!, '..', 'engine-working.json');
const atWork = new Map<string, Set<string>>();
let stopping = false;
function keepWorking(roomId: string, agentId: string, kind: string): void {
	if (stopping || (kind !== 'start' && kind !== 'end')) {
		return;
	}
	const agents = atWork.get(roomId) ?? new Set<string>();
	kind === 'start' ? agents.add(agentId) : agents.delete(agentId);
	agents.size ? atWork.set(roomId, agents) : atWork.delete(roomId);
	try {
		writeFileSync(`${WORKING_FILE}.tmp`, JSON.stringify(Object.fromEntries([...atWork].map(([id, a]) => [id, [...a]]))), { mode: 0o600 });
		renameSync(`${WORKING_FILE}.tmp`, WORKING_FILE);
	} catch (e) {
		console.error(`arkestra-engine: keeping who works: ${(e as Error).message}`);
	}
}
/** The rooms the last run left in the middle of a turn say so; a template room waits for Continue. */
async function tellInterrupted(): Promise<void> {
	let left: Record<string, string[]> = {};
	try {
		left = JSON.parse(readFileSync(WORKING_FILE, 'utf8')) as Record<string, string[]>;
	} catch {
		return; // none kept yet
	}
	rmSync(WORKING_FILE, { force: true });
	for (const [id, agentIds] of Object.entries(left)) {
		const room = await roomOf(id).catch(() => undefined);
		if (!room) {
			continue;
		}
		const names = agentIds.map(a => registry.get(a)?.name ?? a).join(', ');
		const reason = tr('az Arkestra újraindult', 'Arkestra restarted');
		if (room.state.template && !room.state.template.ended) {
			(await runOf(id, undefined)).interrupted(agentIds, reason);
		}
		const text = tr(`Az Arkestra újraindult, közben ${names} munkája félbeszakadt`, `Arkestra restarted and cut the work of ${names}`);
		if (room.state.template) {
			room.post(`${text}.`);
		} else {
			room.hold('restart', text, agentIds);
		}
		// The gate connects again within a few seconds.
		setTimeout(() => broadcast({ event: 'attention', roomId: id, kind: 'error', text: `${names}: ${reason}` }), 10_000).unref();
	}
}
/** A room's own folder: what the user attached, a template's documents. */
const roomFolder = (id: string) => path.join(ROOMS!, '..', 'room-files', path.basename(id));
/** The folder on this machine a thread belongs to. */
function projectFolder(project: string | undefined): string | undefined {
	try {
		const folder = project?.startsWith('file:') ? fileURLToPath(project) : undefined;
		return folder && existsSync(folder) ? folder : undefined;
	} catch {
		return undefined;
	}
}

/** One page's answer, or undefined when no page is there to answer (the page was closed mid-turn). */
async function ask<T>(roomId: string, method: string, params: unknown): Promise<T | undefined> {
	const peer = [owner.get(roomId), ...pages].find(p => p && !p.closed && !observers.has(p));
	if (!peer) {
		return undefined;
	}
	const answer = peer.request<T>(method, params).catch(() => undefined);
	// The page's answers come at once; a page that hangs does not stop the turn.
	return await Promise.race([answer, new Promise<undefined>(r => setTimeout(r, 30_000).unref())]);
}

/** One room's saves one after another: two at once would race over the same temporary file. */
const saving = new Map<string, Promise<void>>();
function save(room: Room): void {
	if (deleted.has(room.id)) {
		return;
	}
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
	// A local agent works in the thread's own project, whichever page (or phone) sends the message.
	room.where = () => {
		const [cwd, folder] = [projectFolder(room.state.project), roomFolder(room.id)];
		return { ...(cwd ? { cwd } : {}), ...(existsSync(folder) ? { folder } : {}) };
	};
	let held = room.state.held;
	room.onDidChange(() => {
		save(room);
		broadcast({ event: 'room', state: room.state });
		if (room.state.held && room.state.held !== held && room.state.held.kind === 'quota') {
			broadcast({ event: 'attention', roomId: room.id, kind: 'wait', text: room.state.held.text });
		}
		held = room.state.held;
	});
	return room;
}

async function roomOf(id: string): Promise<Room> {
	if (deleted.has(id)) {
		throw new Error(`no such room: ${id}`);
	}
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

const roomOfSignal = (signal: AbortSignal) => [...running.entries()].find(([, a]) => a.signal === signal)?.[0]
	?? [...runs.entries()].find(([, r]) => r.signal === signal)?.[0] ?? '';
/**
 * The permission questions that wait for the user. Every page gets them, one opened later too, and the first
 * answer counts: a closed page's extension host lives on for hours and would hold the question where nobody sees it.
 */
const questions = new Map<number, Question & { readonly offer: (peer: Peer) => void; answer(decision: 'once' | 'always' | 'deny'): void }>();
/** What the user always allows from the phone, per machine; the desktop's lists stay in its settings. */
const RULES_FILE = path.join(ROOMS!, '..', 'engine-rules.json');
let alwaysRules: Record<string, Rules> = {};
try {
	alwaysRules = JSON.parse(readFileSync(RULES_FILE, 'utf8')) as Record<string, Rules>;
} catch {
	// none yet
}
function alwaysAllow(machine: string, rule: string): void {
	const now = alwaysRules[machine] ?? { allow: [], deny: [] };
	alwaysRules[machine] = { ...now, allow: [...new Set([...now.allow, rule])] };
	writeFileSync(`${RULES_FILE}.tmp`, JSON.stringify(alwaysRules), { mode: 0o600 });
	renameSync(`${RULES_FILE}.tmp`, RULES_FILE);
}
let nextQuestion = 1;
function askPage(signal: AbortSignal, agent: string, machine: string, request: PermissionRequest): Promise<'allow' | 'deny' | undefined> {
	const roomId = roomOfSignal(signal);
	const root = projectFolder(rooms.get(roomId)?.state.project);
	const known = alwaysRules[machine] && decide(alwaysRules[machine], request, root);
	if (known) {
		return Promise.resolve(known);
	}
	const id = nextQuestion++;
	return new Promise(resolve => {
		const settle = (decision: 'allow' | 'deny' | undefined) => {
			if (questions.delete(id)) {
				broadcast({ event: 'permission.done', id, roomId });
				resolve(decision);
			}
		};
		const params = { id, roomId, agent, machine, request };
		const offer = (peer: Peer) => void peer.request<'allow' | 'deny' | null>('hook.permission', params).then(d => settle(d ?? undefined), () => { /* that page is gone; the others can still answer */ });
		const answer = (decision: 'once' | 'always' | 'deny') => {
			if (decision === 'always') {
				alwaysAllow(machine, suggestRule(request, root));
			}
			settle(decision === 'deny' ? 'deny' : 'allow');
		};
		questions.set(id, { id, roomId, agent, title: request.title, offer, answer });
		signal.addEventListener('abort', () => settle(undefined), { once: true });
		// A question that waits for the user: the gate turns it into a push for the devices that want one.
		broadcast({ event: 'attention', roomId, kind: 'wait', text: `${agent}: ${request.title}` });
		for (const peer of pages) {
			if (!observers.has(peer)) {
				offer(peer);
			}
		}
		if (signal.aborted) {
			settle(undefined);
		}
	});
}

function build(s: AgentSpec): Agent {
	const machineId = s.machine?.id ?? 'local';
	const spawn = s.machine ? remoteSpawn(s.machine, { ssh: s.sshCommand || 'ssh' }) : undefined;
	const identity = s.machine ? { id: s.id, name: s.name ?? s.id, where: s.where ?? s.machine.name } : undefined;
	const rules = s.rules ?? { allow: [], deny: [] };
	switch (s.type) {
		case 'claude':
			return new ClaudeCodeAgent({
				command: s.command || 'claude', model: s.model, permissionMode: s.permissionMode || 'acceptEdits', cwd: () => s.machine ? undefined : s.cwd,
				permissionRules: () => rules, askPermission: (request, signal) => askPage(signal, s.name ?? 'Claude', machineId, request), apiKey: async () => s.auth === 'apiKey' || (!s.machine && s.auth !== 'subscription') ? s.apiKey : undefined,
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

/**
 * The adapters' lists, kept on disk so the agents are there when no page is open (a template room going on, a
 * restart). Keys stay in the editor: a spec is kept without its key and environment, and a page that opens sends
 * the whole list again.
 */
const AGENTS_FILE = path.join(ROOMS!, '..', 'engine-agents.json');
function keepAgents(): void {
	const lists: Record<string, AgentSpec[]> = {};
	for (const [name, mine] of owners) {
		lists[name] = [...mine.values()].map(b => JSON.parse(b.json) as AgentSpec).filter(s => !s.apiKey).map(({ env: _e, ...rest }) => rest);
	}
	try {
		writeFileSync(`${AGENTS_FILE}.tmp`, JSON.stringify(lists), { mode: 0o600 });
		renameSync(`${AGENTS_FILE}.tmp`, AGENTS_FILE);
	} catch (e) {
		console.error(`arkestra-engine: keeping the agents: ${(e as Error).message}`);
	}
}
function restoreAgents(): void {
	try {
		const lists = JSON.parse(readFileSync(AGENTS_FILE, 'utf8')) as Record<string, AgentSpec[]>;
		for (const [name, specs] of Object.entries(lists)) {
			configure(name, specs, false);
		}
	} catch {
		// none kept yet
	}
}

/** An adapter's whole list: changed agents are built again, the ones it no longer sends go. */
function configure(owner: string, specs: AgentSpec[], save = true): void {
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
	if (save) {
		keepAgents();
	}
}

// ---- template rooms (review, coding, audit): the run is here, so it goes on when its page is closed

const runs = new Map<string, TemplateRun>();
const status = (run: TemplateRun | undefined) => ({ busy: !!run?.busy, ...(run?.paused ? { paused: run.paused } : {}) });
async function runOf(id: string, peer: Peer | undefined): Promise<TemplateRun> {
	const room = await roomOf(id);
	const state = room.state.template;
	if (!state) {
		throw new Error(`not a template room: ${id}`);
	}
	if (peer) {
		owner.set(id, peer);
	}
	let run = runs.get(id);
	if (!run) {
		const io = new GitTemplateIO(() => state.code ? { repo: state.code.repo, base: state.code.base, dirs: state.code.dirs, branches: state.code.branches, coordinator: state.code.coordinator } : undefined);
		const created: TemplateRun = new TemplateRun(room, state, io, (_role, agentId, event) => broadcast({ event: 'turn', roomId: id, agentId, turn: event }));
		created.on((e: RunEvent) => {
			// A turn's start comes before the run counts it as working.
			broadcast({ event: 'template', roomId: id, run: e, ...status(created), ...(e.kind === 'start' ? { busy: true } : {}) });
			if (e.kind === 'start') {
				broadcast({ event: 'running', roomId: id, running: true });
			} else if (e.kind === 'settled') {
				broadcast({ event: 'running', roomId: id, running: false });
			}
		});
		runs.set(id, created);
		run = created;
	}
	return run;
}

// ---- saved setups and their schedule: a due one opens its room here, with no page needed

const SETUPS_FILE = path.join(ROOMS!, '..', 'engine-setups.json');
let setups: Setup[] = [];
try {
	setups = JSON.parse(readFileSync(SETUPS_FILE, 'utf8')) as Setup[];
} catch {
	// none saved yet
}
function keepSetups(): void {
	try {
		writeFileSync(`${SETUPS_FILE}.tmp`, JSON.stringify(setups), { mode: 0o600 });
		renameSync(`${SETUPS_FILE}.tmp`, SETUPS_FILE);
	} catch (e) {
		console.error(`arkestra-engine: keeping the setups: ${(e as Error).message}`);
	}
	broadcast({ event: 'setups', setups });
}

const headOf = (repo: string, base: string) => new Promise<string | undefined>(resolve =>
	execFile('git', ['-C', repo, 'rev-parse', '--verify', `${base}^{commit}`], (err, out) => resolve(err ? undefined : out.trim())));

/** Why a due run is skipped, or undefined to run it. */
/** A setup whose repository is a GitHub link gets this machine's clone of it, brought up to date. */
async function placed<S extends Pick<Setup, 'request' | 'project' | 'lastRun'>>(setup: S): Promise<S> {
	const code = setup.request.code;
	if (!code) {
		return setup.request.workspace ? { ...setup, project: (await localRepo(setup.request.workspace, '', true)).repo } : setup;
	}
	const { repo, base } = await localRepo(code.repo, code.base);
	return { ...setup, project: repo, request: { ...setup.request, code: { ...code, repo, base } } };
}

async function brake(setup: Setup, slot: number, now: number): Promise<string | undefined> {
	if (now - slot > LATE_MS) {
		return 'missed: the server was not running at the time';
	}
	if (setup.quotaLimit !== undefined) {
		for (const member of Object.values(setup.request.members)) {
			const windows = await registry.get(member.id)?.quota?.().catch(() => undefined) ?? [];
			const full = windows.find(w => w.usedPercent >= setup.quotaLimit!);
			if (full) {
				return `quota: ${member.name} ${full.label} ${Math.round(full.usedPercent)}%`;
			}
		}
	}
	if (setup.onlyNewCommits && setup.request.code && setup.lastRun?.head) {
		const code = (await placed(setup).catch(() => setup)).request.code!;
		const head = await headOf(code.repo, code.base);
		if (head && head === setup.lastRun.head) {
			return 'no new commit since the last run';
		}
	}
	return undefined;
}

/** Opens a setup's room and starts it; the room id. */
async function openSetup(saved: Pick<Setup, 'request' | 'project' | 'lastRun' | 'choices'>): Promise<string> {
	const setup = await placed(saved);
	const req = { ...setup.request };
	// A repeated audit looks at what came since its last run.
	if (req.audit && setup.lastRun?.head && !req.audit.since) {
		req.audit = { ...req.audit, since: setup.lastRun.head };
	}
	const room = track(new Room(newRoomState(req.title, setup.project ? pathToFileURL(setup.project).toString() : undefined), registry));
	for (const member of Object.values(req.members)) {
		await room.invite(member.id);
	}
	const choices = setup.choices ?? req.choices;
	if (choices) {
		room.state.choices = { ...choices };
	}
	room.state.template = await templateState(req, room.id, roomFolder(room.id), setup.project ?? homedir());
	room.touch();
	await (await runOf(room.id, undefined)).start();
	return room.id;
}

async function runSetup(setup: Setup, slot: number, started: boolean, reason?: string): Promise<string | undefined> {
	let head: string | undefined;
	let roomId: string | undefined;
	if (started) {
		try {
			const code = (await placed(setup)).request.code;
			head = code ? await headOf(code.repo, code.base) : undefined;
			roomId = await openSetup(setup);
		} catch (e) {
			started = false;
			reason = (e as Error).message;
		}
	}
	setup.lastRun = { slot, at: Date.now(), started, ...(reason ? { reason } : {}), ...(roomId ? { roomId } : {}), ...(head ?? setup.lastRun?.head ? { head: head ?? setup.lastRun?.head } : {}) };
	keepSetups();
	return roomId;
}

/** A saved setup started by hand; its room id. */
async function startSetup(id: string): Promise<string> {
	const setup = setups.find(x => x.id === id);
	if (!setup) {
		throw new Error(`no such setup: ${id}`);
	}
	const roomId = await runSetup(setup, Date.now(), true);
	if (!roomId) {
		throw new Error(setup.lastRun?.reason ?? 'the room could not start');
	}
	return roomId;
}

let checking = false;
async function checkSchedules(): Promise<void> {
	if (checking) {
		return;
	}
	checking = true;
	try {
		const now = Date.now();
		for (const setup of setups) {
			const slot = dueSlot(setup, now);
			if (slot === null) {
				continue;
			}
			const reason = await brake(setup, slot, now);
			await runSetup(setup, slot, !reason, reason);
		}
	} catch (e) {
		console.error(`arkestra-engine: schedule: ${(e as Error).message}`);
	} finally {
		checking = false;
	}
}
setInterval(() => void checkSchedules(), 30_000).unref();

// ---- what the pages share beside the rooms: the user's own sections in the left bar

const SECTIONS_FILE = path.join(ROOMS!, '..', 'engine-sections.json');
let sections: unknown;
try {
	sections = JSON.parse(readFileSync(SECTIONS_FILE, 'utf8'));
} catch {
	// none kept yet: the first page sends its own
}

/** CLI sessions deleted from the lists; their files stay on their machine. */
const HIDDEN_FILE = path.join(ROOMS!, '..', 'engine-hidden.json');
let hidden: Record<string, number> = {};
try {
	hidden = JSON.parse(readFileSync(HIDDEN_FILE, 'utf8')) as Record<string, number>;
} catch {
	// none yet
}
function hide(keys: readonly string[]): void {
	if (!keys.length) {
		return;
	}
	// A turn's last lines may still be on their way to the file.
	const at = Date.now() + 5_000;
	hidden = { ...hidden, ...Object.fromEntries(keys.map(k => [k, at])) };
	writeFileSync(`${HIDDEN_FILE}.tmp`, JSON.stringify(hidden), { mode: 0o600 });
	renameSync(`${HIDDEN_FILE}.tmp`, HIDDEN_FILE);
	broadcast({ event: 'hidden', hidden });
}

/** Rooms deleted since the start: a page that still holds one must not bring it back by saving it. */
const deleted = new Set<string>();
const runBusy = (run: TemplateRun | undefined) => !!run?.busy;
/** Waits until `done` says so, at most this long. */
async function quiet(done: () => boolean, ms: number): Promise<void> {
	for (const until = Date.now() + ms; !done() && Date.now() < until;) {
		await new Promise(r => setTimeout(r, 50));
	}
}
async function deleteRoom(id: string): Promise<void> {
	const state = rooms.get(id)?.state ?? await store.load(id);
	deleted.add(id);
	running.get(id)?.abort();
	const run = runs.get(id);
	run?.pause('deleted');
	runs.delete(id);
	rooms.delete(id);
	phone.forget(id);
	await saving.get(id);
	await store.remove(id);
	const code = state?.template?.code;
	if (code) {
		// Its agents have stopped by now, or do so within seconds.
		void quiet(() => !runBusy(run), 10_000).then(() => removeWorkTrees(code.repo, Object.values(code.dirs)));
	}
	// The CLI sessions it continued go from the list with it; otherwise they would come back as rows of their own.
	hide(Object.entries(state?.adopted ?? {}).map(([agentId, a]) => hiddenKey(agentId, a.session)));
	broadcast({ event: 'removed', roomId: id });
}

// ---- the phone's page (through the login gate)

const phone: Phone = new Phone({
	registry,
	states: async () => (await store.list()).map(s => rooms.get(s.id)?.state ?? s),
	room: roomOf,
	add: async state => {
		const room = track(new Room(state, registry));
		save(room);
		await saving.get(room.id);
		broadcast({ event: 'room', state: room.state });
		return room;
	},
	// The answer comes with the turn's news; the call itself only starts it.
	say: async (id, text) => {
		if (!(await roomOf(id)).interject(text)) {
			void turn(id, undefined, (room, signal) => room.say(text, sinkFor(id), signal)).catch(e => console.error(`arkestra-engine: ${id}: ${(e as Error).message}`));
		}
	},
	goOn: id => { void turn(id, undefined, (room, signal) => room.goOn(sinkFor(id), signal)).catch(e => console.error(`arkestra-engine: ${id}: ${(e as Error).message}`)); },
	stop: id => { running.get(id)?.abort(); runs.get(id)?.pause('stopped by you'); },
	busy: id => running.has(id) || !!runs.get(id)?.busy,
	paused: id => runs.get(id)?.paused,
	word: async (id, word) => { await (await runOf(id, undefined)).word(word); },
	openTemplate: (request, project) => openSetup({ request, ...(project ? { project } : {}) }),
	sections: () => sections,
	questions: () => [...questions.values()].map(({ id, roomId, agent, title }) => ({ id, roomId, agent, title })),
	cwd: id => {
		const spec = [...owners.values()].flatMap(m => [...m]).find(([key]) => key === firstId(id))?.[1].json;
		return id.includes('@') || !spec ? undefined : (JSON.parse(spec) as AgentSpec).cwd ?? homedir();
	},
	folder: roomFolder,
	hidden: () => hidden,
	remove: deleteRoom,
	setups: () => setups,
	runSetup: async id => await startSetup(id),
}, () => broadcast({ event: 'sessions' }));

// ---- the language the agents are briefed in: the pages' setting, kept for a start with no page open

const LANGUAGE_FILE = path.join(ROOMS!, '..', 'engine-language');
try {
	setRoomLanguage(readFileSync(LANGUAGE_FILE, 'utf8'));
} catch {
	setRoomLanguage(process.env.ARKESTRA_LANG);
}
function keepLanguage(): void {
	writeFileSync(LANGUAGE_FILE, roomLanguage(), { mode: 0o600 });
}

// ---- the methods a page calls

type Sink = (agent: Agent, event: AgentEvent | { kind: 'start' } | { kind: 'end' }) => void;
const sinkFor = (roomId: string): Sink => (agent, event) => broadcast({ event: 'turn', roomId, agentId: agent.id, turn: event });

/** The turn started last in each room, over or not: the next one waits for it (one stopped takes a moment to end). */
const lastTurn = new Map<string, Promise<unknown>>();
async function turn<T>(roomId: string, peer: Peer | undefined, run: (room: Room, signal: AbortSignal) => Promise<T>): Promise<T> {
	const before = lastTurn.get(roomId);
	const work = (before ?? Promise.resolve()).catch(() => undefined).then(() => turnNow(roomId, peer, run));
	lastTurn.set(roomId, work);
	try {
		return await work;
	} finally {
		if (lastTurn.get(roomId) === work) {
			lastTurn.delete(roomId);
		}
	}
}

async function turnNow<T>(roomId: string, peer: Peer | undefined, run: (room: Room, signal: AbortSignal) => Promise<T>): Promise<T> {
	const room = await roomOf(roomId);
	const abort = new AbortController();
	running.set(roomId, abort);
	if (peer) {
		owner.set(roomId, peer);
	}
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

/** What only the engine writes: a page's older copy must not bring it back. */
const ENGINE_OWN = ['sessions', 'quotaStop', 'quotaPass', 'held'] as const;

/** The fields a page may change itself; the messages are the engine's (they change through post, say, ...). */
function update(room: Room, from: RoomState): void {
	const { messages: _m, id: _i, roster: _r, ...rest } = from;
	// A template's state is the engine's once it has one: its run holds that object and changes it.
	const own = new Set<keyof RoomState>(['messages', 'id', 'roster', ...ENGINE_OWN, ...(room.state.template ? ['template' as const] : [])]);
	for (const key of own) {
		delete (rest as Partial<RoomState>)[key];
	}
	for (const key of Object.keys(room.state) as (keyof RoomState)[]) {
		if (!own.has(key) && !(key in rest)) {
			delete (room.state as any)[key];
		}
	}
	Object.assign(room.state, rest);
	room.touch();
}

async function handle(peer: Peer, method: string, p: any): Promise<unknown> {
	if (method.startsWith('phone.')) {
		return await phone.call(method, p ?? {});
	}
	switch (method) {
		case 'config.set': configure(p.owner, p.agents ?? []); return true;
		case 'config.language': setRoomLanguage(String(p.language)); keepLanguage(); return true;
		case 'engine.version': return version;
		// A newer plugin asks its predecessor's engine to make room; a turn that runs is never cut for it.
		case 'engine.quit': {
			if (working()) {
				return false;
			}
			setTimeout(() => void stop(), 50);
			return true;
		}
		case 'peer.observe': observers.add(peer); return true;
		case 'permission.answer': questions.get(Number(p.id))?.answer(p.decision === 'always' || p.decision === 'deny' ? p.decision : 'once'); return true;
		case 'sections.get': return sections ?? null;
		case 'sections.set': {
			sections = p.sections;
			writeFileSync(`${SECTIONS_FILE}.tmp`, JSON.stringify(sections), { mode: 0o600 });
			renameSync(`${SECTIONS_FILE}.tmp`, SECTIONS_FILE);
			broadcast({ event: 'sections', sections });
			return true;
		}
		// A page that just opened takes the questions already waiting.
		case 'permission.waiting': for (const q of questions.values()) { q.offer(peer); } return questions.size;
		case 'rooms.list': {
			const saved = await store.list();
			return saved.map(s => rooms.get(s.id)?.state ?? s);
		}
		case 'rooms.running': return [...new Set([...running.keys(), ...[...runs].filter(([, r]) => r.busy).map(([id]) => id)])];
		case 'template.start': { const run = await runOf(p.id, peer); await run.start(); return status(run); }
		case 'template.word': { const run = await runOf(p.id, peer); await run.word(p.word); return status(run); }
		case 'template.pause': runs.get(p.id)?.pause(p.reason); return status(runs.get(p.id));
		case 'template.status': return status(runs.get(p.id));
		case 'setups.list': return setups;
		case 'setups.save': {
			const setup = { ...(p.setup as Setup), createdAt: setups.find(x => x.id === p.setup.id)?.createdAt ?? Date.now(), lastRun: setups.find(x => x.id === p.setup.id)?.lastRun };
			setups = [...setups.filter(x => x.id !== setup.id), setup];
			keepSetups();
			return setup;
		}
		case 'setups.delete': setups = setups.filter(x => x.id !== p.id); keepSetups(); return true;
		case 'setups.open': return await openSetup({ request: p.request, ...(p.project ? { project: String(p.project) } : {}) });
		case 'setups.run': return await startSetup(String(p.id));
		case 'room.get': return (await roomOf(p.id).catch(() => undefined))?.state ?? null;
		case 'room.create': {
			const room = rooms.get(p.state.id) ?? track(new Room(p.state, registry));
			save(room);
			await saving.get(room.id);
			broadcast({ event: 'room', state: room.state });
			return room.state;
		}
		case 'room.delete': await deleteRoom(p.id); return true;
		case 'sessions.hidden': return hidden;
		case 'sessions.hide': hide((p.keys as unknown[]).filter((k): k is string => typeof k === 'string')); return true;
		case 'room.update': {
			if (deleted.has(p.state.id)) {
				return true;
			}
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
		case 'room.interject': return (await roomOf(p.id)).interject(String(p.text));
		case 'room.quota': (await roomOf(p.id)).stepQuota(p.up === true); return true;
		case 'room.say': await turn(p.id, peer, (room, signal) => room.say(p.text, sinkFor(room.id), signal, p.to)); return true;
		case 'room.turnOf': return await turn(p.id, peer, (room, signal) => room.turnOf(p.agentId, sinkFor(room.id), signal));
		case 'room.stop': running.get(p.id)?.abort(); return true;
		case 'room.invite': await (await roomOf(p.id)).invite(p.agentId); return true;
		case 'room.remove': (await roomOf(p.id)).remove(p.agentId); return true;
		case 'room.post': (await roomOf(p.id)).post(p.text, p.to, p.name); return true;
		case 'room.addUser': (await roomOf(p.id)).addUser(p.text); return true;
		case 'room.followed': (await roomOf(p.id)).followed(p.agentId, p.entries, p.cursor, p.meta, p.lines); return true;
		case 'room.produce': return (await roomOf(p.id)).produce(p.agentId, p.lines);
		case 'room.rounds': (await roomOf(p.id)).stepRounds(p.up === true); return true;
		case 'room.touch': (await roomOf(p.id)).touch(); return true;
	}
	throw new Error(`unknown method: ${method}`);
}

// ---- the socket, in a folder only this account can open

const server = createServer((socket: Socket) => {
	const peer: Peer = new Peer(socket, (method, params) => handle(peer, method, params), () => { }, () => pages.delete(peer));
	pages.add(peer);
});
const PIPE = process.platform === 'win32';
if (!PIPE) {
	mkdirSync(path.dirname(SOCKET), { recursive: true, mode: 0o700 });
}
const listen = () => server.listen(SOCKET, () => {
	if (!PIPE) {
		chmodSync(SOCKET, 0o600);
	}
	console.log(`arkestra-engine: ${SOCKET}, rooms in ${ROOMS}`);
});
// One engine per rooms folder: a socket file left by a crash is taken over, a living engine's is not.
server.on('error', (e: NodeJS.ErrnoException) => {
	if (e.code !== 'EADDRINUSE') {
		throw e;
	}
	const other = connect(SOCKET);
	other.once('connect', () => {
		console.log('arkestra-engine: another one runs already');
		process.exit(0);
	});
	other.once('error', () => {
		if (PIPE) {
			process.exit(1);
		}
		rmSync(SOCKET, { force: true });
		listen();
	});
});
listen();
restoreAgents();
// A fresh install has the two CLIs at once, also when the first page to open is a phone's.
for (const [name, label] of [['claude', 'Claude'], ['codex', 'Codex']] as const) {
	if (!owners.has(name)) {
		configure(name, [{ id: name, type: name, name: label, auth: 'subscription', cwd: homedir() }], false);
	}
}
/** The running turns break off, what they wrote so far is saved, then the engine goes. */
async function stop(): Promise<void> {
	if (stopping) {
		return;
	}
	stopping = true;
	for (const a of running.values()) { a.abort(); }
	for (const r of runs.values()) { if (r.busy) { r.pause('the engine stopped'); } }
	await quiet(() => !running.size && ![...runs.values()].some(runBusy), 8_000);
	await Promise.all([...saving.values()]);
	server.close();
	process.exit(0);
}
const working = () => running.size > 0 || [...runs.values()].some(r => r.busy) || questions.size > 0;
// Started by a plugin (plugin/src/engine.ts) it goes when nobody needs it: no page, no turn, nothing scheduled.
const IDLE_MS = Number(process.env.ARKESTRA_ENGINE_IDLE_MS) || 0;
if (IDLE_MS) {
	let since = Date.now();
	setInterval(() => {
		if (pages.size || working() || setups.some(s => s.schedule && nextRun(s.schedule, Date.now()) !== null)) {
			since = Date.now();
		} else if (Date.now() - since > IDLE_MS) {
			void stop();
		}
	}, Math.min(IDLE_MS, 15_000)).unref();
}
void tellInterrupted();
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
