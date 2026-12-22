import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { dueSlot, nextRun, scheduleOf, zoned, type Setup } from '../templates/schedule';

const tz = 'Europe/Budapest';

test('a local time in a zone with summer time', () => {
	assert.equal(new Date(zoned(2026, 7, 1, 6, 30, tz)).toISOString(), '2026-07-01T04:30:00.000Z');
	assert.equal(new Date(zoned(2026, 12, 22, 6, 30, tz)).toISOString(), '2026-12-22T05:30:00.000Z');
});

test('daily, chosen weekdays and once', () => {
	const after = Date.parse('2026-12-22T08:00:00Z'); // Tuesday 09:00 in Budapest
	assert.equal(new Date(nextRun({ mode: 'daily', time: '06:30', timeZone: tz }, after)!).toISOString(), '2026-12-23T05:30:00.000Z');
	assert.equal(new Date(nextRun({ mode: 'days', time: '06:30', days: [0, 3], timeZone: tz }, after)!).toISOString(), '2026-12-24T05:30:00.000Z');
	assert.equal(new Date(nextRun({ mode: 'days', time: '10:00', days: [1], timeZone: tz }, after)!).toISOString(), '2026-12-22T09:00:00.000Z');
	assert.equal(nextRun({ mode: 'once', time: '06:30', date: '2026-12-21', timeZone: tz }, after), null);
	assert.equal(nextRun({ mode: 'days', time: '06:30', days: [], timeZone: tz }, after), null);
});

test('a due slot comes once', () => {
	const setup: Setup = { id: 's', name: 's', request: {} as Setup['request'], createdAt: Date.parse('2026-12-21T12:00:00Z'), schedule: { mode: 'daily', time: '06:30', timeZone: tz } };
	const now = Date.parse('2026-12-22T05:31:00Z');
	const slot = dueSlot(setup, now)!;
	assert.equal(new Date(slot).toISOString(), '2026-12-22T05:30:00.000Z');
	setup.lastRun = { slot, at: now, started: true };
	assert.equal(dueSlot(setup, now), null);
});

test('the form\'s values as a schedule', () => {
	assert.equal(scheduleOf({ schedule: 'none', time: '06:30' }), undefined);
	assert.deepEqual(scheduleOf({ schedule: 'days', days: '0,3', time: '06:30', timeZone: tz }), { mode: 'days', time: '06:30', days: [0, 3], timeZone: tz });
	assert.deepEqual(scheduleOf({ schedule: 'days', days: '', time: '06:30' }), { field: 'days' });
	assert.deepEqual(scheduleOf({ schedule: 'once', date: '', time: '06:30' }), { field: 'date' });
	assert.deepEqual(scheduleOf({ schedule: 'daily', time: '' }), { field: 'time' });
});
