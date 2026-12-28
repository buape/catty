type VoiceRules = {
	voiceMode?: "intelligent" | "wake" | "always"
	autoJoin?: boolean | string[]
	autoJoinUsers?: string[]
	voiceUsers?: string[]
}

export type ResponseScope = VoiceRules & {
	mode?: string
	delivery?: unknown
}
export type ResponsesConfig = VoiceRules & {
	default?: string
	prefix?: string
	delivery?: unknown
	channels?: Record<string, string | ResponseScope>
	guilds?: Record<
		string,
		VoiceRules & {
			default?: string
			delivery?: unknown
			channels?: Record<string, string | ResponseScope>
		}
	>
}

// Resolve the existing scopes once; eligibility and delivery remain distinct.
export function resolveResponses(
	responses: ResponsesConfig | undefined,
	channelId: string,
	guildId?: string
): VoiceRules & { mode: string; delivery: "queue" | "steer" } {
	const guild = guildId ? responses?.guilds?.[guildId] : undefined
	const channel = responses?.channels?.[channelId]
	const guildChannel = guild?.channels?.[channelId]
	const scope = {
		...responses,
		...guild,
		mode: guild?.default ?? responses?.default,
		...(typeof channel === "string" ? { mode: channel } : channel),
		...(typeof guildChannel === "string"
			? { mode: guildChannel }
			: guildChannel)
	}
	const rules: VoiceRules = {}
	if (scope.autoJoin !== undefined) rules.autoJoin = scope.autoJoin
	if (scope.autoJoinUsers !== undefined)
		rules.autoJoinUsers = scope.autoJoinUsers
	if (scope.voiceUsers !== undefined) rules.voiceUsers = scope.voiceUsers
	if (scope.voiceMode !== undefined) rules.voiceMode = scope.voiceMode
	return {
		...rules,
		mode: guildId ? (scope.mode ?? "all") : "all",
		delivery: scope.delivery === "steer" ? "steer" : "queue"
	}
}
