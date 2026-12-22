/*---------------------------------------------------------------------------------------------
 *  Arkestra. Room signals: the last line of an answer, alone on its line, not quoted.
 *  The program knows each signal by its Hungarian word; an answer may say it in either language,
 *  whichever the room was briefed in, so a room never stalls on the language.
 *--------------------------------------------------------------------------------------------*/

import { tr } from '../language';

export type Role = 'A' | 'B';
export const other = (role: Role): Role => role === 'A' ? 'B' : 'A';

/** The last non-empty line of an answer outside a fenced code block ("" when it is inside one). */
export function terminalLine(text: string): string {
	let fence: string | null = null;
	let last = '';
	let lastFenced = false;
	for (const line of String(text).split('\n')) {
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
		if (marker) {
			if (!fence) {
				fence = marker[1];
			} else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
				fence = null;
			}
			continue;
		}
		if (line.trim()) {
			last = line.trim();
			lastFenced = fence !== null;
		}
	}
	return lastFenced ? '' : last;
}

const CODE = ['SZELET KÉSZ', 'KIOSZTÁS', 'TERV KÉSZ', 'ÁTEMELÉS', 'DÖNTÉS KELL', 'KÉSZ'] as const;
const AUDIT = ['AUDIT KÉSZ', 'ÖSSZEVETÉS KÉSZ', 'EGYETÉRTEK', 'DÖNTÉS KELL'] as const;
/** Each signal's English word. */
const ENGLISH: Readonly<Record<CodeSignal | AuditSignal, string>> = {
	'SZELET KÉSZ': 'SLICE DONE', 'KIOSZTÁS': 'ASSIGN', 'TERV KÉSZ': 'PLAN READY', 'ÁTEMELÉS': 'MERGE', 'DÖNTÉS KELL': 'DECISION NEEDED', 'KÉSZ': 'DONE',
	'AUDIT KÉSZ': 'AUDIT DONE', 'ÖSSZEVETÉS KÉSZ': 'COMPARISON DONE', 'EGYETÉRTEK': 'AGREE',
};

/** A signal as the agents are told to write it. */
export const signal = (s: CodeSignal | AuditSignal): string => `[${tr<string>(s, ENGLISH[s])}]`;

function signalOf<S extends CodeSignal | AuditSignal>(line: string, of: readonly S[]): S | null {
	const word = /^\[([^\]]+)\]$/.exec(line)?.[1];
	return of.find(s => s === word || ENGLISH[s] === word) ?? null;
}

export type CodeSignal = 'SZELET KÉSZ' | 'KIOSZTÁS' | 'TERV KÉSZ' | 'ÁTEMELÉS' | 'DÖNTÉS KELL' | 'KÉSZ';
export type AuditSignal = 'AUDIT KÉSZ' | 'ÖSSZEVETÉS KÉSZ' | 'EGYETÉRTEK' | 'DÖNTÉS KELL';

export function codeSignal(text: string): CodeSignal | null {
	return signalOf(terminalLine(text), CODE);
}

export function auditSignal(text: string): AuditSignal | null {
	return signalOf(terminalLine(text), AUDIT);
}

export function verdictOf(text: string): 'PASS' | 'FAIL' | null {
	return (/^VERDI(?:K|C)T:\s*(PASS|FAIL)$/i.exec(terminalLine(text))?.[1]?.toUpperCase() as 'PASS' | 'FAIL' | undefined) ?? null;
}

/** The question before a [DÖNTÉS KELL] line: the last paragraph before the signal. */
export function questionOf(answer: string): string {
	const lines = answer.split('\n');
	while (lines.length && (!lines.at(-1)!.trim() || signalOf(lines.at(-1)!.trim(), CODE) === 'DÖNTÉS KELL')) {
		lines.pop();
	}
	const paragraphs = lines.join('\n').split(/\n\s*\n/);
	return (paragraphs.at(-1) ?? '').trim().slice(0, 400);
}

/** A commit title from an answer: the first real line, after the agent's name. */
export function commitTitle(who: string, answer: string): string {
	const first = answer.split('\n').map(l => l.replace(/^[#*\s>-]+/, '').trim()).find(l => l && !signalOf(l, CODE)) ?? tr('szelet', 'slice');
	return `${who}: ${first.slice(0, 72)}`;
}

/** Findings of an audit document: "### F3 · P1 · title" headings. */
export function auditFindings(text: string): { id: string; level: string; title: string }[] {
	const out: { id: string; level: string; title: string }[] = [];
	for (const m of text.matchAll(/^#{2,4}\s*(F\d+)\s*·\s*(P[0-3])\s*·\s*(.+?)\s*$/gm)) {
		if (!out.some(f => f.id === m[1])) {
			out.push({ id: m[1], level: m[2], title: m[3] });
		}
	}
	return out;
}

/** Which findings a reply picks: "P0 és P1", "P0–P2", "mind", "F2, F5". */
export function pickFindings(text: string, findings: readonly { id: string; level: string }[]): string[] {
	const t = text.toUpperCase();
	if (/\b(MIND|ALL|ÖSSZES)\b/u.test(t)) {
		return findings.map(f => f.id);
	}
	const ids = new Set<string>();
	for (const m of t.matchAll(/\bF(\d+)\b/g)) {
		ids.add(`F${m[1]}`);
	}
	const range = /\bP([0-3])\s*[–-]\s*P([0-3])\b/.exec(t);
	const levels = new Set<string>();
	if (range) {
		for (let n = Number(range[1]); n <= Number(range[2]); n++) {
			levels.add(`P${n}`);
		}
	}
	for (const m of t.matchAll(/\bP([0-3])\b/g)) {
		levels.add(`P${m[1]}`);
	}
	return findings.filter(f => ids.has(f.id) || levels.has(f.level)).map(f => f.id);
}
