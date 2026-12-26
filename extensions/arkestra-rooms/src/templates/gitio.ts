/*---------------------------------------------------------------------------------------------
 *  Arkestra. Git for template rooms: one work tree and branch per agent inside the project
 *  (.arkestra/rooms/<room>/<agent>), commits on [SZELET KÉSZ], the merge on [ÁTEMELÉS] and
 *  the test command on [KÉSZ], and the landing of the finished work in the base branch.
 *  Commits run without the repository's hooks and signing.
 *--------------------------------------------------------------------------------------------*/

import { tr } from '../language';
import { execFile, spawn } from 'node:child_process';
import { appendFile, mkdir, readFile, rmdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import type { LandResult, ProposeResult, TemplateIO, WorkTreeState } from './engine';
import type { Role } from './signals';

const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'core.fsmonitor=false'];

export function git(cwd: string, args: string[], timeoutMs = 120_000): Promise<{ ok: boolean; out: string; err: string }> {
	return new Promise(resolve => {
		execFile('git', [...NO_HOOKS, ...args], { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (error, out, err) => {
			resolve({ ok: !error, out: String(out), err: String(err) });
		});
	});
}

async function must(cwd: string, args: string[]): Promise<string> {
	const r = await git(cwd, args);
	if (!r.ok) {
		throw new Error(r.err.trim().split('\n').at(-1) || `git ${args[0]} failed`);
	}
	return r.out.trim();
}

const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';

/** The repository root of a folder, or undefined when it is not in one. */
export async function repoRoot(folder: string): Promise<string | undefined> {
	const r = await git(folder, ['rev-parse', '--show-toplevel']);
	return r.ok ? r.out.trim() : undefined;
}

/** Keeps the project's .arkestra folder (work trees, local rules and memory) out of git. */
export async function excludeArkestraFolder(folder: string): Promise<void> {
	const dir = await git(folder, ['rev-parse', '--git-common-dir']);
	if (!dir.ok) {
		return; // not a repository
	}
	const exclude = path.join(path.resolve(folder, dir.out.trim()), 'info', 'exclude');
	const current = await readFile(exclude, 'utf8').catch(() => '');
	if (!current.split('\n').includes('/.arkestra/')) {
		await mkdir(path.dirname(exclude), { recursive: true });
		await appendFile(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}/.arkestra/\n`);
	}
}

/** `owner/name` of a GitHub link (https, ssh or the bare address); undefined for a folder. */
export function githubRepo(text: string): string | undefined {
	const m = /^(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/.*)?$/i.exec(text.trim());
	return m && !/^\.+$/.test(m[1]) && !/^\.+$/.test(m[2]) ? `${m[1]}/${m[2]}` : undefined;
}

// GitHub's own CLI hands git its login, so no token is written into the clone.
const GH_LOGIN = ['-c', 'credential.https://github.com.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential'];
const cloning = new Map<string, Promise<unknown>>();

/**
 * The repository on this machine: a folder as it is; a GitHub link as a clone under `~/repos/<owner>/<name>`, made
 * at first and brought up to date after that. An empty `base` is the repository's own default branch.
 * `anyFolder`: a folder outside git will do too.
 */
export async function localRepo(repo: string, base: string, anyFolder = false, home = homedir()): Promise<{ repo: string; base: string }> {
	const name = githubRepo(repo);
	if (!name) {
		if (!(await stat(repo).then(s => s.isDirectory(), () => false))) {
			throw new Error(`There is no such folder: ${repo}`);
		}
		if (anyFolder) {
			return { repo, base };
		}
		return { repo, base: base || (await must(repo, ['rev-parse', '--abbrev-ref', 'HEAD'])) };
	}
	const dir = path.join(home, 'repos', name);
	// Two rooms starting on the same repository share one clone and one update.
	const work = (cloning.get(dir) ?? Promise.resolve()).catch(() => undefined).then(async () => {
		if (!(await stat(path.join(dir, '.git')).then(() => true, () => false))) {
			await mkdir(path.dirname(dir), { recursive: true });
			const made = await git(path.dirname(dir), [...GH_LOGIN, 'clone', '--quiet', '--', `https://github.com/${name}.git`, dir], 15 * 60_000);
			if (!made.ok) {
				const why = made.err.trim().split('\n').at(-1) ?? '';
				throw new Error(/Authentication|could not read|not found|403|terminal prompts/i.test(made.err) ? `GitHub does not give ${name} to this account. Sign in once in the terminal: gh auth login (${why})` : `${name}: ${why}`);
			}
		}
		await must(dir, [...GH_LOGIN, 'fetch', '--quiet', '--prune', 'origin']);
		const branch = base || (await must(dir, ['rev-parse', '--abbrev-ref', 'origin/HEAD'])).replace(/^origin\//, '');
		// The clone's own folder stays on the base branch; only a clean fast-forward moves it.
		if ((await git(dir, ['checkout', '--quiet', branch])).ok) {
			await git(dir, ['merge', '--ff-only', '--quiet', `origin/${branch}`]);
		}
		return branch;
	});
	cloning.set(dir, work);
	return { repo: dir, base: await work };
}

