/*---------------------------------------------------------------------------------------------
 *  Arkestra. The most rounds the agents of a thread may go on among themselves, as the user sets
 *  it. A round is one turn of every agent; a template room counts hand-overs, two to a round.
 *--------------------------------------------------------------------------------------------*/

import type { RoomState } from './room';

/** What − and + step through; 0: no limit. */
const STEPS = [0, 1, 2, 3, 5, 10, 15, 20, 30, 50, 100] as const;

/** The rounds set for this thread; 0: no limit, undefined: one agent alone has none to set. */
export function roundsOf(state: RoomState): number | undefined {
	return state.template ? Math.ceil(state.template.max / 2) : state.roster.length > 1 ? state.maxRounds ?? 0 : undefined;
}

/** One step down or up from the set number, written into the state. */
export function stepRounds(state: RoomState, up: boolean): void {
	const now = roundsOf(state);
	if (now === undefined) {
		return;
	}
	const next = (up ? STEPS.find(n => n > now) : STEPS.findLast(n => n < now)) ?? now;
	if (state.template) {
		state.template.max = next * 2;
	} else if (next) {
		state.maxRounds = next;
	} else {
		delete state.maxRounds;
	}
}

export const lastStep = STEPS.at(-1)!;
