// Minimal raw WebSocket client used by tests for pi/extensions/browser-relay.ts.
// It intentionally speaks the wire protocol directly (masked client frames,
// unmasked server frames) so the relay's handshake/framing code is exercised.
import net from "node:net";
import { randomBytes } from "node:crypto";

export type ClientFrameOptions = { masked?: boolean; fin?: boolean };

export interface ServerFrame {
	opcode: number;
	fin: boolean;
	payload: Buffer;
}

export function encodeClientFrame(
	opcode: number,
	payload: Buffer,
	options: ClientFrameOptions = {},
): Buffer {
	const masked = options.masked ?? true;
	const fin = options.fin ?? true;
	const head: Buffer[] = [Buffer.from([(fin ? 0x80 : 0) | (opcode & 0x0f)])];
	const len = payload.length;
	const maskBit = masked ? 0x80 : 0;
	if (len <= 125) {
		head.push(Buffer.from([maskBit | len]));
	} else if (len <= 0xffff) {
		const b = Buffer.alloc(3);
		b[0] = maskBit | 126;
		b.writeUInt16BE(len, 1);
		head.push(b);
	} else {
		const b = Buffer.alloc(9);
		b[0] = maskBit | 127;
		b.writeBigUInt64BE(BigInt(len), 1);
		head.push(b);
	}
	if (!masked) return Buffer.concat([...head, payload]);
	const key = Buffer.from([0x12, 0x34, 0x56, 0x78]);
	head.push(key);
	const maskedPayload = Buffer.allocUnsafe(len);
	for (let i = 0; i < len; i++) maskedPayload[i] = payload[i] ^ key[i & 3];
	head.push(maskedPayload);
	return Buffer.concat(head);
}

export interface OpenWsOptions {
	origin?: string | null;
	path?: string;
	host?: string;
	key?: string;
	noKey?: boolean;
	extraHeaders?: string[];
}

export function openWs(port: number, options: OpenWsOptions = {}): Promise<WsClient> {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: "127.0.0.1", port });
		const key = options.key ?? randomBytes(16).toString("base64");
		const lines = [
			`GET ${options.path ?? "/"} HTTP/1.1`,
			`Host: ${options.host ?? `127.0.0.1:${port}`}`,
			"Upgrade: websocket",
			"Connection: Upgrade",
			"Sec-WebSocket-Version: 13",
		];
		if (!options.noKey) lines.push(`Sec-WebSocket-Key: ${key}`);
		if (options.origin !== null) {
			lines.push(
				`Origin: ${options.origin ?? "chrome-extension://bkpalidcolmdagdnaangpikcnablphej"}`,
			);
		}
		if (options.extraHeaders) lines.push(...options.extraHeaders);
		const request = lines.join("\r\n") + "\r\n\r\n";

		let headerBuf = Buffer.alloc(0);
		let settled = false;
		socket.on("connect", () => socket.write(request));
		socket.on("data", (chunk) => {
			if (settled) return;
			headerBuf = Buffer.concat([headerBuf, chunk]);
			const index = headerBuf.indexOf("\r\n\r\n");
			if (index < 0) return;
			const head = headerBuf.subarray(0, index).toString("utf8");
			const rest = headerBuf.subarray(index + 4);
			settled = true;
			if (!head.startsWith("HTTP/1.1 101")) {
				socket.destroy();
				reject(new Error(`Handshake rejected: ${head.split("\r\n")[0]}`));
				return;
			}
			const client = new WsClient(socket);
			client.pushData(rest);
			resolve(client);
		});
		socket.on("error", (error) => {
			if (!settled) {
				settled = true;
				reject(error);
			}
		});
		socket.on("close", () => {
			if (!settled) {
				settled = true;
				reject(new Error("Connection closed before handshake completed"));
			}
		});
	});
}

export class WsClient {
	readonly socket: net.Socket;
	private buffer: Buffer = Buffer.alloc(0);
	private frames: ServerFrame[] = [];
	private closed = false;
	private frameWaiters: Array<() => void> = [];
	private closeWaiters: Array<() => void> = [];