/** Creates the two work trees on their own branches from `base`; reuses them when they exist. */
export async function createWorkTrees(repo: string, base: string, roomId: string, names: Record<Role, string>): Promise<{ dirs: Record<Role, string>; branches: Record<Role, string> }> {
	await must(repo, ['rev-parse', '--verify', `${base}^{commit}`]);
	await excludeArkestraFolder(repo);
	const short = roomId.replace(/[^A-Za-z0-9]/g, '').slice(-8);
	const dirs = {} as Record<Role, string>;
	const branches = {} as Record<Role, string>;
	for (const role of ['A', 'B'] as Role[]) {
		const name = slug(names[role]) + (names.A === names.B ? `-${role.toLowerCase()}` : '');
		dirs[role] = path.join(repo, '.arkestra', 'rooms', short, name);
		branches[role] = `arkestra/${short}-${name}`;
		if (!(await stat(dirs[role]).then(s => s.isDirectory(), () => false))) {
			const exists = (await git(repo, ['rev-parse', '--verify', `refs/heads/${branches[role]}`])).ok;
			await must(repo, exists ? ['worktree', 'add', dirs[role], branches[role]] : ['worktree', 'add', '-b', branches[role], dirs[role], base]);
		}
	}
	return { dirs, branches };
}

/**
 * A deleted room's work trees go from the disk; the branches with their commits stay in the repository.
 * One with changes nobody committed stays too: git refuses to remove it without force.
 */
export async function removeWorkTrees(repo: string, dirs: readonly string[]): Promise<void> {
	for (const dir of dirs) {
		if (path.relative(path.join(repo, '.arkestra', 'rooms'), dir).startsWith('..')) {
			continue;
		}
		await git(repo, ['worktree', 'remove', dir]);
		await rmdir(path.dirname(dir)).catch(() => undefined); // only when both are gone
	}
}

/**
 * Brings `branch` into the `base` branch where the user works: merged where base is checked
 * out (fast-forward when it can), only fast-forwarded when it is checked out nowhere; a
 * conflict is aborted. `syncDir`: a work tree on `branch` that moves on to the new base.
 */
export async function landBranch(repo: string, base: string, branch: string, title: string, syncDir?: string): Promise<LandResult> {
	const c = { repo, base };
	const baseRef = `refs/heads/${c.base}`;
	if (!(await git(c.repo, ['rev-parse', '--verify', '-q', baseRef])).ok) {
		return { ok: false, reason: 'error', detail: tr(`nincs ${c.base} ág`, `there is no branch ${c.base}`) };
	}
	const short = (dir: string, ref: string) => must(dir, ['rev-parse', '--short', ref]);
	if ((await git(c.repo, ['merge-base', '--is-ancestor', branch, baseRef])).ok) {
		return { ok: true, how: 'already', head: await short(c.repo, baseRef), where: c.repo };
	}
	// Where the base branch is checked out (the project itself or another work tree).
	const list = (await must(c.repo, ['worktree', 'list', '--porcelain'])).split('\n\n');
	const where = list.map(block => ({ dir: /^worktree (.+)$/m.exec(block)?.[1], branch: /^branch (.+)$/m.exec(block)?.[1] })).find(w => w.branch === baseRef)?.dir;
	if (!where) {
		// Not checked out anywhere: only a fast-forward of the branch itself is safe.
		if (!(await git(c.repo, ['merge-base', '--is-ancestor', baseRef, branch])).ok) {
			return { ok: false, reason: 'diverged' };
		}
		const old = await must(c.repo, ['rev-parse', baseRef]);
		const sha = await must(c.repo, ['rev-parse', branch]);
		const r = await git(c.repo, ['update-ref', '-m', `arkestra: ${title}`, baseRef, sha, old]);
		return r.ok ? { ok: true, how: 'fast-forward', head: await short(c.repo, baseRef), where: c.repo } : { ok: false, reason: 'error', detail: r.err.trim().split('\n').at(-1) };
	}
	const ff = (await git(where, ['merge-base', '--is-ancestor', 'HEAD', branch])).ok;
	const merge = await git(where, ['merge', '--no-edit', '--no-verify', '-m', `Arkestra: ${title}`, branch]);
	if (merge.ok) {
		// The landed branch's work tree goes on from the new base (a merge commit is new to it).
		if (syncDir) {
			await git(syncDir, ['merge', '--ff-only', '-q', baseRef]);
		}
		return { ok: true, how: ff ? 'fast-forward' : 'merge', head: await short(where, 'HEAD'), where };
	}
	const conflicts = (await git(where, ['diff', '--name-only', '--diff-filter=U'])).out.split('\n').filter(Boolean);
	if (conflicts.length) {
		await git(where, ['merge', '--abort']);
		return { ok: false, reason: 'conflict', files: conflicts, where };
	}
	const text = `${merge.out}\n${merge.err}`;
	if (/local changes|untracked working tree files|would be overwritten/i.test(text)) {
		const files = text.split('\n').filter(l => /^\s+\S/.test(l)).map(l => l.trim());
		return { ok: false, reason: 'dirty', files, detail: files.slice(0, 5).join(', '), where };
	}
	return { ok: false, reason: 'error', detail: merge.err.trim().split('\n').at(-1), where };
}

