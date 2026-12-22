/*---------------------------------------------------------------------------------------------
 *  Arkestra. The files a template room keeps in its folder.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import { tr } from '../language';
import type { Role } from './signals';
import type { TemplateState } from './types';

export const AUDIT_FILE = 'audit.md';
export const versionPath = (s: TemplateState, n: number) => path.join(s.folder, `v${n}.md`);
/** One auditor's own progress list. */
export const progressFile = (s: TemplateState, role: Role) => path.join(s.folder, `${tr('haladas', 'progress')}-${slug(s.members[role].name)}.md`);
export const auditFile = (s: TemplateState, role: Role) => path.join(s.folder, s.audit!.auditors === 'both' ? `audit-${slug(s.members[role].name)}.md` : AUDIT_FILE);

function slug(name: string): string {
	return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'agent';
}
