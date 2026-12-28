# Config

Default path:

```text
~/.catty/config.toml
```

CLI options:

- `--config PATH` — use a custom config path.
- `--name NAME` — use a named agent namespace. Without `--config`, config lives at `~/.catty/NAME/config.toml` and workspace at `~/.catty/NAME/workspace`. Services/logs are named separately too. Catty does not allow mixing the unnamed root `~/.catty/config.toml` / `~/.catty/workspace` layout with named default-layout agents; explicit `--config` plus explicit `pi.workspace` can opt out of the default layout.
- `--dev` — when installing a service, generate it to run `bun start -- ...` from `~/Developer/catty` instead of the installed Catty binary.
- `--new` — start a fresh pi session instead of resuming the latest workspace session.

On first launch, Catty writes `~/.catty/config.toml` from `docs/templates/config.toml`, creates an empty workspace QMD memory file and native pi workspace directories, prints the created paths, then exits. Fill out the config and restart Catty.

First-launch workspace files:

- `AGENTS.md`
- `MEMORY.qmd`
- `.gitignore`
- `jobs/`
- `skills/`
- `.pi/extensions/`

## Minimal required config

```toml
token = "your-discord-bot-token"
```

## Full config reference

```toml
token = "your-discord-bot-token"
verbose = false
# Use a unique port per named service running at the same time.
# port = 7990

[pi]
# workspace = "~/.catty/workspace"
# agentDir = "~/.pi/agent"
# provider = "openai-codex"
# model = "gpt-5.5"
# thinking = "medium"
# channelSessions = false

# Optional: share a separate session across every channel in one guild.
# Overrides channelSessions for that guild only.
# [pi.guilds."guild-id"]
# session = "guild"

[pi.apiKeys]
# openai = "optional-openai-api-key"
# ollama-cloud = "optional-ollama-cloud-key-if-your-models-json-provider-uses-this-name"

[auth]
# users = ["user-id"]

# [auth.guilds."guild-id"]
# users = ["guild-user-id"]
# roles = ["guild-role-id"]

# [auth.guilds."guild-id".channels."channel-id"]
# users = ["channel-user-id"]
# roles = ["channel-role-id"]

[responses]
# Default guild mode. DMs always use all.
# default = "all"
# prefix = "!catty"

# Guild channel overrides.
# [responses.channels]
# channel-id = "mention-or-reply"

# [responses.guilds."guild-id"]
# default = "mention-or-reply"

# [responses.guilds."guild-id".channels."channel-id"]
# mode = "mention-or-reply"

[dmLogs]
# Discord channel ID that receives allowed DM logs. Omit to disable.
# channelId = "log-channel-id"
# User IDs or DM channel IDs to skip, e.g. your own Discord user ID.
# ignoredIds = ["user-id-or-dm-channel-id"]

[jobs]
# Discover and run workspace jobs from workspace/jobs/<job-id>/. Default: true.
# enabled = true
# Seconds between scheduler scans. Default: 30.
# pollSeconds = 30
# Max stdout/stderr bytes captured per deterministic script. Default: 200000.
# maxOutputBytes = 200000
# What to do with one-off jobs after each run. Default: delete.
# oneOffCleanup = "delete" # or "archive" to move into jobs/_archive

[voice]
# transcribeProvider = "openrouter"
# speechProvider = "elevenlabs"
# listenTimeoutSeconds = 300

# DO NOT CHANGE THIS VALUE
version = 7
```

## Required fields

- `token`

`version` is Catty's config schema version. Do not edit it manually; Catty updates it when migrations run.

Legacy `[heartbeat]` config is still read only for one-time migration into `workspace/jobs/heartbeat/`. New configs should use workspace jobs instead.

Removed/non-configurable values:

