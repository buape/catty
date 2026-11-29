import { ChannelType } from "@buape/carbon"

export type DiscordAuthConfig = {
	users?: string[]
	guilds?: Record<
		string,
		{
			users?: string[]
			roles?: string[]
			channels?: Record<string, { users?: string[]; roles?: string[] }>
			categories?: Record<string, { users?: string[]; roles?: string[] }>
		}
	>
}

export const allowedDiscordUser = async (
	auth: DiscordAuthConfig,
	guildId: string | undefined,
	channelId: string,
	userId: string,
	roles: string[],
	fetchChannel: (id: string) => Promise<{
		type: number
		guildId?: string
		parentId?: string | null
	}>
) => {
	const guild = guildId ? auth.guilds?.[guildId] : undefined
	if (!guild) return auth.users === undefined || auth.users.includes(userId)

	if (
		(guild.users !== undefined || guild.roles !== undefined) &&
		!guild.users?.includes(userId) &&
		!guild.roles?.some((role) => roles.includes(role))
	)
		return false

	let scope = guild.channels?.[channelId]
	if (!scope && guild.categories !== undefined) {
		try {
			let channel = await fetchChannel(channelId)
			if (channel.guildId !== guildId) return false
			if (
				channel.type === ChannelType.AnnouncementThread ||
				channel.type === ChannelType.PublicThread ||
				channel.type === ChannelType.PrivateThread
			) {
				if (!channel.parentId) return false
				channel = await fetchChannel(channel.parentId)
				if (channel.guildId !== guildId) return false
			}
			if (
				channel.type !== ChannelType.GuildCategory &&
				channel.parentId
			) {
				const category = await fetchChannel(channel.parentId)
				if (
					category.type !== ChannelType.GuildCategory ||
					category.guildId !== guildId
				)
					return false
				scope = guild.categories[channel.parentId]
			}
		} catch {
			return false
		}
	}
	if (!scope)
		return guild.channels === undefined && guild.categories === undefined
	return (
		(scope.users === undefined && scope.roles === undefined) ||
		(scope.users?.includes(userId) ?? false) ||
		(scope.roles?.some((role) => roles.includes(role)) ?? false)
	)
}
