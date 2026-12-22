/*---------------------------------------------------------------------------------------------
 *  Arkestra. The briefings of the room templates, as the agents get them: the files both
 *  languages name, and which language's text goes out (language.ts).
 *--------------------------------------------------------------------------------------------*/

import { tr } from '../language';
import * as en from './briefings.en';
import * as hu from './briefings.hu';
import type { Role } from './signals';
import type { TemplateState } from './types';

export { AUDIT_FILE, auditFile, progressFile, versionPath } from './files';

export const user = (): string => tr(hu.USER, en.USER);
/** The coordinator's or reviewer's progress list. */
export const progressName = (): string => tr('haladas.md', 'progress.md');
export const auditLevels = () => tr(hu.AUDIT_LEVELS, en.AUDIT_LEVELS);
export const reviewBriefing = (s: TemplateState, role: Role): string => tr(hu.reviewBriefing, en.reviewBriefing)(s, role);
export const codingBriefing = (s: TemplateState, role: Role): string => tr(hu.codingBriefing, en.codingBriefing)(s, role);
export const auditBriefing = (s: TemplateState, role: Role): string => tr(hu.auditBriefing, en.auditBriefing)(s, role);
export const auditBystanderBriefing = (s: TemplateState, role: Role): string => tr(hu.auditBystanderBriefing, en.auditBystanderBriefing)(s, role);
