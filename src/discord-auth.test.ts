import { describe, expect, test } from "bun:test"
import { ChannelType } from "@buape/carbon"
import { allowedDiscordUser, type DiscordAuthConfig } from "./discord-auth"

const channels = {
	ticket: { type: ChannelType.GuildText, guildId: "g", parentId: "claims" },
	other: { type: ChannelType.GuildText, guildId: "g", parentId: "elsewhere" },
	uncategorized: {
		type: ChannelType.GuildText,
		guildId: "g",
		parentId: null
	},
	claims: { type: ChannelType.GuildCategory, guildId: "g", parentId: null },
	elsewhere: {
		type: ChannelType.GuildCategory,
		guildId: "g",
		parentId: null
	},
	forum: { type: ChannelType.GuildForum, guildId: "g", parentId: "claims" },
	foreign: {
		type: ChannelType.GuildText,
		guildId: "other-guild",
		parentId: "claims"
	},
	badParent: {
		type: ChannelType.GuildText,
		guildId: "g",
		parentId: "foreignCategory"
	},
	foreignCategory: {
		type: ChannelType.GuildCategory,
		guildId: "other-guild",
		parentId: null
	},
	notCategory: {
		type: ChannelType.GuildText,
		guildId: "g",
		parentId: "claims"
	},
	badCategory: {
		type: ChannelType.GuildText,
		guildId: "g",
		parentId: "notCategory"
	}
}

const check = (
	auth: DiscordAuthConfig,
	channelId = "ticket",
	userId = "winner",
	roles: string[] = [],
	guildId: string | undefined = "g"
) => {
	const fetched: string[] = []
	const result = allowedDiscordUser(
		auth,
		guildId,
		channelId,
		userId,
		roles,
		async (id) => {
			fetched.push(id)
			const channel = channels[id as keyof typeof channels]
			if (!channel) throw new Error("Channel unavailable")
			return channel
		}
	)
	return { result, fetched }
}

const auth: DiscordAuthConfig = {
	users: ["owner"],
	guilds: { g: { categories: { claims: {} } } }
}

