# Arkestra

**Put Claude Code, Codex and other AI agents in one conversation.** They read each other, correct each other, and split the work, inside your editor.

![Claude and Codex agreeing on a fix in one thread; a sample project](https://raw.githubusercontent.com/tenarkhq/Arkestra/main/plugin/screens/thread.png)

Arkestra runs the agents' own command-line tools with the logins and subscriptions you already have. Nothing goes through a server of ours.

## Start in a minute

1. Open **Arkestra** in the activity bar and press **New chat**.
2. Pick one agent, or two for a room. Agents you are signed in to are ready at once.
3. Ask something about your project.

![Choosing the agents of a new chat](https://raw.githubusercontent.com/tenarkhq/Arkestra/main/plugin/screens/new-chat.png)

## Rooms

- **One thread, several agents.** Everyone in it sees the whole conversation. Invite another agent at any point, or the same one again with another model.
- **Rooms go on when the window closes.** They run in a small background process, shared by all your windows; it quits by itself when nothing needs it.
- **Write while they work.** Your message joins the conversation, and the next answer reads it. Set the most rounds they may go on for, and the quota they stop at.
- **You hear of it.** A notification comes when a room is done or waits for you.
- **You decide.** Permission questions come up in the editor: once, always on this machine, always in this project, or no.

## Templates

![The templates page: a coding room for two agents](https://raw.githubusercontent.com/tenarkhq/Arkestra/main/plugin/screens/templates.png)

- **Coding.** One agent splits the task and merges, both work in parallel on their own branches, the other verifies the whole change. It lands in your branch or as a pull request.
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
- At least one agent: [Claude Code](https://code.claude.com/docs), [Codex CLI](https://developers.openai.com/codex/cli), any [ACP](https://agentclientprotocol.com) agent, or an OpenAI API key. One is enough: it can take both roles in a template, each with its own model.
- Git for coding rooms and audits, and the GitHub CLI (`gh auth login`) for pull requests and private repositories.

## Good to know

- Agents run commands and change files in your workspace. The plugin starts only in folders you trust.
- Every agent uses its own quota; a template room runs two at once.

[Source and issues](https://github.com/tenarkhq/Arkestra) · MIT licence
