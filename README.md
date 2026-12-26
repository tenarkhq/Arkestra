# Arkestra

**Claude Code, Codex and other AI coding agents in one conversation.** They read each other,
correct each other and split the work, with the command-line tools and subscriptions you
already have.

![Claude and Codex agreeing on a fix in one thread; a sample project](plugin/screens/thread.png)

Get it as a plugin for [VS Code](https://marketplace.visualstudio.com/items?itemName=arkestra.arkestra),
or for Cursor and other editors from [Open VSX](https://open-vsx.org/extension/arkestra/arkestra).
Or run the whole editor in the browser from [your own Linux server](#running-it-on-a-server), with a
page made for the phone.

**Status: in daily use, before 1.0.** The browser edition on a Linux server and its phone
page run; the plugin for VS Code and Cursor is in both stores. The desktop
apps for macOS, Windows and Linux are pre-releases, not signed yet.

## Platforms

The plugin is for macOS and Linux (tested on Linux so far); Windows is not tested yet. The server needs Linux. All from
one code base, on a cleaned-up VS Code (Code OSS) base.

## Languages

The whole interface is available in English and Hungarian. It starts in the
system language and can be switched with one click.

## Features of the first version

### Agents and rooms

1. **Any agent joins any thread, even mid-run.** For example, an OpenAI agent
   can be attached to a running Claude thread. It receives the thread so far
   and works in the same conversation. The running agent does not stop.
   This holds for every thread, a plain one-to-one chat included, not only
   template rooms. The invite list shows every agent that is ready now
   (installed, signed in or keyed, quota left, its machine reachable), and
   each one that is not, with the reason and the fix (install, sign in, retry).
2. **Room templates.** The room types (coding, audit,
   brief check) start from the IDE. The template brings the roles, the order
   and the output; you only choose the target (file, branch, PR, brief).
3. **Local and remote CLIs.** Every agent runs through a CLI, on the local
   machine or on a server over SSH. A room can mix them, for example a local
   Claude with a Codex running on a server.
   Files move over SSH by drag and drop: drop files or folders from the
   desktop onto a remote folder, or onto an SSH terminal for its current
   folder, to upload them (SFTP); drag them out to
   download, with progress and cancel, for any connection, even without
   opening that project.
4. **Projects and categories.** Threads are grouped into projects (a project is
   a folder or repository, local or over SSH) and tagged with categories
   (coding, audit, brief, idea). Threads can be pinned.
5. **API key and subscription.** Every provider connects by API key, by
   subscription login (through its own CLI), or both.
   Beyond the built-in providers, any agent that speaks the open Agent
   Client Protocol (ACP) joins rooms without its own integration code, for
   example Gemini CLI, or Claude Code and Codex through their ACP adapters.

### Taken from Cursor

6. **Best-of-N.** The same task runs on several models in separate worktrees;
   the results are compared and one is chosen.
7. **Checkpoints.** A checkpoint before every agent step, restorable with one
   click.
8. **Inline edit (Cmd+K).** Select code, describe the change, review it as a
   diff in place.
9. **@-references.** Pull files, folders, the git diff, docs, the web, the
   terminal, another thread or a brief into a message.
10. **Shared rules and memory.** One rules file and one memory that every agent
    receives, whatever its provider (handed to each CLI in its own format).
11. **Plan mode.** The agent writes a plan first; coding starts after approval.
12. **Command allow lists.** Per machine and project: what runs without asking,
    what needs approval, what is forbidden.

Next-edit prediction (Cursor Tab) is left for later.

### Artifacts

13. Every artifact any agent makes (diagram, document, page, code, image) is
    collected in one place, with versions, filters by project, type and agent,
    pinning, and a link back to its thread.

### Project management, linked with GitHub

14. **Project views:** Board, Table, Plan and Graph.
    - **Board and Table** follow the GitHub Project fields (status, line,
      executor model, review model, prerequisites, PR), plus two columns of
      our own: the room running on the task and its progress.
    - **Plan** shows release lanes with weighted progress, branch rails (where
      `main` and each open branch stand and what goes on next), and a
      dependency staircase with the critical path.
    - **Graph** is a free node graph where dependencies are drawn by hand.
15. **Live two-way sync with GitHub, no manual refresh.** Anything that happens
    on GitHub (issues, PRs, reviews, CI, project fields, blocked-by links,
    branches) shows up within seconds, and every change made in Arkestra is
    written to GitHub at once. Webhooks through a GitHub App; polling only
    as a fallback after a dropped connection.

### Quota, tokens and context

16. **Quota at a glance.** A small ring in the header shows the most used
    limit; a click opens every provider's limits, reset times and extra
    usage. The windows shown are whatever each provider reports, never
    hard-coded ones.
17. **Context per thread and per agent,** and **tokens used** per thread,
    per agent and per day (input, output, cache, API cost).

## Layout

- The chat (the room) is the centre of the window by default.
- Files and code sit in a side panel that closes and reopens.
- Left: threads by project, pinned items, files, git, artifacts, project views.
- Dark and light themes.

## VS Code base

Removed: telemetry, Microsoft account and sync, the welcome page and
walkthroughs, Live Share, tips and notification noise.

Other agents stay usable: GitHub Copilot and any other AI extension (Cline,
Continue, Roo Code, the Claude Code and Codex extensions) can be installed
and used beside Arkestra's own agents. None of them ships by default.

Hidden but restorable: the activity bar, minimap, breadcrumbs bar, debug panel,
extension recommendations and the menu bar.

Kept: the editor, language services, terminal, git, search, command palette,
key bindings and extensions.

Extensions come from [Open VSX](https://open-vsx.org), as in Cursor and
VSCodium. Microsoft's own extensions cannot be used in a fork; open
equivalents or built-in features replace them (for example basedpyright for
Pylance, clangd for C/C++, Open Remote - SSH for Remote-SSH).

## Building

The base is VSCodium's build scripts, vendored unchanged in
`vendor/vscodium` (MIT; the pinned upstream commit is in
`vendor/vscodium/UPSTREAM_COMMIT`). Arkestra adds only its own layer:

- `branding/arkestra.env`: the name, binary and repository the VSCodium
  scripts build with.
- `branding/product.json`: Arkestra's product keys (names, data folders, URL
  protocol, macOS bundle id, Windows app ids), merged over VSCodium's.
- `branding/skip-patches.txt`: VSCodium patches Arkestra does not apply. It
  keeps VS Code's built-in Agent Host, with its Claude agent (own Claude login
  or API key, no GitHub) and its optional Copilot agent.
- `branding/after-prepare.sh`: replaces the remaining VSCodium names and
  links, removes VSCodium's update feed, keeps the built-in AI features on by
  default, leaves out the built-ins Arkestra does not ship, and removes what
  would call Microsoft services by itself.
- `branding/overlay`: Arkestra's source additions to VS Code, such as the
  workbench defaults (hidden and removed parts, sign-in without Microsoft
  redirects). They are defaults: each can be turned back on.

`scripts/network-check.mjs` checks that nothing goes to Microsoft services on
its own: `static build/work/vscode` checks a prepared tree, and
`capture -- <app>` runs a build behind a logging proxy and lists every host it
contacted.

`scripts/prepare.sh [work-dir]` makes a work copy, fetches the pinned VS Code
source and applies all of the above. Building from the work copy uses
VSCodium's `build.sh`; the CI builds for macOS, Windows and Linux come next.

## Running it on a server

Arkestra also runs as a browser app on your own Linux server: VS Code's web
server with the Arkestra extensions, a room engine that keeps the agents
working when the page is closed (`docs/engine.md`), and a login gate in front
(passkey first, password and TOTP as the fallback).

You need a Linux x64 machine with systemd, a domain name pointing at it, and
podman or docker for the build. On the server, from a checkout of this repo:

```bash
sudo scripts/install-server.sh --domain arkestra.example.com --caddy --with-clis
```

- It builds the server (about 20 minutes), creates the `arkestra` account,
  installs `/opt/arkestra` and the systemd units, and asks for your login name
  and password once; it then prints the TOTP secret and recovery codes.
- `--caddy` adds the HTTPS site to Caddy, which gets the certificate itself.
  Without it, point your own TLS proxy at `127.0.0.1:7850` (WebSockets on).
- `--with-clis` installs the Claude Code and Codex CLIs for the account. Sign
  in once: `sudo -u arkestra -i claude` and `sudo -u arkestra -i codex login`.
- Template rooms can start from a GitHub link. For private repositories sign in
  once: `sudo -u arkestra -i gh auth login`.
- On a phone the same address opens a page made for it: the threads and
  rooms, writing, permission questions and notifications, without the editor.
  Add it to the home screen; an iPhone allows notifications only from there.
- Every night the rooms, settings and the login are packed into `/var/backups/arkestra`
  (the last 14 days, readable by root only). It is on the same machine: copy it elsewhere
  if the machine itself may be lost.
- Later, `git pull` and `sudo scripts/install-server.sh --update`: it waits
  until no room has a turn running and keeps the previous build in
  `/opt/arkestra/editor.old`.

## Tests

`node scripts/test.mjs` bundles and runs every test with nothing but Node; CI does the same
on each push.

## As a plugin for VS Code and Cursor

`plugin/` packs the same extensions into one plugin for a stock editor, with the room
engine as a background process beside it. No code is copied there: only the packer, the
seam between the bundled extensions and the store page.

```bash
cd plugin && npm ci
node build.mjs --store marketplace   # VS Code
node build.mjs --store openvsx       # Cursor and other editors on Open VSX
```

The packages land in `build/`. They differ in one thing: Cursor lets no extension into its
right-hand bar, so there the thread's details stand under Arkestra's own bar.

## Not decided yet

- The app icon.
