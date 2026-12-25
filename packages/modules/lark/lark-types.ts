/**
 * Typed shapes for Lark/Feishu webhook events, card actions, and message
 * payloads. These replace the `any` types that previously flowed through
 * LarkService and LarkWebSocketService, giving downstream consumers (notably the
 * Copilot Lark transport) compile-time safety on webhook/card-action data.
 *
 * Reference: https://open.feishu.cn/document/server-docs/im-v1/message/events
 */

/** A Lark mention object as it appears inside a message event payload. */
export interface LarkMention {
  /** Placeholder key in the message text, e.g. `@_user_1`. */
  key?: string;
  /** The name shown to other users when this mention is rendered. */
  name?: string;
  id?: {
    open_id?: string;
    union_id?: string;
    /** Bot mentions lack a user_id; this is the basis for bot detection. */
    user_id?: string;
  };
}

/** Sender identity block embedded in every webhook/WebSocket message event. */
export interface LarkSender {
  sender_id: {
    open_id?: string;
    union_id?: string;
    user_id?: string;
  };
}

/** The message body of an `im.message.receive_v1` event. */
export interface LarkMessage {
  message_id: string;
  chat_id: string;
  /** "p2p" or "group". */
  chat_type?: string;
  /** "text", "post", "image", etc. */
  msg_type?: string;
  message_type?: string;
  /** Raw JSON string; structure depends on msg_type. */
  content: string;
  parent_id?: string;
  mentions?: LarkMention[];
  /** Fallback for SDK WebSocket payloads where the field is named differently. */
  sender?: LarkSender;
}

/** Full `im.message.receive_v1` webhook event. */
export interface LarkMessageEvent {
  message: LarkMessage;
  sender?: LarkSender;
}

/** Card action webhook payload (button click on an interactive card). */
export interface LarkCardAction {
  /** The value object attached to the clicked button. */
  value?: Record<string, string>;
  /** Other arbitrary fields the card may carry. */
  [key: string]: unknown;
}

/**
 * `card.action.trigger` event body (v2 schema). The clicker and the card
 * message live in the envelope (`operator` / `context`), never in the button
 * value.
 */
export interface LarkCardActionEvent {
  operator?: { open_id?: string };
  action?: LarkCardAction;
  context?: { open_message_id?: string; open_chat_id?: string };
  token?: string;
}

/**
 * `card.action.trigger` payload as delivered on the WebSocket long connection:
 * the SDK passes the raw event through, so root-level ids sit next to the v2
 * `context` block and some payloads carry `message_id` instead.
 */
export interface LarkCardActionSocketEvent extends LarkCardActionEvent {
  message_id?: string;
  open_message_id?: string;
}

/**
 * Callback metadata for a card action. Button `value` is card-author-controlled
 * and must never carry identity; these fields come from the webhook envelope.
 */
export interface LarkCardActionMeta {
  /** Real clicker, from the webhook body root (`body.open_id`). */
  openId?: string;
  /** Card message id (`body.open_message_id`); redelivery dedupe key. */
  openMessageId?: string;
}

/**
 * Optional structured result a card handler returns as the webhook response.
 * A void result makes LarkService answer with a plain success envelope.
 */
export interface LarkCardActionResult {
  toast?: {
    type: "success" | "error" | "info";
    content: string;
  };
  /**
   * Updated card content delivered atomically with the toast as part of the
   * callback response frame. Lark replaces the card immediately — no
   * separate PATCH /im/v1/messages/:message_id call, so the card can never
   * race the Lark platform's internal card refresh (which reverts a PATCH
   * to the original pending state).
   */
  card?: Record<string, unknown>;
}

/** Webhook header present on v2 event callbacks. */
export interface LarkWebhookHeader {
  event_id: string;
  token: string;
  create_time: string;
  event_type: string;
  tenant_key: string;
  app_id: string;
}

/** The full webhook body Lark posts to the callback URL. */
export interface LarkWebhookBody {
  schema?: string;
  header?: LarkWebhookHeader;
  /**
   * Message event body, or a `card.action.trigger` body for v2 card
   * callbacks; the header's `event_type` says which.
   */
  event?: LarkMessageEvent | LarkCardActionEvent;
  challenge?: string;
  type?: string;
  /** Root verification token on legacy (v1) url_verification requests. */
  token?: string;
  encrypt?: string;
  /**
   * Card action on the legacy callback shape (action at the root, no
   * `header.event_type`). Newer apps deliver {@link LarkCardActionEvent}.
   */
  action?: LarkCardAction;
  open_id?: string;
  user_id?: string;
  tenant_key?: string;
  open_message_id?: string;
}

/**
 * One Lark app's credential set. A deployment may connect several apps (one
 * per organisation), so credentials are supplied by the host per app instead
 * of being read from Nest config. Every field except the id/secret pair is
 * optional and controls one capability:
 * - `botOpenId` — exact bot recognition in group chats (without it the group
 *   @-mention gate falls back to a heuristic and logs a warning);
 * - `encryptKey` — encrypted callbacks (a decrypted callback is already
 *   authenticated by the key, so no token is required for it);
 * - `verificationToken` — plain callbacks (fails closed when absent).
 *
 * Encrypt key and verification token are independent: an app that only
 * configures the encrypt key keeps working, and an app that only configures the
 * token keeps working.
 */
export interface LarkCredentials {
  appId: string;
  appSecret: string;
  botOpenId?: string;
  encryptKey?: string;
  verificationToken?: string;
}

/**
 * One inbound message, tagged with the app it arrived on so the host can map
 * it back to the account that owns the credentials.
 */
export interface LarkInboundMessage {
  appId: string;
  chatId: string;
  text: string;
  senderOpenId?: string;
  parentId?: string;
  messageId?: string;
  /** "p2p" for a user's direct chat with the bot, "group" for a group chat. */
  chatType?: string;
}

/** One card action, tagged with the app it arrived on. */
export interface LarkInboundCardAction {
  appId: string;
  action: LarkCardAction;
  /** Real clicker, from the webhook envelope (never from the button value). */
  openId?: string;
  openMessageId?: string;
}

/** Result of parsing a Lark message into a clean text + mention metadata. */
export interface ParsedMessage {
  /** Cleaned text with @mention placeholders resolved to names. */
  text: string;
  /** Whether the bot itself was mentioned. */
  botMentioned: boolean;
  /** All mentions from the original payload. */
  mentions: LarkMention[];
}
