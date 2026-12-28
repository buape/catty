# Verification

## Commands

```bash
bun run typecheck
bun run lint
bun test
bun run build
bun run build:binary
bun run release
```

## Binary outputs

Produced in `dist/`:

- `catty`
- `catty-darwin-arm64`
- `catty-darwin-x64`
- `catty-linux-x64`
- `index.js`

## Whitelist dry-run

Expression checked:

```js
list === undefined ? true : list.includes(id)
list === undefined ? true : list.some((id) => ids.includes(id))
```

Observed:

```json
{
  "missing": true,
  "empty": false,
  "match": true,
  "miss": false,
  "roleMissing": true,
  "roleEmpty": false,
  "roleMatch": true,
  "roleMiss": false
}
```

Matches required semantics:

- missing whitelist: unrestricted
- empty whitelist: no one allowed
- non-empty whitelist: matching IDs only

## Response mode dry-run

Observed:

```json
{
  "defaultMode": "all",
  "channelOverride": "prefix"
}
```

Matches required behavior:

- default mode is `all`
- per-channel override wins
- implemented modes: `all`, `mention-or-reply`, `prefix`

## Discord voice checks

Use a private test channel with consenting participants. Set `voice.listenTimeoutSeconds = 30` and enable verbose logs **only in the test config**. Logs may contain transcripts.

1. Try `/join` and autojoin separately. Confirm the deafened icon and inactive status. Speaking must not start a capture, transcription request or provider socket.
2. Try `/listen` from outside the channel, with a denied account and with an account excluded by `voiceUsers`. Each attempt must leave Catty deafened.
3. As an authorized participant, run `/listen`. Check the channel notice and `/voice-status`. Ask about the current conversation and interrupt the reply. Check that the speaker's voice interrupts playback but speaker echo does not.
4. Run `/deafen` during speech. Repeat with the timeout, `/stop` in the voice chat, and `/leave`. Verify capture stops, pending audio requests are cancelled, realtime sockets close and no further speech reaches the provider. Check a fresh `/listen` works without replaying old audio.
5. Send an audio file and a Discord voice message while inactive. Both should get text replies without activating live capture.

## Session inspection

`src/agent.ts` creates one main Discord runtime pi session at startup. By default, the Carbon message listener reuses that `session` through one in-process queue.

When `[pi].channelSessions = true`, `src/agent.ts` lazily creates a persistent session and queue per Discord channel so different channels can run simultaneously. The default remains a single shared session.

Guild overrides (`[pi.guilds."guild-id"].session = "guild"`) take precedence over either global setting. Verify two channels/threads in the same configured guild share one queue/session, a second guild is isolated, DMs/unconfigured guilds keep the global behavior, and reactions, components, and `/stop` use the same routing. Rebooting resumes `.internal/guild-sessions/<guild-id>/`; no existing main/channel history is merged or deleted. `catty preview --guild GUILD_ID` selects that directory. Routing and reaction-listener regression tests run with `bun test src/sessions.test.ts src/listeners/reactions.test.ts`.

Scheduled jobs use a shared separate in-memory session by default unless a job sets `session = "main"`. `session = "main"` jobs enter the same main queue as Discord messages, usually with `priority = "low"`. Queued migration prompts run before the main session starts via `SessionManager.inMemory(workspace)`, then Catty reloads resources and creates the main session.

## Jobs smoke inspection

Expected smoke coverage for scheduler changes:

- migrated heartbeat: `migrateHeartbeatToJob` copies `HEARTBEAT.md` into `jobs/heartbeat/prompt.md`, writes matching interval `meta.toml`, and leaves the source file untouched.
- one-off `at`: a past `at` job runs once, stores `nextRunAt = null` in `.internal/jobs.sqlite`, then deletes the job folder by default or archives it with `jobs.oneOffCleanup = "archive"`.
- recurring/interval calculation: `computeNextRunAt` handles cron and interval schedules.
- pre-check skip: a check script printing `{ "run": false, "reason": "no unread emails" }` records a skipped run and does not request a pi runtime.
- context injection: a context script's stdout is wrapped in `<job_context ...>` inside the scheduled prompt.
- agent-run script guidance: action scripts are not declared in `meta.toml`; script instructions live in `prompt.md`, while the agent may use normal tools for work outside that guidance.

## KISS inspection

`src/index.ts` has:

- no standalone `type` declarations
- no standalone `interface` declarations
- no helper functions
- one Carbon listener class required by Carbon's listener API
- one necessary inline parameter type for Discord mention IDs

## Service inspection

- `services/com.catty.agent.plist` uses `ProgramArguments`, `WorkingDirectory`, `RunAtLoad`, `KeepAlive`, and log paths for macOS launchd.
- `services/catty.service` uses `WorkingDirectory`, `ExecStart`, and `Restart=on-failure` for Linux systemd.
- README documents both, with macOS first.