function gh(cwd: string, args: string[], timeoutMs = 60_000): Promise<{ ok: boolean; out: string; err: string }> {
	return new Promise(resolve => {
		execFile('gh', args, { cwd, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } }, (error, out, err) => {
			resolve({ ok: !error, out: String(out), err: (error as NodeJS.ErrnoException | null)?.code === 'ENOENT' ? 'gh: not installed' : String(err) });
		});
	});
}

/** The GitHub repository a folder's `origin` is, `owner/name`. */
async function originOf(repo: string): Promise<string | undefined> {
	const r = await git(repo, ['remote', 'get-url', 'origin']);
	return r.ok ? githubRepo(r.out.trim().replace(/^ssh:\/\/git@github\.com\//, 'git@github.com:')) : undefined;
}

/** Why a room cannot open a pull request from this repository (a folder or a GitHub link); undefined: it can. */
export async function pullRequestProblem(repo: string): Promise<string | undefined> {
	if (!githubRepo(repo) && !(await originOf(repo))) {
		return tr('Pull requesthez a tárolónak a GitHubon kell lennie (origin).', 'A pull request needs a repository on GitHub (its origin).');
	}
	const login = await gh(homedir(), ['auth', 'token', '--hostname', 'github.com']);
	return login.ok && login.out.trim() ? undefined
		: login.err.includes('not installed') ? tr('Pull requesthez kell a GitHub parancssori programja (gh).', 'A pull request needs the GitHub CLI (gh).')
			: tr('Jelentkezz be egyszer a GitHubra a terminálban: gh auth login', 'Sign in to GitHub once in the terminal: gh auth login');
}

/** Puts `branch` on GitHub and opens a pull request from it into `base`; one that is open already gets the new commits. */
export async function openPullRequest(repo: string, base: string, branch: string, title: string, body: string): Promise<ProposeResult> {
	const last = (text: string) => text.trim().split('\n').at(-1) ?? '';
	const name = await originOf(repo);
	if (!name) {
		return { ok: false, detail: tr('az origin nem GitHub-tároló', 'origin is not a GitHub repository') };
	}
	const push = await git(repo, [...GH_LOGIN, 'push', '--quiet', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], 5 * 60_000);
	if (!push.ok) {
		return { ok: false, detail: last(push.err) };
	}
	const files = (await git(repo, ['diff', '--name-only', `${base}...${branch}`])).out.split('\n').filter(Boolean).length;
	const found = await gh(repo, ['pr', 'list', '--repo', name, '--head', branch, '--state', 'open', '--json', 'url', '--jq', '.[0].url // ""']);
	let url = found.ok ? found.out.trim() : '';
	if (!url) {
		const made = await gh(repo, ['pr', 'create', '--repo', name, '--base', base, '--head', branch, '--title', title, '--body', body]);
		url = /https:\/\/\S+\/pull\/\d+/.exec(made.out)?.[0] ?? '';
		if (!made.ok || !url) {
			return { ok: false, detail: last(made.err) || 'gh pr create' };
		}
	}
	return { ok: true, url, number: Number(/\d+$/.exec(url)![0]), files };
}

export class GitTemplateIO implements TemplateIO {
	constructor(private readonly code: () => { repo: string; base: string; dirs: Record<Role, string>; branches: Record<Role, string>; coordinator: Role } | undefined) { }

	async fileExists(file: string): Promise<boolean> {
		return stat(file).then(s => s.isFile(), () => false);
	}

	async readFile(file: string): Promise<string | undefined> {
		return readFile(file, 'utf8').catch(() => undefined);
	}

	private dir(role: Role): string {
		const c = this.code();
		if (!c) {
			throw new Error('this room has no work trees');
		}
		return c.dirs[role];
	}

	async commitAll(role: Role, title: string): Promise<{ sha: string; files: number } | null> {
		const dir = this.dir(role);
		await must(dir, ['add', '-A']);
		if ((await git(dir, ['diff', '--cached', '--quiet'])).ok) {
			return null;
		}
		await must(dir, ['commit', '-q', '--no-verify', '-m', title]);
		const files = (await must(dir, ['show', '--name-only', '--format=', 'HEAD'])).split('\n').filter(Boolean).length;
		return { sha: await must(dir, ['rev-parse', '--short', 'HEAD']), files };
	}

	async workTree(role: Role): Promise<WorkTreeState> {
		const dir = this.dir(role);
		return { head: await must(dir, ['rev-parse', '--short', 'HEAD']), dirty: (await must(dir, ['status', '--porcelain'])).length > 0 };
	}

	async integrate(): Promise<{ merged: string; conflicts?: string[]; synced?: boolean; syncReason?: 'dirty' | 'diverged' | 'error' }> {
		const c = this.code()!;
		const lead = c.coordinator;
		const peer: Role = lead === 'A' ? 'B' : 'A';
		const dir = c.dirs[lead];
		const merge = await git(dir, ['merge', '--no-edit', '--no-verify', c.branches[peer]]);
		if (!merge.ok) {
			const conflicts = (await must(dir, ['diff', '--name-only', '--diff-filter=U'])).split('\n').filter(Boolean);
			if (conflicts.length) {
				return { merged: await must(dir, ['rev-parse', '--short', 'HEAD']), conflicts };
			}
			throw new Error(merge.err.trim().split('\n').at(-1) || 'git merge failed');
		}
		const merged = await must(dir, ['rev-parse', '--short', 'HEAD']);
		// The peer continues from the merged state when its tree is clean and its branch is behind.
		const peerDir = c.dirs[peer];
		if ((await must(peerDir, ['status', '--porcelain'])).length) {
			return { merged, synced: false, syncReason: 'dirty' };
		}
		if (!(await git(peerDir, ['merge-base', '--is-ancestor', 'HEAD', c.branches[lead]])).ok) {
			return { merged, synced: false, syncReason: 'diverged' };
		}
		const ff = await git(peerDir, ['merge', '--ff-only', '-q', c.branches[lead]]);
		return ff.ok ? { merged, synced: true } : { merged, synced: false, syncReason: 'error' };
	}

	async unmerged(role: Role): Promise<number> {
		const c = this.code()!;
		const r = await git(c.dirs[c.coordinator], ['rev-list', '--count', `${c.branches[c.coordinator]}..${c.branches[role]}`]);
		return r.ok ? Number(r.out.trim()) || 0 : 0;
	}

	async land(title: string): Promise<LandResult> {
		const c = this.code()!;
		return landBranch(c.repo, c.base, c.branches[c.coordinator], title, c.dirs[c.coordinator]);
	}

	async propose(title: string, body: string): Promise<ProposeResult> {
		const c = this.code()!;
		return openPullRequest(c.repo, c.base, c.branches[c.coordinator], title, body);
	}

	runTests(command: string, timeoutMs = 20 * 60_000): Promise<{ ok: boolean; why?: string; tail?: string }> {
		const c = this.code()!;
		return new Promise(resolve => {
			const child = spawn('bash', ['-lc', command], { cwd: c.dirs[c.coordinator], env: { ...process.env, CI: '1', GIT_TERMINAL_PROMPT: '0' }, detached: process.platform !== 'win32' });
			let output = '';
			const keep = (chunk: Buffer) => { output = (output + chunk.toString()).slice(-8000); };
			child.stdout.on('data', keep);
			child.stderr.on('data', keep);
			const timer = setTimeout(() => {
				try { process.kill(-child.pid!, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
			}, timeoutMs);
			child.on('error', e => { clearTimeout(timer); resolve({ ok: false, why: e.message, tail: output }); });
			child.on('close', (code, signal) => {
				clearTimeout(timer);
				resolve(code === 0 ? { ok: true } : { ok: false, why: signal ? tr(`leállítva (${signal})`, `stopped (${signal})`) : tr(`kilépési kód ${code}`, `exit code ${code}`), tail: output.slice(-4000) });
			});
		});
	}
}
