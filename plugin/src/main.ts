/*---------------------------------------------------------------------------------------------
 *  Arkestra as one plugin for a stock editor: the same extensions the Arkestra editor builds in.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import * as rooms from '../../extensions/arkestra-rooms/src/extension';
import * as connections from '../../extensions/arkestra-connections/src/extension';
import * as claude from '../../extensions/arkestra-claude/src/extension';
import * as codex from '../../extensions/arkestra-codex/src/extension';
import * as acp from '../../extensions/arkestra-acp/src/extension';
import * as openai from '../../extensions/arkestra-openai/src/extension';
import * as github from '../../extensions/arkestra-github/src/extension';
import * as workspace from '../../extensions/arkestra-workspace/src/extension';
import { ensureEngine } from './engine';
import { add, start } from './parts';

add('rooms', rooms.activate);
add('connections', connections.activate);
add('claude', claude.activate);
add('codex', codex.activate);
add('acp', acp.activate);
add('openai', openai.activate);
add('github', github.activate);
add('workspace', workspace.activate);

export async function activate(context: vscode.ExtensionContext): Promise<void> {
	context.subscriptions.push(vscode.commands.registerCommand('arkestra.firstSteps', () => vscode.commands.executeCommand('workbench.action.openWalkthrough', `${context.extension.id}#start`, false)));
	const socket = await ensureEngine(context).catch(error => { console.error('Arkestra: the room engine', error); return undefined; });
	// The rooms part looks here (as in the server edition); without it the rooms run in this window's extension host.
	if (socket) {
		process.env.ARKESTRA_ENGINE_SOCKET = socket;
	} else {
		delete process.env.ARKESTRA_ENGINE_SOCKET;
	}
	await start(context, (id, error) => {
		console.error(`Arkestra: ${id}`, error);
		void vscode.window.showErrorMessage(vscode.l10n.t('Arkestra: a part did not start ({0}): {1}', id.replace('vscode.arkestra-', ''), error instanceof Error ? error.message : String(error)));
	});
}
