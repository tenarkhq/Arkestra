/*---------------------------------------------------------------------------------------------
 *  Arkestra. Handing over in a free thread: an agent gives the next turn to another one with the
 *  last line of its answer (`@Codex`), so they can go on among themselves until none does.
 *--------------------------------------------------------------------------------------------*/

import { tr } from './language';

/** Told to an agent (`me`) of a thread with several. Starts like a room line: the session lists know it as Arkestra's own. */
export function handoverRule(names: readonly string[], me: string): string {
	const all = names.join(', ');
	const example = names.find(n => n !== me) ?? me;
	return tr(
		`[room] A szálban több agent dolgozik: ${all}. A felhasználó üzenetére mindenki sorban válaszol egyszer. Ha utánad egy másik agentnek kell folytatnia (váltott munka, vita, ellenőrzés), a válaszod utolsó sora csak a neve legyen, így: @${example}. Ekkor ő következik, látja a válaszodat, és ugyanígy visszaadhatja a szót; így új felhasználói üzenet nélkül is addig folytathatjátok, amíg a feladat kész. Ha már nincs kinek mit folytatnia, hagyd el ezt a sort: a szál akkor megáll, és a felhasználóra vár. Udvariasságból vagy puszta egyetértésért ne add tovább a szót.`,
		`[room] Several agents work in this thread: ${all}. Each answers the user's message once, in turn. When another agent has to go on after you (taking turns, a discussion, a check), make the last line of your answer nothing but its name, like this: @${example}. It is next, sees your answer, and can hand back the same way; so you can go on without a new message from the user until the task is done. When there is nothing left for another agent to do, leave that line out: the thread then stops and waits for the user. Do not hand over out of politeness or just to agree.`);
}

/** The agents an answer hands over to: its last line, when that is nothing but their names. */
export function handedTo(reply: string, agents: readonly { readonly id: string; readonly name: string }[]): string[] {
	const line = reply.trimEnd().split('\n').at(-1)!.replace(/[*_`]/g, '').trim();
	if (!line.startsWith('@')) {
		return [];
	}
	const out: string[] = [];
	for (const part of line.split(/[\s,;]*(?:^|\s)@/).filter(Boolean)) {
		const name = part.replace(/[\s.,:;!?]+$/, '').toLowerCase();
		const agent = agents.find(a => a.name.toLowerCase() === name || a.id.toLowerCase() === name);
		if (!agent) {
			return []; // a sentence that starts with a name is not a hand-over
		}
		if (!out.includes(agent.id)) {
			out.push(agent.id);
		}
	}
	return out;
}
