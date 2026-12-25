/*---------------------------------------------------------------------------------------------
 *  Arkestra. Rooms are kept as one JSON file each, written atomically.
 *--------------------------------------------------------------------------------------------*/

import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { RoomState } from './room';

export class RoomStore {
	constructor(private readonly dir: string) { }

	private file(id: string): string {
		if (!/^[A-Za-z0-9-]+$/.test(id)) {
			throw new Error(`bad room id: ${id}`);
		}
		return path.join(this.dir, `${id}.json`);
	}

	/** The rooms as last read, while their files stay the same: a list over many long threads reads only the changed ones. */
	private readonly known = new Map<string, { at: number; size: number; state: RoomState }>();

	private readonly writing = new Map<string, Promise<void>>();

	/** One room's saves go one after another: two at once would race over the same temporary file. */
	async save(state: RoomState): Promise<void> {
		const target = this.file(state.id);
		const write = (this.writing.get(state.id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
			await fs.mkdir(this.dir, { recursive: true });
			const temp = `${target}.${process.pid}.tmp`;
			await fs.writeFile(temp, JSON.stringify(state, null, '\t'), 'utf8');
			await fs.rename(temp, target);
			this.known.delete(state.id);
		});
		this.writing.set(state.id, write);
		try {
			await write;
		} finally {
			if (this.writing.get(state.id) === write) {
				this.writing.delete(state.id);
			}
		}
	}

	async load(id: string): Promise<RoomState | undefined> {
		try {
			return JSON.parse(await fs.readFile(this.file(id), 'utf8')) as RoomState;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return undefined;
			}
			throw error;
		}
	}

	/** Deletes a room for good. */
	async remove(id: string): Promise<void> {
		await fs.rm(this.file(id), { force: true });
		this.known.delete(id);
	}

	private async listed(id: string): Promise<RoomState | undefined> {
		const stat = await fs.stat(this.file(id)).catch(() => undefined);
		if (!stat) {
			return undefined;
		}
		const had = this.known.get(id);
		if (had && had.at === stat.mtimeMs && had.size === stat.size) {
			return had.state;
		}
		const state = await this.load(id);
		if (state) {
			this.known.set(id, { at: stat.mtimeMs, size: stat.size, state });
		}
		return state;
	}

	/** Every stored room, newest activity first. */
	async list(): Promise<RoomState[]> {
		let names: string[];
		try {
			names = await fs.readdir(this.dir);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				return [];
			}
			throw error;
		}
		const rooms = await Promise.all(names.filter(n => n.endsWith('.json')).map(n => this.listed(n.slice(0, -5))));
		const last = (r: RoomState) => r.messages.at(-1)?.at ?? '';
		return rooms.filter((r): r is RoomState => !!r).sort((a, b) => last(b).localeCompare(last(a)));
	}
}