- `discord.baseUrl` is not configurable. Carbon uses `http://localhost`.
- `discord.clientId` is not configurable. Catty fetches the app ID from Discord using the bot token.
- `discord.publicKey` is not configurable. Catty fetches the public key from Discord using the bot token.
- `discord.port` is not used. Use top-level `port` instead.
- `discord.deploySecret` is not used because the deploy route is disabled.
- `discord.totalShards` is not used because Catty uses Carbon's `GatewayPlugin`, not `ShardingPlugin`.

## Defaults

- Config path: `~/.catty/config.toml`
- Workspace: `~/.catty/workspace`
- Memory file: `~/.catty/workspace/MEMORY.qmd`
- Internal workspace state: `~/.catty/workspace/.internal/`
- Named config path: `~/.catty/NAME/config.toml`
- Named workspace: `~/.catty/NAME/workspace`
- If named agents exist and no unnamed root agent exists, running without `--name`/`--config` prints help instead of creating `~/.catty/config.toml`.
- Carbon base URL: `http://localhost`
- HTTP port: `7990`
- Response mode: `all`
- Prefix mode prefix: `!catty`
- Channel sessions: `false` (all Discord channels share one main pi session)
- Jobs enabled: `true`
- Jobs directory: `~/.catty/workspace/jobs/`
- Jobs poll interval: `30` seconds
- One-off job cleanup: `delete` (`archive` moves folders into `jobs/_archive/`)
- Jobs SQLite state: `~/.catty/workspace/.internal/jobs.sqlite`

## Providers

Primary expected providers:

- GPT subscription: run Catty's auth command for ChatGPT/Codex, then set `pi.provider = "openai-codex"` and `pi.model = "gpt-5.5"` if you want to pin it.
- GPT API key: set `pi.apiKeys.openai`, or use normal pi auth/env vars.
- Ollama Cloud: define the provider in pi `models.json`, then put its key under `pi.apiKeys` using that provider name.

### GPT subscription OAuth

Catty wraps pi's OAuth storage so users do not need to open pi.

```bash
catty auth
# or: catty login
```

From source:

```bash
bun run start -- auth
```

This uses OpenAI Codex device-code login. Catty opens the browser when it can, prints the code, waits for completion, and stores the OAuth credential in `~/.pi/agent/auth.json` by default. Use `catty auth status` to check login state and `catty auth logout` to remove it.

Catty will use that credential when either:

```toml
[pi]
provider = "openai-codex"
model = "gpt-5.5"
```

or when pi's normal settings select that provider/model.

For launchd/systemd, run `catty auth` as the same OS user that runs Catty. If you use a custom auth dir, set `pi.agentDir` in `~/.catty/config.toml` to that same pi agent dir.

## Auth

`auth.users` is the global user allowlist. It applies to DMs and to guilds that do not have a more specific `auth.guilds.{guildId}` override.

Guild auth is nested by guild ID. Users and roles can be allowed at the guild level or narrowed inside a guild channel or category. A configured guild overrides the global `auth.users` default for that guild.

Semantics:

- `auth.users` omitted: anyone may use the agent by default.
- `auth.users = []`: nobody may use the agent by default.
- `auth.users = ["id"]`: only listed users may use the agent by default.
- `auth.guilds` omitted or empty: guild messages follow `auth.users`.
- `auth.guilds.{guildId}` present: that guild uses its specific guild/channel rules instead of `auth.users`.
- missing guild IDs: guild messages follow `auth.users`.
- guild `users`/`roles` omitted: anyone in that guild passes the guild principal check.
- guild `users`/`roles` present: matching a listed user or listed role passes the guild principal check.
- guild `channels` and `categories` both omitted: any channel in that guild is allowed.
- either map present: access is restricted to matching channel or category entries; an empty map grants no access by itself.
- `channels.{channelId}` present: use that exact channel's rule, even if its category has a different rule. An explicit channel denial cannot fall back to category permission.
- otherwise, `categories.{categoryId}` present: channels in that category, including future channels, use its rule. Threads resolve through their parent channel to its category; category rules are not parent-channel rules.
- channel/category `users`/`roles` omitted: anyone passing the guild check passes that scope.
- channel/category `users`/`roles` present: matching a listed user or listed role passes that scope. Guild restrictions still apply.
- category membership is fetched fresh; missing/inaccessible channels, lookup failures and guild/type mismatches deny access. Explicit channel rules do not require category lookup. Listing a category ID under `channels` does not grant access to its children.