	constructor(socket: net.Socket) {
		this.socket = socket;
		socket.on("data", (chunk) => {
			this.pushData(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
		});
		socket.on("close", () => {
			this.closed = true;
			for (const wake of this.closeWaiters.splice(0)) wake();
		});
		socket.on("error", () => {
			this.closed = true;
			for (const wake of this.closeWaiters.splice(0)) wake();
		});
	}

	pushData(data: Buffer): void {
		if (data.length === 0) return;
		this.buffer = this.buffer.length ? Buffer.concat([this.buffer, data]) : data;
		this.parse();
	}

	private parse(): void {
		while (true) {
			if (this.buffer.length < 2) return;
			const b0 = this.buffer[0];
			const b1 = this.buffer[1];
			const fin = (b0 & 0x80) !== 0;
			const opcode = b0 & 0x0f;
			const masked = (b1 & 0x80) !== 0;
			let len = b1 & 0x7f;
			let offset = 2;
			if (len === 126) {
				if (this.buffer.length < offset + 2) return;
				len = this.buffer.readUInt16BE(offset);
				offset += 2;
			} else if (len === 127) {
				if (this.buffer.length < offset + 8) return;
				len = Number(this.buffer.readBigUInt64BE(offset));
				offset += 8;
			}
			let maskKey: Buffer | null = null;
			if (masked) {
				if (this.buffer.length < offset + 4) return;
				maskKey = this.buffer.subarray(offset, offset + 4);
				offset += 4;
			}
			if (this.buffer.length < offset + len) return;
			let payload = Buffer.from(this.buffer.subarray(offset, offset + len));
			if (maskKey) {
				for (let i = 0; i < payload.length; i++) payload[i] ^= maskKey[i & 3];
			}
			this.buffer = this.buffer.subarray(offset + len);
			const frame: ServerFrame = { opcode, fin, payload };
			this.frames.push(frame);
			for (const wake of this.frameWaiters.splice(0)) wake();
		}
	}

	sendRaw(raw: Buffer): void {
		this.socket.write(raw);
	}

	sendFrame(opcode: number, payload: Buffer | string, options: ClientFrameOptions = {}): void {
		const buf = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
		this.socket.write(encodeClientFrame(opcode, buf, options));
	}

	sendJson(value: unknown): void {
		this.sendFrame(0x1, JSON.stringify(value));
	}

	end(): void {
		this.socket.destroy();
	}

	async nextFrame(timeoutMs = 2000): Promise<ServerFrame> {
		return this.takeFrame(() => true, timeoutMs);
	}

	async waitForFrame(
		match: (frame: ServerFrame) => boolean,
		timeoutMs = 2000,
	): Promise<ServerFrame> {
		return this.takeFrame(match, timeoutMs);
	}

	private async takeFrame(
		match: (frame: ServerFrame) => boolean,
		timeoutMs: number,
	): Promise<ServerFrame> {
		const deadline = Date.now() + timeoutMs;
		while (true) {
			while (this.frames.length) {
				const frame = this.frames.shift()!;
				if (match(frame)) return frame;
			}
			const remaining = deadline - Date.now();
			if (remaining <= 0) throw new Error("Timed out waiting for WebSocket frame");
			await this.waitForFrameNotification(Math.min(remaining, 200));
		}
	}

	private waitForFrameNotification(timeoutMs: number): Promise<void> {
		return new Promise((resolve) => {
			let done = false;
			const wake = () => {
				if (done) return;
				done = true;
				clearTimeout(timer);
				const index = this.frameWaiters.indexOf(wake);
				if (index >= 0) this.frameWaiters.splice(index, 1);
				resolve();
			};
			const timer = setTimeout(wake, timeoutMs);
			this.frameWaiters.push(wake);
		});
	}

	async waitForJson(
		predicate: (value: Record<string, unknown>) => boolean,
		timeoutMs = 2000,
	): Promise<Record<string, unknown>> {
		const frame = await this.takeFrame((candidate) => {
			if (candidate.opcode !== 0x1) return false;
			let parsed: unknown;
			try {
				parsed = JSON.parse(candidate.payload.toString("utf8"));
			} catch {
				return false;
			}
			return (
				!!parsed &&
				typeof parsed === "object" &&
				!Array.isArray(parsed) &&
				predicate(parsed as Record<string, unknown>)
			);
		}, timeoutMs);
		return JSON.parse(frame.payload.toString("utf8")) as Record<string, unknown>;
	}

	async waitForClose(timeoutMs = 2000): Promise<boolean> {
		if (this.closed) return true;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(() => {
				const index = this.closeWaiters.indexOf(wake);
				if (index >= 0) this.closeWaiters.splice(index, 1);
				resolve();
			}, timeoutMs);
			const wake = () => {
				clearTimeout(timer);
				resolve();
			};
			this.closeWaiters.push(wake);
		});
		return this.closed;
	}
}

/** Sends a raw HTTP/TCP payload and collects whatever the server sends back. */
export function rawExchange(port: number, request: string, timeoutMs = 1000): Promise<string> {
	return new Promise((resolve) => {
		const chunks: Buffer[] = [];
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			socket.destroy();
			resolve(Buffer.concat(chunks).toString("utf8"));
		};
		const socket = net.connect({ host: "127.0.0.1", port }, () => {
			socket.write(request);
		});
		socket.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
		socket.on("end", finish);
		socket.on("close", finish);
		socket.on("error", finish);
		const timer = setTimeout(finish, timeoutMs);
	});
}
