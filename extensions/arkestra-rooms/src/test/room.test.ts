/*---------------------------------------------------------------------------------------------
 *  Arkestra. Room behaviour: mid-run join, readiness gate, invite list, storage.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { AgentRegistry, type Agent, type Readiness, type TurnInput } from '../agent';
import { AgentNotReadyError, Room, RoomOpener, followSessionName, newRoomState, sentHere, type Message, type RoomState } from '../room';
import { handedTo } from '../handover';
import { roundsOf } from '../rounds';
import { RoomStore } from '../store';

function fakeAgent(id: string, opts: { readiness?: Readiness; gate?: Promise<void>; seen?: Message[][] } = {}): Agent & { aborted: boolean } {
	const agent = {
		id, name: id.toUpperCase(), detail: 'test', aborted: false,
		readiness: async () => opts.readiness ?? { ready: true },
		turn: async (input: TurnInput, onEvent: (e: { kind: 'text'; text: string }) => void, signal: AbortSignal) => {
			opts.seen?.push([...input.transcript]);
			signal.addEventListener('abort', () => { agent.aborted = true; });
			await opts.gate;
			onEvent({ kind: 'text', text: `${id} answer` });
		},
	};
	return agent;
}

test('an agent invited during a running turn answers in the same round with the whole thread, and the running agent is not stopped', async () => {
	const registry = new AgentRegistry();
	let release!: () => void;
	const gate = new Promise<void>(r => { release = r; });
	const claude = fakeAgent('claude', { gate });
	const seenByGpt: Message[][] = [];
	registry.register(claude);
	registry.register(fakeAgent('gpt', { seen: seenByGpt }));
	const room = new Room(newRoomState('t'), registry);
	await room.invite('claude');

	const round = room.say('fix the stop state', () => { }, new AbortController().signal);
	await new Promise(r => setImmediate(r));
	await room.invite('gpt');
	release();
	await round;

	assert.equal(claude.aborted, false);
	assert.deepEqual(room.messages.filter(m => m.author.kind === 'agent').map(m => m.author.id), ['claude', 'gpt']);
	assert.equal(seenByGpt.length, 1);
	assert.deepEqual(seenByGpt[0].map(m => m.author.kind), ['system', 'user', 'system', 'agent']);
	assert.equal(seenByGpt[0][1].text, 'fix the stop state');
});

test('an agent that is not ready cannot join, and the reason is kept', async () => {
	const registry = new AgentRegistry();
	registry.register(fakeAgent('copilot', { readiness: { ready: false, reason: 'not installed', fix: 'install' } }));
	const room = new Room(newRoomState('t'), registry);
	await assert.rejects(room.invite('copilot'), (e: unknown) => e instanceof AgentNotReadyError && e.readiness.fix === 'install');
	assert.deepEqual(room.roster, []);
});

test('the invite list shows ready agents first and offers the ones in the room once more', async () => {
	const registry = new AgentRegistry();
	registry.register(fakeAgent('aider', { readiness: { ready: false, reason: 'machine unreachable', fix: 'retry' } }));
	registry.register(fakeAgent('gpt'));
	registry.register(fakeAgent('claude'));
	const list = await registry.inviteList(['claude']);
	assert.deepEqual(list.map(e => [e.agent.id, e.readiness.ready]), [['claude~2', true], ['gpt', true], ['aider', false]]);
	// Both of them are there: nobody a third time. A new chat starts with each agent once.
	assert.ok(!(await registry.inviteList(['claude', 'claude~2'])).some(e => e.agent.id.startsWith('claude')));
	assert.ok(!(await registry.inviteList()).some(e => e.agent.id.includes('~')));
});

test('a message to named agents runs only their turns', async () => {
	const registry = new AgentRegistry();
	registry.register(fakeAgent('claude'));
	registry.register(fakeAgent('codex'));
	const room = new Room(newRoomState('t'), registry);
	await room.invite('claude');
	await room.invite('codex');
	await room.say('only codex', () => { }, new AbortController().signal, ['codex']);
	assert.deepEqual(room.messages.filter(m => m.author.kind === 'agent').map(m => m.author.id), ['codex']);
});

/** Agents that count on from the last number in the thread and hand over until `to`. */
function counter(id: string, next: string, to: number): Agent {
	return {
		id, name: id.toUpperCase(), detail: 'test', readiness: async () => ({ ready: true }),
		turn: async (input: TurnInput, onEvent) => {
			const n = Number(/^\d+/.exec(input.transcript.filter(m => m.author.kind === 'agent').at(-1)?.text ?? '')?.[0] ?? 0) + 1;
			onEvent({ kind: 'text', text: n < to ? `${n}\n\n@${next.toUpperCase()}` : `${n}` });
		},
	};
}
async function counting(to: number, ids: readonly string[] = ['claude', 'codex']): Promise<Room> {
	const registry = new AgentRegistry();
	const room = new Room(newRoomState('t'), registry);
	for (const [i, id] of ids.entries()) {
		registry.register(counter(id, ids[(i + 1) % ids.length], to));
		await room.invite(id);
	}
	return room;
}
const said = (room: Room) => room.messages.filter(m => m.author.kind === 'agent').map(m => `${m.author.id} ${m.text.split('\n')[0]}`);

