import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer, request as httpRequestNative, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { rawExchange, openWs, type WsClient } from "./helpers/relay-ws-client.ts";

const BASE_PORT = 18920;
const EXTENSION_ID = "bkpalidcolmdagdnaangpikcnablphej";
const EXPECTED_ORIGIN = `chrome-extension://${EXTENSION_ID}`;

const tempRoot = mkdtempSync(join(tmpdir(), "pi-relay-test-"));
const runtimeDir = join(tempRoot, "runtime");
const cacheDir = join(tempRoot, "cache");
mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });

process.env.XDG_RUNTIME_DIR = runtimeDir;
process.env.XDG_CACHE_HOME = cacheDir;
process.env.PI_BROWSER_RELAY_PORT = String(BASE_PORT);
process.env.PI_BROWSER_WS_SECRET = "test-secret";
delete process.env.PI_BROWSER_ALLOW_ANY_EXTENSION;
delete process.env.PI_BROWSER_REQUIRE_HELLO;
delete process.env.PI_BROWSER_EXTENSION_ID;
delete process.env.PI_BROWSER_DEBUG;
delete (process as unknown as { __piBrowserRelay?: unknown }).__piBrowserRelay;

const relayPath = join(runtimeDir, "pi-browser", "relay.json");

type ToolSpec = {
	name: string;
	execute: (
		toolCallId: string,
		params: unknown,
		signal: AbortSignal | undefined,
		onUpdate: ((partial: { content: unknown[]; details: Record<string, unknown> }) => void) | undefined,
		ctx: { sessionManager: { getSessionId(): string } },
	) => Promise<{ content: unknown[]; details: Record<string, unknown> }>;
};

type RelayState = {
	active: unknown;
	pending: Map<string, unknown>;
	server: { stop(force?: boolean): void } | null;
	serverVersion: number;
	port: number;
	token?: string;
	remotePort?: number;
	starting?: Promise<void>;
	waiters: Array<() => void>;
};

const tools = new Map<string, ToolSpec>();
const handlers: Record<string, Array<() => void>> = {};
const fakePi = {
	on(name: string, fn: () => void) {
		(handlers[name] ??= []).push(fn);
		return () => undefined;
	},
	registerTool(spec: ToolSpec) {
		tools.set(spec.name, spec);
	},
};

let extensionModule: { default(pi: typeof fakePi): void };
let activeClient: WsClient | null = null;

function relayState(): RelayState {
	return (process as unknown as { __piBrowserRelay: RelayState }).__piBrowserRelay;
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000, label = "condition"): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

