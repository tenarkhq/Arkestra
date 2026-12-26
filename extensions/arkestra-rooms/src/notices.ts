/*---------------------------------------------------------------------------------------------
 *  Arkestra. What the editor tells about a room nobody is looking at: its agents are done, or it
 *  waits for the user. No VS Code here, so it is testable; the phone's pushes follow the same rules.
 *--------------------------------------------------------------------------------------------*/

import { splitError } from './agentErrors';
import type { RoomState } from './room';
import type { RunEvent } from './templates/run';

export interface RoomNotice {
	readonly kind: 'done' | 'wait';
	/** What happened, as the room says it; none: the agents only finished their turn. */
	readonly text?: string;
	/** The base branch a coding room's work landed in. */
	readonly branch?: string;
}

const oneLine = (text: string, max = 160) => {
	const line = text.split('\n').map(l => l.trim()).find(Boolean) ?? '';
	return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/** A free thread's round came to its end. A template room says its own (runNotice). */
export function roundNotice(state: RoomState): RoomNotice | undefined {
	if (state.template) {
		return undefined;
	}
	if (state.held) {
		return { kind: 'wait', text: oneLine(state.held.text) };
	}
	const last = state.messages.at(-1);
	const error = last?.author.kind === 'agent' ? splitError(last.text).error : undefined;
	return error !== undefined ? { kind: 'wait', text: oneLine(`${last!.author.name}: ${error}`) } : { kind: 'done' };
}

/** A template room's event the user should hear of: the end, a decision, a pause its agents caused. */
export function runNotice(event: RunEvent, state: RoomState): RoomNotice | undefined {
	switch (event.kind) {
		case 'wait':
			return { kind: 'wait', text: oneLine(`${event.name}: ${event.question}`) };
		case 'end': {
			if (state.template?.pending) {
				return { kind: 'wait', text: oneLine(event.reason) }; // the most rounds, set by the user
			}
			const branch = /^\S+ · (\S+) @ [0-9a-f]+ · /.exec(event.reason)?.[1];
			return branch ? { kind: 'done', branch } : { kind: 'done', text: oneLine(event.reason.replace(/^(?:kész|done) · /, '')) };
		}
		case 'paused':
			// One the user made is not news to them.
			return Object.values(state.template?.members ?? {}).some(m => event.reason.startsWith(m.name)) ? { kind: 'wait', text: oneLine(event.reason) } : undefined;
		default:
			return undefined;
	}
}
