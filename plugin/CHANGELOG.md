# Changelog

## 0.11.0

- Templates work with one agent: it can take both roles, as Claude and Claude 2, each with its own session and model. A thread can invite it a second time too.
- Pick the model of each agent in the template form.
- A coding room can end in a pull request on GitHub instead of the base branch.
- A notification when a room is done or waits for you, unless its thread is on the screen.
- First steps on the Get Started page after the installation, or with the command "Arkestra: First steps".
- With no agent connected yet, the templates and the new chat say what to do.

## 0.10.1

- The store page shows what Arkestra looks like and how to start. The plugin itself is unchanged.

## 0.10.0

- Write while the agents work: the message joins, and the next answer reads it. The button stops them only while the box is empty.
- Stop at quota: set at what share of an agent's limit they stop going on among themselves. Off until you set it.
- The agents answer a message typed meanwhile in turn, starting with the one who has not spoken yet.

## 0.9.6

- Claude asks before a command its permission mode does not cover, instead of being refused silently.
- Claude also joins threads longer than 128 KB.
- A restart keeps what an agent wrote so far, says who was cut, and goes on in the same session.
- A stop pressed while an agent is starting is no longer lost.

## 0.9.5

- The most rounds the agents may go on among themselves is set per thread, in its details.

## 0.9.4

- Agents in one thread can hand over to each other and go on without a new message.

## 0.9.3

- The rooms brief the agents in English; the setting `arkestra.rooms.language` changes it.

## 0.9.2

- First release as a plugin: rooms, templates with a schedule, SSH machines with uploads, sessions, GitHub boards, edit in place, themes.
