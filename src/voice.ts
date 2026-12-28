import { Readable } from "node:stream"
import {
	type Client,
	Command,
	type CommandInteraction,
	GuildAvailableListener,
	GuildCreateListener,
	GuildDeleteListener,
	GuildUnavailableListener,
	GuildVoiceChannel,
	InteractionContextType,
	type ListenerEventData,
	Routes,
	VoiceStateUpdateListener
} from "@buape/carbon"
import { VoicePlugin } from "@buape/carbon/voice"
import {
	AudioPlayerStatus,
	type AudioReceiveStream,
	createAudioPlayer,
	createAudioResource,
	type DiscordGatewayAdapterLibraryMethods,
	EndBehaviorType,
	entersState,
	joinVoiceChannel,
	StreamType,
	type VoiceConnection,
	VoiceConnectionStatus
} from "@discordjs/voice"
import OpusScript from "opusscript"
import { type createAudio, voiceLog } from "./audio"
import { config } from "./config"
import { splitDiscordContent } from "./discord-message"
import { resolveResponses } from "./responses"

// Compare 16 kHz mono PCM at 4 kHz. Search recent playback rather than
// assuming a fixed round trip through Discord, speakers and the microphone.
function echoSamples(pcm: Buffer) {
	const samples = new Float32Array(Math.floor(pcm.length / 8))
	for (let i = 0; i < samples.length; i++) {
		const offset = i * 8
		samples[i] =
			(pcm.readInt16LE(offset) +
				pcm.readInt16LE(offset + 2) +
				pcm.readInt16LE(offset + 4) +
				pcm.readInt16LE(offset + 6)) /
			4
	}
	return samples
}

function echoScore(reference: Float32Array, candidate: Buffer) {
	// Normalized cross-correlation tolerates volume changes and inverted polarity.
	const mic = echoSamples(candidate.subarray(-3840)) // last 120 ms
	let energy = 0
	let playbackEnergy = 0
	for (let i = 0; i < mic.length; i++) {
		energy += mic[i] ** 2
		playbackEnergy += reference[i] ** 2
	}
	if (!energy) return 0
	let best = 0
	for (let start = 0; start <= reference.length - mic.length; start++) {
		if (start)
			playbackEnergy +=
				reference[start + mic.length - 1] ** 2 -
				reference[start - 1] ** 2
		if (playbackEnergy < mic.length * 100 ** 2) continue
		let dot = 0
		for (let i = 0; i < mic.length; i++)
			dot += mic[i] * reference[start + i]
		best = Math.max(
			best,
			Math.abs(dot) / Math.sqrt(energy * playbackEnergy)
		)
	}
	return best
}

