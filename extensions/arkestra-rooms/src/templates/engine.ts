/*---------------------------------------------------------------------------------------------
 *  Arkestra. The room templates as a state machine: review (brief check), coding and
 *  code audit. After every answer the engine reads the signal line and decides who gets
 *  what next. Git, files and tests go through
 *  the TemplateIO the room gives it; deliveries, notices and the end go to the TemplateOutput.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'node:path';
import { tr } from '../language';
import { AUDIT_FILE, auditBriefing, auditBystanderBriefing, auditFile, auditLevels, codingBriefing, progressName, reviewBriefing, user, versionPath } from './briefings';
import { auditFindings, auditSignal, codeSignal, commitTitle, other, pickFindings, pullRequestLine, pullRequestTitle, questionOf, verdictOf, withoutSignal, type Role } from './signals';
import type { TemplateState } from './types';

export interface WorkTreeState {
	readonly head: string;
	readonly dirty: boolean;
}

export interface TemplateIO {
	fileExists(file: string): Promise<boolean>;
	readFile(file: string): Promise<string | undefined>;
	/** Commits everything in the role's work tree; null when there was nothing to commit. */
	commitAll(role: Role, title: string): Promise<{ sha: string; files: number } | null>;
	workTree(role: Role): Promise<WorkTreeState>;
	/** Merges the other branch into the coordinator's, and brings the other work tree up to it. */
	integrate(): Promise<{ merged: string; conflicts?: string[]; synced?: boolean; syncReason?: 'dirty' | 'diverged' | 'error' }>;
	/** Commits on the role's branch that the coordinator's branch does not have yet. */
	unmerged(role: Role): Promise<number>;
	/** Brings the coordinator's branch into the base branch, where the user works. */
	land(title: string): Promise<LandResult>;
	/** Puts the coordinator's branch on GitHub and opens a pull request into the base branch. */
	propose(title: string, body: string): Promise<ProposeResult>;
	runTests(command: string): Promise<{ ok: boolean; why?: string; tail?: string }>;
}

export type LandResult =
	| { ok: true; how: 'already' | 'fast-forward' | 'merge'; head: string; where: string }
	| { ok: false; reason: 'conflict' | 'dirty' | 'diverged' | 'error'; files?: string[]; detail?: string; where?: string };

export type ProposeResult =
	| { ok: true; url: string; number: number; files: number }
	| { ok: false; detail: string };

export interface TemplateOutput {
	/** One message for one agent; the room runs that agent's turn with it. */
	deliver(role: Role, text: string): void;
	/** A line in the room, for the user. */
	notice(text: string): void;
	/** An agent waits for the user's decision. */
	wait(role: Role, question: string): void;
	/** The room stops: done, or the round limit (then Continue resumes). */
	end(reason: string, result?: { branch?: string; head?: string; final?: string }): void;
	/** The state changed; the room saves it. */
	changed(): void;
}

export class TemplateEngine {
	constructor(readonly state: TemplateState, private readonly io: TemplateIO, private readonly out: TemplateOutput) { }

	private name(role: Role): string { return this.state.members[role].name; }

	/** The first message to an agent carries its briefing. */
	private deliver(role: Role, text: string): void {
		const s = this.state;
		if (!s.briefed[role]) {
			s.briefed[role] = true;
			text = `${this.briefing(role)}\n\n---\n\n${text}`;
		}
		delete s.waiting[role];
		this.out.changed();
		this.out.deliver(role, text);
	}

	private briefing(role: Role): string {
		const s = this.state;
		if (s.type === 'review') {
			return reviewBriefing(s, role);
		}
		if (s.type === 'coding' || (s.audit && ['fix', 'verify'].includes(s.audit.phase))) {
			return codingBriefing(s, role);
		}
		return s.audit!.auditors === 'both' || s.audit!.auditors === role ? auditBriefing(s, role) : auditBystanderBriefing(s, role);
	}

	/** A relay to the other agent, unless the room reached its limit (then Continue sends it). */
	private relay(to: Role, text: string): void {
		const s = this.state;
		if (s.max && s.rounds >= s.max) {
			const rounds = Math.ceil(s.max / 2);
			s.pending = { to, text };
			this.end(tr(`elérte a beállított ${rounds} kört, folytatható`, `reached the ${rounds} ${rounds === 1 ? 'round' : 'rounds'} you set, can be continued`));
			return;
		}
		s.rounds += 1;
		this.deliver(to, text);
	}

	private end(reason: string, result?: { branch?: string; head?: string; final?: string }): void {
		this.state.ended = reason;
		this.out.changed();
		this.out.end(reason, result);
	}

	private decision(role: Role, answer: string): void {
		const question = questionOf(answer) || tr(`${user()} döntése kell.`, 'The user has to decide.');
		this.state.waiting[role] = question;
		this.out.changed();
		this.out.wait(role, question);
		this.out.notice(tr(`${this.name(role)}: ${user().toLowerCase()} döntése kell. ${this.name(role)} a válaszodra vár.`, `${this.name(role)}: a decision is needed. ${this.name(role)} waits for your answer.`));
	}

	// ---- start ------------------------------------------------------------------------

