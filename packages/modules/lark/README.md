# newbie.lark

Lark/Feishu vendor adapter. A deployment may connect **several Lark apps** (one
per organisation), so the module ships a credential registry plus a single-app
client instead of one deployment-wide client.

## Surface

`LarkService` (registry, injectable):

- `configure(credentials: LarkCredentials[])` — replace the configured app set.
  Clients whose credentials are unchanged are reused (they hold dedupe state and
  directory caches); apps absent from the argument are dropped. Call it whenever
  the host's account list changes.
- `getClient(appId)` — the `LarkClient` for one app; throws when the app is not
  configured.
- `listClients()` / `hasClient(appId)` / `onClientsChanged(listener)` — the
  second argument of `onClientsChanged` fires immediately with the current set,
  so late subscribers never miss an earlier `configure()`.
- `onMessageReceived(handler)` / `onCardActionReceived(handler)` — one handler
  for all apps; every inbound event carries the `appId` it arrived on.
- `handleWebhook(body)` — resolves the owning app (by `header.app_id`, else by
  verification-token match, else by trial decryption for encrypted payloads)
  and delegates. An unroutable callback is acknowledged and dropped.

`LarkClient` (one per app, obtained from the registry): every OpenAPI call the
host needs (`sendText`, `sendCard`, `updateCard`, `getMessageContent`,
`getChatHistory`, `getChatMembers`, `listBotChats`, `searchDirectoryUsers`,
`directoryUserExists`, `addReaction`), plus the inbound paths
(`handleWebhook`, `dispatchMessage`, `dispatchCardAction`). It owns the app's
tenant access token, the webhook event-id dedupe window, the contact-directory
cache and the bot-chat membership cache.

`LarkWebSocketService` keeps one long connection per configured app and
reconciles it against the registry, so a host that only uses webhooks never
opens a connection.

## Credentials

`LarkCredentials` = `{ appId, appSecret, botOpenId?, encryptKey?,
verificationToken? }`. All three optional fields control one capability:
bot-open-id drives group @-mention detection, encrypt key opens encrypted
callbacks, verification token validates plain callbacks (absent fails closed).

The module reads **no** Lark configuration from the environment. Credential
storage, encryption and rotation belong to the host, which is also the only
place that knows what an "account" is.

## Endpoints

- `POST /lark/webhook` — one shared callback URL for every app; the body decides
  the app.
- `GET /lark/history?appId=…`, `POST /lark/send-text` — admin-facing calls that
  name the app explicitly, because several bots may be reachable at once.

## Operational notes

- Every app must point its event subscription at the same webhook URL; routing
  works as long as the app's verification token (or encrypt key) is distinct.
- Adding or removing an app is a registry `configure()` call — no restart is
  needed for HTTP paths; long connections are reconciled automatically.
- The bot must be added to a chat before that chat appears in `listBotChats`
  and before history reads are allowed for it.
