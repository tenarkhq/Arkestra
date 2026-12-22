/*---------------------------------------------------------------------------------------------
 *  Arkestra plugin. The `vscode` module as the bundled extensions see it: the editor's own, except
 *  that asking for another Arkestra extension finds the part in this bundle.
 *--------------------------------------------------------------------------------------------*/

import { part } from './parts';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const real = require('vscode');

const extensions = Object.create(real.extensions, {
	getExtension: { value: (id: string) => part(id) ?? real.extensions.getExtension(id) },
	all: { get: () => real.extensions.all },
	onDidChange: { get: () => real.extensions.onDidChange },
});

const seen: Record<string, unknown> = {};
for (const key of Object.keys(real)) {
	// Read when used: some members ask for a right the moment they are touched.
	Object.defineProperty(seen, key, { enumerable: true, get: () => key === 'extensions' ? extensions : real[key] });
}
module.exports = seen;