test('agents go on among themselves while one hands over, with no limit of the room\'s own', async () => {
	const two = await counting(5);
	await two.say('count to 5', () => { }, new AbortController().signal);
	assert.deepEqual(said(two), ['claude 1', 'codex 2', 'claude 3', 'codex 4', 'claude 5']);
	const three = await counting(200, ['a', 'b', 'c']);
	await three.say('count', () => { }, new AbortController().signal);
	assert.equal(said(three).length, 200);
	assert.equal(said(three).at(-1), 'b 200');
});

test('the rounds the user sets stop them, with a line that says so; a message goes on', async () => {
	const room = await counting(9);
	room.state.maxRounds = 2;
	await room.say('count', () => { }, new AbortController().signal);
	assert.deepEqual(said(room), ['claude 1', 'codex 2', 'claude 3', 'codex 4']);
	assert.match(room.messages.at(-1)!.text, /reached the 2 rounds you set/);
	await room.say('go on', () => { }, new AbortController().signal);
	assert.equal(said(room).at(-1), 'codex 8');
});

test('the most rounds step up and down, from no limit to the last step; a template room counts them as hand-overs', () => {
	const room = new Room({ ...newRoomState('t'), roster: ['a', 'b'] }, new AgentRegistry());
	const walk = (up: boolean, n: number) => Array.from({ length: n }, () => { room.stepRounds(up); return roundsOf(room.state); });
	assert.equal(roundsOf(room.state), 0);
	assert.deepEqual(walk(true, 11), [1, 2, 3, 5, 10, 15, 20, 30, 50, 100, 100]);
	assert.deepEqual(walk(false, 11), [50, 30, 20, 15, 10, 5, 3, 2, 1, 0, 0]);
	assert.ok(!('maxRounds' in room.state));
	room.state.template = { max: 25 } as RoomState['template'];
	assert.equal(roundsOf(room.state), 13);
	room.stepRounds(false);
	assert.equal(room.state.template!.max, 20);
	assert.equal(roundsOf({ ...newRoomState('t'), roster: ['a'] }), undefined);
});

test('stop ends the exchange, and a message to one agent stays with that one', async () => {
	const room = await counting(1000);
	const abort = new AbortController();
	let turns = 0;
	await room.say('count', (_a, e) => { if (e.kind === 'end' && ++turns === 6) { abort.abort(); } }, abort.signal);
	assert.equal(said(room).length, 6);
	await room.say('only you', () => { }, new AbortController().signal, ['codex']);
	assert.equal(said(room).length, 7);
});

