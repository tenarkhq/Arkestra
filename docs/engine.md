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
- `room` (a room's full state after a change), `turn` (one live turn event), `agents` (the registry changed);
- methods mirror `Room` and `Agent`: `rooms.list`, `room.get`, `room.create`, `room.say`, `room.stop`,
  `room.invite`, `room.remove`, `room.post`, `room.update` (the fields the views change), `agent.call`
  (readiness, choices, sessions, quota, ...), `config.set` (settings and secrets of the adapters).

## Steps

1. Engine process with the rooms and the local Claude and Codex agents; the extension uses it; one page.
2. The other agents and the SSH machines in the engine.
3. Two pages at once and a page closed mid-turn: both see the same rooms and live turns.
4. Server install: a systemd unit beside the editor server.
