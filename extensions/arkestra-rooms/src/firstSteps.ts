/*---------------------------------------------------------------------------------------------
 *  Arkestra. The plugin's first steps (plugin/walkthrough) tick by what the user has done.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

/**
 * VS Code reads an extension's steps when its Get Started page first opens, in up to 5 seconds, and
 * a step whose context is set already by then never ticks. So nothing is told until such a page has
 * been open for longer than that; what has ticked once stays so.
 */
const READ_MS = 6_500;
const done = new Set<string>();
let read = false;

const tell = (step: string) => void vscode.commands.executeCommand('setContext', `arkestra.${step}`, true);

export function reached(step: 'agentReady' | 'hasThread' | 'hasRoom' | 'hasTemplateRoom'): void {
	if (!done.has(step)) {
		done.add(step);
		if (read) {
			tell(step);
		}
	}
}

export function followFirstSteps(): vscode.Disposable {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const look = (tabs: readonly vscode.Tab[]) => {
		// The Get Started page is a tab of a kind extensions are not told.
		if (!timer && tabs.some(tab => tab.input === undefined)) {
			timer = setTimeout(() => {
				read = true;
				done.forEach(tell);
			}, READ_MS);
		}
	};
	look(vscode.window.tabGroups.all.flatMap(g => g.tabs));
	const opened = vscode.window.tabGroups.onDidChangeTabs(e => look(e.opened));
	return { dispose: () => { opened.dispose(); clearTimeout(timer); } };
}
