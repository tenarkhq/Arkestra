/*---------------------------------------------------------------------------------------------
 *  Arkestra. The same agent twice in a room: ids and names, each its own session, and each
 *  reading the other as somebody else.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { AgentRegistry, type Agent, type TurnInput } from '../agent';
import { handedTo } from '../handover';
import { Room, newRoomState } from '../room';
import { firstId, secondId, secondName } from '../secondSelf';
import { agentKind } from '../sessionHome';

test('ids and names keep the kind and the machine readable', () => {
	assert.deepEqual(['claude', 'claude@dev'].map(secondId), ['claude~2', 'claude~2@dev']);
	assert.deepEqual(['claude~2', 'claude~2@dev', 'claude', 'codex@dev'].map(firstId), ['claude', 'claude@dev', 'claude', 'codex@dev']);
	assert.deepEqual(['Claude', 'Claude · dev'].map(secondName), ['Claude 2', 'Claude 2 · dev']);
	assert.equal(agentKind('claude~2@dev'), 'claude');
	const two = [{ id: 'claude', name: 'Claude' }, { id: 'claude~2', name: 'Claude 2' }];
	assert.deepEqual([handedTo('ok\n@Claude 2', two), handedTo('ok\n@Claude', two)], [['claude~2'], ['claude']]);
});

test('both work in one room: own session, own model, own words told apart, kept over a restart', async () => {
	const turns: TurnInput[] = [];
	const sessions = new Map<string, { id: string; seen: Set<string> }>();
	const agent: Agent = {
		id: 'claude', name: 'Claude', detail: 'x', readiness: async () => ({ ready: true }),
		turn: async (input, on) => {
			turns.push(input);
			sessions.set(input.roomId, { id: `s-${input.roomId}`, seen: new Set(input.transcript.map(m => m.id)) });
			on({ kind: 'text', text: `answer ${turns.length}` });
		},
		sessionOf: roomId => sessions.get(roomId),
		resumeSession: (roomId, session, seen) => { sessions.set(roomId, { id: session.id, seen: new Set(seen) }); },
	};
	const registry = new AgentRegistry();
	const registration = registry.register(agent);
	assert.equal(registry.get('claude~2'), registry.get('claude~2'), 'one second self, not a new one each time');
	assert.equal(registry.get('gone~2'), undefined);
	const room = new Room(newRoomState('t'), registry);
	await room.invite('claude');
	await room.invite('claude~2');
	room.state.choices = { claude: { model: 'opus' }, 'claude~2': { model: 'sonnet' } };
	await room.say('hello', () => { }, new AbortController().signal);
	await room.say('again', () => { }, new AbortController().signal);
	assert.deepEqual(room.messages.filter(m => m.author.kind === 'agent').map(m => [m.author.id, m.author.name]), [['claude', 'Claude'], ['claude~2', 'Claude 2'], ['claude', 'Claude'], ['claude~2', 'Claude 2']]);
	assert.deepEqual(turns.map(t => [t.roomId === room.id, t.model, t.self]), [[true, 'opus', undefined], [false, 'sonnet', 'Claude 2'], [true, 'opus', undefined], [false, 'sonnet', 'Claude 2']]);
	// To the agent `claude` is always itself: in the second one's turn the first one's words are somebody else's.
	const authors = (t: TurnInput) => t.transcript.filter(m => m.author.kind === 'agent').map(m => [m.author.id === 'claude', m.author.name]);
	assert.deepEqual(authors(turns[2]), [[true, 'Claude'], [false, 'Claude 2']]);
	assert.deepEqual(authors(turns[3]), [[false, 'Claude'], [true, 'Claude 2'], [false, 'Claude']]);
	assert.deepEqual(Object.values(room.state.sessions!).map(s => s.id), [`s-${room.id}`, `s-${room.id}~2`]);
	// A restart: each goes on in its own session.
	sessions.clear();
	await room.say('third', () => { }, new AbortController().signal, ['claude~2']);
	assert.deepEqual([...sessions.keys()], [`${room.id}~2`]);
	registration.dispose();
	assert.equal(registry.get('claude~2'), undefined);
});
