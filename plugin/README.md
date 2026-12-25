# Arkestra

Let Claude Code, Codex and other AI agents work together in one thread, in your editor.

Arkestra runs the agents' own command-line tools with the logins and subscriptions you already have. Nothing goes through a server of ours.

## Rooms

- **One thread, several agents.** Everyone in it sees the whole conversation. Invite another agent at any point.
- **Rooms go on when the window closes.** They run in a small background process, shared by all your windows; it quits by itself when nothing needs it.
- **Write while they work.** Your message joins the conversation, and the next answer reads it. Set the most rounds they may go on for, and the quota they stop at.
- **You decide.** Permission questions come up in the editor: once, always on this machine, always in this project, or no.

## Templates

- **Coding.** One agent splits the task and merges, both work in parallel on their own branches, the other verifies the whole change.
- **Code audit.** One agent, or both independently and then merged, with evidence for every finding. Fixes if you ask for them.
- **Brief check.** One reviews a document, the other fixes it, round after round, until it passes.

Save a setup, start it with one press, or let it start once, daily or on chosen days. It can skip a run when an agent's quota is nearly used or there is no new commit.

## Also here

- **Machines.** Agents, terminals and folders on your SSH machines; drop files on a folder to upload them.
- **Sessions.** The Claude Code and Codex sessions on your machines, continued as threads.
- **Boards.** Your GitHub projects, with a room started from a task.
- **Edit in place** with any agent, changes to keep or discard, and checkpoints.
- **Two themes**, Arkestra Dark and Arkestra Light.

## What you need

- macOS or Linux. Windows is not tested yet.
- At least one agent: [Claude Code](https://code.claude.com/docs), [Codex CLI](https://developers.openai.com/codex/cli), any [ACP](https://agentclientprotocol.com) agent, or an OpenAI API key. Template rooms need two.
- Git for coding rooms and audits, and the GitHub CLI (`gh auth login`) to start one from a GitHub link to a private repository.

Open **Arkestra** in the activity bar and choose **New chat** or **Templates**.

## Good to know

- Agents run commands and change files in your workspace. The plugin starts only in folders you trust.
- Every agent uses its own quota; a template room uses two.

[Source and issues](https://github.com/tenarkhq/Arkestra) · MIT licence