Empty `users` or `roles` arrays match nobody for that array. If both users and roles exist at the same scope, matching either one passes that scope.

For example, allow everyone in one ticket category and one separate giveaway channel, but nowhere else in this guild:

```toml
[auth.guilds."744282929684938844"]

[auth.guilds."744282929684938844".categories."1193319399428456660"]

[auth.guilds."744282929684938844".channels."1188919463836385381"]
```

To narrow the category to staff, add `roles = ["staff-role-id"]` under its category table. Authorization does not grant Discord channel visibility or send permissions. Response modes are unchanged: category authorization alone does not enable unmentioned messages; use existing response settings separately.

## Response modes

Response modes apply to guild messages. DMs always use `all`.

- `all`: respond to every allowed message.
- `mention-or-reply`: respond only if the bot is mentioned or the message replies to the bot.
- `prefix`: respond only when the message starts with the configured prefix.

Guild response mode precedence is:

1. `responses.guilds.{guildId}.channels.{channelId}` (string or `mode`)
2. `responses.channels.{channelId}` (string or `mode`)
3. `responses.guilds.{guildId}.default`
4. `responses.default`
5. `all`

In `mention-or-reply` mode, direct mention pings include the previous 10 channel messages as untrusted context when the previous channel message was not from Catty.

## Response delivery

Response eligibility (`mode`) and delivery are separate settings under `responses`. Delivery defaults to `queue`: each eligible message runs after the current work. To steer an active response instead:

```toml
[responses]
default = "mention-or-reply"
delivery = "queue"

[responses.channels."example-channel-id"]
mode = "all"
delivery = "steer"
```

Both settings independently follow the response scope precedence above. Guilds accept `delivery` alongside `default`; guild-channel objects accept it alongside `mode`. Existing string channel modes and `{mode}` objects still work. Missing delivery defaults to `queue`; an explicit invalid value selects `queue`, not inherited steering. DMs retain `all` response eligibility and can explicitly opt into delivery. Restart after configuration changes.

Only authenticated, response-eligible messages from the **same author, channel, guild and actual session** can steer an active chat. Other messages, idle/compacting sessions and non-chat work keep the ordinary queue. Pi receives input at its supported tool/turn boundary, without cancelling or undoing running tools. Rapid corrections use Pi's existing steering mode, not latest-message-only replacement. The original chat sends one final answer (or suppresses `NO_REPLY`), retaining all accepted files through continuations and final-send processing. Supported extension input transforms and handled inputs use Pi's semantics.

There is no automatic replay. After accepted input hooks and agent work settle, any still-pending SDK inputs are removed with Pi's public `clearQueue()` and reported as unprocessed. Resend needed messages from their original sources. This clears SDK steering/follow-up input, not Catty's external channel/job queue, so subsequent work can proceed. A Discord send failure is reported separately and does not rerun the model.

`/stop` closes admission and calls Pi's abort, but Pi input preflight has no cancellation signal: an already-accepted asynchronous hook can finish later and start a continuation. Catty waits for it before releasing files or replacing the session after compaction failure. Uncooperative hooks can delay completion. Offline real-SDK tests cover these boundaries; they are not live Discord/provider certification.

## Discord voice

Send a Discord voice message or upload an audio file for a text reply. These follow the usual text response rules and don't turn on live listening.

For a live conversation, give Catty **Connect**, **Speak** and **Send Messages** in the voice channel. Install FFmpeg with libopus for spoken replies (`brew install ffmpeg` on macOS). Without speech output, Catty replies in the voice channel's text chat.

### Start and stop listening

