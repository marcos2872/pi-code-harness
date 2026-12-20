import test from "node:test";
import assert from "node:assert/strict";
import { Text } from "@earendil-works/pi-tui";
import webFetchExtension from "../pi/extensions/web-fetch.ts";
import { makeTestPdf } from "./helpers/web-fetch-pdf.ts";

const JINA_BASE = "https://r.jina.ai/";

type RegisteredTool = {
	name: string;
	execute: (
		toolCallId: string,
		params: { url: string },
		signal?: AbortSignal,
		onUpdate?: unknown,
		ctx?: unknown,
	) => Promise<{
		content: Array<{ type: string; text: string }>;
		details: Record<string, unknown>;
	}>;
	renderCall: (args: unknown, theme: unknown, context: unknown) => Text;
	renderResult: (
		result: unknown,
		options: { expanded: boolean; isPartial: boolean },
		theme: unknown,
		context: unknown,
	) => Text;
	description?: string;
	parameters?: unknown;
};

const tools = new Map<string, RegisteredTool>();
webFetchExtension({
	registerTool(spec: RegisteredTool) {
		tools.set(spec.name, spec);
	},
} as never);
const tool = tools.get("web_fetch")!;

interface MockResponseSpec {
	status?: number;
	statusText?: string;
	headers?: Record<string, string>;
	body?: string;
	buffer?: Buffer;
}

function mockResponse(spec: MockResponseSpec = {}): Response {
	const status = spec.status ?? 200;
	const statusText =
		spec.statusText ??
		(status === 200 ? "OK" : status === 404 ? "Not Found" : "Error");
	const body = spec.body ?? "";
	const buffer =
		spec.buffer ??
		Buffer.from(body.length ? body : "binary-body", "utf8");
	const headers = new Headers(spec.headers ?? {});
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText,
		headers,
		async text() {
			return body;
		},
		async json() {
			return JSON.parse(body);
		},
		async arrayBuffer() {
			return new Uint8Array(buffer).buffer;
		},
	} as unknown as Response;
}

type FetchCall = { url: string; init: RequestInit | undefined };

async function withFetch<T>(
	handler: (
		url: string,
		init: RequestInit | undefined,
		callIndex: number,
	) => Response | Promise<Response>,
	run: (calls: FetchCall[]) => Promise<T> | T,
): Promise<T> {
	const original = globalThis.fetch;
	const calls: FetchCall[] = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
		const url =
			typeof input === "string"
				? input
				: input instanceof URL
					? input.href
					: input.url;
		calls.push({ url, init });
		return handler(url, init, calls.length - 1);
	}) as typeof fetch;
	try {
		return await run(calls);
	} finally {
		globalThis.fetch = original;
	}
}

function execute(url: string, signal?: AbortSignal) {
	return tool.execute("tool-id", { url }, signal);
}

