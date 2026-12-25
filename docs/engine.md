# The room engine as a service

In the browser edition every open page gets its own extension host on the server, and a closed page's host
lingers for the reconnection grace time. With the engine inside the `arkestra-rooms` extension, two pages
(a desktop and a phone) mean two engines writing one rooms folder, and a page closed mid-turn leaves the
turn in a host nobody sees. The engine therefore runs as one process of its own (`arkestra-engine`), and
every page's extension is a client of it.

## What moves, what stays

Engine (no `vscode` import, runs under Node):
- `RoomStore`, `Room`, `AgentRegistry` from `arkestra-rooms` (already free of the editor API);
- the agents: `ClaudeCodeAgent`, `CodexAgent`, the ACP and OpenAI agents (free of the editor API);
- turns (`say`, `turnOf`, stop), session following, the shared memory;
- one writer for every room file.

Extension (each page):
- the views, commands, chat participant and webviews, unchanged where possible;
- `RemoteRoom` and `RemoteRegistry`: the same surface as `Room` and `AgentRegistry`, backed by the engine;
- the editor-only inputs the agents need: settings and secrets, pushed to the engine.

## Protocol

JSON lines over a unix socket in a folder only the account can open (`$XDG_RUNTIME_DIR/arkestra/engine.sock`
or `ARKESTRA_ENGINE_SOCKET`). Requests `{ id, method, params }`, answers `{ id, result | error }`,
notifications `{ event, ... }`:
- `room` (a room's full state after a change), `removed`, `turn` (one live turn event), `running` (a room
  started or stopped working), `template` (a template run's event, with `busy` and `paused`), `attention`
  (an agent asks a permission question), `setups` (the saved setups changed);
- room methods mirror `Room`: `rooms.list`, `rooms.running`, `room.get`, `room.create`, `room.update` (the
  fields the views change; a template's state stays the engine's), `room.delete`, `room.say`, `room.turnOf`,
  `room.stop`, `room.invite`, `room.remove`, `room.post`, `room.addUser`, `room.followed`, `room.produce`;
- template rooms run here: `template.start`, `template.word` (the user's message, `/continue`, `/approve`),
  `template.pause`, `template.status`; saved setups and their schedule: `setups.list`, `setups.save`,
  `setups.delete`, `setups.run`;
- `config.set` (an adapter's agents; kept on disk without keys or environment, so the agents are there with no
  page open); `peer.observe` (a connection that only follows the news, like the gate's push: never asked hooks).
- The engine asks the page that started a turn, or another open page, through hooks: `hook.shared`,
  `hook.forAgent`, `hook.afterTurn`, `hook.permission`. With no page open a hook gets no answer: the turn goes on
  without shared memory. A permission question is different: it goes to every page, one opened later too
  (`permission.waiting`), the first answer counts (`permission.done` tells the rest), and it waits until then.

- `sessions.hidden`, `sessions.hide`: the CLI sessions deleted from the lists (their files stay; one worked in again
  shows again). Deleting a room hides the sessions it continued, and no page can bring the room back by saving it.
- A template's repository may be a GitHub link: it is cloned to `~/repos/<owner>/<name>` with the account's `gh`
  login and brought up to date before each room.
- `sections.get`, `sections.set` (the left bar's sections: one list for every page and the phone).
- `phone.*` (`engine/src/phone.ts`) makes what the phone page (`server/m`) shows: `phone.home`, `phone.thread`,
  `phone.open` (a CLI session as a thread), `phone.say`, `phone.stop`, `phone.new`, `phone.template`,
  `phone.options`, `phone.delete`, `phone.setup`, `phone.rounds`,
  `phone.quota`, `phone.details`, `phone.rename`, `phone.flag` (pinned, archived), `phone.choose` (model and effort),
  `phone.invite`, `phone.changes`, `phone.diff`; `permission.answer` answers a question there. The gate passes only these on (`POST
  /_arkestra/call`), and tells the page that something changed (`GET /_arkestra/events`).
- A local agent's turn works in its thread's own project folder, whichever page or phone sent the message.

## A restart

- Who works where is kept in `engine-working.json`. A stop breaks the turns off, saves what they wrote, and leaves
  that file; the next start writes into those rooms who was cut, and a template room stands paused for Continue.
- Each room keeps its agents' CLI sessions (`sessions`: the id and the last message it was given), so the next turn
  goes on in the same session with only the new messages. One that is gone starts anew with the whole thread.

## Steps

1. Engine process with the rooms and the local Claude and Codex agents; the extension uses it; one page.
2. The other agents and the SSH machines in the engine.
3. Two pages at once and a page closed mid-turn: both see the same rooms and live turns.
4. Server install: a systemd unit beside the editor server.