test('hand-over: only a last line that is nothing but names', () => {
	const agents = [{ id: 'codex', name: 'Codex' }, { id: 'claude@prd', name: 'Claude · prd' }];
	assert.deepEqual(handedTo('2\n\n@Codex', agents), ['codex']);
	assert.deepEqual(handedTo('2\n**@codex.**\n', agents), ['codex']);
	assert.deepEqual(handedTo('x\n@Claude · prd', agents), ['claude@prd']);
	assert.deepEqual(handedTo('x\n@Codex, @Claude · prd', agents), ['codex', 'claude@prd']);
	for (const text of ['', '@Codex did it well.', 'ask @Codex', '@Codex\nDone.', '@GPT']) {
		assert.deepEqual(handedTo(text, agents), [], text);
	}
});

test('the hand-over rule goes to threads of several agents only, and stays the same with no page open', async () => {
	const registry = new AgentRegistry();
	const got: (string | undefined)[] = [];
	const agent = (id: string): Agent => ({ id, name: id, detail: 't', readiness: async () => ({ ready: true }), turn: async (input: TurnInput) => { got.push(input.shared?.text); } });
	registry.register(agent('a'));
	registry.register(agent('b'));
	const room = new Room(newRoomState('t'), registry);
	let page: { text: string; version: string } | undefined = { text: 'RULES', version: 'v' };
	room.shared = async () => page;
	await room.invite('a');
	await room.say('x', () => { }, new AbortController().signal);
	assert.deepEqual(got.splice(0), ['RULES']);
	await room.invite('b');
	await room.say('x', () => { }, new AbortController().signal);
	page = undefined;
	await room.say('x', () => { }, new AbortController().signal);
	assert.deepEqual(got.slice(0, 2), got.slice(2));
	assert.ok(got[0]!.includes('like this: @b.') && got[1]!.includes('like this: @a.'));
	assert.match(got[0]!, /^RULES\n\n\[room\] Several agents work in this thread: a, b\./);
});

test('a room survives a save and load', async () => {
	const store = new RoomStore(path.join(await mkdtemp(path.join(tmpdir(), 'arkestra-')), 'rooms'));
	const registry = new AgentRegistry();
	registry.register(fakeAgent('claude'));
	const room = new Room(newRoomState('Kódolás'), registry);
	await room.invite('claude');
	await room.say('hello', () => { }, new AbortController().signal);
	await store.save(room.state);
	const loaded = await store.load(room.id);
	assert.deepEqual(loaded, room.state);
	assert.deepEqual((await store.list()).map(r => r.id), [room.id]);
});

test('Plan mode reaches every agent\'s turn while it is on, and stops when it is off', async () => {
	const registry = new AgentRegistry();
	const modes: (string | undefined)[] = [];
	registry.register({ id: 'a', name: 'A', detail: 'test', readiness: async () => ({ ready: true }), turn: async input => { modes.push(input.mode); } });
	const room = new Room(newRoomState('t'), registry);
	await room.invite('a');
	room.state.mode = 'plan';
	await room.say('plan it', () => { }, new AbortController().signal);
	room.state.mode = undefined;
	await room.say('go', () => { }, new AbortController().signal);
	assert.deepEqual(modes, ['plan', undefined]);
});

test('one Room per thread: overlapping opens share the load; a Room made meanwhile is the one; a missing thread is none', async () => {
	const loaded = new Map<string, { id: string; n: number }>();
	let loads = 0;
	let made = 0;
	let release!: () => void;
	const gate = new Promise<void>(r => { release = r; });
	const opener = new RoomOpener(loaded, async id => { loads++; await gate; return id === 'gone' ? undefined : { id } as unknown as RoomState; }, state => { const r = { id: state.id, n: ++made }; loaded.set(r.id, r); return r; });
	const a = opener.open('t1');
	const b = opener.open('t1');
	release();
	const [ra, rb] = await Promise.all([a, b]);
	assert.equal(ra, rb);
	assert.equal(loads, 1);
	assert.equal(made, 1);
	assert.equal(await opener.open('t1'), ra, 'the loaded one, no load');
	assert.equal(loads, 1);
	assert.equal(await opener.open('gone'), undefined);
	assert.equal(await opener.open(undefined), undefined);
	// A Room made elsewhere while the store loaded (an import) wins over a second one.
	let free!: () => void;
	const later = new Promise<void>(r => { free = r; });
	const racing = new RoomOpener(loaded, async id => { await later; return { id } as unknown as RoomState; }, () => { throw new Error('made twice'); });
	const c = racing.open('t2');
	loaded.set('t2', { id: 't2', n: 99 });
	free();
	assert.equal((await c)?.n, 99);
});

