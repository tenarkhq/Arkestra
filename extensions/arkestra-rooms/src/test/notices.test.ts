/*---------------------------------------------------------------------------------------------
 *  Arkestra. Which room news the editor tells, and in what words.
 *--------------------------------------------------------------------------------------------*/

import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import { roundNotice, runNotice } from '../notices';
import { newRoomState, type RoomState } from '../room';

const said = (text: string): RoomState => ({ ...newRoomState('t'), messages: [{ id: '1', at: '', author: { kind: 'agent', id: 'claude', name: 'Claude' }, text }] });
const coding = (extra = {}) => ({ ...newRoomState('t'), template: { members: { A: { id: 'claude', name: 'Claude' }, B: { id: 'claude~2', name: 'Claude 2' } }, ...extra } }) as unknown as RoomState;

test('a free thread: done, stopped at the quota, or an agent that failed', () => {
	assert.deepEqual(roundNotice(said('All good.')), { kind: 'done' });
	assert.deepEqual(roundNotice(said('Half of it\n\n[error] Claude Code is not signed in')), { kind: 'wait', text: 'Claude: Claude Code is not signed in' });
	assert.deepEqual(roundNotice({ ...said('x'), held: { kind: 'quota', text: 'Claude used 80%', next: [], at: '1' } }), { kind: 'wait', text: 'Claude used 80%' });
	assert.equal(roundNotice(coding()), undefined, 'a template room tells its own end');
});

test('a template room: landed, a pull request, a decision, the rounds used up, a pause of its agents but not the user\'s', () => {
	assert.deepEqual(runNotice({ kind: 'end', reason: 'done · main @ a1b2c3d · /home/me/shop' }, coding()), { kind: 'done', branch: 'main' });
	assert.deepEqual(runNotice({ kind: 'end', reason: 'kész · feature/x @ a1b2c3d · /shop' }, coding()), { kind: 'done', branch: 'feature/x' });
	assert.deepEqual(runNotice({ kind: 'end', reason: 'done · pull request #128 waits to be merged' }, coding()), { kind: 'done', text: 'pull request #128 waits to be merged' });
	assert.deepEqual(runNotice({ kind: 'end', reason: 'reached the 3 rounds you set, can be continued' }, coding({ pending: { to: 'A', text: 'x' } })), { kind: 'wait', text: 'reached the 3 rounds you set, can be continued' });
	assert.deepEqual(runNotice({ kind: 'wait', role: 'A', name: 'Claude', question: 'Fix P1 too?\n\nMore' }, coding()), { kind: 'wait', text: 'Claude: Fix P1 too?' });
	assert.equal(runNotice({ kind: 'paused', reason: 'stopped by you' }, coding()), undefined);
	assert.equal(runNotice({ kind: 'paused', reason: 'Claude 2: no answer' }, coding())?.kind, 'wait');
});