function writeRelayFile(info: { token: string; port: number }): void {
	mkdirSync(dirname(relayPath), { recursive: true, mode: 0o700 });
	const tmp = `${relayPath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
	writeFileSync(tmp, JSON.stringify(info), { mode: 0o600, flag: "wx" });
	renameSync(tmp, relayPath);
}

function listen(server: Server, port: number): Promise<void> {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", () => resolve());
	});
}

function closeServer(server: Server): Promise<void> {
	return new Promise((resolve) => {
		server.close(() => resolve());
		server.closeAllConnections?.();
	});
}

async function readBody(request: import("node:http").IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString("utf8");
}

function httpCall(
	port: number,
	options: {
		method?: string;
		path?: string;
		headers?: Record<string, string>;
		body?: string;
		chunked?: boolean;
	},
): Promise<{ status: number; headers: import("node:http").IncomingHttpHeaders; text: string }> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const req = httpRequestNative({
			host: "127.0.0.1",
			port,
			method: options.method ?? "GET",
			path: options.path ?? "/",
			headers: options.headers ?? {},
		});
		req.on("response", (response) => {
			const chunks: Buffer[] = [];
			response.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
			response.on("end", () => {
				if (settled) return;
				settled = true;
				resolve({
					status: response.statusCode ?? 0,
					headers: response.headers,
					text: Buffer.concat(chunks).toString("utf8"),
				});
			});
		});
		req.on("error", (error) => {
			if (settled) return;
			settled = true;
			reject(error);
		});
		if (options.body !== undefined) {
			if (!options.chunked && options.headers?.["content-length"] === undefined) {
				const bytes = Buffer.byteLength(options.body);
				req.setHeader("content-length", String(bytes));
			}
			req.write(options.body);
		}
		req.end();
	});
}

function execTool(
	name: string,
	params: unknown,
	options: {
		signal?: AbortSignal;
		onUpdate?: (partial: { content: unknown[]; details: Record<string, unknown> }) => void;
	} = {},
) {
	const spec = tools.get(name);
	assert.ok(spec, `tool ${name} registered`);
	return spec.execute(
		"tool-call-id",
		params,
		options.signal ?? new AbortController().signal,
		options.onUpdate,
		{ sessionManager: { getSessionId: () => "sess-test" } },
	);
}

function closeFrameCode(frame: { payload: Buffer }): number {
	return frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 0;
}

before(async () => {
	extensionModule = (await import("../pi/extensions/browser-relay.ts")) as {
		default(pi: typeof fakePi): void;
	};
	extensionModule.default(fakePi);
});

after(async () => {
	try {
		activeClient?.end();
	} catch {
		// ignore
	}
	const state = (process as unknown as { __piBrowserRelay?: RelayState }).__piBrowserRelay;
	if (state) {
		try {
			state.server?.stop(true);
		} catch {
			// ignore
		}
		state.pending.clear();
	}
	delete (process as unknown as { __piBrowserRelay?: unknown }).__piBrowserRelay;
	rmSync(tempRoot, { recursive: true, force: true });
});

test("registers browser tools, starts the relay server and writes a private token file", async () => {
	assert.equal(tools.size, 18);
	for (const name of [
		"browser_tabs_context",
		"browser_tabs_create",
		"browser_tabs_attach",
		"browser_tabs_close_tab",
		"browser_navigate",
		"browser_read_page",
		"browser_find",
		"browser_get_page_text",
		"browser_form_input",
		"browser_computer",
		"browser_javascript_tool",
		"browser_read_console_messages",
		"browser_read_network_requests",
		"browser_resize_window",
		"browser_update_plan",
		"browser_upload_image",
		"browser_gif_creator",
		"browser_batch",
	]) {
		assert.ok(tools.has(name), `missing tool ${name}`);
	}

	assert.equal(handlers.session_start?.length, 1);
	handlers.session_start[0]();
	await waitFor(() => Boolean(relayState()?.server), 4000, "relay server");
	const state = relayState();
	assert.equal(state.port, BASE_PORT);
	assert.equal(state.serverVersion, 7);
	assert.ok(state.token && state.token.length > 10);

	const info = JSON.parse(readFileSync(relayPath, "utf8")) as { token: string; port: number };
	assert.equal(info.token, state.token);
	assert.equal(info.port, BASE_PORT);

	const health = await httpCall(BASE_PORT, { path: "/health" });
	assert.equal(health.status, 200);
	assert.deepEqual(JSON.parse(health.text), { connected: false, version: 7 });
});

test("rejects invalid hosts, tokens and request bodies on the HTTP server", async () => {
	const healthBadHost = await httpCall(BASE_PORT, {
		path: "/health",
		headers: { Host: "evil.test" },
	});
	assert.equal(healthBadHost.status, 403);
	assert.match(healthBadHost.text, /Forbidden host/);

	const notFound = await httpCall(BASE_PORT, { path: "/nope" });
	assert.equal(notFound.status, 404);
	assert.match(notFound.text, /Not found/);

	const noToken = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/tool",
		body: "{}",
	});
	assert.equal(noToken.status, 403);

	const badToken = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/tool",
		headers: { "x-relay-token": "wrong" },
		body: "{}",
	});
	assert.equal(badToken.status, 403);

	const badCancelToken = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/cancel",
		headers: { "x-relay-token": "wrong" },
		body: "{}",
	});
	assert.equal(badCancelToken.status, 403);

	const token = relayState().token!;
	const auth = { "x-relay-token": token, "content-type": "application/json" };

	const invalidJson = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: "{not json",
	});
	assert.equal(invalidJson.status, 400);
	assert.deepEqual(JSON.parse(invalidJson.text), { ok: false, error: "Invalid JSON." });

	const missingTool = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: JSON.stringify({}),
	});
	assert.equal(missingTool.status, 400);
	assert.match(missingTool.text, /Parâmetro tool ausente ou desconhecido/);

	const unknownTool = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: JSON.stringify({ tool: "definitely_unknown" }),
	});
	assert.equal(unknownTool.status, 400);
	assert.match(unknownTool.text, /Parâmetro tool ausente ou desconhecido/);

	const badArgs = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: JSON.stringify({ tool: "navigate", args: ["not", "record"] }),
	});
	assert.equal(badArgs.status, 400);
	assert.deepEqual(JSON.parse(badArgs.text), { ok: false, error: "Invalid args parameter." });

	const bigHeader = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/tool",
		headers: {
			...auth,
			"content-length": String(1_000_001),
			connection: "close",
		},
		body: "",
	});
	assert.equal(bigHeader.status, 413);
	assert.deepEqual(JSON.parse(bigHeader.text), { ok: false, error: "Corpo grande demais." });

	const streamingBig = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/tool",
		headers: auth,
		chunked: true,
		body: "x".repeat(1_000_001),
	});
	assert.equal(streamingBig.status, 413);
	assert.deepEqual(JSON.parse(streamingBig.text), { ok: false, error: "Corpo grande demais." });

	const cancelBadJson = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/cancel",
		headers: auth,
		body: "not-json",
	});
	assert.equal(cancelBadJson.status, 200);
	assert.deepEqual(JSON.parse(cancelBadJson.text), { ok: true });

	const cancelUnknown = await httpCall(BASE_PORT, {
		method: "POST",
		path: "/cancel",
		headers: auth,
		body: JSON.stringify({ id: "missing-id" }),
	});
	assert.equal(cancelUnknown.status, 200);
});

test("WebSocket upgrade rejects bad host, path, origin and missing key", async () => {
	const port = relayState().port;
	// A rejected upgrade is destroyed by the server before any HTTP response.
	const rawRequest = (overrides: string) =>
		`GET / HTTP/1.1\r\n${overrides}\r\n`;
	const validLines = [
		`Host: 127.0.0.1:${port}`,
		"Upgrade: websocket",
		"Connection: Upgrade",
		`Origin: ${EXPECTED_ORIGIN}`,
		"Sec-WebSocket-Version: 13",
		"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
	];
	const raw = await rawExchange(
		port,
		rawRequest([`Host: evil.test`, ...validLines.slice(1)].join("\r\n")),
	);
	assert.equal(raw, "");

	await assert.rejects(openWs(port, { path: "/not-ws" }));
	await assert.rejects(openWs(port, { origin: "http://evil.test" }));
	await assert.rejects(openWs(port, { origin: "chrome-extension://wrongid" }));
	await assert.rejects(openWs(port, { noKey: true }));
	await assert.rejects(openWs(port, { host: "evil.test" }));
});

test("WebSocket hello validation, framing features and primary authenticated connection", async () => {
	const port = relayState().port;

	const wrongId = await openWs(port, { origin: EXPECTED_ORIGIN });
	wrongId.sendJson({ type: "hello", extensionId: "wrong", secret: "test-secret" });
	const wrongIdClose = await wrongId.nextFrame();
	assert.equal(wrongIdClose.opcode, 0x8);
	assert.equal(closeFrameCode(wrongIdClose), 1008);
	wrongId.end();

	const wrongSecret = await openWs(port, { origin: EXPECTED_ORIGIN });
	wrongSecret.sendJson({ type: "hello", extensionId: EXTENSION_ID, secret: "nope" });
	const wrongSecretClose = await wrongSecret.nextFrame();
	assert.equal(wrongSecretClose.opcode, 0x8);
	assert.equal(closeFrameCode(wrongSecretClose), 1008);
	wrongSecret.end();

	// Connection to "/ws" works as an alias for "/".
	const client = await openWs(port, { path: "/ws", origin: EXPECTED_ORIGIN });
	activeClient = client;

	// Messages sent before authentication are ignored.
	client.sendFrame(0x1, "not json");
	client.sendFrame(0x1, "[]");
	client.sendJson({ type: "pong" });
	client.sendJson({ type: "ensure_agent", id: "before-hello" });
	client.sendJson({ type: "tool_result", id: "whatever", ok: true, content: "ignored" });
	client.sendJson({ type: "progress", id: "whatever" });

	client.sendJson({ type: "hello", extensionId: EXTENSION_ID, secret: "test-secret" });
	const ready = await client.waitForJson((message) => message.type === "ready");
	assert.equal(ready.v, 1);
	assert.equal(typeof ready.home, "string");
	assert.equal(typeof ready.workspace, "string");

	// A repeated hello does not send another ready.
	client.sendJson({ type: "hello", extensionId: EXTENSION_ID, secret: "test-secret" });

	// ensure_agent with and without an id.
	client.sendJson({ type: "ensure_agent", id: "agent-1" });
	const agentResult = await client.waitForJson(
		(message) => message.type === "ensure_agent_result" && message.id === "agent-1",
	);
	assert.deepEqual(agentResult, {
		type: "ensure_agent_result",
		id: "agent-1",
		ok: true,
		path: "",
	});
	client.sendJson({ type: "ensure_agent" });

	// Protocol-level ping is answered with pong.
	client.sendFrame(0x9, "ping-payload");
	const pongFrame = await client.waitForFrame((frame) => frame.opcode === 0xa);
	assert.equal(pongFrame.payload.toString("utf8"), "ping-payload");

	// Fragmented text message.
	const fragText = JSON.stringify({ type: "ensure_agent", id: "frag-1" });
	client.sendFrame(0x1, fragText.slice(0, 10), { fin: false });
	client.sendFrame(0x0, fragText.slice(10), { fin: true });
	const fragResult = await client.waitForJson(
		(message) => message.type === "ensure_agent_result" && message.id === "frag-1",
	);
	assert.equal(fragResult.id, "frag-1");

	// Binary frame is still passed to the JSON message handler.
	client.sendFrame(0x2, JSON.stringify({ type: "ensure_agent", id: "binary-1" }));
	const binaryResult = await client.waitForJson(
		(message) => message.type === "ensure_agent_result" && message.id === "binary-1",
	);
	assert.equal(binaryResult.id, "binary-1");

	// Unmasked client frame (server accepts both masked and unmasked).
	client.sendFrame(0x1, JSON.stringify({ type: "ensure_agent", id: "unmasked-1" }), {
		masked: false,
	});
	const unmaskedResult = await client.waitForJson(
		(message) => message.type === "ensure_agent_result" && message.id === "unmasked-1",
	);
	assert.equal(unmaskedResult.id, "unmasked-1");

	// 126-length frame.
	const longId = "a".repeat(140);
	client.sendFrame(0x1, JSON.stringify({ type: "ensure_agent", id: longId }));
	const longResult = await client.waitForJson(
		(message) => message.type === "ensure_agent_result" && message.id === longId,
	);
	assert.equal(longResult.id, longId);

	// 127-length frame: trailing whitespace in JSON is accepted by JSON.parse.
	client.sendFrame(0x1, JSON.stringify({ type: "pong" }) + " ".repeat(70_000));
	client.sendJson({ type: "pong" });

	// Invalid control frames close the connection with 1002.
	const unexpectedContinuation = await openWs(port, { origin: EXPECTED_ORIGIN });
	unexpectedContinuation.sendFrame(0x0, "orphan");
	const continuationClose = await unexpectedContinuation.nextFrame();
	assert.equal(continuationClose.opcode, 0x8);
	assert.equal(closeFrameCode(continuationClose), 1002);
	unexpectedContinuation.end();

	const unknownOpcode = await openWs(port, { origin: EXPECTED_ORIGIN });
	unknownOpcode.sendFrame(0x3, "???");
	const opcodeClose = await unknownOpcode.nextFrame();
	assert.equal(opcodeClose.opcode, 0x8);
	assert.equal(closeFrameCode(opcodeClose), 1002);
	unknownOpcode.end();

	// Oversized declared payload terminates with 1009.
	const oversized = await openWs(port, { origin: EXPECTED_ORIGIN });
	const header = Buffer.alloc(10);
	header[0] = 0x81;
	header[1] = 0x80 | 127;
	header.writeBigUInt64BE(BigInt(24 * 1024 * 1024 + 1), 2);
	oversized.sendRaw(header);
	const oversizeClose = await oversized.nextFrame();
	assert.equal(oversizeClose.opcode, 0x8);
	assert.equal(closeFrameCode(oversizeClose), 1009);
	oversized.end();

	// Client-initiated close frame is answered and tears the socket down.
	const closer = await openWs(port, { origin: EXPECTED_ORIGIN });
	const closePayload = Buffer.alloc(2);
	closePayload.writeUInt16BE(1000, 0);
	closer.sendFrame(0x8, closePayload);
	const closerAck = await closer.nextFrame();
	assert.equal(closerAck.opcode, 0x8);
	assert.equal(closeFrameCode(closerAck), 1000);
	closer.end();
});

test("tool dispatch: progress, images, sanitization, error results and batch normalization", async () => {
	const client = activeClient!;
	assert.ok(client);

	// Progress + images + metadata.
	const updates: Array<{ content: unknown[]; details: Record<string, unknown> }> = [];
	const pngData = Buffer.from("fake-png-bytes").toString("base64");
	const call = execTool(
		"browser_navigate",
		{ url: "https://example.test" },
		{ onUpdate: (partial) => updates.push(partial) },
	);
	const request = await client.waitForJson(
		(message) => message.type === "tool_request" && message.tool === "navigate",
	);
	assert.equal(typeof request.id, "string");
	assert.deepEqual(request.args, { url: "https://example.test" });
	assert.equal(request.sessionID, "sess-test");

	client.sendJson({ type: "progress", id: request.id, phase: "loading", detail: "page" });
	await waitFor(() => updates.length >= 1, 2000, "progress update");
	assert.match(String((updates[0].content[0] as { text?: string }).text), /loading: page/);
	client.sendJson({ type: "progress", id: request.id });
	await waitFor(() => updates.length >= 2, 2000, "second progress update");
	assert.equal((updates[1].content[0] as { text?: string }).text, "running");
	client.sendJson({ type: "progress", id: "unknown-progress" });
	client.sendJson({ type: "tool_result", id: "unknown-result", ok: true, content: "ignored" });

	client.sendJson({
		type: "tool_result",
		id: request.id,
		ok: true,
		content: "navigated",
		metadata: { foo: "bar" },
		images: [
			{ name: "shot.png", mime: "image/png", data: pngData },
			{ name: "bad.svg", mime: "image/svg+xml", data: pngData },
			{ name: "missing-data", mime: "image/png" },
			{ name: 123, mime: "image/jpeg", data: pngData },
			{ mime: "image/webp", data: pngData },
			{ mime: "image/gif", data: pngData },
			{ mime: "image/png", data: pngData },
		],
	});
	const result = await call;
	assert.deepEqual(result.details, { foo: "bar" });
	assert.equal(result.content.length, 4);
	const textPart = result.content[0] as { type: string; text: string };
	assert.match(textPart.text, /navigated/);
	assert.match(textPart.text, /imagem\(ns\) descartada/);
	assert.match(textPart.text, /Arquivo: /);
	const imageParts = result.content.slice(1) as Array<{ type: string; data: string; mimeType: string }>;
	assert.equal(imageParts.length, 3);
	assert.equal(imageParts[0].mimeType, "image/png");
	assert.equal(imageParts[1].mimeType, "image/jpeg");
	assert.equal(imageParts[2].mimeType, "image/webp");

	const captureFiles = readdirSync(join(cacheDir, "pi-browser", "capturas"));
	assert.ok(captureFiles.some((file) => file.endsWith(".png")));
	assert.ok(captureFiles.some((file) => file.endsWith(".jpg")));
	assert.ok(captureFiles.some((file) => file.endsWith(".webp")));

	// Empty/missing content becomes "(no output)" and empty images array is fine.
	const emptyCall = execTool("browser_tabs_context", {});
	const emptyRequest = await client.waitForJson(
		(message) => message.type === "tool_request" && message.tool === "tabs_context",
	);
	client.sendJson({
		type: "tool_result",
		id: emptyRequest.id,
		ok: true,
		content: 123,
		images: [],
	});
	const emptyResult = await emptyCall;
	assert.deepEqual(emptyResult.content, [{ type: "text", text: "(no output)" }]);
	assert.deepEqual(emptyResult.details, {});

	// Batch normalization strips the browser_ prefix and keeps non-record items.
	const batchCall = execTool("browser_batch", {
		actions: [
			{ name: "browser_read_page", input: {} },
			{ name: "read_page", input: {} },
			"passthrough",
		],
	});
	const batchRequest = await client.waitForJson(
		(message) => message.type === "tool_request" && message.tool === "browser_batch",
	);
	const actions = (batchRequest.args as { actions: unknown[] }).actions;
	assert.equal((actions[0] as { name: string }).name, "read_page");
	assert.equal((actions[1] as { name: string }).name, "read_page");
	assert.equal(actions[2], "passthrough");
	client.sendJson({
		type: "tool_result",
		id: batchRequest.id,
		ok: true,
		content: "batched",
		images: [],
	});
	const batchResult = await batchCall;
	assert.equal((batchResult.content[0] as { text: string }).text, "batched");

	// Extension-side errors reject the tool call.
	const errorCall = execTool("browser_read_page", {});
	const errorRequest = await client.waitForJson(
		(message) => message.type === "tool_request" && message.tool === "read_page",
	);
	client.sendJson({
		type: "tool_result",
		id: errorRequest.id,
		ok: false,
		error: "boom from extension",
	});
	await assert.rejects(errorCall, /boom from extension/);

	const genericErrorCall = execTool("browser_read_page", {});
	const genericErrorRequest = await client.waitForJson(
		(message) => message.type === "tool_request" && message.tool === "read_page",
	);
	client.sendJson({ type: "tool_result", id: genericErrorRequest.id, ok: false });
	await assert.rejects(genericErrorCall, /returned an error/);

	// Aborting a pending call cancels it on the extension side.
	const controller = new AbortController();
	const abortCall = execTool("browser_read_page", {}, { signal: controller.signal });
	const abortRequest = await client.waitForJson(
		(message) => message.type === "tool_request" && message.tool === "read_page",
	);
	controller.abort();
	await assert.rejects(abortCall, /Run cancelled/);
	const cancelMessage = await client.waitForJson(
		(message) => message.type === "cancel" && message.id === abortRequest.id,
	);
	assert.equal(cancelMessage.id, abortRequest.id);
	assert.equal(relayState().pending.size, 0);

	// Already-aborted signal cancels after dispatch as well.
	const preAborted = new AbortController();
	preAborted.abort();
	const preAbortedCall = execTool("browser_read_page", {}, { signal: preAborted.signal });
	await assert.rejects(preAbortedCall, /Run cancelled/);
	await waitFor(() => relayState().pending.size === 0, 2000, "pending cleanup");
});

test("image saving failures do not fail the tool call", async () => {
	const client = activeClient!;
	const blocker = join(tempRoot, "not-a-directory");
	writeFileSync(blocker, "file");
	const previousCache = process.env.XDG_CACHE_HOME;
	process.env.XDG_CACHE_HOME = blocker;
	try {
		const call = execTool("browser_computer", { action: "screenshot" });
		const request = await client.waitForJson(
			(message) => message.type === "tool_request" && message.tool === "computer",
		);
		client.sendJson({
			type: "tool_result",
			id: request.id,
			ok: true,
			content: "shot",
			images: [{ name: "shot.png", mime: "image/png", data: Buffer.from("x").toString("base64") }],
		});
		const result = await call;
		const textPart = result.content[0] as { text: string };
		assert.equal(textPart.text, "shot");
		assert.equal(result.content.length, 2);
	} finally {
		process.env.XDG_CACHE_HOME = previousCache;
	}
});

test("HTTP /tool dispatch, duplicate ids, error results and /cancel", async () => {
	const state = relayState();
	const client = activeClient!;
	const port = state.port;
	const auth = { "x-relay-token": state.token!, "content-type": "application/json" };

	// Successful HTTP tool dispatch with a caller-provided id.
	const first = httpCall(port, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: JSON.stringify({
			id: "http-1",
			tool: "navigate",
			args: { url: "https://http.test" },
			sessionID: "session-http",
		}),
	});
	const request = await client.waitForJson(
		(message) => message.type === "tool_request" && message.id === "http-1",
	);
	assert.equal(request.tool, "navigate");
	assert.equal(request.sessionID, "session-http");

	// Duplicate id while pending returns 409.
	const duplicate = await httpCall(port, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: JSON.stringify({ id: "http-1", tool: "navigate", args: {} }),
	});
	assert.equal(duplicate.status, 409);
	assert.deepEqual(JSON.parse(duplicate.text), { ok: false, error: "call id already in use." });

	// Progress for an HTTP-dispatched call has no callback but must not crash.
	client.sendJson({ type: "progress", id: "http-1", phase: "working" });

	client.sendJson({
		type: "tool_result",
		id: "http-1",
		ok: true,
		content: "http-done",
		metadata: { source: "http" },
	});
	const firstResponse = await first;
	assert.equal(firstResponse.status, 200);
	const firstBody = JSON.parse(firstResponse.text) as Record<string, unknown>;
	assert.equal(firstBody.ok, true);
	assert.equal(firstBody.content, "http-done");
	assert.deepEqual(firstBody.metadata, { source: "http" });

	// Missing id gets generated with the http_ prefix.
	const autoIdCall = httpCall(port, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: JSON.stringify({ tool: "read_page", args: {} }),
	});
	const autoRequest = await client.waitForJson(
		(message) => message.type === "tool_request" && message.tool === "read_page",
	);
	const autoId = String(autoRequest.id);
	assert.ok(autoId.startsWith("http_"));
	client.sendJson({ type: "tool_result", id: autoId, ok: true, content: "auto" });
	const autoResponse = await autoIdCall;
	assert.equal(autoResponse.status, 200);

	// Extension error becomes an HTTP 500.
	const errorCall = httpCall(port, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: JSON.stringify({ id: "http-error", tool: "read_page", args: {} }),
	});
	const errorRequest = await client.waitForJson(
		(message) => message.type === "tool_request" && message.id === "http-error",
	);
	assert.equal(errorRequest.tool, "read_page");
	client.sendJson({ type: "tool_result", id: "http-error", ok: false, error: "bad page" });
	const errorResponse = await errorCall;
	assert.equal(errorResponse.status, 500);
	assert.deepEqual(JSON.parse(errorResponse.text), { ok: false, error: "bad page" });

	// /cancel rejects a pending HTTP call and notifies the extension.
	const cancelCall = httpCall(port, {
		method: "POST",
		path: "/tool",
		headers: auth,
		body: JSON.stringify({ id: "http-cancel", tool: "computer", args: { action: "wait" } }),
	});
	await client.waitForJson(
		(message) => message.type === "tool_request" && message.id === "http-cancel",
	);
	const cancelResponse = await httpCall(port, {
		method: "POST",
		path: "/cancel",
		headers: auth,
		body: JSON.stringify({ id: "http-cancel" }),
	});
	assert.equal(cancelResponse.status, 200);
	await client.waitForJson(
		(message) => message.type === "cancel" && message.id === "http-cancel",
	);
	const cancelledToolResponse = await cancelCall;
	assert.equal(cancelledToolResponse.status, 500);
	assert.match(cancelledToolResponse.text, /Run cancelled/);
});

test("remote relay mode: callToolOverHttp success, errors, abort and missing relay file", async () => {
	const state = relayState();
	const realServer = state.server;
	const realPort = state.port;
	const realToken = state.token!;
	const originalRelayFile = readFileSync(relayPath, "utf8");

	let mode: "ok" | "error" | "error-no-message" | "abort" = "ok";
	const seenBodies: Array<Record<string, unknown>> = [];
	const seenHeaders: Array<import("node:http").IncomingHttpHeaders> = [];
	let cancelPayload: Record<string, unknown> | null = null;
	let notifyRequest: (() => void) | null = null;

	const dummy = createServer((request, response) => {
		void (async () => {
			const text = await readBody(request);
			if (request.url === "/health") {
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ connected: true, version: 7 }));
				return;
			}
			if (request.url === "/cancel") {
				cancelPayload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
				response.writeHead(200, { "content-type": "application/json" });
				response.end(JSON.stringify({ ok: true }));
				return;
			}
			if (request.url === "/tool") {
				const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
				seenBodies.push(body);
				seenHeaders.push(request.headers);
				notifyRequest?.();
				if (mode === "error") {
					response.writeHead(500, { "content-type": "application/json" });
					response.end(JSON.stringify({ ok: false, error: "remote failed" }));
					return;
				}
				if (mode === "error-no-message") {
					response.writeHead(500, { "content-type": "application/json" });
					response.end("");
					return;
				}
				if (mode === "abort") {
					// Hold the response open until the client aborts.
					response.on("close", () => undefined);
					return;
				}
				response.writeHead(200, { "content-type": "application/json" });
				response.end(
					JSON.stringify({ ok: true, content: "remote-ok", images: [], metadata: { r: 1 } }),
				);
				return;
			}
			response.writeHead(404);
			response.end("not found");
		})();
	});
	await listen(dummy, 0);
	const dummyPort = (dummy.address() as AddressInfo).port;
	writeRelayFile({ token: "dummy-token", port: dummyPort });

	// Pretend this process is a client of the dummy relay.
	state.server = null;
	state.active = null;
	state.remotePort = dummyPort;

	try {
		const okCall = execTool("browser_navigate", {});
		const okResult = await okCall;
		assert.equal((okResult.content[0] as { text: string }).text, "remote-ok");
		assert.deepEqual(okResult.details, { r: 1 });
		assert.equal(seenBodies.at(-1)?.tool, "navigate");
		assert.equal(seenHeaders.at(-1)?.["x-relay-token"], "dummy-token");
		assert.equal(seenHeaders.at(-1)?.["content-type"], "application/json");

		mode = "error";
		await assert.rejects(execTool("browser_navigate", {}), /remote failed/);

		mode = "error-no-message";
		await assert.rejects(execTool("browser_navigate", {}), /Relay HTTP 500/);

		mode = "abort";
		const controller = new AbortController();
		const arrived = new Promise<void>((resolve) => {
			notifyRequest = resolve;
		});
		const abortCall = execTool("browser_navigate", {}, { signal: controller.signal });
		await arrived;
		const abortedBody = seenBodies.at(-1)!;
		controller.abort();
		await assert.rejects(abortCall, /Run cancelled/);
		await waitFor(() => cancelPayload !== null, 2000, "cancel request");
		assert.equal(cancelPayload?.id, abortedBody.id);

		// Missing token file errors before making the request.
		unlinkSync(relayPath);
		await assert.rejects(execTool("browser_navigate", {}), /relay not found/);
		writeRelayFile({ token: "dummy-token", port: dummyPort });

		// A fetch TypeError triggers the unavailable error and re-ensures a server.
		const realFetch = globalThis.fetch;
		globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
			if (url.endsWith("/tool")) throw new TypeError("fetch failed");
			return realFetch(input, init);
		}) as typeof fetch;
		try {
			mode = "ok";
			await assert.rejects(execTool("browser_navigate", {}), /relay unavailable/);
		} finally {
			globalThis.fetch = realFetch;
		}
		// Background ensureServer probes the real relay occupying the base port.
		await waitFor(() => state.remotePort === realPort, 3000, "background ensureServer");
	} finally {
		// Restore the real server and relay token file.
		state.server = realServer;
		state.remotePort = undefined;
		state.token = realToken;
		writeFileSync(relayPath, originalRelayFile, { mode: 0o600 });
		state.serverVersion = 7;
		await closeServer(dummy);
	}
});

test("stale relay version is restarted and occupied port falls back to the next candidate", async () => {
	// Restarting a stale server version stops the old instance and writes a fresh token.
	const state = relayState();
	const oldServer = state.server;
	const oldToken = state.token;
	state.serverVersion = 6;
	handlers.session_start[0]();
	await waitFor(
		() => Boolean(state.server) && state.server !== oldServer && state.serverVersion === 7,
		4000,
		"restarted relay server",
	);
	assert.notEqual(state.token, oldToken);
	const info = JSON.parse(readFileSync(relayPath, "utf8")) as { token: string; port: number };
	assert.equal(info.token, state.token);
	assert.equal(info.port, state.port);

	// Prepare a fresh state and occupy the base port with a non-relay server.
	activeClient?.end();
	activeClient = null;
	const running = state.server;
	state.server = null;
	running?.stop(true);
	await new Promise((resolve) => setTimeout(resolve, 20));
	state.serverVersion = 0;
	state.token = undefined;
	state.active = null;
	state.remotePort = undefined;
	state.pending.clear();

	const blocker = createServer((_request, response) => {
		response.writeHead(404, { "content-type": "text/plain" });
		response.end("not a relay");
	});
	try {
		await listen(blocker, BASE_PORT);
		handlers.session_start[0]();
		await waitFor(() => Boolean(state.server), 4000, "fallback relay server");
		assert.equal(state.port, BASE_PORT + 1);
		const health = await httpCall(state.port, { path: "/health" });
		assert.equal(health.status, 200);
		assert.deepEqual(JSON.parse(health.text), { connected: false, version: 7 });
	} finally {
		state.server?.stop(true);
		state.server = null;
		await closeServer(blocker);
	}
});
