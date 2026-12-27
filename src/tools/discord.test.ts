import { expect, test } from "bun:test"
import type { Client } from "@buape/carbon"
import { createDiscordTool } from "./discord"

test.each([true, false, undefined])(
	"send_message applies mention suppression to every chunk when enabled (%s)",
	async (suppressMentions) => {
		const bodies: Record<string, unknown>[] = []
		const client = {
			rest: {
				post: async (
					_route: string,
					{ body }: { body: Record<string, unknown> }
				) => {
					bodies.push(body)
					return { id: "123" }
				}
			}
		} as unknown as Client
		const tool = createDiscordTool(() => client)
		await tool.execute(
			"test",
			{
				action: "send_message",
				channelId: "123",
				query: `${"x".repeat(1900)}\n<@123>`,
				...(suppressMentions === undefined ? {} : { suppressMentions })
			},
			undefined,
			undefined,
			{} as Parameters<typeof tool.execute>[4]
		)
		expect(bodies).toHaveLength(2)
		for (const body of bodies) {
			if (suppressMentions) {
				expect(body.allowed_mentions).toEqual({
					parse: [],
					replied_user: false
				})
			} else {
				expect(body).not.toHaveProperty("allowed_mentions")
			}
		}
	}
)
