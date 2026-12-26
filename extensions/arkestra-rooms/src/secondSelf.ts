/*---------------------------------------------------------------------------------------------
 *  Arkestra. The same agent twice in one room (Claude and Claude 2), each with its own session and
 *  model: the second one is a view of the first, under an id and a name of its own.
 *--------------------------------------------------------------------------------------------*/

import type { Agent } from './agent';
import type { Message } from './room';

const MARK = '~2';

/** `claude` → `claude~2`, `claude@dev` → `claude~2@dev`: the kind and the machine stay readable in it. */
export function secondId(agentId: string): string {
	const at = agentId.indexOf('@');
	return at < 0 ? agentId + MARK : agentId.slice(0, at) + MARK + agentId.slice(at);
}

/** The agent an id stands for: `claude~2@dev` → `claude@dev`; any other id is its own. */
export function firstId(agentId: string): string {
	const at = agentId.indexOf('@');
	const own = at < 0 ? agentId : agentId.slice(0, at);
	return own.endsWith(MARK) ? own.slice(0, -MARK.length) + (at < 0 ? '' : agentId.slice(at)) : agentId;
}

/** `Claude · dev` → `Claude 2 · dev`. */
export function secondName(name: string): string {
	const [own, ...machine] = name.split(' · ');
	return [`${own} 2`, ...machine].join(' · ');
}

/**
 * The room as the second one's agent has to see it: its own messages under the id the agent knows as
 * itself, and the first one's under another, so each reads the other as somebody else.
 */
function asFirst(messages: readonly Message[], first: string, second: string): Message[] {
	const swap = (id: string) => id === second ? first : id === first ? second : id;
	return messages.map(m => ({ ...m, author: { ...m.author, id: swap(m.author.id) }, ...(m.to ? { to: m.to.map(swap) } : {}) }));
}

export function secondSelf(agent: Agent): Agent {
	const id = secondId(agent.id);
	const name = secondName(agent.name);
	const room = (roomId: string) => roomId + MARK;
	return {
		id, name, detail: agent.detail,
		readiness: () => agent.readiness(),
		turn: (input, onEvent, signal) => agent.turn({ ...input, roomId: room(input.roomId), self: name, transcript: asFirst(input.transcript, agent.id, id) }, onEvent, signal),
		...(agent.choices ? { choices: () => agent.choices!() } : {}),
		...(agent.quota ? { quota: () => agent.quota!() } : {}),
		...(agent.sessionOf ? { sessionOf: (roomId: string) => agent.sessionOf!(room(roomId)) } : {}),
		...(agent.resumeSession ? { resumeSession: (roomId: string, session: { readonly id: string; readonly shared?: string }, seen: readonly string[]) => agent.resumeSession!(room(roomId), session, seen) } : {}),
	};
}
