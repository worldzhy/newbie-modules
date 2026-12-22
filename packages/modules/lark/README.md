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
reconciles it against the registry: an account added at runtime connects, a
rotated app secret replaces the socket, and a removed account closes its socket.
The connection is opened for **every** configured app — there is no switch that
limits it to hosts that "only use long connections", because Lark asks you to
pick one subscription mode per app and the long connection is the mode that needs
no public URL.

## Credentials

`LarkCredentials` = `{ appId, appSecret, botOpenId?, encryptKey?,
verificationToken? }`. All three optional fields control one capability:

- `botOpenId` — exact bot recognition in group chats. Without it the mention gate
  falls back to the payload-shape heuristic (a bot mention carries no `user_id`)
  and the client warns once, because that fallback can also match an @-mention of
  someone else;
- `encryptKey` — opens encrypted callbacks. A callback that decrypts with this
  app's key is already authenticated, so no verification token is required for
  encrypted events even when the app has no token configured;
- `verificationToken` — validates plain (unencrypted) callbacks; absent fails
  closed.

The module reads **no** Lark configuration from the environment. Credential
storage, encryption and rotation belong to the host, which is also the only
place that knows what an "account" is.

## Endpoints

- `POST /lark/webhook` — one shared callback URL for every app; the body decides
  the app.
- `GET /lark/history?appId=…`, `POST /lark/send-text` — admin-facing calls that
  name the app explicitly, because several bots may be reachable at once.

  Both are authorized at platform scope (`LarkMessage:List` /
  `LarkMessage:Create`), and the app id must name an app registered in this
  deployment. There is no per-app grant: chat accounts are platform-level, so the
  host's operator role holds this surface as a whole (ADR-043), and the only
  enforced limits are "registered app" and "chat the bot belongs to".

## Operational notes

- Every app must point its event subscription at the same webhook URL. Routing
  uses `header.app_id` when Lark supplies it, decryptability for encrypted
  bodies, and otherwise a verification-token match — so tokens must be distinct:
  a token two apps accept makes the owner undecidable and the callback is
  dropped with an error naming both apps rather than delivered to the wrong one.
- Adding or removing an app is a registry `configure()` call — no restart is
  needed for HTTP paths; long connections are reconciled automatically.
- A redelivered message is deduplicated by message id inside `dispatchMessage`,
  so both the webhook and the long-connection path are covered. When the message
  handler fails, the dedupe entry is released and the webhook answers non-2xx, so
  Lark's retry actually reprocesses the message.
- The bot must be added to a chat before that chat appears in `listBotChats`
  and before history reads are allowed for it.