test('a thread that continues a session carries the session\'s name until the user names it here', () => {
	const sid = '11111111-1111-4111-8111-111111111111';
	const state = newRoomState('first words');
	state.adopted = { claude: { session: sid, upTo: 'm1' } };
	assert.equal(followSessionName(state, [{ id: 'other', title: 'Nope' }]), false);
	assert.equal(followSessionName(state, [{ id: sid, title: '11111111' }]), false, 'the id\'s start is no name');
	assert.equal(followSessionName(state, [{ id: sid, title: 'Arkestra' }]), true);
	assert.equal(state.title, 'Arkestra');
	assert.equal(followSessionName(state, [{ id: sid, title: 'Arkestra' }]), false, 'no change, no save');
	state.renamed = true;
	assert.equal(followSessionName(state, [{ id: sid, title: 'Renamed in the CLI' }]), false);
	assert.equal(state.title, 'Arkestra');
});

test('a message sent into the session through the Claude app comes back once: tied to the one typed here', () => {
	const at = '2026-11-15T14:00:00Z';
	const msgs: Message[] = [
		{ id: 'a', at, author: { kind: 'user', id: 'user', name: 'You' }, text: 'old' },
		{ id: 'b', at, author: { kind: 'agent', id: 'claude', name: 'Claude' }, text: 'ok' },
		{ id: 'c', at, author: { kind: 'user', id: 'user', name: 'You' }, text: 'mehet a build ' },
	];
	assert.equal(sentHere(msgs, 'mehet a build'), 2);
	assert.equal(sentHere(msgs, 'something else'), -1);
	assert.equal(sentHere([...msgs.slice(0, 2), { ...msgs[2], source: { agent: 'claude', entry: 'e1' } }], 'mehet a build'), -1, 'already tied');
});

test('the room keeps each agent\'s session and what it has been given; a new engine takes it up from there', async () => {
	const taken: unknown[] = [];
	const make = (fail = false) => {
		const seen = new Set<string>();
		const agent: Agent = {
			id: 'claude', name: 'Claude', detail: 'test', readiness: async () => ({ ready: true }),
			turn: async (input, onEvent) => { if (fail) { throw new Error('quota'); } input.transcript.forEach(m => seen.add(m.id)); onEvent({ kind: 'text', text: 'ok' }); },
			sessionOf: () => ({ id: 's1', seen, shared: 'v1' }),
			resumeSession: (roomId, session, ids) => { taken.push([roomId, session.id, session.shared, ids.length]); },
		};
		const registry = new AgentRegistry();
		registry.register(agent);
		return registry;
	};
	const state = newRoomState('t');
	const room = new Room(state, make());
	await room.invite('claude');
	await room.say('one', () => { }, new AbortController().signal);
	const given = state.messages.find(m => m.text === 'one')!.id;
	assert.deepEqual(state.sessions, { claude: { id: 's1', upTo: given, shared: 'v1' } });
	assert.deepEqual(taken, []);

	const again = JSON.parse(JSON.stringify(state)) as RoomState;
	await new Room(again, make(true)).say('two', () => { }, new AbortController().signal);
	assert.deepEqual(taken, [[state.id, 's1', 'v1', 2]]);
	assert.equal(again.sessions!.claude.upTo, given, 'a turn that failed gave the session nothing');
});

