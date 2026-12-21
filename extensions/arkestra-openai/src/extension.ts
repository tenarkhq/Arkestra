/*---------------------------------------------------------------------------------------------
 *  Arkestra. Registers GPT (OpenAI API, own key) with the rooms.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { OpenAIAgent, type OpenAIOptions } from './openaiAgent';
import type { Agent, ArkestraRoomsApi, Readiness } from './rooms';

const KEY = 'arkestra.openai.apiKey';

type Action = { readonly title: string; run(): Thenable<unknown>; readonly secret?: { readonly label: string; readonly placeholder?: string; save(value: string): Thenable<unknown> } };

/** The readiness reasons of the GPT agent in the interface language; other text (API errors) as it came. */
function localizeReason(reason: string | undefined): string | undefined {
	const model = reason && /^Model (.+) is not available to this key$/.exec(reason);
	if (model) {
		return vscode.l10n.t('Model {0} is not available to this key', model[1]);
	}
	switch (reason) {
		case 'No OpenAI API key stored': return vscode.l10n.t('No OpenAI API key stored');
		case 'OpenAI API key rejected': return vscode.l10n.t('OpenAI API key rejected');
		default: return reason;
	}
}

/** The agent with what fixes an unmet condition attached to its readiness. */
function withActions<T extends Agent>(agent: T, actionsFor: (readiness: Readiness) => Action[]): Agent {
	return {
		get id() { return agent.id; },
		get name() { return agent.name; },
		get detail() { return agent.detail; },
		readiness: async () => {
			const readiness = await agent.readiness();
			return readiness.ready ? readiness : { ...readiness, reason: localizeReason(readiness.reason), actions: actionsFor(readiness) };
		},
		turn: (input, onEvent, signal) => agent.turn(input, onEvent, signal),
	};
}


export async function activate(context: vscode.ExtensionContext): Promise<void> {
	const rooms = vscode.extensions.getExtension<ArkestraRoomsApi>('vscode.arkestra-rooms');
	if (!rooms) {
		return;
	}
	const api = await rooms.activate();
	const config = () => vscode.workspace.getConfiguration('arkestra.openai');

	const options: OpenAIOptions = {
		get model() { return config().get<string>('model') || 'gpt-6.2-astra'; },
		get baseUrl() { return config().get<string>('baseUrl') || 'https://api.openai.com/v1'; },
		get reasoningEffort() {
			const effort = config().get<string>('reasoningEffort');
			return effort && effort !== 'default' ? effort as OpenAIOptions['reasoningEffort'] : undefined;
		},
		apiKey: () => Promise.resolve(context.secrets.get(KEY)),
	};
	const agent = new OpenAIAgent(options);

	// The browser edition's room engine runs the turns itself: it gets the settings and key the editor holds.
	const pushEngine = async () => api.configureEngine?.('openai', [{
		id: agent.id, type: 'openai', model: options.model, baseUrl: options.baseUrl, reasoningEffort: options.reasoningEffort, apiKey: await context.secrets.get(KEY),
	}]);
	void pushEngine();
	context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('arkestra.openai')) { void pushEngine(); } }), context.secrets.onDidChange(() => void pushEngine()));
	context.subscriptions.push(
		api.registerAgent(withActions(agent, (readiness): Action[] => {
			switch (readiness.fix) {
				case 'signIn':
					// The page asks for the key in its own password field; the palette's command asks at the top.
					return [{ title: vscode.l10n.t('Set API key'), run: () => vscode.commands.executeCommand('arkestra.openai.setApiKey'), secret: { label: vscode.l10n.t('OpenAI API key for GPT'), placeholder: 'sk-…', save: key => context.secrets.store(KEY, key.trim()) } }];
				case 'quota':
					return [{ title: vscode.l10n.t('Usage and billing'), run: () => vscode.env.openExternal(vscode.Uri.parse('https://platform.openai.com/usage')) }];
				case 'retry':
					return [{ title: vscode.l10n.t('Change model'), run: () => vscode.commands.executeCommand('workbench.action.openSettings', 'arkestra.openai.model') }];
				default:
					return [];
			}
		})),
		vscode.commands.registerCommand('arkestra.openai.setApiKey', async () => {
			const key = await vscode.window.showInputBox({ prompt: vscode.l10n.t('OpenAI API key for GPT'), password: true, ignoreFocusOut: true });
			if (key) {
				await context.secrets.store(KEY, key.trim());
			}
		}),
		vscode.commands.registerCommand('arkestra.openai.clearApiKey', () => context.secrets.delete(KEY)),
	);
}

export function deactivate(): void { }