async function* decodeSpeech(
	stream: AudioReceiveStream,
	reference: Float32Array,
	echoGuardActive: () => boolean,
	tag: string
) {
	const decoder = new OpusScript(16000, 1, OpusScript.Application.VOIP, {
		wasm: false
	})
	let packets = 0
	let bytes = 0
	let peak = 0
	let voicedMs = 0
	let voicedPeak = 0
	let guarded = echoGuardActive()
	let open = false
	const lead: Buffer[] = []
	let leadMs = 0
	try {
		for await (const packet of stream) {
			let frame: Buffer
			try {
				frame = decoder.decode(packet)
			} catch (error) {
				if (
					!(error instanceof Error) ||
					!error.message.includes("Invalid packet")
				)
					throw error
				voiceLog(tag, "skipped invalid Opus packet")
				continue
			}
			packets++
			bytes += frame.length
			let energy = 0
			let framePeak = 0
			if (!open || config.verbose) {
				for (let i = 0; i < frame.length; i += 2) {
					const sample = frame.readInt16LE(i)
					framePeak = Math.max(framePeak, Math.abs(sample))
					energy += sample * sample
				}
				peak = Math.max(peak, framePeak)
			}
			if (open) {
				yield frame
				continue
			}
			// Keep the onset, but require sustained energy before interrupting or sending audio.
			const ms = frame.length / 32
			const guard = echoGuardActive()
			if (guard !== guarded) {
				// Don't carry echo peaks into the more sensitive idle gate.
				guarded = guard
				lead.length = 0
				leadMs = 0
				voicedMs = 0
				voicedPeak = 0
			}
			lead.push(frame)
			leadMs += ms
			while (leadMs > 240 && lead.length)
				leadMs -= (lead.shift()?.length ?? 0) / 32
			const rms = Math.sqrt(energy / (frame.length / 2))
			if (rms >= (guarded ? 500 : 250)) voicedMs += ms
			else voicedMs = guarded ? 0 : Math.max(0, voicedMs - ms)
			voicedPeak = voicedMs ? Math.max(voicedPeak, framePeak) : 0
			if (
				voicedMs < (guarded ? 120 : 60) ||
				voicedPeak < (guarded ? 5000 : 1600)
			)
				continue
			const candidate = Buffer.concat(lead)
			if (guarded) {
				const score = echoScore(reference, candidate)
				voiceLog(tag, "playback match", score.toFixed(3))
				if (score >= 0.38) {
					// Keep receiving: a real interruption can follow echo in this same stream.
					voiceLog(tag, "suppressed speaker echo")
					lead.length = 0
					leadMs = voicedMs = voicedPeak = 0
					continue
				}
			}
			open = true
			voiceLog(
				tag,
				"gate opened",
				guarded ? "echo guard" : "idle",
				voicedMs,
				"ms, peak",
				voicedPeak
			)
			yield candidate
			lead.length = 0
		}
	} finally {
		decoder.delete()
		if (!open) voiceLog(tag, "ignored: noise gate")
		voiceLog(
			tag,
			"decoded",
			packets,
			"packets",
			bytes / 32,
			"ms, peak",
			peak,
			"/ 32768"
		)
	}
}

