/*---------------------------------------------------------------------------------------------
 *  Arkestra. The rooms' texts in both languages: English by default, no Hungarian left in them,
 *  and the signals read whichever language the agent answers in.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { attemptPrompt } from '../best';
import { inlinePrompt } from '../inlineEdit';
import { roomLanguage, setRoomLanguage } from '../language';
import { withoutAttachments } from '../references';
import { memoryHowto, sharedBlock } from '../shared';
import { auditBriefing, auditBystanderBriefing, codingBriefing, reviewBriefing } from '../templates/briefings';
import { TemplateEngine, type TemplateIO } from '../templates/engine';
import { auditSignal, codeSignal, commitTitle, questionOf, verdictOf, type Role } from '../templates/signals';
import type { TemplateState } from '../templates/types';

const HUNGARIAN = /[áéíóöőúüűÁÉÍÓÖŐÚÜŰ]/;
const members = { A: { id: 'claude', name: 'Claude' }, B: { id: 'codex', name: 'Codex' } };
const base = (extra: Partial<TemplateState>): TemplateState => ({ type: 'coding', members, folder: '/room', rounds: 0, max: 60, briefed: {}, waiting: {}, ...extra } as TemplateState);
const code = (extra = {}) => ({ repo: '/repo', base: 'main', coordinator: 'A' as Role, prompt: 'New feature', branches: { A: 'x-claude', B: 'x-codex' }, dirs: { A: '/w/a', B: '/w/b' }, plan: 'approve' as const, verify: true, test: 'npm test', ...extra });
const audit = (extra = {}) => ({ auditors: 'both' as const, lead: 'A' as Role, goal: 'fix' as const, fix: 'approve' as const, levels: 'P1' as const, focus: 'money', phase: 'audit' as const, done: {}, ...extra });

test('language: anything but Hungarian is English', () => {
	for (const [given, want] of [['hu', 'hu'], ['hu-HU', 'hu'], ['en', 'en'], ['de', 'en'], [undefined, 'en']] as const) {
		setRoomLanguage(given);
		assert.equal(roomLanguage(), want);
	}
});

test('signals: read in either language, whatever the room speaks', () => {
	for (const language of ['en', 'hu']) {
		setRoomLanguage(language);
		for (const [hu, en] of [['SZELET KÉSZ', 'SLICE DONE'], ['KIOSZTÁS', 'ASSIGN'], ['TERV KÉSZ', 'PLAN READY'], ['ÁTEMELÉS', 'MERGE'], ['DÖNTÉS KELL', 'DECISION NEEDED'], ['KÉSZ', 'DONE']]) {
			assert.equal(codeSignal(`x\n[${hu}]`), hu);
			assert.equal(codeSignal(`x\n[${en}]`), hu);
		}
		for (const [hu, en] of [['AUDIT KÉSZ', 'AUDIT DONE'], ['ÖSSZEVETÉS KÉSZ', 'COMPARISON DONE'], ['EGYETÉRTEK', 'AGREE'], ['DÖNTÉS KELL', 'DECISION NEEDED']]) {
			assert.equal(auditSignal(`x\n[${hu}]`), hu);
			assert.equal(auditSignal(`x\n[${en}]`), hu);
		}
		assert.equal(verdictOf('Fine.\nVERDICT: PASS'), 'PASS');
		assert.equal(verdictOf('Hibás.\nVERDIKT: FAIL'), 'FAIL');
	}
	assert.equal(codeSignal('[TODO]'), null);
	assert.equal(questionOf('Analysis.\n\nWhich branch?\n\n[DECISION NEEDED]'), 'Which branch?');
	setRoomLanguage('en');
	assert.equal(commitTitle('Codex', '[SLICE DONE]'), 'Codex: slice');
});

test('English: no briefing, shared block or prompt has a Hungarian word left', () => {
	setRoomLanguage('en');
	const texts: string[] = [memoryHowto(), sharedBlock([{ kind: 'rules', label: 'Rules', text: 'x' }]).text];
	for (const role of ['A', 'B'] as const) {
		for (const version of [0, 1]) {
			for (const strict of ['all', 'major', 'critical'] as const) {
				texts.push(reviewBriefing(base({ type: 'review', review: { reviewer: 'B', prompt: 'Check it', version, strict } }), role));
			}
		}
		for (const extra of [{}, { plan: 'none' as const, issue: 'https://github.com/o/r/issues/1' }]) {
			texts.push(codingBriefing(base({ code: code(extra) }), role));
		}
		for (const extra of [{}, { since: 'abc', fix: 'auto' as const }, { auditors: 'A' as const, goal: 'doc' as const }]) {
			const s = base({ type: 'audit', code: code(), audit: audit(extra) } as Partial<TemplateState>);
			texts.push(auditBriefing(s, role), auditBystanderBriefing(s, role));
		}
	}
	texts.push(attemptPrompt('Do it', { n: 1, dir: '/w', branch: 'b' } as never, 3));
	const request = { file: 'a.ts', line: 3, language: 'ts', selected: 'x', before: 'b', after: 'a', instruction: 'Rename it', history: [{ instruction: 'i', proposal: 'p' }] };
	texts.push(inlinePrompt(request as never), inlinePrompt({ ...request, selected: '' } as never));
	for (const text of texts) {
		assert.ok(!HUNGARIAN.test(text), HUNGARIAN.exec(text)?.input.slice(0, 200));
		assert.ok(text.length > 20);
	}
});

test('attachments: cut from a message written in either language', () => {
	setRoomLanguage('en');
	for (const line of ['Hivatkozott anyagok', 'Referenced material']) {
		assert.equal(withoutAttachments(`Look\n\n---\n${line} (1):\n\n## a`).message, 'Look');
	}
});

test('English coding room: from the assignment to the landing', async () => {
	setRoomLanguage('en');
	const log: string[] = [];
	const io: TemplateIO = {
		fileExists: async () => false, readFile: async () => '', commitAll: async () => ({ sha: 'c1', files: 1 }), workTree: async () => ({ head: 'h', dirty: false }),
		integrate: async () => ({ merged: 'm1', synced: true }), runTests: async () => ({ ok: true }), unmerged: async () => 0,
		land: async () => ({ ok: true, how: 'merge', head: 'L1', where: '/repo' }), propose: async () => ({ ok: false, detail: 'x' }),
	};
	const state = base({ code: code() });
	const engine = new TemplateEngine(state, io, {
		deliver: (role, text) => log.push(`→${role} ${text}`), notice: text => log.push(text), wait: (role, q) => log.push(`wait ${role} ${q}`), end: reason => log.push(`end ${reason}`), changed: () => { },
	});
	engine.start();
	await engine.answer('A', '1. api.ts: Codex\n[PLAN READY]');
	assert.ok(log.some(l => l.startsWith('wait A Claude\'s slice plan is ready (progress.md)')));
	await engine.user('ok');
	await engine.answer('A', 'Codex: api.ts\n[ASSIGN]');
	await engine.answer('B', 'api.ts is ready\n[SLICE DONE]');
	assert.ok(log.some(l => l.includes('Codex: slice done, commit c1 on x-codex (1 file).')));
	await engine.answer('A', 'Right.\n[MERGE]');
	await engine.answer('A', 'All done.\n[DONE]');
	assert.ok(log.includes('Tests: green.'));
	await engine.answer('B', 'Right.\n[AGREE]');
	assert.equal(state.ended, 'done · main @ L1 · /repo');
	for (const line of log) {
		assert.ok(!HUNGARIAN.test(line), line.slice(0, 200));
	}
	setRoomLanguage('hu');
});
