/*---------------------------------------------------------------------------------------------
 *  Arkestra. Stopping at a quota: the user may set at what share of an agent's limit (a week, five
 *  hours) the agents of a thread stop going on among themselves. Off until it is set.
 *--------------------------------------------------------------------------------------------*/

import type { Agent, Usage } from './agent';
import { tr } from './language';
import type { RoomState } from './room';

type Limits = NonNullable<Usage['limits']>;

/** What − and + step through; 0: off. */
const STEPS = [0, 50, 60, 70, 80, 90, 95] as const;
export const lastQuotaStep = STEPS.at(-1)!;
const FRESH_MS = 60_000;
const READ_MS = 15_000;
/** A window that does not say when it starts again counts as passed for this long. */
const PASS_MS = 5 * 60 * 60_000;

/** One step down or up from the set share, written into the state; what was waved through counts again. */
export function stepQuota(state: RoomState, up: boolean): void {
	const now = state.quotaStop ?? 0;
	const next = (up ? STEPS.find(n => n > now) : STEPS.findLast(n => n < now)) ?? now;
	delete state.quotaPass;
	if (next) {
		state.quotaStop = next;
	} else {
		delete state.quotaStop;
	}
}

const read = new WeakMap<Agent, { at: number; limits: Limits; reading?: Promise<Limits> }>();

/** What a turn itself reported: for an agent whose vendor tells its limits only so. */
export function noteLimits(agent: Agent, limits: Limits): void {
	const known = read.get(agent);
	if (!agent.quota || !known?.limits.length) {
		read.set(agent, { ...known, at: Date.now(), limits: [...(known?.limits ?? []).filter(l => !limits.some(n => n.label === l.label)), ...limits] });
	}
}

/** An agent's limits as last read, for a page that must not wait; `changed` is told when newer ones came. */
export function knownLimits(agent: Agent, changed?: () => void): Limits {
	const known = read.get(agent);
	if (agent.quota && !known?.reading && Date.now() - (known?.at ?? 0) > FRESH_MS) {
		void limitsOf(agent).then(changed, () => undefined);
	}
	return known?.limits ?? [];
}

/** An agent's limits now, read from its vendor at most once a minute; the last ones known when that fails. */
export async function limitsOf(agent: Agent): Promise<Limits> {
	const known = read.get(agent);
	if (!agent.quota || (known && Date.now() - known.at < FRESH_MS)) {
		return known?.limits ?? [];
	}
	if (known?.reading) {
		return await known.reading;
	}
	const late = new Promise<undefined>(r => { (setTimeout(() => r(undefined), READ_MS) as { unref?(): void }).unref?.(); });
	const reading = Promise.race([agent.quota().catch(() => undefined), late]).then(limits => {
		const now = limits?.length ? limits : read.get(agent)?.limits ?? [];
		read.set(agent, { at: Date.now(), limits: now });
		return now;
	});
	read.set(agent, { at: known?.at ?? 0, limits: known?.limits ?? [], reading });
	return await reading;
}

/** A limit's name as people say it: `week` → weekly, `5h` → 5-hour. */
export function limitName(label: string): string {
	const hours = /^(\d+)h$/.exec(label)?.[1];
	return hours ? tr(`${hours} órás`, `${hours}-hour`) : label.replace(/^week\b/, tr('heti', 'weekly')).replace(' · ', ' ');
}

/** The limits that reached the share the user set: the first one's words, and until when each counts as passed once the user goes on. */
export interface QuotaHit { readonly text: string; readonly passes: Readonly<Record<string, string>>; readonly resetsAt?: string }

/** The agents' limits that reached the thread's share and were not waved through; none, or nothing set: undefined. */
export async function quotaHit(state: RoomState, agents: readonly Agent[]): Promise<QuotaHit | undefined> {
	const share = state.quotaStop;
	if (!share) {
		return undefined;
	}
	const all = await Promise.all(agents.map(async agent => ({ agent, limits: await limitsOf(agent) })));
	const now = Date.now();
	const passes: Record<string, string> = {};
	let first: { readonly text: string; readonly resetsAt?: string } | undefined;
	for (const { agent, limits } of all) {
		for (const l of limits) {
			const key = `${agent.id}|${l.label}`;
			const over = l.resetsAt && Date.parse(l.resetsAt) <= now; // it started again since it was read
			if (l.usedPercent < share || over || Date.parse(state.quotaPass?.[key] ?? '') > now) {
				continue;
			}
			passes[key] = l.resetsAt ?? new Date(now + PASS_MS).toISOString();
			first ??= { text: tr(`${agent.name} ${limitName(l.label)} kerete elérte a beállított ${share}%-ot`, `${agent.name}'s ${limitName(l.label)} limit reached the ${share}% you set`), ...(l.resetsAt ? { resetsAt: l.resetsAt } : {}) };
		}
	}
	return first && { ...first, passes };
}

/** The user lets the agents go on over these limits: they do not stop them again until they start anew. */
export function passQuota(state: RoomState, hit: { readonly passes?: Readonly<Record<string, string>> }): void {
	if (hit.passes) {
		state.quotaPass = { ...state.quotaPass, ...hit.passes };
	}
}
