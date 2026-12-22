/*---------------------------------------------------------------------------------------------
 *  Arkestra. Saved template setups and their schedule (taken over from 2ARK): once, daily or on chosen
 *  weekdays at a local time of the user's time zone. Pure functions; the room engine runs the timer.
 *--------------------------------------------------------------------------------------------*/

import type { TemplateRequest } from '../templateSpec';

export interface Schedule {
	readonly mode: 'once' | 'daily' | 'days';
	/** HH:MM in `timeZone`. */
	readonly time: string;
	/** For `once`: YYYY-MM-DD in `timeZone`. */
	readonly date?: string;
	/** For `days`: 0 = Monday … 6 = Sunday. */
	readonly days?: readonly number[];
	/** An IANA zone, e.g. Europe/Budapest: the user's, as the page sent it. */
	readonly timeZone: string;
}

export interface Setup {
	readonly id: string;
	readonly name: string;
	readonly request: TemplateRequest;
	/** The workspace a relative review source is read from. */
	readonly project?: string;
	readonly schedule?: Schedule;
	/** Skip a run when any member's quota window is used to this percent or more; none: never. */
	readonly quotaLimit?: number;
	/** Skip a run when the repository's base has no commit since the last run. */
	readonly onlyNewCommits?: boolean;
	/** The form's values, so the setup opens in the form again. */
	readonly values?: Readonly<Record<string, string>>;
	/** The model and effort each agent (by id) starts with; none: its own default. */
	readonly choices?: Readonly<Record<string, { model?: string; effort?: string }>>;
	readonly createdAt: number;
	lastRun?: { readonly slot: number; readonly at: number; readonly started: boolean; readonly reason?: string; readonly roomId?: string; readonly head?: string };
}

/** The schedule a form's values ask for: none, or what is missing and where. */
export function scheduleOf(v: Readonly<Record<string, string>>): Schedule | undefined | { readonly field: string } {
	if (!v.schedule || v.schedule === 'none') {
		return undefined;
	}
	if (!/^\d{2}:\d{2}$/.test(v.time ?? '')) {
		return { field: 'time' };
	}
	const timeZone = v.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
	if (v.schedule === 'once') {
		return /^\d{4}-\d{2}-\d{2}$/.test(v.date ?? '') ? { mode: 'once', time: v.time, date: v.date, timeZone } : { field: 'date' };
	}
	if (v.schedule === 'days') {
		const days = (v.days ?? '').split(',').filter(Boolean).map(Number);
		return days.length ? { mode: 'days', time: v.time, days, timeZone } : { field: 'days' };
	}
	return { mode: 'daily', time: v.time, timeZone };
}

/** A due slot later than this is not run late: it is skipped with its reason. */
export const LATE_MS = 2 * 60 * 60 * 1000;

/** The zone's offset from UTC at `instant`, in ms. */
function offset(instant: number, timeZone: string): number {
	const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
		.formatToParts(new Date(instant)).map(p => [p.type, p.value]));
	return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(instant / 1000) * 1000;
}

/** The instant of a local date and time in `timeZone`. */
export function zoned(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): number {
	const guess = Date.UTC(y, m - 1, d, hh, mm);
	const first = guess - offset(guess, timeZone);
	return guess - offset(first, timeZone);
}

/** The local calendar date of `instant` in `timeZone`, and its weekday (0 = Monday). */
function localDay(instant: number, timeZone: string): { y: number; m: number; d: number; weekday: number } {
	const local = new Date(instant + offset(instant, timeZone));
	return { y: local.getUTCFullYear(), m: local.getUTCMonth() + 1, d: local.getUTCDate(), weekday: (local.getUTCDay() + 6) % 7 };
}

/** The first slot strictly after `after`; null when there is none (a past `once`, no weekday chosen). */
export function nextRun(s: Schedule, after: number): number | null {
	const match = /^(\d{1,2}):(\d{2})$/.exec(s.time);
	if (!match) {
		return null;
	}
	const [hh, mm] = [+match[1], +match[2]];
	if (s.mode === 'once') {
		const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.date ?? '');
		if (!date) {
			return null;
		}
		const at = zoned(+date[1], +date[2], +date[3], hh, mm, s.timeZone);
		return at > after ? at : null;
	}
	const days = s.mode === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : [...(s.days ?? [])];
	if (!days.length) {
		return null;
	}
	for (let i = 0; i <= 8; i++) {
		const day = localDay(after + i * 86_400_000, s.timeZone);
		if (!days.includes(day.weekday)) {
			continue;
		}
		const at = zoned(day.y, day.m, day.d, hh, mm, s.timeZone);
		if (at > after) {
			return at;
		}
	}
	return null;
}

/** The slot due now, if any: the next one after the last run (or the setup's creation) that is not in the future. */
export function dueSlot(setup: Setup, now: number): number | null {
	if (!setup.schedule) {
		return null;
	}
	const slot = nextRun(setup.schedule, setup.lastRun?.slot ?? setup.createdAt);
	return slot !== null && slot <= now ? slot : null;
}
