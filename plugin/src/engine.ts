/*---------------------------------------------------------------------------------------------
 *  Arkestra plugin. The room engine (docs/engine.md) beside the editor: one background process per
 *  editor (VS Code and Cursor each their own), started by the first window and shared by all. The
 *  rooms go on when the window closes; it quits by itself when no window, turn or schedule needs it.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { EngineClient } from '../../extensions/arkestra-rooms/src/remoteRoom';

const IDLE_MS = 5 * 60_000;

/** The engine's address, once one of this version (or a busy older one) answers there; undefined: none could start. */
export async function ensureEngine(context: vscode.ExtensionContext): Promise<string | undefined> {
	const storage = context.globalStorageUri.fsPath;
	const key = createHash('sha256').update(storage).digest('hex').slice(0, 12);
	// A socket's path has to be short (about 100 characters on macOS), so it is not in the editor's storage folder.
	const socket = process.platform === 'win32' ? `\\\\.\\pipe\\arkestra-${key}` : path.join(homedir(), '.arkestra', `engine-${key}.sock`);
	const running = await EngineClient.connect(socket);
	if (running) {
		const version = await running.request<string>('engine.version').catch(() => '');
		const stay = version === context.extension.packageJSON.version || !await running.request<boolean>('engine.quit').catch(() => false);
		running.peer.close();
		if (stay) {
			return socket;
		}
		await gone(socket);
	}
	mkdirSync(storage, { recursive: true });
	// The editor's own variables would make its Electron behave as the editor again.
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VSCODE_|ELECTRON_|CURSOR_)/.test(name)));
	const log = openSync(path.join(storage, 'engine.log'), 'a', 0o600);
	const child = spawn(process.execPath, [path.join(__dirname, 'engine.js')], {
		detached: true, stdio: ['ignore', log, log], windowsHide: true, cwd: homedir(),
		env: { ...env, ELECTRON_RUN_AS_NODE: '1', ARKESTRA_ENGINE_SOCKET: socket, ARKESTRA_ROOMS_DIR: path.join(storage, 'rooms'), ARKESTRA_ENGINE_IDLE_MS: String(IDLE_MS) },
	});
	closeSync(log);
	let failed = false;
	child.once('error', () => { failed = true; });
	child.once('exit', code => { failed = code !== 0; }); // 0: another window's engine was first
	child.unref();
	for (let i = 0; i < 60 && !failed; i++) {
		await new Promise(resolve => setTimeout(resolve, 150));
		const client = await EngineClient.connect(socket);
		if (client) {
			client.peer.close();
			return socket;
		}
	}
	return undefined;
}

async function gone(socket: string): Promise<void> {
	for (let i = 0; i < 40; i++) {
		const client = await EngineClient.connect(socket);
		if (!client) {
			return;
		}
		client.peer.close();
		await new Promise(resolve => setTimeout(resolve, 100));
	}
}
