# newbie.slack

Slack vendor adapter: a factory for per-workspace clients over `@slack/web-api`.
A deployment may talk to several Slack workspaces (one per organisation), so the
bot token is a **parameter**, not configuration — the host owns token storage,
encryption and rotation.

## Surface

`SlackService.createClient(token)` → `SlackClient`:

- `postMessage(options)` — awaits the response and throws when Slack answers
  `ok: false`, so a caller that must record per-recipient success or failure can
  do so. There is no fire-and-forget variant: a push path that cannot report an
  outcome is the host's problem to solve, not the adapter's.
- `authTest()` — workspace identity (`teamId`, `teamName`, `botUserId`) behind
  the token; also serves as token validation.
- `listChannels()` — public and private channels the bot can see, paginated,
  archived ones excluded.
- `listUsers()` — workspace members the bot can message, paginated, bots and
  deleted members excluded.
- `searchUsers(query, limit = 20)` — members matched by display name or email;
  an empty query returns nothing.

## Configuration

`newbie.module.json` declares one optional deployment-wide key:

| Key                 | Environment variable                         |
| ------------------- | -------------------------------------------- |
| `slack.slackApiUrl` | `SLACK_API_URL` (optional base URL override) |

There is no token key: an unconfigured deployment simply has no clients, because
a client only exists once a caller supplies a token.

Required bot scopes depend on the surface a host uses: `chat:write` to send,
`channels:read` for public channel listing, `groups:read` for private channels,
`users:read` for the member directory. The bot must also be invited to every
channel it should post in — Slack refuses per-channel writes otherwise.

Rate-limit rejections are returned to the caller instead of being thrown, so a
rate-limited post surfaces as `ok: false` like any other failure. Retry policy
belongs to the caller that knows whether the message matters.
