/*---------------------------------------------------------------------------------------------
 *  Arkestra plugin. The extensions bundled here, by the ids they know each other by: each is
 *  activated once, when it is asked for or at the start, with the plugin's own context.
 *--------------------------------------------------------------------------------------------*/

import type * as vscode from 'vscode';

type Activate = (context: vscode.ExtensionContext) => unknown;
interface Part { readonly id: string; readonly isActive: boolean; readonly exports: unknown; activate(): Promise<unknown> }

const parts = new Map<string, Part>();
let context: vscode.ExtensionContext | undefined;

export function add(name: string, activate: Activate): void {
	const id = `vscode.arkestra-${name}`;
	let running: Promise<unknown> | undefined;
	let api: unknown;
	let active = false;
	parts.set(id, {
		id,
		get isActive() { return active; },
		get exports() { return api; },
		activate: () => running ??= (async () => {
			api = await activate(context!);
			active = true;
			return api;
		})(),
	});
}

export function part(id: string): Part | undefined {
	return parts.get(id);
}

/** Starts every part in the order it was added; one that fails is told and does not stop the rest. */
export async function start(ctx: vscode.ExtensionContext, failed: (id: string, error: unknown) => void): Promise<void> {
	context = ctx;
	for (const p of parts.values()) {
		await p.activate().catch(error => failed(p.id, error));
	}
}