1. Join a voice channel and run `/join`, or ask Catty to join you. **Catty joins deafened**, including on autojoin. It doesn't capture participant audio or open a provider audio session.
2. Let everyone know before running `/listen`. You must be in the same voice channel and pass [authorization](#auth) in both the command channel and the voice channel. If you set `voiceUsers`, you must be on that list too. Catty posts its status in the voice channel's chat. Check it anytime with `/voice-status`.
3. Talk normally. You can interrupt a spoken reply. Catty uses the same pi session, memory and tools as the voice channel's text chat.
4. Run `/deafen` to stop capture, close provider audio sessions and stop playback without leaving. Listening also ends after `listenTimeoutSeconds` (default: 300 seconds from activation, even if people keep talking). Run `/listen` again to start another session. In the voice channel's chat, `/stop` also cancels the current pi turn.

Use `/leave` to disconnect. Catty stays in one channel across all servers and leaves when it's empty.

While listening, Catty sends authorized speech to your transcription provider. Transcripts enter pi history and can appear in verbose logs. Anyone in the channel can hear spoken replies. Jobs can check `getVoiceState` and use `speak` while listening. Neither a job nor a wake word can start listening.

### Configure voice

Add these settings to the matching sections in your config and restart Catty. This example uses OpenRouter Whisper for transcription and ElevenLabs for speech:

```toml
[pi.apiKeys]
openrouter = "your-openrouter-key"
elevenlabs = "your-elevenlabs-key"

[voice]
transcribeProvider = "openrouter"
transcribeModel = "openai/whisper-large-v3-turbo"
speechProvider = "elevenlabs"
speechModel = "eleven_v4"
voice = "your-elevenlabs-voice-id"
listenTimeoutSeconds = 300
wakeWords = ["catty", "hey catty"]
```

- To use one provider for both directions, set `provider` to `openrouter`, `elevenlabs` or `openai` and omit the two provider overrides. Omit model and voice settings for provider defaults. You can also use the provider's API key environment variable.
- For streaming transcription, use `elevenlabs/scribe-v3-live` with OpenRouter realtime access or `scribe_v3_live` with ElevenLabs. Attachments use Scribe v2 with either live model.
- With no transcription provider, Catty can use the selected, authenticated GPT-6.3 Astra model if its endpoint accepts audio. Otherwise voice is disabled. Set `enabled = false` under `[voice]` to disable voice explicitly.

### Choose who can speak and trigger autojoin

```toml
[responses]
voiceMode = "intelligent"
autoJoin = ["voice-channel-id"]
autoJoinUsers = ["your-user-id"]

[responses.guilds."guild-id".channels."voice-channel-id"]
voiceMode = "wake"
voiceUsers = ["your-user-id"]
```

Voice settings under `responses` follow the same [scope precedence](#response-modes) as text.

- `autoJoin` defaults to `false`. Set it to `true` for all channels or list channel IDs. Catty checks on startup and when users join. Autojoin never starts listening.
- `autoJoinUsers` restricts whose arrival triggers a join. `voiceUsers` restricts who can start listening and whose speech Catty processes. Omit either list for all authorized users, or set it to `[]` for nobody.
- `voiceMode` defaults to `intelligent`: Catty decides whether to reply. Use `always` to request a reply every turn or `wake` to require a wake word (default: `catty`). Wake mode transcribes authorized speech **before** checking the wake word.

## DM logs

Set `dmLogs.channelId` to copy allowed DM exchanges into a Discord channel.

```toml
[dmLogs]
channelId = "log-channel-id"
ignoredIds = ["your-user-id"]
```

Only DMs are logged. Guild messages are not logged here. `ignoredIds` may contain user IDs or DM channel IDs; matching DM exchanges are skipped entirely, including Catty's replies.

## Discord session grouping

By default, all Discord channels share one persistent main pi session and one queue. To allow different channels to run simultaneously, opt in to per-channel sessions:

```toml
[pi]
channelSessions = true
```

When enabled, each Discord channel gets its own persistent pi session under Catty's internal workspace state. Messages and reaction context from the same channel are still queued in order for that channel.

To share one isolated session across all channels in a particular server, add a guild override:

```toml
[pi.guilds."1565181505934725250"]
session = "guild"
```

This override takes precedence whether `pi.channelSessions` is `true`, `false`, or omitted. All accepted messages, reactions, component interactions, and `/stop` commands in that guild resolve to the same persistent session and queue, including threads and forum posts. Different guilds remain isolated and can run concurrently. Guild authorization and response/mention settings are unchanged; grouping does not make otherwise ignored messages eligible.

Unconfigured guilds and DMs retain the global `channelSessions` behavior. Live voice uses the voice channel's session. Scheduled jobs use their configured session. Guild sessions persist under `.internal/guild-sessions/<guild-id>/`; existing channel-session paths are unchanged. Enabling a guild override starts or resumes that guild's history; it does not merge old main/channel histories. Removing it restores the global routing without deleting stored histories. `--new` and automatic compaction-failure recovery also apply to guild sessions.

Inspect the guild session with `catty preview --guild GUILD_ID`, or `catty preview jade --guild GUILD_ID` for a named agent. Use this explicit guild form rather than passing a channel ID when grouping is enabled. Restart Catty after changing the config.

## Jobs

Catty discovers scheduled workspace jobs under:

```text
~/.catty/workspace/jobs/<job-id>/
```

Each job has `prompt.md`, `meta.toml`, and optional deterministic scripts. Jobs support repeating cron schedules, fixed intervals, and one-off `at` schedules. Pre-check scripts can return `{ "run": false }` to skip pi entirely before model usage. One-off jobs are cleaned up after each run: deleted by default, or archived under `jobs/_archive/` when `jobs.oneOffCleanup = "archive"`.

Global scheduler settings are optional:

```toml
[jobs]
# enabled = true
# pollSeconds = 30
# maxOutputBytes = 200000
# oneOffCleanup = "delete" # or "archive"
```

A small recurring job:

```toml
# ~/.catty/workspace/jobs/hourly-maintenance/meta.toml
enabled = true
session = "separate"
priority = "low"

[schedule]
type = "cron"
expr = "0 * * * *"
timezone = "America/New_York"
```

A one-off job:

```toml
# ~/.catty/workspace/jobs/domain-renewal/meta.toml
enabled = true
session = "separate"
priority = "low"

[schedule]
type = "at"
at = "2026-02-01T15:00:00-05:00"
```

See `docs/jobs.md` for the full `meta.toml` contract, deterministic script contracts, examples, troubleshooting, and heartbeat migration details.

## Legacy heartbeat migration

Legacy `[heartbeat]` config is no longer the runtime scheduler. On startup, if `[heartbeat].enabled = true` and the heartbeat file exists with content, Catty copies that content into `jobs/heartbeat/prompt.md`, writes an interval `meta.toml` matching `intervalMinutes`, leaves the original `HEARTBEAT.md` untouched, and records `.internal/heartbeat-job-migration.json` so it does not duplicate the job.

## Memory

Catty always uses one canonical memory file:

```text
~/.catty/workspace/MEMORY.qmd
```

Catty creates it automatically as an empty file when missing and loads it into pi as a native context file. There is no memory-path setting. Durable user context, preferences, reusable notes, and agent personality belong in `MEMORY.qmd`; workspace operating rules belong in `AGENTS.md`.

Catty also exposes a built-in `memory` tool backed by QMD (`@tobilu/qmd`). The tool indexes `MEMORY.qmd` into workspace `.internal/qmd.sqlite`, updates the QMD index before recall, and supports search, hybrid query, get, append, update, status, and embed actions. Catty predownloads the QMD query-expansion and embedding models at startup so the first Discord memory query does not block on model downloads.

On upgrade, Catty may stage root workspace Markdown files and migration artifacts under `_migrated/`, then queue a post-migration agent prompt in `.internal/post-migration-prompts.jsonl`. On the next startup phase Catty runs that prompt in a separate in-memory side session so durable memory is organized into clean `MEMORY.qmd` content without condensation or information loss.