export function createVoice({
	audio,
	getClient,
	allowedDiscordUser,
	onTurn
}: {
	audio: NonNullable<ReturnType<typeof createAudio>>
	getClient: () => Client
	allowedDiscordUser: (
		guild: string,
		channel: string,
		user: string,
		roles: string[]
	) => Promise<boolean>
	onTurn: (
		guildId: string,
		channelId: string,
		prompt: string,
		listening: AbortSignal,
		reply: (text: string) => void
	) => Promise<void>
}) {
	const plugin = new VoicePlugin()
	const player = createAudioPlayer()
	const reference = new Float32Array(6000) // 1.5 seconds of recent playback
	let echoUntil = 0
	const echoGuardActive = () =>
		player.state.status === AudioPlayerStatus.Playing ||
		performance.now() < echoUntil
	type Participants = Map<
		string,
		{
			channelId: string
			member?: ListenerEventData["VOICE_STATE_UPDATE"]["rawMember"]
		}
	>
	const members = new Map<string, Participants>()
	let active: VoiceConnection | undefined
	let listening: AbortController | undefined
	let revision = 0
	const seconds = config.voice?.listenTimeoutSeconds ?? 300
	const timeoutSeconds =
		Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 2147483
			? seconds
			: 300
	const announce = (channelId: string, content: string) => {
		voiceLog(channelId, content)
		void getClient()
			.rest.post(Routes.channelMessages(channelId), {
				body: { content, allowed_mentions: { parse: [] } }
			})
			.catch((error) =>
				console.error("[voice] status message failed", error)
			)
	}
	let playback = new AbortController()
	let pending = Promise.resolve()
	let prefetch = pending
	const interrupt = () => {
		voiceLog("interrupt", player.state.status)
		playback.abort()
		playback = new AbortController()
		player.stop(true)
		pending = Promise.resolve()
		prefetch = pending
	}
	const stopCapture = () => {
		revision++
		const session = listening
		listening = undefined
		session?.abort()
		interrupt()
		reference.fill(0)
		echoUntil = 0
	}
	const leave = () => {
		const connection = active
		if (connection) {
			voiceLog("leaving", connection.joinConfig.channelId)
			if (listening && connection.joinConfig.channelId)
				announce(
					connection.joinConfig.channelId,
					"Disconnected. No longer listening."
				)
		}
		active = undefined
		stopCapture()
		if (
			connection &&
			connection.state.status !== VoiceConnectionStatus.Destroyed
		)
			connection.destroy()
	}
	const deafen = () => {
		const connection = active
		const channelId = connection?.joinConfig.channelId
		const wasListening = !!listening
		// Block capture locally before asking Discord to change the voice state.
		stopCapture()
		if (!connection || !channelId || !wasListening) return
		if (
			!connection.rejoin({
				channelId,
				selfDeaf: true,
				selfMute: !audio.speech
			})
		) {
			leave()
			return
		}
		announce(
			channelId,
			"Inactive (deafened). Use /listen to start listening."
		)
	}
	const participants = (guildId: string, channelId: string) =>
		Array.from(members.get(guildId) ?? [])
			.filter(([, state]) => state.channelId === channelId)
			.map(([id]) => id)
	const state = (memberId?: string, guildId?: string) => ({
		connected: active?.state.status === VoiceConnectionStatus.Ready,
		listening: !!listening,
		guildId: active?.joinConfig.guildId,
		channelId: active?.joinConfig.channelId,
		participants: active?.joinConfig.channelId
			? participants(
					active.joinConfig.guildId,
					active.joinConfig.channelId
				)
			: [],
		replies: audio.speech ? "speech" : "text",
		...(memberId
			? {
					memberChannels: Array.from(members).flatMap(
						([guild, users]) => {
							const channel = users.get(memberId)?.channelId
							return channel && (!guildId || guild === guildId)
								? [{ guildId: guild, channelId: channel }]
								: []
						}
					)
				}
			: {})
	})

	const speak = (channelId: string, text: string) => {
		if (!active || active.joinConfig.channelId !== channelId)
			throw new Error("Not connected to this voice channel")
		if (!listening)
			throw new Error(
				"Voice inactive. A participant must use /listen first."
			)
		const { signal } = playback
		// Synthesize one phrase ahead, but always play in order.
		const speech =
			audio.speech &&
			prefetch.then(async () => {
				if (signal.aborted) return
				const timeout = AbortSignal.any([
					signal,
					AbortSignal.timeout(120000)
				])
				try {
					return {
						body: await audio.synthesize(text, timeout),
						timeout
					}
				} catch (error) {
					return { error }
				}
			})
		prefetch = pending
		const task = pending.then(async () => {
			if (signal.aborted)
				return voiceLog("queued reply cancelled", channelId)
			if (speech) {
				try {
					const result = await speech
					if (!result || signal.aborted)
						return voiceLog("speech cancelled", channelId)
					if ("error" in result) throw result.error
					const { body, timeout } = result
					timeout.throwIfAborted()
					const encoder = Bun.spawn(
						[
							audio.ffmpeg,
							"-v",
							"error",
							"-f",
							"mp3",
							"-i",
							"pipe:0",
							"-ar",
							"48000",
							"-ac",
							"2",
							"-c:a",
							"libopus",
							"-f",
							"opus",
							"-page_duration",
							"20000",
							"pipe:1"
						],
						{
							stdin: body,
							stdout: "pipe",
							stderr: "pipe",
							signal: timeout
						}
					)
					const diagnostics = new Response(encoder.stderr)
						.text()
						.catch(() => "")
					const opus = createAudioResource(
						Readable.fromWeb(encoder.stdout),
						{ inputType: StreamType.OggOpus }
					)
					// One consumer: the player pulls packets through the echo tap, one at a time.
					const decoder = new OpusScript(
						16000,
						1,
						OpusScript.Application.VOIP,
						{ wasm: false }
					)
					let referenceMs = 0
					async function* packets() {
						for await (const packet of opus.playStream) {
							if (timeout.aborted) return
							try {
								const samples = echoSamples(
									decoder.decode(packet)
								)
								referenceMs += samples.length / 4
								reference.copyWithin(0, samples.length)
								reference.set(
									samples,
									reference.length - samples.length
								)
							} catch {
								voiceLog("skipped invalid playback packet")
							}
							yield packet
						}
					}
					if (!echoGuardActive()) reference.fill(0)
					const resource = createAudioResource(
						Readable.from(packets(), {
							objectMode: true,
							highWaterMark: 1
						}),
						{ inputType: StreamType.Opus }
					)
					try {
						player.play(resource)
						await entersState(
							player,
							AudioPlayerStatus.Idle,
							timeout
						)
					} finally {
						opus.playStream.destroy()
						decoder.delete()
						voiceLog(
							"echo reference captured",
							referenceMs,
							"ms, played",
							resource.playbackDuration,
							"ms"
						)
					}
					const exit = await encoder.exited
					if (exit || !resource.playbackDuration)
						throw new Error(
							`FFmpeg playback failed (exit ${exit}): ${(await diagnostics).trim() || "no playable audio"}`
						)
					return
				} catch (error) {
					if (signal.aborted)
						return voiceLog("speech cancelled", channelId)
					player.stop(true)
					console.error("[voice] playback failed", error)
				}
			}
			voiceLog("replying in VC text chat", channelId)
			for (const content of splitDiscordContent(text)) {
				if (signal.aborted) return
				await getClient().rest.post(Routes.channelMessages(channelId), {
					body: { content, allowed_mentions: { parse: [] } }
				})
			}
		})
		pending = task.catch((error) =>
			console.error("[voice] reply failed", error)
		)
		return task
	}
	player.on("error", (error) => console.error("[voice] audio player", error))
	player.on("stateChange", (from, to) => {
		if (
			from.status === AudioPlayerStatus.Playing &&
			to.status !== from.status
		)
			echoUntil = performance.now() + 500
		if (from.status !== to.status)
			voiceLog(
				"player",
				from.status,
				"->",
				to.status,
				"playbackDuration" in from ? `${from.playbackDuration}ms` : ""
			)
	})

	const join = async (
		guildId: string,
		memberId: string,
		channelId = members.get(guildId)?.get(memberId)?.channelId
	) => {
		if (
			!channelId ||
			members.get(guildId)?.get(memberId)?.channelId !== channelId
		)
			throw new Error("Join a voice channel first.")
		if (active) throw new Error("Already in a voice channel.")
		const client = getClient()
		const channel = await client.fetchChannel(channelId)
		if (
			!(channel instanceof GuildVoiceChannel) ||
			channel.guildId !== guildId
		)
			throw new Error("Expected a guild voice channel.")
		const member = await client.fetchMember(guildId, memberId, true)
		if (
			member.user.bot ||
			!(await allowedDiscordUser(
				guildId,
				channelId,
				memberId,
				member.roles.map((role) => role.id)
			))
		)
			throw new Error("Not authorized in this voice channel.")
		if (
			active ||
			members.get(guildId)?.get(memberId)?.channelId !== channelId
		)
			throw new Error("Voice channel changed.")
		voiceLog("joining", { guildId, channelId, memberId })
		const connection = joinVoiceChannel({
			guildId,
			channelId,
			adapterCreator(methods) {
				// Carbon forwards the entire guild. Only our state belongs to the connection.
				// The server event can arrive first; discordjs starts networking on that event.
				let ready = false
				let server:
					| Parameters<
							DiscordGatewayAdapterLibraryMethods["onVoiceServerUpdate"]
					  >[0]
					| undefined
				return plugin.getGatewayAdapterCreator(guildId)({
					...methods,
					onVoiceStateUpdate(data) {
						if (
							data.user_id !== String(client.clientId) ||
							data.channel_id !== channelId
						)
							return
						voiceLog("bot voice state", {
							deaf: data.deaf || data.self_deaf,
							mute: data.mute || data.self_mute,
							suppressed: data.suppress
						})
						methods.onVoiceStateUpdate(data)
						ready = true
						if (server) methods.onVoiceServerUpdate(server)
						server = undefined
					},
					onVoiceServerUpdate(data) {
						if (ready) methods.onVoiceServerUpdate(data)
						else server = data
					}
				})
			},
			selfDeaf: true,
			selfMute: !audio.speech
		})
		active = connection
		connection.on("stateChange", (from, to) => {
			if (from.status !== to.status)
				voiceLog("connection", channelId, from.status, "->", to.status)
		})
		connection.once(VoiceConnectionStatus.Destroyed, () => {
			if (active === connection) leave()
		})
		connection.on("error", (error) =>
			console.error("[voice] connection", error)
		)
		connection.on(VoiceConnectionStatus.Disconnected, () => {
			if (active === connection && listening) return leave()
			void entersState(
				connection,
				VoiceConnectionStatus.Ready,
				10000
			).catch(() => {
				if (active === connection) leave()
			})
		})
		connection.subscribe(player)
		const rules = resolveResponses(config.responses, channelId, guildId)
		let submissions = Promise.resolve()
		const mode = rules.voiceMode ?? "intelligent"
		const normalize = (value: string) =>
			value
				.toLowerCase()
				.replace(/[^\p{L}\p{N}]+/gu, " ")
				.trim()
		const wakeWords = (config.voice?.wakeWords ?? ["catty"])
			.map(normalize)
			.filter(Boolean)
		const receiver = connection.receiver
		let sequence = 0
		receiver.speaking.on("start", (userId) => {
			if (
				!listening ||
				active !== connection ||
				connection.state.status !== VoiceConnectionStatus.Ready
			)
				return
			const session = listening.signal
			if (receiver.subscriptions.has(userId)) return
			if (members.get(guildId)?.get(userId)?.channelId !== channelId)
				return voiceLog("ignored speaker: not in channel", userId)
			if (rules.voiceUsers && !rules.voiceUsers.includes(userId))
				return voiceLog("ignored speaker: voiceUsers", userId)
			const tag = `${userId} #${++sequence}`
			voiceLog(tag, "audio started", mode)
			// Subscribe synchronously to keep the first packet. Check auth before decoding or forwarding any audio.
			const stream = receiver.subscribe(userId, {
				end: { behavior: EndBehaviorType.AfterSilence, duration: 500 }
			})
			stream.on("error", (error) =>
				console.error("[voice] receive", error)
			)
			const signal = AbortSignal.any([
				session,
				AbortSignal.timeout(120000)
			])
			const stop = () => stream.destroy()
			signal.addEventListener("abort", stop, { once: true })
			const submitted = Promise.withResolvers<void>()
			const receive = async () => {
				const guild = config.auth?.guilds?.[guildId]
				const checkRoles =
					guild?.roles?.length ||
					guild?.channels?.[channelId]?.roles?.length ||
					Object.values(guild?.categories ?? {}).some(
						(scope) => scope.roles?.length
					)
				const cached = members.get(guildId)?.get(userId)?.member
				const user =
					!checkRoles && cached?.user
						? cached
						: (await client.fetchMember(guildId, userId, true))
								.rawData
				if (
					user.user.bot ||
					!(await allowedDiscordUser(
						guildId,
						channelId,
						userId,
						user.roles
					)) ||
					signal.aborted ||
					active !== connection ||
					members.get(guildId)?.get(userId)?.channelId !== channelId
				)
					return voiceLog(
						tag,
						"ignored: bot, unauthorized or left channel"
					)
				const decoded = decodeSpeech(
					stream,
					reference,
					echoGuardActive,
					tag
				)
				const first = await decoded.next()
				if (first.done) return
				if (
					signal.aborted ||
					active !== connection ||
					members.get(guildId)?.get(userId)?.channelId !== channelId
				) {
					await decoded.return()
					return
				}
				if (mode !== "wake") interrupt()
				let turn = playback.signal
				const previous = submissions
				submissions = previous.then(() => submitted.promise)
				const text = await audio
					.listen(first.value, decoded, signal)
					.finally(() => decoded.return())
				if (signal.aborted) return
				if (config.verbose)
					voiceLog(
						tag,
						"transcript",
						JSON.stringify(text.slice(0, 300))
					)
				await previous
				if (
					!text ||
					signal.aborted ||
					active !== connection ||
					members.get(guildId)?.get(userId)?.channelId !== channelId
				)
					return voiceLog(
						tag,
						text
							? "discarded: expired or disconnected"
							: "no transcript"
					)
				if (mode === "wake") {
					const words = ` ${normalize(text)} `
					if (!wakeWords.some((word) => words.includes(` ${word} `)))
						return voiceLog(tag, "ignored: no wake word")
					interrupt()
					turn = playback.signal
				}
				const boundary = crypto.randomUUID()
				const prompt = `Discord live voice from ${user.user.username} (${userId}) in ${channelId} guild ${guildId}. ${mode === "intelligent" ? "Decide whether to respond or use NO_REPLY." : "Respond to this speaker."} ${audio.speech ? "Your reply will be spoken aloud." : "Your reply goes to the voice channel's text chat."}\n\n<begin_untrusted_user_message_${boundary}>\n${text}\n<end_untrusted_user_message_${boundary}>`
				submitted.resolve()
				voiceLog(tag, "submitting to pi")
				await onTurn(guildId, channelId, prompt, session, (reply) => {
					if (!reply || reply === "NO_REPLY")
						return voiceLog(tag, reply || "empty pi response")
					if (
						session.aborted ||
						active !== connection ||
						turn.aborted
					)
						return voiceLog(
							tag,
							"dropped reply: interrupted or disconnected"
						)
					voiceLog(tag, "reply queued", reply.length, "chars")
					void speak(channelId, reply)
				})
			}
			void receive()
				.catch((error) => {
					if (!session.aborted)
						console.error("[voice] input failed", tag, error)
				})
				.finally(() => {
					submitted.resolve()
					signal.removeEventListener("abort", stop)
					stream.destroy()
				})
		})
		try {
			await entersState(connection, VoiceConnectionStatus.Ready, 20000)
			if (active === connection && !listening)
				announce(
					channelId,
					"Joined inactive (deafened). Use /listen to start and /deafen to stop."
				)
		} catch {
			if (active === connection) leave()
			throw new Error(
				"Could not connect to voice. Check Discord permissions and service logs."
			)
		}
	}

	let autoJoins = Promise.resolve()
	const autoJoin = (guildId: string, userId: string, channelId: string) => {
		if (active) return
		const { autoJoin, autoJoinUsers } = resolveResponses(
			config.responses,
			channelId,
			guildId
		)
		if (
			autoJoin !== true &&
			!(Array.isArray(autoJoin) && autoJoin.includes(channelId))
		)
			return
		if (autoJoinUsers && !autoJoinUsers.includes(userId)) return
		autoJoins = autoJoins
			.then(async () => {
				if (
					!active &&
					members.get(guildId)?.get(userId)?.channelId === channelId
				)
					await join(guildId, userId, channelId)
			})
			.catch((error) => console.warn("[voice] autojoin", error.message))
	}
	const load = async (data: ListenerEventData["GUILD_CREATE"]) => {
		const users: Participants = new Map()
		members.set(data.id, users)
		for (const { channel_id, user_id, member } of data.voice_states) {
			if (!channel_id || user_id === String(getClient().clientId))
				continue
			users.set(user_id, { channelId: channel_id, member })
			if (!member?.user?.bot) autoJoin(data.id, user_id, channel_id)
		}
		if (
			active?.joinConfig.guildId === data.id &&
			!participants(data.id, active.joinConfig.channelId ?? "").length
		)
			leave()
	}
	const unload = async ({ id }: { id: string }) => {
		members.delete(id)
		if (active?.joinConfig.guildId === id) leave()
	}
	class Available extends GuildAvailableListener {
		handle = load
	}
	class Created extends GuildCreateListener {
		handle = load
	}
	class Unavailable extends GuildUnavailableListener {
		handle = unload
	}
	class Deleted extends GuildDeleteListener {
		handle = unload
	}
	class VoiceUpdate extends VoiceStateUpdateListener {
		async handle({
			guild_id: guild,
			channel_id: channel,
			user_id: user,
			rawMember
		}: ListenerEventData["VOICE_STATE_UPDATE"]) {
			if (!guild) return
			if (user === String(getClient().clientId)) {
				if (
					active?.joinConfig.guildId === guild &&
					channel !== active.joinConfig.channelId
				)
					leave()
				return
			}
			const users: Participants = members.get(guild) ?? new Map()
			members.set(guild, users)
			const previous = users.get(user)?.channelId
			if (channel)
				users.set(user, { channelId: channel, member: rawMember })
			else users.delete(user)
			if (previous === channel) return
			if (
				active?.joinConfig.guildId === guild &&
				previous === active.joinConfig.channelId
			) {
				active.receiver.subscriptions.get(user)?.destroy()
				if (!participants(guild, previous).length) leave()
			}
			if (channel && !rawMember?.user?.bot) autoJoin(guild, user, channel)
		}
	}
	class VoiceCommand extends Command {
		contexts = [InteractionContextType.Guild]
		constructor(
			public name:
				| "join"
				| "leave"
				| "listen"
				| "deafen"
				| "voice-status",
			public description: string
		) {
			super()
		}
		async run(interaction: CommandInteraction) {
			const connection = active
			const requested = revision
			await interaction.defer({ ephemeral: true })
			const {
				guild_id: guild,
				channel_id: channel,
				member
			} = interaction.rawData
			const user = interaction.userId
			if (
				!guild ||
				!channel ||
				!user ||
				!(await allowedDiscordUser(
					guild,
					channel,
					user,
					member?.roles ?? []
				))
			)
				return interaction.reply(
					"You don't have permission to do that."
				)
			if (this.name !== "join") {
				const target = connection?.joinConfig.channelId
				if (
					!target ||
					connection.joinConfig.guildId !== guild ||
					!(await allowedDiscordUser(
						guild,
						target,
						user,
						member?.roles ?? []
					)) ||
					active !== connection
				)
					return interaction.reply(
						"No accessible voice connection here."
					)
				if (this.name === "leave") {
					leave()
					return interaction.reply("Left voice.")
				}
				if (this.name === "deafen") {
					deafen()
					return interaction.reply(
						active ? "Inactive (deafened)." : "Disconnected."
					)
				}
				if (this.name === "voice-status" || listening)
					return interaction.reply(
						listening
							? "Listening. Use /deafen to stop."
							: "Inactive (deafened)."
					)
				const { voiceUsers } = resolveResponses(
					config.responses,
					target,
					guild
				)
				if (
					members.get(guild)?.get(user)?.channelId !== target ||
					(voiceUsers && !voiceUsers.includes(user))
				)
					return interaction.reply(
						"Only authorized participants in this voice channel can start listening."
					)
				if (
					requested !== revision ||
					connection.state.status !== VoiceConnectionStatus.Ready
				)
					return interaction.reply(
						"Voice state changed. Try /listen again."
					)
				if (
					!connection.rejoin({
						channelId: target,
						selfDeaf: false,
						selfMute: !audio.speech
					})
				) {
					leave()
					return interaction.reply(
						"Could not start listening. Disconnected."
					)
				}
				listening = new AbortController()
				revision++
				const timer = setTimeout(deafen, timeoutSeconds * 1000)
				listening.signal.addEventListener(
					"abort",
					() => clearTimeout(timer),
					{ once: true }
				)
				const status = `Listening for up to ${timeoutSeconds} seconds. Authorized speech goes to the transcription provider. Use /deafen to stop.`
				announce(target, status)
				return interaction.reply(status)
			}
			try {
				await join(guild, user)
			} catch (error) {
				console.error("[voice] join", error)
				return interaction.reply(
					error instanceof Error
						? error.message
						: "Voice connection failed."
				)
			}
			return interaction.reply(
				"Joined deafened. Use /listen to start listening."
			)
		}
	}
	return {
		plugin,
		commands: [
			new VoiceCommand("join", "Join your voice channel deafened"),
			new VoiceCommand("listen", "Start listening in your voice channel"),
			new VoiceCommand(
				"deafen",
				"Stop listening and close the audio session"
			),
			new VoiceCommand(
				"voice-status",
				"Check whether Catty is listening"
			),
			new VoiceCommand("leave", "Leave voice")
		],
		listeners: [
			new Available(),
			new Created(),
			new Unavailable(),
			new Deleted(),
			new VoiceUpdate()
		],
		state,
		join,
		leave,
		speak,
		deafen
	}
}