test('the list reads a room again only when its file changed', async () => {
	const store = new RoomStore(await mkdtemp(path.join(tmpdir(), 'arkestra-list-')));
	const state = newRoomState('first');
	await store.save(state);
	const [one] = await store.list();
	assert.equal((await store.list())[0], one);
	state.title = 'second';
	await store.save(state);
	assert.equal((await store.list())[0].title, 'second');
	await store.remove(state.id);
	assert.deepEqual(await store.list(), []);
});

test('a message typed while they work is answered from the next turn on by everyone; nobody working takes none', async () => {
	const registry = new AgentRegistry();
	let release!: () => void;
	const gate = new Promise<void>(r => { release = r; });
	const [seenA, seenB]: Message[][][] = [[], []];
	registry.register(fakeAgent('a', { gate, seen: seenA }));
	registry.register(fakeAgent('b', { seen: seenB }));
	const room = new Room(newRoomState('t'), registry);
	await room.invite('a');
	await room.invite('b');
	assert.equal(room.interject('too early'), false);
	const round = room.say('one', () => { }, new AbortController().signal);
	await new Promise(r => setTimeout(r, 20));
	assert.equal(room.interject('two'), true);
	const typed = room.messages.at(-1)!;
	assert.deepEqual([typed.text, room.unread.has(typed.id)], ['two', true]);
	release();
	await round;
	assert.equal(room.unread.size, 0);
	const texts = (m: Message[]) => m.filter(x => x.author.kind === 'user').map(x => x.text);
	assert.deepEqual(seenA.map(texts), [['one'], ['one', 'two']]);
	assert.deepEqual(seenB.map(texts), [['one', 'two']]);
	assert.deepEqual(room.messages.filter(m => m.author.kind === 'agent').map(m => m.author.id), ['a', 'b', 'a'], 'the one who has not spoken yet is next');
	assert.equal(room.interject('too late'), false);
});

test('at the quota the user set they stop going on among themselves, and Continue lets them over it', async () => {
	const registry = new AgentRegistry();
	let used = 70;
	const said: string[] = [];
	const talker = (id: string, other: string): Agent => ({
		id, name: id.toUpperCase(), detail: 'test', readiness: async () => ({ ready: true }),
		// The vendor tells the limit with the turn, so nothing here waits for the minute between two readings.
		turn: async (_input, onEvent) => { said.push(id); onEvent({ kind: 'usage', usage: { limits: [{ label: 'week', usedPercent: used, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }] } }); onEvent({ kind: 'text', text: said.length < 9 ? `ok\n@${other}` : 'done' }); },
	});
	registry.register(talker('a', 'B'));
	registry.register(talker('b', 'A'));
	const room = new Room(newRoomState('t'), registry);
	await room.invite('a');
	await room.invite('b');
	room.stepQuota(true); // 50
	const go = (run: (signal: AbortSignal) => Promise<void>) => run(new AbortController().signal);
	await go(signal => room.say('talk', () => { }, signal));
	assert.deepEqual(said, ['a', 'b'], 'the first answers always go through');
	assert.equal(room.state.held?.kind, 'quota');
	assert.deepEqual(room.state.held?.next, ['a']);
	assert.equal(room.messages.at(-1)!.id, room.state.held?.at);
	assert.match(room.messages.at(-1)!.text, /weekly limit reached the 50% you set\. Write to let them go on\.$/);

	await go(signal => room.goOn(() => { }, signal));
	assert.deepEqual(said, ['a', 'b', 'a', 'b', 'a', 'b', 'a', 'b', 'a'], 'once let over, the same limit does not stop them again');
	assert.equal(room.state.held, undefined);
	used = 10;
	for (let i = 0; i < 9; i++) { room.stepQuota(true); }
	assert.equal(room.state.quotaStop, 95);
	for (let i = 0; i < 9; i++) { room.stepQuota(false); }
	assert.equal(room.state.quotaStop, undefined);
});
