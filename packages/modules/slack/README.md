# newbie.slack

Slack vendor adapter: one globally provided `SlackService` wrapping `@slack/web-api`. It owns the Slack API surface (bot token, pagination, rate-limit posture, retries) so a host never talks to the Slack SDK directly.

## Surface

- `send(options)` — fire-and-forget post through a serialized queue with three retries; failures are logged and dropped. Use it for best-effort messages where the caller does not need the outcome.
- `postMessage(options)` — awaits the response and throws when Slack answers `ok: false`, so a caller that must record per-recipient success or failure can do so.
- `sendToChannel(channelName, text)` — resolves a channel by name, then posts.
- `listChannels()` — public and private channels the bot can see, paginated, archived ones excluded.
- `listUsers()` — workspace members the bot can message, paginated, bots and deleted members excluded.
- `searchUsers(query, limit = 20)` — members matched by display name or email; an empty query returns nothing.

## Configuration

`newbie.module.json` declares the config block and its environment keys:

| Key                 | Environment variable                         |
| ------------------- | -------------------------------------------- |
| `slack.token`       | `SLACK_TOKEN` (bot token)                    |
| `slack.slackApiUrl` | `SLACK_API_URL` (optional base URL override) |

The client is constructed even when the token is empty, so an unconfigured deployment still boots; the first send then fails with the Slack API's own error.

Required bot scopes depend on the surface a host uses: `chat:write` to send, `channels:read` for public channel listing, `groups:read` for private channels, `users:read` for the member directory. The bot must also be invited to every channel it should post in — Slack refuses per-channel writes otherwise.

Delivery behaviour is fixed in code (a tuning knob nobody tuned stays code, not environment surface): rate-limit rejections are not thrown back to the caller, and `send` retries three times before dropping a message.
