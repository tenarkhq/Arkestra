/*---------------------------------------------------------------------------------------------
 *  Arkestra. The files a thread changed on this machine, for the phone page: a coding room's work
 *  trees against the branch they started from, any other thread's folder against its last commit.
 *--------------------------------------------------------------------------------------------*/

import { existsSync } from 'node:fs';
import { git } from '../../extensions/arkestra-rooms/src/templates/gitio';
import type { RoomState } from '../../extensions/arkestra-rooms/src/room';

/** One place a thread works in: whose it is (a coding room's agent), and what its files are compared with. */
interface Tree { readonly name?: string; readonly dir: string; readonly base: string }
export interface Change { readonly tree: number; readonly name?: string; readonly path: string; readonly added?: number; readonly removed?: number; readonly fresh?: true }

const MAX_FILES = 400;
const MAX_DIFF = 200_000;
/** Nothing the repository names may run, and names come as they are. */
const PLAIN = ['-c', 'core.quotePath=false'];
const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];

async function trees(state: RoomState, folder: string | undefined): Promise<Tree[]> {
	const code = state.template?.code;
	if (code) {
		const out: Tree[] = [];
		for (const role of ['A', 'B'] as const) {
			const dir = code.dirs[role];
			if (dir && existsSync(dir)) {
				const from = await git(dir, ['merge-base', code.base, 'HEAD']);
				out.push({ name: state.template!.members[role].name, dir, base: from.ok ? from.out.trim() : 'HEAD' });
			}
		}
		return out;
	}
	const own = Object.entries(state.adopted ?? {}).find(([id, a]) => !id.includes('@') && a.cwd && existsSync(a.cwd))?.[1].cwd;
	const dir = own ?? folder;
	const root = dir ? await git(dir, ['rev-parse', '--show-toplevel']) : undefined;
	return root?.ok ? [{ dir: root.out.trim(), base: 'HEAD' }] : [];
}

/** The changed files, new ones too; `folder`: where the thread's local agents work. */
export async function changesOf(state: RoomState, folder: string | undefined): Promise<Change[]> {
	const out: Change[] = [];
	for (const [tree, t] of (await trees(state, folder)).entries()) {
		const [changed, fresh] = await Promise.all([git(t.dir, [...PLAIN, ...DIFF, '--numstat', '-z', t.base, '--']), git(t.dir, [...PLAIN, 'ls-files', '--others', '--exclude-standard', '-z'])]);
		const name = t.name ? { name: t.name } : {};
		for (const line of changed.out.split('\0').filter(Boolean)) {
			const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(line);
			if (m) {
				out.push({ tree, ...name, path: m[3], ...(m[1] !== '-' ? { added: Number(m[1]), removed: Number(m[2]) } : {}) });
			}
		}
		out.push(...fresh.out.split('\0').filter(Boolean).map(path => ({ tree, ...name, path, fresh: true as const })));
	}
	return out.slice(0, MAX_FILES);
}

/** What changed in one of those files, as git shows it; only a file the list holds. */
export async function diffOf(state: RoomState, folder: string | undefined, tree: number, path: string): Promise<{ text: string; cut: boolean }> {
	const change = (await changesOf(state, folder)).find(c => c.tree === tree && c.path === path);
	const t = (await trees(state, folder))[tree];
	if (!change || !t) {
		throw new Error('this file has no change any more');
	}
	const r = await git(t.dir, change.fresh ? [...PLAIN, ...DIFF, '--no-index', '--', '/dev/null', path] : [...PLAIN, ...DIFF, t.base, '--', `:(literal)${path}`]);
	// From the first hunk on: what is before it only names the file.
	const at = r.out.indexOf('\n@@');
	const text = at >= 0 ? r.out.slice(at + 1) : r.out;
	return { text: text.slice(0, MAX_DIFF), cut: text.length > MAX_DIFF };
}
