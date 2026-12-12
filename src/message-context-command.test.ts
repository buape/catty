import { expect, test } from "bun:test"
import {
	type APIApplicationCommandInteraction,
	type APIModalSubmitInteraction,
	Client,
	CommandInteraction
} from "@buape/carbon"
import { createMessageContextCommand } from "./message-context-command"

test("Carbon auto-registers Ask Catty and parses request data; checks actor, authorization and replay", async () => {
	const requests: Array<{ path: string; body: unknown }> = []
	let permitted = true
	const prompts: string[] = []
	const user = {
		id: "100000000000000001",
		username: "requester",
		discriminator: "0",
		avatar: null
	}
	const channel = { id: "100000000000000002", type: 0 }
	const message = {
		id: "100000000000000003",
		channel_id: channel.id,
		author: user,
		content: "Selected reference",
		attachments: [],
		embeds: [],
		mentions: [],
		mention_roles: [],
		timestamp: "2026-12-11T00:00:00Z",
		edited_timestamp: null,
		tts: false,
		mention_everyone: false,
		pinned: false,
		type: 0,
		flags: 0
	}
	const client = new Client(
		{
			baseUrl: "http://localhost",
			disableDeployRoute: true,
			token: "MTAwMDAwMDAwMDAwMDAwMDA0.fixture.fixture",
			publicKey: ["00".repeat(32)],
			requestOptions: {
				fetch: async () =>
					Response.json({
						id: "100000000000000004",
						verify_key: "00".repeat(32)
					})
			}
		},
		{ commands: [] }
	)
	await client.ready
	client.rest.post = async (path, options) => {
		requests.push({ path, body: options?.body })
		return (
			path.includes("/callback") ? { resource: { message } } : message
		) as never
	}
	client.rest.patch = async () => message as never
	client.fetchMessage = async () =>
		new (await import("@buape/carbon")).Message(client, message as never)
	const command = createMessageContextCommand({
		allowed: async (_guild, _channel, _user, roles) => {
			expect(roles).toEqual(["100000000000000005"])
			return permitted
		},
		prompt: async (_channel, _guild, prompt) => {
			prompts.push(prompt)
			return "Answer"
		}
	})
	const base = {
		id: "100000000000000006",
		application_id: "100000000000000004",
		token: "synthetic",
		version: 1,
		guild_id: "100000000000000007",
		channel,
		member: {
			user,
			roles: ["100000000000000005"],
			joined_at: "2026-01-01T00:00:00Z",
			deaf: false,
			mute: false,
			flags: 0
		},
		locale: "en-US",
		app_permissions: "0",
		authorizing_integration_owners: {}
	}
	const open = async () => {
		await command.run(
			new CommandInteraction({
				client,
				defaults: {},
				data: {
					...base,
					type: 2,
					data: {
						id: "100000000000000008",
						type: 3,
						name: "Ask Catty",
						target_id: message.id,
						resolved: { messages: { [message.id]: message } }
					}
				} as unknown as APIApplicationCommandInteraction
			})
		)
		const modal = (requests.at(-1)!.body as { data: { custom_id: string } })
			.data
		expect(modal.custom_id).toMatch(/^catty-ask:request=/)
		return modal.custom_id as string
	}
	const submit = async (id: string, actor = user) =>
		client.modalHandler.handleInteraction({
			...base,
			type: 5,
			member: { ...base.member, user: actor },
			data: {
				custom_id: id,
				components: [
					{
						type: 18,
						id: 1,
						component: {
							type: 4,
							id: 2,
							custom_id: "instructions",
							value: "Summarize this"
						}
					}
				]
			}
		} as APIModalSubmitInteraction)
	const id = await open()
	expect(client.modalHandler.modals).toHaveLength(1)
	await submit(id, { ...user, id: "100000000000000009" })
	expect(prompts).toHaveLength(0)
	await submit(id)
	expect(prompts).toHaveLength(1)
	expect(prompts[0]).toContain("Selected reference")
	expect(prompts[0]).toContain("Summarize this")
	await submit(id)
	expect(prompts).toHaveLength(1)
	const denied = await open()
	expect(client.modalHandler.modals).toHaveLength(1)
	permitted = false
	await submit(denied)
	expect(prompts).toHaveLength(1)
})
