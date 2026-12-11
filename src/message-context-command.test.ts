import { expect, mock, spyOn, test } from "bun:test"
import {
	type Client,
	CommandInteraction,
	ModalInteraction
} from "@buape/carbon"
import { createMessageContextCommand } from "./message-context-command"

function setup() {
	const rawMessage = {
		id: "m",
		channel_id: "c",
		author: { id: "author", username: "selected-author" },
		content: "Original question",
		attachments: [],
		embeds: []
	}
	const reply = mock(async (_payload: unknown) => ({}))
	const fetchMessage = mock(async () => ({
		...rawMessage,
		channelId: "c",
		author: rawMessage.author,
		rawData: rawMessage,
		reply
	}))
	const rest = {
		post: mock(async () => ({ resource: { message: rawMessage } })),
		patch: mock(async () => rawMessage)
	}
	const client = {
		rest,
		fetchMessage,
		cache: {
			messages: { set: async () => {} },
			users: { set: async () => {} }
		}
	} as unknown as Client
	const allowed = mock(async () => true)
	const prompt = mock(
		async (_channel: string, _guild: string | undefined, _text: string) =>
			"Answer"
	)
	const context = createMessageContextCommand({ allowed, prompt })
	const command = (overrides = {}) =>
		new CommandInteraction({
			client,
			defaults: {},
			data: {
				id: "i",
				application_id: "app",
				token: "never-expose-this",
				type: 2,
				guild_id: "g",
				channel: { id: "c" },
				member: {
					user: { id: "u", username: "requester" },
					roles: ["role"]
				},
				data: {
					name: "Ask Catty",
					type: 3,
					target_id: "m",
					resolved: { messages: { m: rawMessage } }
				},
				...overrides
			} as unknown as ConstructorParameters<
				typeof CommandInteraction
			>[0]["data"]
		})
	const submit = (
		id: string,
		instructions = "Explain simply",
		overrides = {}
	) =>
		new ModalInteraction(
			client,
			{
				id: "s",
				application_id: "app",
				token: "never-expose-this",
				type: 5,
				guild_id: "g",
				channel: { id: "c" },
				member: {
					user: { id: "u", username: "requester" },
					roles: ["role"]
				},
				data: {
					custom_id: id,
					components: [
						{
							type: 18,
							component: {
								type: 4,
								custom_id: "instructions",
								value: instructions
							}
						}
					]
				},
				...overrides
			} as unknown as ConstructorParameters<typeof ModalInteraction>[1],
			{}
		)
	const open = async () => {
		const interaction = command()
		const show = spyOn(interaction, "showModal").mockResolvedValue()
		await context.command.run(interaction)
		const modal = show.mock.calls[0]?.[0]
		if (!modal) throw new Error("No modal opened")
		return modal.customId
	}
	return {
		...context,
		commandInteraction: command,
		submit,
		open,
		allowed,
		prompt,
		reply,
		fetchMessage,
		rest
	}
}

test("registers a message command and opens an optional-instruction modal without deferring or prompting", async () => {
	const s = setup()
	expect(s.command.serialize().type).toBe(3)
	expect(s.command.defer).toBe(false)
	const id = await s.open()
	expect(id.startsWith("catty-ask:")).toBe(true)
	expect(s.modal.customIdParser(id).key).toBe("catty-ask")
	const field = s.modal.serialize().components[0]
	expect(JSON.stringify(field)).toContain('"required":false')
	expect(s.prompt).not.toHaveBeenCalled()
})

test("submission refreshes target, attributes requester, routes session and replies once without mentions", async () => {
	const s = setup()
	const id = await s.open()
	await s.modal.run(s.submit(id))
	expect(s.allowed).toHaveBeenCalledTimes(2)
	expect(s.fetchMessage).toHaveBeenCalledWith("c", "m", true)
	const [channel, guild, prompt] = s.prompt.mock.calls[0] ?? []
	expect([channel, guild]).toEqual(["c", "g"])
	expect(prompt).toContain("requester (u)")
	expect(prompt).toContain("selected-author")
	expect(prompt).toContain("Original question")
	expect(prompt).toContain("Explain simply")
	expect(prompt).not.toContain("never-expose-this")
	expect(s.reply).toHaveBeenCalledWith({
		content: "Answer",
		allowedMentions: { parse: [], replied_user: false }
	})
	await s.modal.run(s.submit(id))
	expect(s.prompt).toHaveBeenCalledTimes(1)
})

