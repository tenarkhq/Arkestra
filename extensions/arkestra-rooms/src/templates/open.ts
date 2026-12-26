/*---------------------------------------------------------------------------------------------
 *  Arkestra. A template room's starting state from the form's request: its folder, the review's
 *  material, the coding and audit work trees. The page and the room engine (a scheduled start) share it.
 *--------------------------------------------------------------------------------------------*/

import { tr } from '../language';
import { copyFile, mkdir, stat } from 'node:fs/promises';
import * as path from 'node:path';
import type { TemplateRequest } from '../templateSpec';
import { createWorkTrees, localRepo, pullRequestProblem } from './gitio';
import type { CodeState, ReviewState, TemplateState } from './types';

/** `folder`: the room's own folder; `project`: the workspace a relative review source is read from. */
export async function templateState(req: TemplateRequest, roomId: string, folder: string, project: string): Promise<TemplateState> {
	await mkdir(folder, { recursive: true });
	let review: ReviewState | undefined;
	if (req.review) {
		const local = req.review.source && !/^https?:/.test(req.review.source) ? path.resolve(project, req.review.source) : undefined;
		const isFile = local ? await stat(local).then(st => st.isFile(), () => false) : false;
		if (local && isFile) {
			await copyFile(local, path.join(folder, 'v1.md'));
		}
		review = {
			reviewer: req.review.reviewer,
			prompt: req.review.source && !isFile ? `${req.review.prompt}\n\n${tr('Az anyag', 'The material')}: ${req.review.source}` : req.review.prompt,
			...(req.review.source ? { source: req.review.source } : {}),
			version: isFile ? 1 : 0,
			strict: req.review.strict,
		};
	}
	let code: CodeState | undefined;
	if (req.code) {
		const place = await localRepo(req.code.repo, req.code.base);
		// Said before the work, not after it: a pull request needs a GitHub repository and a sign-in.
		const problem = req.code.land === 'pr' ? await pullRequestProblem(place.repo) : undefined;
		if (problem) {
			throw new Error(problem);
		}
		const trees = await createWorkTrees(place.repo, place.base, roomId, { A: req.members.A.name, B: req.members.B.name });
		code = { ...req.code, ...place, ...trees };
	}
	return {
		type: req.type, members: req.members, folder, rounds: 0, max: req.max, briefed: {}, waiting: {},
		...(review ? { review } : {}),
		...(code ? { code } : {}),
		...(req.audit ? { audit: { ...req.audit, phase: 'audit' as const, done: {} } } : {}),
	};
}
