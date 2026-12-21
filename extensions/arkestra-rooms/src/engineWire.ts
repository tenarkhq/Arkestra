/*---------------------------------------------------------------------------------------------
 *  Arkestra. The wire between the room engine and each page's rooms extension.
 *--------------------------------------------------------------------------------------------*/

// The wire between the room engine (engine/src/main.ts) and each page's rooms extension: JSON lines over a
// unix socket. A request is { id, method, params }, its answer { id, result } or { id, error }; a line with
// `event` is a notification. Both ends use the same Peer, so the engine can also ask the page (`hook`).
import type { Socket } from 'node:net';

export interface Notice { readonly event: string; readonly [key: string]: unknown }
type Handler = (method: string, params: any) => Promise<unknown>;

export class Peer {
	private next = 1;
	private buffer = '';
	private readonly waiting = new Map<number, { resolve(value: any): void; reject(error: Error): void }>();
	closed = false;

	constructor(private readonly socket: Socket, private readonly handle: Handler, private readonly onNotice: (notice: Notice) => void, onClose: () => void) {
		socket.setEncoding('utf8');
		socket.on('data', (chunk: string) => this.read(chunk));
		socket.on('error', () => socket.destroy());
		socket.on('close', () => {
			this.closed = true;
			for (const w of this.waiting.values()) {
				w.reject(new Error('the room engine is not reachable'));
			}
			this.waiting.clear();
			onClose();
		});
	}

	request<T = unknown>(method: string, params?: unknown): Promise<T> {
		if (this.closed) {
			return Promise.reject(new Error('the room engine is not reachable'));
		}
		const id = this.next++;
		return new Promise<T>((resolve, reject) => {
			this.waiting.set(id, { resolve, reject });
			this.write({ id, method, params });
		});
	}

	notify(notice: Notice): void {
		if (!this.closed) {
			this.write(notice);
		}
	}

	close(): void {
		this.socket.end();
	}

	private write(value: unknown): void {
		this.socket.write(JSON.stringify(value) + '\n');
	}

	private read(chunk: string): void {
		this.buffer += chunk;
		let at: number;
		while ((at = this.buffer.indexOf('\n')) >= 0) {
			const line = this.buffer.slice(0, at);
			this.buffer = this.buffer.slice(at + 1);
			if (!line.trim()) {
				continue;
			}
			let message: any;
			try {
				message = JSON.parse(line);
			} catch {
				continue;
			}
			if (typeof message.event === 'string') {
				this.onNotice(message);
			} else if (typeof message.method === 'string') {
				this.handle(message.method, message.params).then(
					result => this.write({ id: message.id, result: result ?? null }),
					(error: Error) => this.write({ id: message.id, error: error?.message ?? String(error) }),
				);
			} else if (typeof message.id === 'number') {
				const w = this.waiting.get(message.id);
				this.waiting.delete(message.id);
				if (w) {
					'error' in message ? w.reject(new Error(String(message.error))) : w.resolve(message.result);
				}
			}
		}
	}
}