function htmlDocument(title: string, body: string): string {
	return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

function longArticleBody(): string {
	const paragraphs = Array.from({ length: 10 }, (_, index) => {
		return `<p>Paragraph ${index + 1}: ${"lorem ipsum dolor sit amet consectetur adipiscing elit ".repeat(8)}</p>`;
	}).join("");
	return `<article><h1>Article Heading</h1>${paragraphs}</article>`;
}

function rscPush(content: string): string {
	return `<script>self.__next_f.push([1,${JSON.stringify(content)}])</script>`;
}

function rscPage(
	lines: string[],
	options: { title?: string; body?: string } = {},
): string {
	const scripts = lines.map((line) => rscPush(line)).join("");
	return htmlDocument(
		options.title ?? "Next Page | Site",
		`${scripts}<div id="root"></div>`,
	);
}

function withJina404(
	httpHandler: (
		url: string,
		init: RequestInit | undefined,
		callIndex: number,
	) => Response | Promise<Response>,
) {
	return (url: string, init: RequestInit | undefined, callIndex: number) => {
		if (url.startsWith(JINA_BASE)) {
			return mockResponse({ status: 404, statusText: "Not Found", body: "no" });
		}
		return httpHandler(url, init, callIndex);
	};
}

test("registers web_fetch with description, parameters and prompt metadata", () => {
	assert.equal(tools.size, 1);
	assert.ok(tool.description && tool.description.length > 20);
	assert.ok(tool.parameters);
});

test("execute converts a readable HTML article into markdown and sends expected headers", async () => {
	const html = htmlDocument("Readable Page | Example", longArticleBody());
	await withFetch(
		async (url, init, index) => {
			assert.equal(index, 0);
			assert.equal(url, "https://example.test/article");
			const headers = init?.headers as Record<string, string>;
			assert.match(headers["User-Agent"], /Mozilla\/5\.0/);
			assert.match(headers.Accept, /text\/html/);
			assert.equal(headers["Sec-Fetch-Mode"], "navigate");
			assert.equal(headers["Upgrade-Insecure-Requests"], "1");
			return mockResponse({
				headers: {
					"content-type": "text/html; charset=utf-8",
					"content-length": String(html.length),
				},
				body: html,
			});
		},
		async () => {
			const result = await execute("https://example.test/article");
			const text = result.content[0].text;
			assert.match(text, /^# Readable Page/);
			assert.match(text, /Source: https:\/\/example\.test\/article/);
			assert.match(text, /Paragraph 1:/);
			assert.equal(typeof result.details.title, "string");
			assert.match(String(result.details.title), /Readable Page/);
			assert.equal(result.details.url, "https://example.test/article");
			assert.equal(
				result.details.chars,
				text.length - (`# ${result.details.title}\n\nSource: https://example.test/article\n\n---\n\n`).length,
			);
		},
	);
});

test("plain text, JSON and XHTML content types are handled", async () => {
	// text/plain with a markdown heading title (markdown emphasis cleaned).
	await withFetch(
		() =>
			mockResponse({
				headers: { "content-type": "text/plain; charset=utf-8" },
				body: "# **Bold Heading**\n\nplain body",
			}),
		async () => {
			const result = await execute("https://example.test/plain");
			assert.equal(result.details.title, "Bold Heading");
			assert.match(result.content[0].text, /^# Bold Heading\n\nSource: /);
			assert.match(result.content[0].text, /plain body/);
		},
	);

	// JSON is returned verbatim; title comes from the URL pathname.
	await withFetch(
		() =>
			mockResponse({
				headers: { "content-type": "application/json" },
				body: '{"hello":"world"}',
			}),
		async () => {
			const result = await execute("https://example.test/api/data.json");
			assert.equal(result.details.title, "data.json");
			assert.match(result.content[0].text, /\{"hello":"world"\}/);
		},
	);

	// No title and root pathname yields an empty title (no header).
	await withFetch(
		() =>
			mockResponse({
				headers: { "content-type": "text/plain" },
				body: "just text",
			}),
		async () => {
			const result = await execute("https://example.test/");
			assert.equal(result.details.title, "");
			assert.equal(result.content[0].text, "just text");
		},
	);

	// application/xhtml+xml counts as HTML.
	await withFetch(
		() =>
			mockResponse({
				headers: { "content-type": "application/xhtml+xml" },
				body: htmlDocument("XHTML Doc", longArticleBody()),
			}),
		async () => {
			const result = await execute("https://example.test/xhtml");
			assert.match(result.content[0].text, /XHTML Doc/);
		},
	);
});

test("HTTP status errors fall back to Jina Reader and extract title from markdown or URL", async () => {
	const jinaBody =
		"Title: Missing Page\n\nMarkdown Content:\n## Jina Heading\n\n" +
		"Some extracted content. ".repeat(20);
	await withFetch(
		(url, init) => {
			if (url.startsWith(JINA_BASE)) {
				assert.equal(url, `${JINA_BASE}https://example.test/missing`);
				const headers = init?.headers as Record<string, string>;
				assert.equal(headers.Accept, "text/markdown");
				assert.equal(headers["X-No-Cache"], "true");
				return mockResponse({
					headers: { "content-type": "text/plain" },
					body: jinaBody,
				});
			}
			return mockResponse({
				status: 404,
				statusText: "Not Found",
				headers: { "content-type": "text/html" },
				body: "not found",
			});
		},
		async (calls) => {
			const result = await execute("https://example.test/missing");
			assert.equal(calls.length, 2);
			assert.equal(result.details.title, "Jina Heading");
			assert.match(result.content[0].text, /^# Jina Heading/);
			assert.match(result.content[0].text, /Some extracted content/);
			assert.ok(!result.content[0].text.includes("Markdown Content:"));
		},
	);

	// No markdown heading: title falls back to the URL pathname segment.
	const jinaNoHeading =
		"Markdown Content:\n" + "A long paragraph without headings. ".repeat(10);
	await withFetch(
		(url) => {
			if (url.startsWith(JINA_BASE)) {
				return mockResponse({ headers: { "content-type": "text/plain" }, body: jinaNoHeading });
			}
			return mockResponse({ status: 500, statusText: "Server Error", body: "err" });
		},
		async () => {
			const result = await execute("https://example.test/articles/read-me");
			assert.equal(result.details.title, "read-me");
			assert.match(result.content[0].text, /^# read-me\n\n/);
		},
	);
});

test("Jina Reader rejections and unusable responses produce the combined error", async () => {
	const cases: Array<{
		name: string;
		jina: () => Response | Promise<Response>;
	}> = [
		{
			name: "non-ok status",
			jina: () => mockResponse({ status: 503, body: "unavailable" }),
		},
		{
			name: "missing marker",
			jina: () => mockResponse({ body: "no marker here" }),
		},
		{
			name: "loading placeholder",
			jina: () =>
				mockResponse({ body: `Markdown Content:\nLoading... ${"x".repeat(120)}` }),
		},
		{
			name: "javascript placeholder",
			jina: () =>
				mockResponse({
					body: `Markdown Content:\nPlease enable JavaScript ${"x".repeat(120)}`,
				}),
		},
		{
			name: "too short",
			jina: () => mockResponse({ body: "Markdown Content:\nshort" }),
		},
		{
			name: "network exception",
			jina: () => {
				throw new Error("jina down");
			},
		},
	];

	for (const testCase of cases) {
		await withFetch(
			(url) => {
				if (url.startsWith(JINA_BASE)) return testCase.jina();
				return mockResponse({ status: 502, statusText: "Bad Gateway", body: "bad" });
			},
			async (calls) => {
				await assert.rejects(
					() => execute("https://example.test/broken"),
					(error: Error) => {
						assert.match(error.message, /HTTP 502: Bad Gateway/, testCase.name);
						assert.match(error.message, /JavaScript-rendered/, testCase.name);
						return true;
					},
				);
				assert.equal(calls.length, 2, testCase.name);
			},
		);
	}
});

test("unsupported content types and oversized responses do not call Jina", async () => {
	const unsupported = [
		["application/octet-stream", "application/octet-stream"],
		["image/png", "image/png"],
		["audio/mpeg", "audio/mpeg"],
		["video/mp4", "video/mp4"],
		["application/zip", "application/zip"],
		["image/png; boundary=something", "image/png"],
	];
	for (const [contentType, expectedType] of unsupported) {
		await withFetch(
			() => mockResponse({ headers: { "content-type": contentType }, body: "data" }),
			async (calls) => {
				await assert.rejects(
					() => execute("https://example.test/blob"),
					new RegExp(`Unsupported content type: ${expectedType.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
				);
				assert.equal(calls.length, 1);
			},
		);
	}

	await withFetch(
		() =>
			mockResponse({
				headers: {
					"content-type": "text/html",
					"content-length": String(5 * 1024 * 1024 + 1),
				},
				body: "",
			}),
		async (calls) => {
			await assert.rejects(
				() => execute("https://example.test/big"),
				/Response too large \(5MB\)/,
			);
			assert.equal(calls.length, 1);
		},
	);

	await withFetch(
		() =>
			mockResponse({
				headers: {
					"content-type": "application/pdf",
					"content-length": String(20 * 1024 * 1024 + 1),
				},
				body: "",
			}),
		async (calls) => {
			await assert.rejects(
				() => execute("https://example.test/huge.pdf"),
				/Response too large \(20MB\)/,
			);
			assert.equal(calls.length, 1);
		},
	);
});

test("fetch exceptions and non-Error rejections fall back to Jina", async () => {
	await withFetch(
		(url) => {
			if (url.startsWith(JINA_BASE)) {
				return mockResponse({
					body: `Markdown Content:\n${"Recovered content. ".repeat(10)}`,
				});
			}
			throw new Error("network down");
		},
		async (calls) => {
			const result = await execute("https://example.test/network");
			assert.equal(calls.length, 2);
			assert.match(result.content[0].text, /Recovered content/);
		},
	);

	await withFetch(
		(url) => {
			if (url.startsWith(JINA_BASE)) {
				throw new Error("jina also down");
			}
			throw "string failure";
		},
		async (calls) => {
			await assert.rejects(
				() => execute("https://example.test/network"),
				(error: Error) => {
					assert.match(error.message, /string failure/);
					assert.match(error.message, /JavaScript-rendered/);
					return true;
				},
			);
			assert.equal(calls.length, 2);
		},
	);
});

test("invalid URLs and abort signals stop before or during fetching", async () => {
	await withFetch(
		() => {
			throw new Error("fetch should not run");
		},
		async (calls) => {
			await assert.rejects(() => execute("not a valid url"), /Invalid URL/);
			assert.equal(calls.length, 0);
		},
	);

	await withFetch(
		() => {
			throw new Error("fetch should not run");
		},
		async (calls) => {
			const controller = new AbortController();
			controller.abort();
			await assert.rejects(
				() => execute("https://example.test/aborted", controller.signal),
				/Aborted/,
			);
			assert.equal(calls.length, 0);
		},
	);

	// Abort while the initial HTTP request is pending.
	await withFetch(
		(_url, init) => {
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener(
					"abort",
					() => reject(new Error("aborted fetch")),
					{ once: true },
				);
			});
		},
		async (calls) => {
			const controller = new AbortController();
			const pending = execute("https://example.test/slow", controller.signal);
			await new Promise((resolve) => setTimeout(resolve, 0));
			assert.equal(calls.length, 1);
			controller.abort();
			await assert.rejects(() => pending, /Aborted/);
		},
	);

	// Abort while the Jina fallback request is pending.
	await withFetch(
		(url, init) => {
			if (!url.startsWith(JINA_BASE)) {
				return mockResponse({ status: 500, body: "err" });
			}
			return new Promise<Response>((_resolve, reject) => {
				init?.signal?.addEventListener(
					"abort",
					() => reject(new Error("jina aborted")),
					{ once: true },
				);
			});
		},
		async (calls) => {
			const controller = new AbortController();
			const pending = execute("https://example.test/slow-jina", controller.signal);
			const deadline = Date.now() + 2000;
			while (calls.length < 2 && Date.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 5));
			}
			assert.equal(calls.length, 2);
			controller.abort();
			await assert.rejects(() => pending, /Aborted/);
		},
	);
});

test("HTML without readable content reports JS-rendered or structural errors", async () => {
	// Empty root: Readability returns null, no RSC, not JS-rendered.
	await withFetch(
		withJina404(() =>
			mockResponse({ headers: { "content-type": "text/html" }, body: htmlDocument("Empty", '<div id="root"></div>') }),
		),
		async () => {
			await assert.rejects(
				() => execute("https://example.test/empty"),
				(error: Error) => {
					assert.match(error.message, /Could not extract readable content from HTML structure/);
					assert.match(error.message, /JavaScript-rendered/);
					return true;
				},
			);
		},
	);

	// Many scripts and tiny body text: Readability yields short markdown.
	const jsHtml = htmlDocument(
		"App Shell",
		'<div id="root">Loading</div><script>1</script><script>2</script><script>3</script><script>4</script>',
	);
	await withFetch(
		withJina404(() =>
			mockResponse({ headers: { "content-type": "text/html" }, body: jsHtml }),
		),
		async () => {
			await assert.rejects(
				() => execute("https://example.test/app"),
				(error: Error) => {
					assert.match(error.message, /Page appears to be JavaScript-rendered/);
					return true;
				},
			);
		},
	);

	// Article parses but markdown is short and the page has many scripts.
	const shortWithScripts = htmlDocument(
		"Short Scripted",
		`<article><h1>Hi</h1><p>tiny</p></article><script>1</script><script>2</script><script>3</script><script>4</script>`,
	);
	await withFetch(
		withJina404(() =>
			mockResponse({ headers: { "content-type": "text/html" }, body: shortWithScripts }),
		),
		async () => {
			await assert.rejects(
				() => execute("https://example.test/short-scripted"),
				(error: Error) => {
					assert.match(error.message, /Page appears to be JavaScript-rendered/);
					return true;
				},
			);
		},
	);

	// Short article without script-heavy body: incomplete extraction.
	const shortPlain = htmlDocument(
		"Short Plain",
		"<article><h1>Hi</h1><p>tiny</p></article>",
	);
	await withFetch(
		withJina404(() =>
			mockResponse({ headers: { "content-type": "text/html" }, body: shortPlain }),
		),
		async () => {
			await assert.rejects(
				() => execute("https://example.test/short"),
				/Extracted content appears incomplete/,
			);
		},
	);
});

test("Next.js RSC main chunk extraction supports markdown tags, refs and fallbacks", async () => {
	const mainTree = [
		"$",
		"div",
		null,
		{
			children: [
				["$", "h1", null, { children: "Main Title" }],
				["$", "h2", null, { children: "Sub Two" }],
				["$", "h3", null, { children: "Sub Three" }],
				["$", "h4", null, { children: "Sub Four" }],
				["$", "h5", null, { children: "Sub Five" }],
				["$", "h6", null, { children: "Sub Six" }],
				[
					"$",
					"p",
					null,
					{
						children: [
							"Hello ",
							["$", "strong", null, { children: "bold" }],
							" and ",
							["$", "b", null, { children: "bee" }],
							" ",
							["$", "em", null, { children: "italic" }],
							" ",
							["$", "i", null, { children: "eye" }],
						],
					},
				],
				[
					"$",
					"p",
					null,
					{
						children: [
							"Inline ",
							["$", "code", null, { children: "const x = 1;" }],
							" done.",
						],
					},
				],
				[
					"$",
					"pre",
					null,
					{ children: [["$", "code", null, { children: "line1\nline2" }]] },
				],
				[
					"$",
					"ul",
					null,
					{
						children: [
							["$", "li", null, { children: "First item" }],
							["$", "li", null, { children: "Second item" }],
						],
					},
				],
				[
					"$",
					"ol",
					null,
					{ children: [["$", "li", null, { children: "One" }]] },
				],
				["$", "blockquote", null, { children: "Quoted text" }],
				[
					"$",
					"p",
					null,
					{
						children: [
							"Link ",
							["$", "a", null, { href: "https://example.test/x", children: "external" }],
							" and ",
							["$", "a", null, { href: "#anchor", children: "anchor" }],
						],
					},
				],
				["$", "script", null, { children: "ignored-script" }],
				["$", "style", null, { children: "ignored-style" }],
				["$", "button", null, { children: "ignored-button" }],
				[
					"$",
					"div",
					null,
					{
						children: [
							"$undefined",
							"$",
							"$Upper",
							42,
							true,
							null,
							{ ignored: true },
							["plain", " array"],
						],
					},
				],
				["$", "p", null, { children: ["Ref: ", "$L1", " cycle: ", "$L5"] }],
				["$", "$L2", null, { children: "Ref tag fallback content" }],
				["$", "$L3", null, { baseId: "base", children: "Base Heading" }],
				[
					"$",
					"$L4",
					null,
					{
						children: [["$", "p", null, { children: "Fallback ref child content" }]],
					},
				],
				["$", "$L6", null, { children: "" }],
				["$", "span", null, { children: ["$", 123] }],
			],
		},
	];
	const html = rscPage(
		[
			"23:" + JSON.stringify(mainTree),
			"1:" + JSON.stringify(["$", "span", null, { children: "resolved-ref" }]),
			"5:" +
				JSON.stringify([
					"$",
					"div",
					null,
					{
						children: [
							["$", "p", null, { children: ["Cycle ", "$L5"] }],
							["$", "p", null, { children: "After cycle" }],
						],
					},
				]),
			"6:" + JSON.stringify(["$", "p", null, { children: "Linked tag body" }]),
		],
		{ title: "Next App | Site" },
	);
	await withFetch(
		() => mockResponse({ headers: { "content-type": "text/html" }, body: html }),
		async () => {
			const result = await execute("https://example.test/next");
			assert.equal(result.details.title, "Next App");
			const text = result.content[0].text;
			assert.match(text, /# Next App/);
			assert.match(text, /# Main Title/);
			assert.match(text, /## Sub Two/);
			assert.match(text, /### Sub Three/);
			assert.match(text, /#### Sub Four/);
			assert.match(text, /##### Sub Five/);
			assert.match(text, /###### Sub Six/);
			assert.match(text, /\*\*bold\*\*/);
			assert.match(text, /\*\*bee\*\*/);
			assert.match(text, /\*italic\*/);
			assert.match(text, /\*eye\*/);
			assert.match(text, /`const x = 1;`/);
			assert.match(text, /```\nline1\nline2\n```/);
			assert.match(text, /- First item/);
			assert.match(text, /- One/);
			assert.match(text, /> Quoted text/);
			assert.match(text, /\[external\]\(https:\/\/example\.test\/x\)/);
			assert.match(text, /anchor/);
			assert.match(text, /resolved-ref/);
			assert.match(text, /Ref tag fallback content/);
			assert.match(text, /## Base Heading/);
			assert.match(text, /Fallback ref child content/);
			assert.match(text, /Linked tag body/);
			assert.match(text, /42/);
			assert.match(text, /plain array/);
			assert.ok(!text.includes("ignored-script"));
			assert.ok(!text.includes("ignored-button"));
		},
	);
});

test("Next.js RSC fallback chunks sort, deduplicate and filter content", async () => {
	const chunk1 =
		"Chunk one has a long enough paragraph to pass the fifty character threshold.";
	const chunk2 =
		"Chunk two also has a long enough paragraph to pass the fifty character threshold.";
	const html = rscPage(
		[
			"3c:" + JSON.stringify(["$", "p", null, { children: chunk2 }]),
			"1a:" + JSON.stringify(["$", "p", null, { children: chunk1 }]),
			"2b:" + JSON.stringify(["$", "p", null, { children: chunk1 }]),
			"4d:" +
				JSON.stringify([
					"$",
					"p",
					null,
					{ children: "This page was not found 404 and should be filtered out completely." },
				]),
			"5e:" + JSON.stringify(["$", "p", null, { children: "too short" }]),
			"6f:not-an-array",
			"7a:[broken-json",
			"nocolon",
			":empty-id",
			"abcdef:long-id",
			"zz:non-hex",
			"8b:",
		],
		{ title: "Fallback Title | Site" },
	);
	// Also include a push that fails JSON.parse before the valid lines.
	const malformedPush = '<script>self.__next_f.push([1,"bad\\q"])</script>';
	const withMalformed = html.replace("</head>", `${malformedPush}</head>`);
	await withFetch(
		() => mockResponse({ headers: { "content-type": "text/html" }, body: withMalformed }),
		async () => {
			const result = await execute("https://example.test/fallback");
			assert.equal(result.details.title, "Fallback Title");
			const text = result.content[0].text;
			assert.ok(text.indexOf(chunk1) >= 0);
			assert.ok(text.indexOf(chunk2) >= 0);
			assert.ok(text.indexOf(chunk1) < text.indexOf(chunk2));
			assert.equal(text.split(chunk1).length - 1, 1);
			assert.ok(!text.includes("page was not found"));
			assert.ok(!text.includes("too short"));
		},
	);
});

test("RSC extraction rejects pages with no usable chunks", async () => {
	const noChunks = rscPage(["invalid line without colon"]);
	await withFetch(
		withJina404(() =>
			mockResponse({ headers: { "content-type": "text/html" }, body: noChunks }),
		),
		async () => {
			await assert.rejects(
				() => execute("https://example.test/no-chunks"),
				/Extracted|Could not extract readable content/,
			);
		},
	);

	const unusableChunks = rscPage([
		"1a:not-an-array",
		"2b:[broken",
		"3c:" + JSON.stringify(["$", "p", null, { children: "This page was not found 404 but it is long enough" }]),
	]);
	await withFetch(
		withJina404(() =>
			mockResponse({ headers: { "content-type": "text/html" }, body: unusableChunks }),
		),
		async () => {
			await assert.rejects(
				() => execute("https://example.test/unusable-chunks"),
				/Could not extract readable content|Extracted content/,
			);
		},
	);
});

test("PDF extraction reads metadata, pages, author and URL-derived titles", async () => {
	const pdf = makeTestPdf({
		title: "My PDF Title",
		author: "Jane Doe",
		pages: ["Hello PDF world", "Second page text"],
	});
	await withFetch(
		() =>
			mockResponse({
				headers: { "content-type": "application/pdf" },
				buffer: pdf,
			}),
		async () => {
			const result = await execute("https://example.test/docs/report.pdf");
			assert.equal(result.details.title, "My PDF Title");
			const text = result.content[0].text;
			assert.match(text, /# My PDF Title/);
			assert.match(text, /> Source: https:\/\/example\.test\/docs\/report\.pdf/);
			assert.match(text, /> Pages: 2/);
			assert.match(text, /> Author: Jane Doe/);
			assert.match(text, /Hello PDF world/);
			assert.match(text, /Second page text/);
		},
	);

	// PDF detected by .pdf pathname even without a PDF content type.
	const noMeta = makeTestPdf({ pages: ["Only text"] });
	await withFetch(
		() =>
			mockResponse({
				headers: { "content-type": "application/octet-stream" },
				buffer: noMeta,
			}),
		async () => {
			const result = await execute("https://example.test/files/my-document.pdf");
			assert.equal(result.details.title, "my document");
			const text = result.content[0].text;
			assert.match(text, /# my document/);
			assert.ok(!text.includes("> Author:"));
			assert.match(text, /Only text/);
		},
	);

	// Invalid PDF bytes surface as an error (then Jina fallback).
	await withFetch(
		(url) => {
			if (url.startsWith(JINA_BASE)) {
				return mockResponse({ status: 404, body: "no" });
			}
			return mockResponse({
				headers: { "content-type": "application/pdf" },
				buffer: Buffer.from("this is not a pdf"),
			});
		},
		async (calls) => {
			await assert.rejects(
				() => execute("https://example.test/broken.pdf"),
				/JavaScript-rendered/,
			);
			assert.equal(calls.length, 2);
		},
	);
});

test("renderCall and renderResult cover all UI branches", () => {
	const theme = {
		fg: (color: string, value: string) => `{${color}:${value}}`,
		bold: (value: string) => `<b>${value}</b>`,
	};

	// renderCall without URL.
	const noUrl = tool.renderCall({}, theme, {});
	assert.match(noUrl.text, /\(no URL\)/);
	assert.match(noUrl.text, /toolTitle/);

	// renderCall with a long URL truncates it and reuses lastComponent.
	const existing = new Text("old", 0, 0);
	const longUrl = `https://example.test/${"x".repeat(80)}`;
	const longResult = tool.renderCall({ url: longUrl }, theme, { lastComponent: existing });
	assert.equal(longResult, existing);
	assert.match(longResult.text, /\.\.\./);
	assert.ok(!longResult.text.includes(longUrl));

	const shortResult = tool.renderCall({ url: "https://example.test/short" }, theme, {});
	assert.match(shortResult.text, /https:\/\/example\.test\/short/);

	// renderResult partial.
	const partial = tool.renderResult(
		{ content: [] },
		{ expanded: false, isPartial: true },
		theme,
		{},
	);
	assert.match(partial.text, /Fetching…/);
	assert.match(partial.text, /warning/);

	// renderResult error with and without text content.
	const errorWithText = tool.renderResult(
		{ content: [{ type: "text", text: "failed to fetch" }] },
		{ expanded: false, isPartial: false },
		theme,
		{ isError: true },
	);
	assert.match(errorWithText.text, /error/);
	assert.match(errorWithText.text, /failed to fetch/);

	const errorNoText = tool.renderResult(
		{ content: [] },
		{ expanded: false, isPartial: false },
		theme,
		{ isError: true },
	);
	assert.match(errorNoText.text, /Error/);

	// renderResult collapsed success.
	const collapsed = tool.renderResult(
		{
			content: [{ type: "text", text: "# Title\n\nbody" }],
			details: { title: "Title", chars: 12 },
		},
		{ expanded: false, isPartial: false },
		theme,
		{},
	);
	assert.match(collapsed.text, /Title/);
	assert.match(collapsed.text, /\(12 chars\)/);
	assert.ok(!collapsed.text.includes("body"));

	// renderResult expanded short preview (and reuses lastComponent).
	const reused = new Text("old", 0, 0);
	const expanded = tool.renderResult(
		{
			content: [{ type: "text", text: "# Title\n\nshort body" }],
			details: { title: "Title", chars: 20 },
		},
		{ expanded: true, isPartial: false },
		theme,
		{ lastComponent: reused },
	);
	assert.equal(expanded, reused);
	assert.match(expanded.text, /short body/);
	assert.match(expanded.text, /dim/);

	// renderResult expanded long preview keeps head and tail and defaults missing details.
	const longBody = "a".repeat(500) + "m".repeat(200) + "z".repeat(500);
	const expandedLong = tool.renderResult(
		{
			content: [{ type: "text", text: longBody }],
			details: undefined,
		},
		{ expanded: true, isPartial: false },
		theme,
		{},
	);
	assert.match(expandedLong.text, /Untitled/);
	assert.match(expandedLong.text, /\(0 chars\)/);
	assert.ok(expandedLong.text.includes("a".repeat(500)));
	assert.ok(expandedLong.text.includes("z".repeat(500)));
	assert.ok(expandedLong.text.includes("…"));
	assert.ok(!expandedLong.text.includes("m".repeat(200)));

});
