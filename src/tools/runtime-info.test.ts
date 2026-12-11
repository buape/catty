import { afterEach, expect, spyOn, test } from "bun:test"
import { createRuntimeInfoTool } from "./runtime-info"

const originalFetch = globalThis.fetch

afterEach(() => {
	globalThis.fetch = originalFetch
})

async function run(tool: ReturnType<typeof createRuntimeInfoTool>) {
	const result = await tool.execute(
		"test",
		{},
		undefined,
		undefined,
		{} as Parameters<typeof tool.execute>[4]
	)
	return result.content
		.map((block) => (block.type === "text" ? block.text : ""))
		.join("\n")
}

function session(id: string) {
	return {
		sessionId: id,
		model: {
			provider: "example",
			id: "model-one",
			name: "Model One",
			api: "openai-completions" as const,
			baseUrl: "https://private.invalid/secret",
			headers: { Authorization: "secret-token" },
			reasoning: true,
			input: ["text" as const],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 100000,
			maxTokens: 1000
		},
		thinkingLevel: "high" as const,
		getContextUsage: () => ({
			tokens: 25000,
			contextWindow: 100000,
			percent: 25
		}),
		getActiveToolNames: () => ["read", "runtime_info"]
	}
}

test("reports live session state and preserves release information without model secrets", async () => {
	spyOn(globalThis, "fetch").mockResolvedValue(
		Response.json({ tag_name: "v-test", body: "Release notes" })
	)
	const current = session("main")
	const tool = createRuntimeInfoTool(() => current)
	const text = await run(tool)
	expect(text).toContain("Pi session ID: main")
	expect(text).toContain("example/model-one (Model One)")
	expect(text).toContain("Thinking level: high")
	expect(text).toContain("25000 tokens (25.0%)")
	expect(text).toContain("Active tools: read, runtime_info")
	expect(text).toContain("Release notes")
	expect(text).not.toContain("private.invalid")
	expect(text).not.toContain("secret-token")
	current.model.id = "model-two"
	expect(await run(tool)).toContain("example/model-two")
	expect(await run(createRuntimeInfoTool(() => session("jobs")))).toContain(
		"Pi session ID: jobs"
	)
	expect(await run(tool)).toContain("Pi session ID: main")
})

test("unknown context after compaction is not reported as zero and release failure keeps session info", async () => {
	spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"))
	const current = {
		...session("channel"),
		model: undefined,
		getContextUsage: () => ({
			tokens: null,
			contextWindow: 100000,
			percent: null
		})
	}
	const text = await run(createRuntimeInfoTool(() => current))
	expect(text).toContain("Pi session ID: channel")
	expect(text).toContain("Model: unavailable")
	expect(text).toContain("unknown tokens (unknown%)")
	expect(text).toContain("GitHub lookup error: offline")
	expect(await run(createRuntimeInfoTool(() => undefined))).toContain(
		"Pi session information is unavailable."
	)
})