describe("Discord category authorization", () => {
	test("documented TOML preserves empty category and exact-channel rules", async () => {
		const parsed = Bun.TOML.parse(`
[auth.guilds.g]
[auth.guilds.g.categories.claims]
[auth.guilds.g.channels.other]
`) as { auth: DiscordAuthConfig }
		expect(await check(parsed.auth).result).toBe(true)
		expect(await check(parsed.auth, "other").result).toBe(true)
		expect(await check(parsed.auth, "uncategorized").result).toBe(false)
	})

	test("newly created channels inherit the configured category immediately", async () => {
		expect(
			await allowedDiscordUser(
				auth,
				"g",
				"new-ticket",
				"winner",
				[],
				async (id) => {
					return id === "new-ticket"
						? channels.ticket
						: channels.claims
				}
			)
		).toBe(true)
	})

	test("allows existing and future children without listing channel IDs", async () => {
		const { result, fetched } = check(auth)
		expect(await result).toBe(true)
		expect(fetched).toEqual(["ticket", "claims"])
		expect(await check(auth, "forum").result).toBe(true)
	})

	test("rejects siblings, uncategorized channels and the category itself", async () => {
		for (const id of ["other", "uncategorized", "claims"])
			expect(await check(auth, id).result).toBe(false)
	})

	test("empty category map is deny-all, not unrestricted guild access", async () => {
		expect(await check({ guilds: { g: { categories: {} } } }).result).toBe(
			false
		)
	})

	test("channel and category allowlists form a union", async () => {
		const config = {
			guilds: {
				g: { channels: { other: {} }, categories: { claims: {} } }
			}
		}
		expect(await check(config).result).toBe(true)
		const { result, fetched } = check(config, "other")
		expect(await result).toBe(true)
		expect(fetched).toEqual([])
	})

	test("explicit channel denial overrides category permission", async () => {
		const config = {
			guilds: {
				g: {
					channels: { ticket: { users: [] } },
					categories: { claims: {} }
				}
			}
		}
		const { result, fetched } = check(config)
		expect(await result).toBe(false)
		expect(fetched).toEqual([])
	})

	test("explicit channel permission overrides category denial", async () => {
		expect(
			await check({
				guilds: {
					g: {
						channels: { ticket: {} },
						categories: { claims: { users: [] } }
					}
				}
			}).result
		).toBe(true)
	})

	test("category users and roles are OR-ed within the scope", async () => {
		const config = {
			guilds: {
				g: {
					categories: {
						claims: { users: ["winner"], roles: ["staff"] }
					}
				}
			}
		}
		expect(await check(config).result).toBe(true)
		expect(await check(config, "ticket", "someone", ["staff"]).result).toBe(
			true
		)
		expect(await check(config, "ticket", "someone").result).toBe(false)
		expect(
			await check({
				guilds: { g: { categories: { claims: { roles: [] } } } }
			}).result
		).toBe(false)
	})

	test("category permission cannot bypass guild users or roles", async () => {
		const config = {
			guilds: {
				g: {
					users: ["owner"],
					roles: ["staff"],
					categories: { claims: {} }
				}
			}
		}
		const { result, fetched } = check(config)
		expect(await result).toBe(false)
		expect(fetched).toEqual([])
		expect(await check(config, "ticket", "owner").result).toBe(true)
		expect(await check(config, "ticket", "winner", ["staff"]).result).toBe(
			true
		)
	})

	test("channel/category lookups fail closed and validate guild and parent type", async () => {
		for (const id of ["missing", "foreign", "badParent", "badCategory"])
			expect(await check(auth, id).result).toBe(false)
		const result = await allowedDiscordUser(
			auth,
			"g",
			"ticket",
			"winner",
			[],
			async (id) => {
				if (id === "claims") throw new Error("403")
				return channels.ticket
			}
		)
		expect(result).toBe(false)
	})

	for (const type of [
		ChannelType.AnnouncementThread,
		ChannelType.PublicThread,
		ChannelType.PrivateThread
	]) {
		test(`thread type ${type} resolves its parent's category, not its parent as a category`, async () => {
			const fetched: string[] = []
			expect(
				await allowedDiscordUser(
					auth,
					"g",
					"thread",
					"winner",
					[],
					async (id) => {
						fetched.push(id)
						return id === "thread"
							? { type, guildId: "g", parentId: "forum" }
							: channels[id as keyof typeof channels]
					}
				)
			).toBe(true)
			expect(fetched).toEqual(["thread", "forum", "claims"])
			expect(
				await allowedDiscordUser(
					{ guilds: { g: { categories: { forum: {} } } } },
					"g",
					"thread",
					"winner",
					[],
					async (id) =>
						id === "thread"
							? { type, guildId: "g", parentId: "forum" }
							: channels.forum
				)
			).toBe(false)
		})
	}

	test("thread parent failures, missing parents and cross-guild parents are denied", async () => {
		for (const parentId of [null, "foreign", "missing"])
			expect(
				await allowedDiscordUser(
					auth,
					"g",
					"thread",
					"winner",
					[],
					async (id) => {
						if (id === "thread")
							return {
								type: ChannelType.PrivateThread,
								guildId: "g",
								parentId
							}
						const channel = channels[id as keyof typeof channels]
						if (!channel) throw new Error("404")
						return channel
					}
				)
			).toBe(false)
	})

	test("does not cache category membership across channel moves", async () => {
		let parentId = "claims"
		const fetchChannel = async (id: string) =>
			id === "ticket"
				? { ...channels.ticket, parentId }
				: channels[id as keyof typeof channels]
		expect(
			await allowedDiscordUser(
				auth,
				"g",
				"ticket",
				"winner",
				[],
				fetchChannel
			)
		).toBe(true)
		parentId = "elsewhere"
		expect(
			await allowedDiscordUser(
				auth,
				"g",
				"ticket",
				"winner",
				[],
				fetchChannel
			)
		).toBe(false)
	})
})

describe("existing Discord auth behavior", () => {
	test("DM and unconfigured guild auth use global users without channel fetch", async () => {
		for (const guildId of [undefined, "unconfigured"])
			for (const [users, allowed] of [
				[undefined, true],
				[[], false],
				[["winner"], true]
			] as const) {
				const fetched: string[] = []
				expect(
					await allowedDiscordUser(
						{ users: users ? [...users] : undefined },
						guildId,
						"ticket",
						"winner",
						[],
						async () => {
							fetched.push("unexpected")
							throw new Error("unexpected fetch")
						}
					)
				).toBe(allowed)
				expect(fetched).toEqual([])
			}
	})

	test("unrestricted guild stays unrestricted without lookups", async () => {
		const { result, fetched } = check({ users: [], guilds: { g: {} } })
		expect(await result).toBe(true)
		expect(fetched).toEqual([])
	})

	test("existing exact-channel lists and empty maps preserve semantics", async () => {
		expect(await check({ guilds: { g: { channels: {} } } }).result).toBe(
			false
		)
		expect(
			await check({ guilds: { g: { channels: { other: {} } } } }).result
		).toBe(false)
		expect(
			await check(
				{
					guilds: {
						g: { channels: { ticket: { roles: ["staff"] } } }
					}
				},
				"ticket",
				"winner",
				["staff"]
			).result
		).toBe(true)
	})
})
