import { expect, mock, test } from "bun:test"
import type { Client } from "@buape/carbon"
import { createDiscordTool } from "./discord"

test.each([undefined, false, true])(
	"send_message applies suppressMentions=%s to every chunk",
	async (suppressMentions) => {
		const post = mock(
			async (_route: string, _options: { body: unknown }) => ({
				id: "1"
			})
		)
		const tool = createDiscordTool(
			() => ({ rest: { post } }) as unknown as Client
		)
		const first = `@everyone ${"x".repeat(1800)}`
		const second = `<@123456789012345678> ${"y".repeat(150)}`
		await tool.execute(
			"test-send",
			{
				action: "send_message",
				channelId: "123",
				query: `${first}\n${second}`,
				...(suppressMentions === undefined ? {} : { suppressMentions })
			},
			undefined,
			undefined,
			{} as Parameters<typeof tool.execute>[4]
		)

		const mentionOptions = suppressMentions
			? { allowed_mentions: { parse: [], replied_user: false } }
			: {}
		expect(post.mock.calls).toEqual([
			[
				"/channels/123/messages",
				{ body: { content: first, ...mentionOptions } }
			],
			[
				"/channels/123/messages",
				{ body: { content: second, ...mentionOptions } }
			]
		])
	}
)