	start(): void {
		const s = this.state;
		if (s.type === 'review') {
			const r = s.review!;
			if (r.version) {
				this.deliver(r.reviewer, tr(`Ellenőrizd a dokumentumot: ${versionPath(s, r.version)}`, `Check the document: ${versionPath(s, r.version)}`));
			} else {
				this.deliver(other(r.reviewer), tr(`Írd meg a teljes dokumentumot a feladat szerint: ${versionPath(s, 1)}`, `Write the full document for the task: ${versionPath(s, 1)}`));
			}
		} else if (s.type === 'coding') {
			this.deliver(s.code!.coordinator, tr('Kezdd: bontsd szeletekre a feladatot, és oszd ki.', 'Start: split the task into slices and assign them.'));
		} else {
			const a = s.audit!;
			for (const role of a.auditors === 'both' ? ['A', 'B'] as Role[] : [a.auditors]) {
				this.deliver(role, tr(`Kezdd az auditot. A dokumentumod: ${auditFile(s, role)}`, `Start the audit. Your document: ${auditFile(s, role)}`));
			}
		}
	}

	// ---- answers ----------------------------------------------------------------------

	async answer(role: Role, text: string): Promise<void> {
		const s = this.state;
		if (s.ended) {
			return;
		}
		if (s.type === 'review') {
			return this.reviewAnswer(role, text);
		}
		if (s.audit && ['audit', 'merge'].includes(s.audit.phase)) {
			return this.auditAnswer(role, text);
		}
		if (s.audit?.phase === 'approval') {
			return; // the user picks what to fix
		}
		if (s.audit?.phase === 'verify' || s.code?.verifying) {
			return this.verifyAnswer(role, text);
		}
		return this.codeAnswer(role, text);
	}

	private async reviewAnswer(role: Role, answer: string): Promise<void> {
		const s = this.state;
		const r = s.review!;
		const fixer = other(r.reviewer);
		if (role === r.reviewer) {
			if (verdictOf(answer) === 'PASS') {
				if (!r.version || !(await this.io.fileExists(versionPath(s, r.version)))) {
					this.out.notice(tr('PASS jelzés érkezett, de nincs végleges dokumentum. A javító készítse el a v1.md-t.', 'PASS was signalled, but there is no final document. The fixer writes v1.md.'));
					this.deliver(fixer, tr(`Írd meg a teljes dokumentumot: ${versionPath(s, 1)}.`, `Write the full document: ${versionPath(s, 1)}.`));
					return;
				}
				this.end(tr(`PASS · végleges: v${r.version}.md`, `PASS · final: v${r.version}.md`), { final: versionPath(s, r.version) });
				return;
			}
			this.relay(fixer, tr(`A reviewer megállapításai ${r.version ? `a v${r.version}.md-hez` : 'a feladatban megnevezett anyaghoz'}:\n\n${answer}\n\nA javított teljes dokumentumot ide írd: ${versionPath(s, r.version + 1)}`, `The reviewer's findings on ${r.version ? `v${r.version}.md` : 'the material the task names'}:\n\n${answer}\n\nWrite the corrected full document here: ${versionPath(s, r.version + 1)}`));
			return;
		}
		const written = await this.io.fileExists(versionPath(s, r.version + 1));
		if (written) {
			r.version += 1;
			this.out.changed();
		} else {
			this.out.notice(tr(`A javító nem írt új verziót (v${r.version + 1}.md); a reviewer ${r.version ? `a v${r.version}.md-t` : 'az eredeti anyagot'} nézi újra.`, `The fixer wrote no new version (v${r.version + 1}.md); the reviewer looks at ${r.version ? `v${r.version}.md` : 'the original material'} again.`));
		}
		const current = r.version ? versionPath(s, r.version) : tr('a feladatban megnevezett eredeti anyag', 'the original material the task names');
		this.relay(r.reviewer, tr(`${written ? 'Új verzió' : 'Nincs új verzió, az aktuális'}: ${current}\n\nA javító válasza:\n\n${answer}\n\nEllenőrizd a verziót.`, `${written ? 'New version' : 'No new version; the current one'}: ${current}\n\nThe fixer's answer:\n\n${answer}\n\nCheck the version.`));
	}

	private planPending(): boolean {
		const c = this.state.code!;
		return c.plan === 'approve' && c.planState !== 'approved';
	}