test("empty instructions request an answer to the target", async () => {
	const s = setup()
	await s.modal.run(s.submit(await s.open(), ""))
	expect(s.prompt.mock.calls[0]?.[2]).toContain(
		"Answer the selected message."
	)
})

test("unauthorized command never opens a modal", async () => {
	const s = setup()
	s.allowed.mockResolvedValue(false)
	const interaction = s.commandInteraction()
	const show = spyOn(interaction, "showModal")
	await s.command.run(interaction)
	expect(show).not.toHaveBeenCalled()
	expect(s.prompt).not.toHaveBeenCalled()
})

test("wrong user, channel and guild cannot submit or consume someone else’s modal", async () => {
	const s = setup()
	const id = await s.open()
	for (const override of [
		{ member: { user: { id: "other" }, roles: [] } },
		{ channel: { id: "other" } },
		{ guild_id: "other" }
	]) {
		await s.modal.run(s.submit(id, "", override))
	}
	expect(s.prompt).not.toHaveBeenCalled()
	await s.modal.run(s.submit(id))
	expect(s.prompt).toHaveBeenCalledTimes(1)
})

test("revoked access and deleted targets do not invoke the model", async () => {
	const s = setup()
	const id = await s.open()
	s.allowed.mockResolvedValue(false)
	await s.modal.run(s.submit(id))
	expect(s.fetchMessage).not.toHaveBeenCalled()
	s.allowed.mockResolvedValue(true)
	const second = await s.open()
	s.fetchMessage.mockRejectedValue(new Error("deleted"))
	await s.modal.run(s.submit(second))
	expect(s.prompt).not.toHaveBeenCalled()
})

test("expired and restarted modal requests fail closed", async () => {
	const s = setup()
	const id = await s.open()
	const now = spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60 * 1000)
	try {
		await s.modal.run(s.submit(id))
	} finally {
		now.mockRestore()
	}
	expect(s.prompt).not.toHaveBeenCalled()
	await setup().modal.run(s.submit(id))
	expect(s.prompt).not.toHaveBeenCalled()
})

test("NO_REPLY does not post a public answer; component views use a reply reference", async () => {
	const s = setup()
	s.prompt.mockResolvedValue("NO_REPLY")
	await s.modal.run(s.submit(await s.open()))
	expect(s.reply).not.toHaveBeenCalled()
	s.prompt.mockResolvedValue(
		'```cv2\n{"components":[{"type":10,"content":"hello"}]}\n```'
	)
	await s.modal.run(s.submit(await s.open()))
	const calls = s.rest.post.mock.calls as unknown as [
		string,
		{ body?: Record<string, unknown> }
	][]
	const view = calls.find(([route]) => route === "/channels/c/messages")
	expect(view?.[1].body?.message_reference).toEqual({ message_id: "m" })
	expect(view?.[1].body?.allowed_mentions).toEqual({
		parse: [],
		replied_user: false
	})
})

test("DM commands preserve DM routing and split long responses", async () => {
	const s = setup()
	const interaction = s.commandInteraction({
		guild_id: undefined,
		member: undefined,
		user: { id: "u", username: "requester" }
	})
	const show = spyOn(interaction, "showModal").mockResolvedValue()
	await s.command.run(interaction)
	const id = show.mock.calls[0]?.[0].customId
	if (!id) throw new Error("No modal")
	s.prompt.mockResolvedValue("a".repeat(2500))
	await s.modal.run(
		s.submit(id, "", {
			guild_id: undefined,
			member: undefined,
			user: { id: "u", username: "requester" }
		})
	)
	expect(s.prompt.mock.calls[0]?.slice(0, 2)).toEqual(["c", undefined])
	expect(s.reply).toHaveBeenCalledTimes(2)
})

test("model errors acknowledge privately without public output", async () => {
	const s = setup()
	s.prompt.mockRejectedValue(new Error("model unavailable"))
	await s.modal.run(s.submit(await s.open()))
	expect(s.reply).not.toHaveBeenCalled()
})