	private async codeAnswer(role: Role, answer: string): Promise<void> {
		const s = this.state;
		const c = s.code!;
		const peerRole = other(role);
		const me = this.name(role);
		const peer = this.name(peerRole);
		const isCoordinator = role === c.coordinator;
		let signal = codeSignal(answer);
		if (!isCoordinator && (signal === 'KIOSZTÁS' || signal === 'TERV KÉSZ' || signal === 'ÁTEMELÉS' || signal === 'KÉSZ')) {
			signal = null; // the coordinator's signals
		}
		if (signal === 'KIOSZTÁS' && this.planPending()) {
			signal = 'TERV KÉSZ'; // nothing is handed out before the user approves
		}
		switch (signal) {
			case 'DÖNTÉS KELL':
				return this.decision(role, answer);
			case 'SZELET KÉSZ': {
				const done = await this.io.commitAll(role, commitTitle(me, answer));
				const what = done ? tr(`commit ${done.sha} a ${c.branches[role]} ágon (${done.files} fájl)`, `commit ${done.sha} on ${c.branches[role]} (${done.files} ${done.files === 1 ? 'file' : 'files'})`) : await this.io.workTree(role).then(t => tr(`a ${c.branches[role]} ág most ${t.head}`, `${c.branches[role]} is at ${t.head}`));
				this.out.notice(tr(`${me}: szelet kész, ${what}.`, `${me}: slice done, ${what}.`));
				if (isCoordinator) {
					return; // its own slice: the peer is not interrupted
				}
				return this.relay(peerRole, tr(`${me} jelzi: szelet kész, ${what}.\n\nÁtnézés a munkafádból: git diff ${c.branches[peerRole]}...${c.branches[role]}\n\n${me} válasza:\n\n${answer}`, `${me} signals: slice done, ${what}.\n\nReview it from your work tree: git diff ${c.branches[peerRole]}...${c.branches[role]}\n\n${me}'s answer:\n\n${answer}`));
			}
			case 'TERV KÉSZ':
				if (!this.planPending()) {
					return this.deliver(role, tr('A szeletterv már jóvá van hagyva: oszd ki a szeleteket, az utolsó sor: [KIOSZTÁS].', 'The slice plan is approved already: assign the slices, the last line: [ASSIGN].'));
				}
				c.planState = 'waiting';
				s.waiting[role] = tr('szeletterv', 'slice plan');
				this.out.changed();
				this.out.wait(role, tr(`${me} szeletterve kész (haladas.md), a jóváhagyásodra vár.`, `${me}'s slice plan is ready (${progressName()}) and waits for your approval.`));
				return this.out.notice(tr(`A szeletterv kész (haladas.md); a jóváhagyásodra vár. Hagyd jóvá, vagy írd meg, mit változtasson ${me}.`, `The slice plan is ready (${progressName()}) and waits for your approval. Approve it, or write what ${me} should change.`));
			case 'KIOSZTÁS':
				this.relay(peerRole, tr(`A koordinátor (${me}) kiosztása:\n\n${answer}`, `The coordinator's (${me}) assignment:\n\n${answer}`));
				if (!s.ended) {
					this.deliver(role, tr(`Kiosztva ${peer}-nak, már dolgozik. Most a saját szeleteiden dolgozz; ha egy kész, az utolsó sor: [SZELET KÉSZ].`, `Assigned to ${peer}, who is working on it. Now work on your own slices; when one is done, the last line: [SLICE DONE].`));
				}
				return;
			case 'ÁTEMELÉS': {
				const result = await this.io.integrate();
				if (result.conflicts?.length) {
					this.out.notice(tr(`Átemelés: ütközés ${result.conflicts.length} fájlban.`, `Merge: conflict in ${result.conflicts.length} ${result.conflicts.length === 1 ? 'file' : 'files'}.`));
					return this.deliver(role, tr(`Az átemelés ütközött ezekben a fájlokban:\n${result.conflicts.map(f => `- ${f}`).join('\n')}\n\nOldd fel őket a munkafádban (${c.dirs[role]}), a <<<<<<< jelöléseket töröld, majd az utolsó sor: [ÁTEMELÉS].`, `The merge conflicted in these files:\n${result.conflicts.map(f => `- ${f}`).join('\n')}\n\nResolve them in your work tree (${c.dirs[role]}), delete the <<<<<<< marks, then the last line: [MERGE].`));
				}
				this.out.notice(tr(`Átemelve: ${c.branches[peerRole]} → ${c.branches[role]}, ${result.merged}.${result.synced ? ` ${peer} ága is erre állt.` : ''}`, `Merged: ${c.branches[peerRole]} → ${c.branches[role]}, ${result.merged}.${result.synced ? ` ${peer}'s branch moved there too.` : ''}`));
				const sync = result.synced ? tr(' A te ágad is erre állt.', ' Your branch moved there too.')
					: result.syncReason === 'dirty' ? tr(' A munkafádban nem commitolt változás van.', ' Your work tree has uncommitted changes.')
					: result.syncReason === 'diverged' ? tr(' Az ágad közben előrement; az ágakat külön egyeztetni kell.', ' Your branch moved on meanwhile; the branches have to be reconciled.')
					: tr(' A munkafa szinkronizálása git-hibával leállt.', ' Updating your work tree stopped on a git error.');
				return this.relay(peerRole, tr(`A koordinátor (${me}) átemelte a munkádat: ${c.branches[role]} most ${result.merged}.${sync}\n\n${me} válasza:\n\n${answer}`, `The coordinator (${me}) merged your work: ${c.branches[role]} is at ${result.merged}.${sync}\n\n${me}'s answer:\n\n${answer}`));
			}
			case 'KÉSZ':
				return this.codeDone(role, answer);
			default:
				return this.relay(peerRole, answer);
		}
	}

	private async codeDone(role: Role, answer: string): Promise<void> {
		const s = this.state;
		const c = s.code!;
		const me = this.name(role);
		c.closing = answer;
		await this.io.commitAll(role, commitTitle(me, answer));
		const before = { A: await this.io.workTree('A'), B: await this.io.workTree('B') };
		if (before.A.dirty || before.B.dirty) {
			return this.deliver(role, tr('A lezárás előtt valamelyik munkafában még nem commitolt változás van. Rendezd a szeleteket, majd jelezz újra: [KÉSZ].', 'Before closing, one of the work trees still has uncommitted changes. Settle the slices, then signal again: [DONE].'));
		}
		const behind = await this.io.unmerged(other(role));
		if (behind) {
			return this.deliver(role, tr(`${this.name(other(role))} ágán (${c.branches[other(role)]}) ${behind} commit van, ami a te ágadban még nincs. Emeld át (az utolsó sor: [ÁTEMELÉS]), és utána jelezz újra: [KÉSZ].`, `${this.name(other(role))}'s branch (${c.branches[other(role)]}) has ${behind} ${behind === 1 ? 'commit' : 'commits'} yours does not have yet. Merge them (the last line: [MERGE]), then signal again: [DONE].`));
		}
		if (c.test) {
			this.out.notice(tr(`Tesztek futnak: ${c.test}`, `Tests are running: ${c.test}`));
			const result = await this.io.runTests(c.test);
			if (!result.ok) {
				this.out.notice(tr(`A tesztek nem zöldek (${result.why ?? 'hiba'}).`, `The tests are not green (${result.why ?? 'error'}).`));
				return this.deliver(role, tr(`A tesztparancs (${c.test}) nem zöld: ${result.why ?? 'hiba'}. Kimenet:\n\n${result.tail ?? ''}\n\nJavítsd, majd jelezz: [KÉSZ].`, `The test command (${c.test}) is not green: ${result.why ?? 'error'}. Output:\n\n${result.tail ?? ''}\n\nFix it, then signal: [DONE].`));
			}
			const after = { A: await this.io.workTree('A'), B: await this.io.workTree('B') };
			if (after.A.head !== before.A.head || after.B.head !== before.B.head || after.A.dirty || after.B.dirty) {
				return this.deliver(role, tr('A tesztek alatt megváltozott egy HEAD vagy munkafa. Az eredmény érvénytelen; rendezd, majd jelezz újra: [KÉSZ].', 'A HEAD or a work tree changed while the tests ran. The result does not count; settle it, then signal again: [DONE].'));
			}
			this.out.notice(tr('Tesztek: zöld.', 'Tests: green.'));
		}
		const head = before[role].head;
		if (s.audit?.phase === 'fix' || c.verify) {
			return this.startVerify(role, head, answer, before);
		}
		return this.land(role, answer);
	}

	/**
	 * The finished, checked work goes into the base branch, so the room really ends: the
	 * change is committed where the user works, not left in an agent's work tree. When git
	 * cannot do it on its own, the coordinator gets the task and the room goes on.
	 */
	private async land(lead: Role, answer: string, final?: string): Promise<void> {
		const c = this.state.code!;
		if (c.land === 'pr') {
			return this.propose(lead, final);
		}
		const result = await this.io.land(commitTitle(this.name(lead), answer));
		if (result.ok) {
			const how = result.how === 'already' ? tr('már benne volt', 'it was there already') : result.how === 'fast-forward' ? tr('előretekerve', 'fast-forward') : tr('összefésülve', 'merged');
			this.out.notice(tr(`Bevezetve: ${c.branches[lead]} → ${c.base} (${how}), ${c.base} most ${result.head}.`, `Landed: ${c.branches[lead]} → ${c.base} (${how}), ${c.base} is at ${result.head}.`));
			return this.end(tr(`kész · ${c.base} @ ${result.head} · ${result.where}`, `done · ${c.base} @ ${result.head} · ${result.where}`), { branch: c.base, head: result.head, ...(final ? { final } : {}) });
		}
		const where = result.where ? ` (${result.where})` : '';
		this.out.notice(tr(`A bevezetés a ${c.base} ágba nem sikerült: ${result.reason}${result.detail ? ` · ${result.detail}` : ''}.`, `Landing in ${c.base} did not work: ${result.reason}${result.detail ? ` · ${result.detail}` : ''}.`));
		const task =
			result.reason === 'conflict' ? tr(`A ${c.base} ág közben továbbment, és ütközik a munkáddal ezekben a fájlokban:\n${(result.files ?? []).map(f => `- ${f}`).join('\n')}\n\nA munkafádban (${c.dirs[lead]}) futtasd: git merge ${c.base}, oldd fel az ütközéseket, commitold,`, `The branch ${c.base} moved on meanwhile and conflicts with your work in these files:\n${(result.files ?? []).map(f => `- ${f}`).join('\n')}\n\nIn your work tree (${c.dirs[lead]}) run: git merge ${c.base}, resolve the conflicts, commit them,`)
			: result.reason === 'diverged' ? tr(`A ${c.base} ág közben továbbment, és nincs kivéve sehol, így az Arkestra nem tudja összefésülni. A munkafádban (${c.dirs[lead]}) futtasd: git merge ${c.base}, és ha kell, oldd fel az ütközéseket és commitold,`, `The branch ${c.base} moved on meanwhile and is checked out nowhere, so Arkestra cannot merge it. In your work tree (${c.dirs[lead]}) run: git merge ${c.base}, resolve the conflicts if there are any and commit them,`)
			: result.reason === 'dirty' ? tr(`A ${c.base} ág munkakönyvtárában${where} nem commitolt változás van, ami ütközik a munkáddal${result.detail ? ` (${result.detail})` : ''}. Ezt a felhasználó rendezi; addig nincs teendőd. Ha ${user().toLowerCase()} szól, hogy rendezte,`, `The working folder of ${c.base}${where} has uncommitted changes that conflict with your work${result.detail ? ` (${result.detail})` : ''}. The user settles this; until then you have nothing to do. When the user says it is settled,`)
			: tr(`Git-hiba${result.detail ? `: ${result.detail}` : ''}. Nézd meg, mi okozza, és ha rendezted,`, `Git error${result.detail ? `: ${result.detail}` : ''}. Find out what causes it, and when it is settled,`);
		if (result.reason === 'dirty') {
			this.state.waiting[lead] = tr('bevezetés', 'landing');
			this.out.changed();
			this.out.wait(lead, tr(`A kész munka (${c.branches[lead]}) nem vihető be a ${c.base} ágba, mert a munkakönyvtárában${where} nem commitolt, ütköző változás van. Commitold vagy tedd félre, és írd meg, hogy mehet.`, `The finished work (${c.branches[lead]}) cannot land in ${c.base}, because its working folder${where} has uncommitted, conflicting changes. Commit or stash them, and write that it can go on.`));
		}
		return this.deliver(lead, tr(`A munka kész, de még nincs a ${c.base} ágban, így a feladat nincs befejezve. ${task} majd jelezz újra: [KÉSZ].`, `The work is done but not in ${c.base} yet, so the task is not finished. ${task} then signal again: [DONE].`));
	}

	/** The finished work goes to GitHub as a pull request, and the base branch stays as it is; when that fails, the user settles it. */
	private async propose(lead: Role, final?: string): Promise<void> {
		const c = this.state.code!;
		const closing = c.closing ?? '';
		const brief = c.prompt.split('\n').map(l => l.replace(/^[#*\s>-]+/, '').trim()).find(Boolean);
		const title = pullRequestTitle(brief ?? commitTitle(this.name(lead), closing));
		const result = await this.io.propose(title, [withoutSignal(closing), c.issue].filter(Boolean).join('\n\n'));
		delete this.state.waiting[lead];
		c.unopened = !result.ok || undefined;
		if (result.ok) {
			this.out.notice(pullRequestLine({ ...result, title, base: c.base }));
			return this.end(tr(`kész · a #${result.number} pull request összefésülésre vár`, `done · pull request #${result.number} waits to be merged`), { branch: c.branches[lead], ...(final ? { final } : {}) });
		}
		const question = tr(`A munka kész (${c.branches[lead]}), de a pull request nem nyílt meg: ${result.detail}. Ha rendezted, írd meg, hogy mehet.`, `The work is done (${c.branches[lead]}), but the pull request could not be opened: ${result.detail}. When that is settled, write "go ahead".`);
		this.state.waiting[lead] = question;
		this.out.changed();
		this.out.wait(lead, question);
		this.out.notice(question);
	}

	private startVerify(lead: Role, head: string, answer: string, state: Record<Role, WorkTreeState>): void {
		const s = this.state;
		const c = s.code!;
		const a = s.audit;
		const peer = other(lead);
		const leadName = this.name(lead);
		c.verification = { A: { ...state.A }, B: { ...state.B } };
		if (a) {
			a.phase = 'verify';
			a.head = head;
		} else {
			c.verifying = head;
		}
		this.out.notice(tr(`${a ? 'A javítás' : 'A munka'} kész (${c.branches[lead]} @ ${head}); ${this.name(peer)} ellenőrzi.`, `${a ? 'The fix' : 'The work'} is done (${c.branches[lead]} @ ${head}); ${this.name(peer)} checks it.`));
		s.rounds += 1;
		const runHint = tr(`Ahol lehet, futtatással is (a koordinátor ágát egy ideiglenes worktree-ben futtathatod: git worktree add "$TMPDIR/<név>" ${c.branches[lead]}, utána töröld).`, `Where possible by running it too (you can run the coordinator's branch in a temporary worktree: git worktree add "$TMPDIR/<name>" ${c.branches[lead]}, delete it afterwards).`);
		const what = a
			? tr(`Ellenőrizd függetlenül, pontonként: az audit dokumentumban (${path.join(s.folder, AUDIT_FILE)}) minden „Állapot: javítva” megállapításnál nézd meg a változást (a munkafádból: git diff ${c.base}...${c.branches[lead]}), és győződj meg róla, hogy a hiba tényleg megszűnt, és a javítás nem okozott újat. ${runHint} A „nem javítva” indoklásokat is nézd át.`, `Check it independently, point by point: for every finding with "State: fixed" in the audit document (${path.join(s.folder, AUDIT_FILE)}) look at the change (from your work tree: git diff ${c.base}...${c.branches[lead]}), and make sure that the error is really gone and the fix caused no new one. ${runHint} Go through the reasons given for "not fixed" too.`)
			: tr(`Ellenőrizd függetlenül a teljes változást a briefhez képest (a munkafádból: git diff ${c.base}...${c.branches[lead]}): teljesül-e a brief minden pontja, helyes-e a kód, nincs-e regresszió vagy hiányzó teszt. ${runHint}`, `Check the whole change independently against the brief (from your work tree: git diff ${c.base}...${c.branches[lead]}): is every point of the brief met, is the code right, is there a regression or a missing test. ${runHint}`);
		this.deliver(peer, tr(`${leadName} szerint ${a ? 'a javítás' : 'a munka'} kész: ${c.branches[lead]} @ ${head}.\n\n${what}\n\nHa minden rendben, a válaszod utolsó sora: [EGYETÉRTEK]. Ha nem, írd le számozva a hibákat, jelzés nélkül; azok ${leadName}-hoz kerülnek javításra.\n\n${leadName} válasza:\n\n${answer}`, `${leadName} says ${a ? 'the fix' : 'the work'} is done: ${c.branches[lead]} @ ${head}.\n\n${what}\n\nIf everything is right, the last line of your answer: [AGREE]. If not, list the errors with numbers, without a signal; they go to ${leadName} to fix.\n\n${leadName}'s answer:\n\n${answer}`));
	}

	private async verifyAnswer(role: Role, answer: string): Promise<void> {
		const s = this.state;
		const c = s.code!;
		const a = s.audit;
		const lead = c.coordinator;
		const peer = other(lead);
		const signal = auditSignal(answer);
		if (signal === 'DÖNTÉS KELL') {
			return this.decision(role, answer);
		}
		if (role === peer && signal === 'EGYETÉRTEK') {
			const now = { A: await this.io.workTree('A'), B: await this.io.workTree('B') };
			const same = c.verification && (['A', 'B'] as Role[]).every(r => c.verification![r].head === now[r].head && !now[r].dirty);
			c.verification = undefined;
			c.verifying = undefined;
			if (!same) {
				if (a) {
					a.phase = 'fix';
				}
				return this.deliver(lead, tr('Az ellenőrzés óta megváltozott a HEAD vagy a munkafa. Az egyetértés nem zárja le a szobát. Rendezd, majd új teszttel és ellenőrzéssel jelezz: [KÉSZ].', 'The HEAD or the work tree changed since the check. The agreement does not close the room. Settle it, then signal with a new test and check: [DONE].'));
			}
			if (a) {
				a.phase = 'fixed';
			}
			return this.land(lead, answer, a ? path.join(s.folder, AUDIT_FILE) : undefined);
		}
		if (role === peer) {
			// Back to work: the coordinator's next [KÉSZ] sends it to the check again.
			if (a) {
				a.phase = 'fix';
			} else {
				c.verifying = undefined;
			}
			c.verification = undefined;
			const status = a ? tr(', frissítsd az audit dokumentumban az állapotukat', ', update their state in the audit document') : '';
			return this.relay(lead, tr(`${this.name(peer)} ellenőrzése hibákat talált:\n\n${answer}\n\nJavítsd őket (vagy indokold, miért nem hiba)${status}, és ha kész, az utolsó sor: [KÉSZ].`, `${this.name(peer)}'s check found errors:\n\n${answer}\n\nFix them (or explain why they are not errors)${status}, and when done, the last line: [DONE].`));
		}
		return this.relay(peer, answer);
	}

	private async auditAnswer(role: Role, answer: string): Promise<void> {
		const s = this.state;
		const a = s.audit!;
		const peerRole = other(role);
		const me = this.name(role);
		const peer = this.name(peerRole);
		const lead = this.name(a.lead);
		const signal = auditSignal(answer);
		if (signal === 'DÖNTÉS KELL') {
			return this.decision(role, answer);
		}
		if (a.phase === 'audit') {
			if (signal !== 'AUDIT KÉSZ') {
				// The audits are independent: an answer without the signal goes nowhere.
				if (await this.io.fileExists(auditFile(s, role))) {
					this.out.notice(tr(`${me}: az audit fájl megvan, de nem jelezte, hogy kész. Ha kész, írd meg neki.`, `${me}: the audit file is there, but they did not signal that it is done. If it is, write to them.`));
				}
				return;
			}
			if (!(await this.io.fileExists(auditFile(s, role)))) {
				return this.deliver(role, tr(`Nem találom az audit dokumentumot: ${auditFile(s, role)}. Írd oda, és utána jelezz újra: [AUDIT KÉSZ].`, `The audit document is not there: ${auditFile(s, role)}. Write it there, then signal again: [AUDIT DONE].`));
			}
			a.done[role] = true;
			this.out.changed();
			if (a.auditors === 'both' && !a.done[peerRole]) {
				return this.out.notice(tr(`${me} auditja kész; ${peer} még dolgozik.`, `${me}'s audit is done; ${peer} is still working.`));
			}
			if (a.auditors !== 'both') {
				return this.finishAudit();
			}
			a.phase = 'merge';
			this.out.notice(tr(`Mindkét audit kész. ${lead} összeveti őket: ${AUDIT_FILE}.`, `Both audits are done. ${lead} compares them: ${AUDIT_FILE}.`));
			s.rounds += 1;
			return this.deliver(a.lead, tr(`Mindkét audit kész: ${auditFile(s, 'A')} és ${auditFile(s, 'B')}. Most már olvashatod a másikat is.\n\nVesd össze őket egy közös dokumentumba: ${path.join(s.folder, AUDIT_FILE)}, ugyanabban a felépítésben. Ugyanaz a hiba egyszer szerepeljen, és jelöld, ki találta (${this.name('A')}, ${this.name('B')} vagy mindkettő). Amit csak az egyik talált, azt ellenőrizd a kódban: ha igaz, vedd fel; ha nem, a dokumentum végén az „Elvetett megállapítások” részben indokold. Eltérő súlyosságnál dönts, és indokold. A megállapításokat számozd újra F1-től.\n\nHa kész, az utolsó sor: [ÖSSZEVETÉS KÉSZ]. Az Arkestra ekkor elküldi ${this.name(other(a.lead))}-nak ellenőrzésre.`, `Both audits are done: ${auditFile(s, 'A')} and ${auditFile(s, 'B')}. You may read the other one now.\n\nCompare them into one common document: ${path.join(s.folder, AUDIT_FILE)}, built the same way. The same error stands there once, with who found it (${this.name('A')}, ${this.name('B')} or both). Check in the code what only one of them found: if it is true, take it in; if not, give the reason at the end of the document under "Rejected findings". Where the severities differ, decide and give the reason. Number the findings again from F1.\n\nWhen it is done, the last line: [COMPARISON DONE]. Arkestra then sends it to ${this.name(other(a.lead))} to check.`));
		}
		// merge
		if (role === a.lead && signal === 'ÖSSZEVETÉS KÉSZ') {
			if (!(await this.io.fileExists(path.join(s.folder, AUDIT_FILE)))) {
				return this.deliver(role, tr(`Nem találom a közös dokumentumot: ${path.join(s.folder, AUDIT_FILE)}. Írd oda, és utána jelezz újra: [ÖSSZEVETÉS KÉSZ].`, `The common document is not there: ${path.join(s.folder, AUDIT_FILE)}. Write it there, then signal again: [COMPARISON DONE].`));
			}
			return this.relay(peerRole, tr(`${lead} elkészítette a közös audit dokumentumot: ${path.join(s.folder, AUDIT_FILE)}.\n\nVesd össze a saját auditoddal (${auditFile(s, peerRole)}): minden megállapításod szerepel-e, vagy indokoltan vetették el; egyetértesz-e a súlyosságokkal és a javítási javaslatokkal. Amit vitatsz, ellenőrizd a kódban.\n\nHa rendben van, a válaszod utolsó sora: [EGYETÉRTEK]. Ha nem, írd le számozva az ellenvetéseidet, jelzés nélkül; azok ${lead}-hoz kerülnek.\n\n${lead} válasza:\n\n${answer}`, `${lead} made the common audit document: ${path.join(s.folder, AUDIT_FILE)}.\n\nCompare it with your own audit (${auditFile(s, peerRole)}): is every finding of yours there, or rejected with a reason; do you agree with the severities and the proposed fixes. Check in the code what you dispute.\n\nIf it is right, the last line of your answer: [AGREE]. If not, list your objections with numbers, without a signal; they go to ${lead}.\n\n${lead}'s answer:\n\n${answer}`));
		}
		if (role !== a.lead && signal === 'EGYETÉRTEK') {
			return this.finishAudit();
		}
		if (role !== a.lead) {
			return this.relay(a.lead, tr(`${me} ellenvetései a közös dokumentumhoz:\n\n${answer}\n\nJavítsd az audit dokumentumot, vagy indokold, miért marad; utána az utolsó sor: [ÖSSZEVETÉS KÉSZ].`, `${me}'s objections to the common document:\n\n${answer}\n\nCorrect the audit document, or explain why it stays; then the last line: [COMPARISON DONE].`));
		}
		return this.relay(peerRole, answer);
	}

	/** The audit document is final: close, wait for the user's pick, or start fixing. */
	private async finishAudit(): Promise<void> {
		const s = this.state;
		const a = s.audit!;
		const findings = auditFindings(await this.io.readFile(path.join(s.folder, AUDIT_FILE)) ?? '');
		if (a.goal !== 'fix') {
			a.phase = 'closed';
			return this.end(tr(`audit kész · ${findings.length} megállapítás · ${AUDIT_FILE}`, `audit done · ${findings.length} ${findings.length === 1 ? 'finding' : 'findings'} · ${AUDIT_FILE}`), { final: path.join(s.folder, AUDIT_FILE) });
		}
		if (a.fix === 'auto') {
			const level = Number((a.levels ?? 'P1').slice(1));
			const picked = findings.filter(f => Number(f.level.slice(1)) <= level).map(f => f.id);
			if (!picked.length) {
				a.phase = 'closed';
				return this.end(tr(`audit kész · nincs javítandó (${auditLevels()[a.levels ?? 'P1']}) · ${AUDIT_FILE}`, `audit done · nothing to fix (${auditLevels()[a.levels ?? 'P1']}) · ${AUDIT_FILE}`), { final: path.join(s.folder, AUDIT_FILE) });
			}
			return this.startFix(picked, auditLevels()[a.levels ?? 'P1']);
		}
		a.phase = 'approval';
		this.out.changed();
		const list = findings.map(f => `${f.id} · ${f.level} · ${f.title}`).join('\n');
		this.out.wait(a.lead, tr(`Az audit kész (${findings.length} megállapítás). Mit javítsanak? Pl. „P0 és P1”, „F2, F5”, „mind”, vagy „nincs javítás”.\n\n${list}`, `The audit is done (${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}). What should they fix? E.g. "P0 and P1", "F2, F5", "all", or "no fix".\n\n${list}`));
		this.out.notice(tr(`Az audit kész: ${AUDIT_FILE}. Írd meg, mit javítsanak (pl. „P0 és P1”, „F2, F5”, „mind”), vagy „nincs javítás”.`, `The audit is done: ${AUDIT_FILE}. Write what they should fix (e.g. "P0 and P1", "F2, F5", "all"), or "no fix".`));
	}

	private startFix(ids: readonly string[], what: string): void {
		const s = this.state;
		const a = s.audit!;
		a.phase = 'fix';
		s.code!.coordinator = a.lead;
		s.briefed = {}; // the fix is a coding room: both get the coding briefing
		s.rounds = 0;
		this.out.notice(tr(`Javítás indul (${what}): ${ids.join(', ')}. ${this.name(a.lead)} vezeti.`, `Fixing starts (${what}): ${ids.join(', ')}. ${this.name(a.lead)} leads.`));
		this.deliver(a.lead, tr(`Az audit (${path.join(s.folder, AUDIT_FILE)}) alapján javítsátok ezeket a megállapításokat: ${ids.join(', ')}. Bontsd szeletekre, oszd ki, és minden megállapításnál az audit dokumentumban írd be: „Állapot: javítva (commit)” vagy „Állapot: nem javítva – indoklás”.`, `Fix these findings of the audit (${path.join(s.folder, AUDIT_FILE)}): ${ids.join(', ')}. Split them into slices, assign them, and write at every finding in the audit document: "State: fixed (commit)" or "State: not fixed – reason".`));
	}

	// ---- the user ---------------------------------------------------------------------

	/**
	 * The user wrote into the room: their word resets the round count; it goes to the
	 * agents named (@Name), else to the waiting ones, else to both.
	 */
	async user(text: string, to?: readonly Role[]): Promise<void> {
		const s = this.state;
		s.rounds = 0;
		const a = s.audit;
		if (a?.phase === 'approval') {
			if (/\bnincs\s+javítás|\bno\s+fix/i.test(text)) {
				a.phase = 'closed';
				return this.end(tr(`audit kész · javítás nélkül · ${AUDIT_FILE}`, `audit done · no fixes · ${AUDIT_FILE}`), { final: path.join(s.folder, AUDIT_FILE) });
			}
			const findings = auditFindings(await this.io.readFile(path.join(s.folder, AUDIT_FILE)) ?? '');
			const picked = pickFindings(text, findings);
			if (picked.length) {
				s.ended = undefined;
				return this.startFix(picked, tr('a jóváhagyásod szerint', 'as you approved'));
			}
		}
		if (s.code?.planState === 'waiting' && /\b(jóváhagy|mehet|rendben|approve|go ahead|looks good|ok\b)/i.test(text) && (!to || to.includes(s.code.coordinator))) {
			return this.approvePlan(text);
		}
		s.ended = undefined;
		if (s.code?.unopened) {
			delete s.code.unopened;
			if (/(^|[^\p{L}])(mehet|folytasd|rendben|újra|go ahead|go on|continue|again|retry|ok)(?!\p{L})/iu.test(text) && (!to?.length || to.includes(s.code.coordinator))) {
				return this.propose(s.code.coordinator);
			}
		}
		const targets = to?.length ? to : (Object.keys(s.waiting) as Role[]).length ? Object.keys(s.waiting) as Role[] : ['A', 'B'] as Role[];
		for (const role of targets) {
			this.deliver(role, tr(`${user()} üzenete:\n\n${text}`, `The user's message:\n\n${text}`));
		}
	}

	approvePlan(note = ''): void {
		const c = this.state.code!;
		if (c.planState !== 'waiting') {
			return;
		}
		c.planState = 'approved';
		this.state.ended = undefined;
		this.deliver(c.coordinator, tr(`${user()} jóváhagyta a szelettervet.${note ? `\n\n${note}` : ''}\n\nOszd ki a szeleteket; a kiosztó üzenet utolsó sora: [KIOSZTÁS].`, `The user approved the slice plan.${note ? `\n\n${note}` : ''}\n\nAssign the slices; the last line of the message that assigns them: [ASSIGN].`));
	}

	/** Continue after the round limit: the held-back relay goes out. */
	resume(): void {
		const s = this.state;
		const pending = s.pending;
		s.pending = undefined;
		s.ended = undefined;
		s.rounds = 0;
		if (pending) {
			this.deliver(pending.to, pending.text);
		}
		this.out.changed();
	}
}
