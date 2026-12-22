import { timingSafeEqual } from "node:crypto";

import { ForbiddenException, Logger, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import * as Lark from "@larksuiteoapi/node-sdk";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import type { GetChatHistoryRequestDto, SendCardDto, SendTextDto, UpdateCardDto } from "./lark.dto";
import { decryptLarkEvent } from "./lark-event.util";
import { parseMessage, resolveSenderOpenId } from "./lark-message-parser";
import type {
  LarkCardAction,
  LarkCardActionEvent,
  LarkCardActionResult,
  LarkCredentials,
  LarkInboundCardAction,
  LarkInboundMessage,
  LarkMessage,
  LarkMessageEvent,
  LarkWebhookBody,
} from "./lark-types";

type ReceiveIdType = "open_id" | "user_id" | "union_id" | "email" | "chat_id";

/** A tenant contact user, flattened for the binding admin picker. */
export interface LarkDirectoryUser {
  openId: string;
  name: string;
  email: string | null;
}

interface MessageDispatchInput {
  chatId: string;
  chatType: string;
  msgType: string;
  content: string;
  mentions: LarkMessage["mentions"];
  senderOpenId: string;
  parentMessageId?: string;
  messageId: string;
}

/** Where a client delivers what it received; the registry supplies one set per app. */
export interface LarkClientHandlers {
  onMessage: (message: LarkInboundMessage) => Promise<void>;
  onCardAction: (event: LarkInboundCardAction) => Promise<LarkCardActionResult | void>;
}

/**
 * One Lark app: OpenAPI calls + inbound dispatch for a single credential set.
 *
 * REST calls go through the official SDK client, which owns tenant access
 * token acquisition, caching and refresh for this app. The webhook path and
 * the WebSocket path both funnel through `dispatchMessage`, so message parsing,
 * bot-mention detection and deduplication stay in one place (dedupe is keyed by
 * message id, so a redelivery on either path is a no-op).
 *
 * Per-app caches (contact directory, bot chat membership) live here rather
 * than in the registry: two apps have nothing to share.
 */
export class LarkClient {
  private readonly logger = new Logger(LarkClient.name);
  private readonly appCredentials: LarkCredentials;
  private readonly handlers: LarkClientHandlers;
  private clientInstance?: Lark.Client;

  private readonly processedEventIds = new Map<string, number>();
  private readonly EVENT_ID_TTL_MS = 5 * 60_000;
  /** One-shot guard for the missing-`botOpenId` warning. */
  private warnedMissingBotOpenId = false;

  // The full tenant contact traversal is several paginated calls and changes
  // rarely, so it is cached briefly for admin-page search sessions.
  private directoryCache: { users: LarkDirectoryUser[]; expiresAt: number } | null = null;
  private readonly DIRECTORY_CACHE_TTL_MS = 10 * 60_000;
  private directoryTraversalInFlight: Promise<LarkDirectoryUser[]> | null = null;

  // Chat ids the bot currently belongs to. Every history read is checked
  // against this set, so a caller holding "List LarkMessage" cannot pull
  // arbitrary tenant chats — only chats the bot itself was added to.
  private botChatsCache: { chatIds: Set<string>; expiresAt: number } | null = null;
  private readonly BOT_CHAT_CACHE_TTL_MS = 5 * 60_000;

  constructor(credentials: LarkCredentials, handlers: LarkClientHandlers) {
    this.appCredentials = credentials;
    this.handlers = handlers;
  }

  get appId(): string {
    return this.appCredentials.appId;
  }

  /** The credential set this client was built from (read-only; never log it). */
  get credentials(): Readonly<LarkCredentials> {
    return this.appCredentials;
  }

  /** Whether an incoming credential set is byte-identical to this client's. */
  hasCredentials(candidate: LarkCredentials): boolean {
    return (
      candidate.appId === this.appCredentials.appId &&
      candidate.appSecret === this.appCredentials.appSecret &&
      (candidate.botOpenId ?? "") === (this.appCredentials.botOpenId ?? "") &&
      (candidate.encryptKey ?? "") === (this.appCredentials.encryptKey ?? "") &&
      (candidate.verificationToken ?? "") === (this.appCredentials.verificationToken ?? "")
    );
  }

  /**
   * Whether this app's encrypt key opens the given ciphertext. Used by the
   * registry to route an encrypted callback that carries no app id.
   */
  canDecrypt(encrypt: string): boolean {
    if (!this.appCredentials.encryptKey) return false;
    try {
      decryptLarkEvent(this.appCredentials.encryptKey, encrypt);
      return true;
    } catch {
      return false;
    }
  }

  /** Constant-time match against this app's verification token. */
  matchesVerificationToken(token: string): boolean {
    const expected = this.appCredentials.verificationToken;
    return Boolean(expected) && tokensEqual(token, expected as string);
  }

  /**
   * Lazily constructed SDK client so a malformed credential only fails the
   * first API call, not application bootstrap.
   */
  private get client(): Lark.Client {
    if (!this.clientInstance) {
      if (!this.appCredentials.appId || !this.appCredentials.appSecret) {
        throw new Error("Lark App ID or Secret is missing from the app credentials");
      }
      this.clientInstance = new Lark.Client({
        appId: this.appCredentials.appId,
        appSecret: this.appCredentials.appSecret,
        loggerLevel: Lark.LoggerLevel.warn,
      });
    }
    return this.clientInstance;
  }

  async getChatHistory(dto: GetChatHistoryRequestDto) {
    try {
      // `chatId` comes from the request body, so it is only trustworthy after
      // proving the bot itself belongs to that chat. Membership is read from
      // the bot's own chat list (im.chat.list), never from user input.
      const botChatIds = await this.botChatIds();
      if (!botChatIds.has(dto.chatId)) {
        throw new ForbiddenException("The bot is not a member of the requested chat.");
      }

      const res = await this.client.im.message.list({
        params: {
          container_id_type: "chat",
          container_id: dto.chatId,
          ...(dto.startTime ? { start_time: dto.startTime } : {}),
          ...(dto.endTime ? { end_time: dto.endTime } : {}),
          ...(dto.pageToken ? { page_token: dto.pageToken } : {}),
          ...(dto.pageSize ? { page_size: dto.pageSize } : {}),
        },
      });

      if (res.code !== 0) {
        throw new Error(`Failed to get chat history: ${res.msg}`);
      }
      return res.data;
    } catch (error) {
      this.logger.error(`Error fetching chat history for app ${this.appId}: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * Main webhook entry point for this app.
   *
   * Source verification, one mechanism per callback kind:
   * - encrypted callbacks are authenticated by decryption — only holders of
   *   this app's encrypt key can produce valid ciphertext — so a verification
   *   token is not required for them;
   * - plain callbacks must carry the app's Verification Token (in the v2 event
   *   header or the root `token` field of legacy url_verification requests).
   *   Missing token configuration fails closed; a mismatching token is
   *   rejected.
   */
  async handleWebhook(body: LarkWebhookBody): Promise<unknown> {
    // 1. Encrypted event — decrypt and re-dispatch (the decrypted body has no
    //    `encrypt` field, so this cannot loop).
    if (body.encrypt) {
      const encryptKey = this.appCredentials.encryptKey;
      if (!encryptKey) {
        this.logger.error(
          `Received an encrypted Lark event for app ${this.appId} but no encrypt key is configured; event dropped.`,
        );
        return { code: 0, msg: "success" };
      }

      let decrypted: LarkWebhookBody;
      try {
        decrypted = decryptLarkEvent(encryptKey, body.encrypt) as LarkWebhookBody;
      } catch (error) {
        this.logger.error(`Failed to decrypt Lark webhook event for app ${this.appId}: ${getErrorMessage(error)}`);
        return { code: 0, msg: "success" };
      }
      // Successful decryption is the authentication: requiring the
      // verification token on top would make an encrypt-key-only app reject
      // every callback (Lark then retries forever).
      return this.processWebhook(decrypted);
    }

    // 2. Verification-token check for plain callbacks, aligned with the
    //    module-hub webhook standard: missing configuration fails closed and
    //    the comparison is constant-time (timingSafeEqual).
    const expectedToken = this.appCredentials.verificationToken;
    if (!expectedToken) {
      throw new ServiceUnavailableException(
        `Lark webhook for app ${this.appId} is not configured (no verification token); plain events are rejected.`,
      );
    }
    const providedToken = body.header?.token ?? body.token;
    if (!providedToken || !tokensEqual(providedToken, expectedToken)) {
      this.logger.warn(`Rejected a Lark webhook callback with an invalid verification token (app ${this.appId})`);
      throw new UnauthorizedException("Lark webhook verification token mismatch.");
    }

    return this.processWebhook(body);
  }

  /** Authenticated callback body: challenge, card action or message event. */
  private async processWebhook(body: LarkWebhookBody): Promise<unknown> {
    // 3. URL verification challenge (no event_id, never dedup).
    if (body.type === "url_verification" || body.header?.event_type === "url_verification") {
      this.logger.log(`Received URL verification challenge for app ${this.appId}`);
      return { challenge: body.challenge };
    }

    // 4. Card action (button click on an interactive card). Two envelope
    //    shapes exist: the legacy root-level `action`, and the v2
    //    `header.event_type = card.action.trigger` body. Both must reach the
    //    handler; dropping the v2 shape silently loses every button click on
    //    apps that use the newer schema.
    //    No dedup here: card callbacks carry only the card's open_message_id
    //    (identical across repeat clicks), so dedup would swallow legitimate
    //    repeat clicks that must reach the handler for the not-found toast.
    const cardAction = extractCardAction(body);
    if (cardAction) {
      return (await this.runCardAction(cardAction)) ?? { code: 0, msg: "success" };
    }

    // 5. Message event.
    if (body.header?.event_type === "im.message.receive_v1") {
      const event = body.event as LarkMessageEvent | undefined;
      const message = event?.message;
      if (!message) return { code: 0, msg: "success" };

      const chatId = message.chat_id;
      const msgType = message.msg_type || message.message_type || "";
      const chatType = message.chat_type || "";

      this.logger.log(`Received message event: ${message.message_id} from chat: ${chatId} (app ${this.appId})`);

      if (msgType !== "text" && msgType !== "post") {
        this.logger.debug(`Ignored non-text message (type: ${msgType}): ${message.message_id}`);
        return { code: 0, msg: "success" };
      }

      // A failing handler aborts the 2xx acknowledgement on purpose: the
      // dedupe entry is dropped by `dispatchMessage`, so Lark's redelivery
      // retries the message instead of losing it.
      await this.dispatchMessage({
        chatId,
        chatType,
        msgType,
        content: message.content,
        mentions: message.mentions,
        senderOpenId: resolveSenderOpenId(message, event?.sender),
        parentMessageId: message.parent_id,
        messageId: message.message_id,
      });
    }

    return { code: 0, msg: "success" };
  }

  /** Invoke the card-action handler; a failure is logged and acknowledged. */
  private async runCardAction(input: {
    action: LarkCardAction;
    openId?: string;
    openMessageId?: string;
  }): Promise<LarkCardActionResult | void> {
    this.logger.log(`Received card action trigger for app ${this.appId}`);
    try {
      return await this.handlers.onCardAction({
        appId: this.appId,
        action: input.action,
        openId: input.openId,
        openMessageId: input.openMessageId,
      });
    } catch (error) {
      this.logger.error(`Error processing card action: ${getErrorMessage(error)}`);
      return undefined;
    }
  }

  /**
   * Shared message dispatch for webhook and WebSocket paths. Deduplicates by
   * message id, parses the message, checks the bot mention in group chats, and
   * invokes the registered message handler with this app's id attached.
   *
   * Deduplication lives here rather than in the webhook handler so both
   * delivery paths share it: Lark redelivers on either path, and the message id
   * is the one identifier both payload shapes carry.
   */
  async dispatchMessage(input: MessageDispatchInput): Promise<void> {
    if (this.isDuplicateEvent(input.messageId)) {
      this.logger.debug(`Duplicate message event ignored: ${input.messageId}`);
      return;
    }

    const message: LarkMessage = {
      message_id: input.messageId,
      chat_id: input.chatId,
      chat_type: input.chatType,
      msg_type: input.msgType,
      message_type: input.msgType,
      content: input.content,
      parent_id: input.parentMessageId,
      mentions: input.mentions,
    };

    const parsed = parseMessage(message, this.appCredentials.botOpenId);

    // Only a p2p chat is exempt from the mention gate. Treating "anything that
    // is not p2p" as a group keeps an unknown or missing chat_type gated
    // instead of letting it through.
    if (input.chatType !== "p2p") {
      if (!this.appCredentials.botOpenId) this.warnMissingBotOpenId();
      if (!parsed.botMentioned) {
        this.logger.debug(`Ignored group message without bot mention: ${input.messageId}`);
        return;
      }
    }

    if (!parsed.text) {
      this.logger.debug(`Ignored empty message: ${input.messageId}`);
      return;
    }

    this.logger.debug(`Message content (cleaned) for ${input.messageId}: ${parsed.text}`);

    try {
      await this.handlers.onMessage({
        appId: this.appId,
        chatId: input.chatId,
        text: parsed.text,
        senderOpenId: input.senderOpenId,
        parentId: input.parentMessageId,
        messageId: input.messageId,
        chatType: input.chatType,
      });
    } catch (error) {
      // The handler did not consume the message, so release the dedupe entry:
      // a redelivery must be able to retry it instead of being dropped as a
      // duplicate. The caller sees the failure (webhook answers non-2xx).
      this.forgetEvent(input.messageId);
      throw error;
    }
  }

  /**
   * Without `botOpenId` the group mention gate cannot identify the bot: it
   * falls back to "a mention without a user id" (plus @all), which also matches
   * some non-bot mentions. Warn once per client so the misconfiguration is
   * discoverable instead of silently widening the gate.
   */
  private warnMissingBotOpenId(): void {
    if (this.warnedMissingBotOpenId) return;
    this.warnedMissingBotOpenId = true;
    this.logger.warn(
      `Lark app ${this.appId} has no botOpenId configured; group @-mention detection falls back to a heuristic. ` +
        "Set botOpenId to gate group traffic on mentions of the bot itself.",
    );
  }

  /**
   * Card action dispatch for the WebSocket long-connection path. The SDK
   * normalizes the payload differently than the webhook envelope, so this
   * adapter bridges the gap and funnels into the same registered handler.
   */
  async dispatchCardAction(input: {
    action: LarkCardAction;
    operatorOpenId?: string;
    messageId?: string;
  }): Promise<LarkCardActionResult | undefined> {
    // The WebSocket client base64-encodes a handler's return value into the
    // response frame, which is how Lark delivers the toast in
    // long-connection mode — so the result must propagate.
    try {
      const result = await this.handlers.onCardAction({
        appId: this.appId,
        action: input.action,
        openId: input.operatorOpenId,
        openMessageId: input.messageId,
      });
      return result ?? undefined;
    } catch (error) {
      this.logger.error(`Error processing card action: ${getErrorMessage(error)}`);
    }
    return undefined;
  }

  private isDuplicateEvent(id: string): boolean {
    if (!id) return false;
    const now = Date.now();
    this.cleanupExpiredEventIds(now);
    if (this.processedEventIds.has(id)) {
      this.processedEventIds.set(id, now);
      return true;
    }
    this.processedEventIds.set(id, now);
    return false;
  }

  /** Release a dedupe entry so a redelivery is processed again. */
  private forgetEvent(id: string): void {
    if (id) this.processedEventIds.delete(id);
  }

  private cleanupExpiredEventIds(now: number): void {
    for (const [id, timestamp] of this.processedEventIds) {
      if (now - timestamp > this.EVENT_ID_TTL_MS) {
        this.processedEventIds.delete(id);
      }
    }
  }

  async sendText(dto: SendTextDto) {
    try {
      const res = await this.client.im.message.create({
        params: {
          receive_id_type: (dto.receiveIdType || "chat_id") as ReceiveIdType,
        },
        data: {
          receive_id: dto.receiveId,
          msg_type: "text",
          content: JSON.stringify({ text: dto.text }),
        },
      });

      if (res.code !== 0) {
        throw new Error(`Failed to send text message: ${res.msg}`);
      }
      return res.data;
    } catch (error) {
      this.logger.error(`Error sending text message: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  async sendCard(dto: SendCardDto) {
    try {
      const res = await this.client.im.message.create({
        params: {
          receive_id_type: (dto.receiveIdType || "chat_id") as ReceiveIdType,
        },
        data: {
          receive_id: dto.receiveId,
          msg_type: "interactive",
          content: JSON.stringify(dto.card),
        },
      });

      if (res.code !== 0) {
        throw new Error(`Failed to send card message: ${res.msg}`);
      }
      return res.data;
    } catch (error) {
      this.logger.error(`Error sending card message: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * Update a previously sent interactive card in place (PATCH
   * /im/v1/messages/:message_id). Only cards sent by this bot can be updated.
   */
  async updateCard(dto: UpdateCardDto) {
    try {
      const res = await this.client.im.message.patch({
        path: { message_id: dto.messageId },
        data: {
          content: JSON.stringify(dto.card),
        },
      });

      if (res.code !== 0) {
        throw new Error(`Failed to update card message: ${res.msg}`);
      }
      return res.data;
    } catch (error) {
      this.logger.error(`Error updating card message: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  async getMessageContent(messageId: string) {
    try {
      const res = await this.client.im.message.get({
        path: { message_id: messageId },
      });

      if (res.code !== 0) {
        throw new Error(`Failed to get message content: ${res.msg}`);
      }
      return res.data?.items?.[0];
    } catch (error) {
      this.logger.error(`Error fetching message content for ID: ${messageId}: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  async getChatMembers(chatId: string) {
    const members: unknown[] = [];
    let pageToken: string | undefined;
    let hasMore = true;

    try {
      while (hasMore) {
        const res = await this.client.im.chatMembers.get({
          path: { chat_id: chatId },
          params: {
            member_id_type: "open_id",
            page_size: 100,
            ...(pageToken ? { page_token: pageToken } : {}),
          },
        });

        if (res.code !== 0) {
          throw new Error(`Failed to get chat members: ${res.msg}`);
        }

        members.push(...(res.data?.items ?? []));
        hasMore = res.data?.has_more ?? false;
        pageToken = res.data?.page_token;
      }
      return members;
    } catch (error) {
      this.logger.error(`Error fetching members for chat ID: ${chatId}: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * List the chats this app's bot is a member of (im.chat.list), paginating
   * through all pages. Hosts use this to offer pickable chats when managing
   * chat bindings, so a chat id is never hand-typed.
   */
  async listBotChats(): Promise<Array<{ chatId: string; name: string }>> {
    const chats: Array<{ chatId: string; name: string }> = [];
    let pageToken: string | undefined;
    let hasMore = true;

    try {
      while (hasMore) {
        const res = await this.client.im.chat.list({
          params: {
            page_size: 100,
            ...(pageToken ? { page_token: pageToken } : {}),
          },
        });

        if (res.code !== 0) {
          throw new Error(`Failed to list bot chats: ${res.msg}`);
        }

        for (const item of res.data?.items ?? []) {
          if (item.chat_id) {
            chats.push({ chatId: item.chat_id, name: item.name ?? "" });
          }
        }
        hasMore = res.data?.has_more ?? false;
        pageToken = res.data?.page_token;
      }
      return chats;
    } catch (error) {
      this.logger.error(`Error listing bot chats for app ${this.appId}: ${getErrorMessage(error)}`);
      throw error;
    }
  }

  /**
   * Chat ids the bot belongs to, cached briefly: history reads cost one chat
   * list traversal, not one API call per request. A newly added chat becomes
   * readable within the cache window; a removed one stays readable that long.
   */
  private async botChatIds(): Promise<Set<string>> {
    const now = Date.now();
    if (this.botChatsCache && this.botChatsCache.expiresAt > now) {
      return this.botChatsCache.chatIds;
    }
    const chats = await this.listBotChats();
    const chatIds = new Set(chats.map((chat) => chat.chatId));
    this.botChatsCache = { chatIds, expiresAt: now + this.BOT_CHAT_CACHE_TTL_MS };
    return chatIds;
  }

  /**
   * Search tenant contacts by display name or email for the user-binding
   * admin picker. Backed by a short-lived cache of the full contact
   * directory: the dedicated contact search endpoints require extra app
   * scopes, whereas department/user listing run on the base contact scopes.
   * Throws when the app lacks contact permissions; callers surface that as
   * an actionable admin error.
   */
  async searchDirectoryUsers(query: string, limit = 20): Promise<LarkDirectoryUser[]> {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    const users = await this.listDirectoryUsers();
    return users
      .filter(
        (user) =>
          user.name.toLowerCase().includes(normalized) ||
          (user.email !== null && user.email.toLowerCase().includes(normalized)),
      )
      .slice(0, limit);
  }

  /**
   * Whether an app-scoped open_id resolves to a real tenant contact. A
   * permission/configuration failure is surfaced (the admin must grant
   * contact scopes); only a genuine not-found resolves to false.
   */
  async directoryUserExists(openId: string): Promise<boolean> {
    try {
      const res = await this.client.contact.user.get({
        path: { user_id: openId },
        params: { user_id_type: "open_id" },
      } as never);
      return res.code === 0;
    } catch (error) {
      const larkCode = (error as { response?: { data?: { code?: number } } })?.response?.data?.code;
      if (larkCode === 99991672) {
        throw new Error(
          "Lark contact read permission is not granted for the app " +
            "(contact:contact:readonly_as_app or an equivalent contact scope).",
        );
      }
      this.logger.warn(`Failed to look up Lark user ${openId}: ${(error as Error)?.message}`);
      return false;
    }
  }

  /**
   * All tenant contact users (cached). Concurrent admin searches during one
   * traversal share the same in-flight promise.
   */
  async listDirectoryUsers(): Promise<LarkDirectoryUser[]> {
    const now = Date.now();
    if (this.directoryCache && this.directoryCache.expiresAt > now) {
      return this.directoryCache.users;
    }
    if (this.directoryTraversalInFlight) {
      return this.directoryTraversalInFlight;
    }
    this.directoryTraversalInFlight = this.traverseDirectoryUsers()
      .then((users) => {
        this.directoryCache = { users, expiresAt: Date.now() + this.DIRECTORY_CACHE_TTL_MS };
        return users;
      })
      .finally(() => {
        this.directoryTraversalInFlight = null;
      });
    return this.directoryTraversalInFlight;
  }

  /**
   * Walk the department tree from root ("0") and flatten every department's
   * users. Users appearing under multiple departments are deduplicated by
   * open_id.
   */
  private async traverseDirectoryUsers(): Promise<LarkDirectoryUser[]> {
    // The generated SDK request types drift across minor versions; the
    // contact v3 shapes here are stable, so cross that boundary loosely.
    const contact = this.client.contact as unknown as {
      department: {
        list: (req: { path: { department_id: string }; params: Record<string, unknown> }) => Promise<{
          code: number;
          msg?: string;
          data?: {
            has_more?: boolean;
            page_token?: string;
            items?: Array<{ open_department_id?: string }>;
          };
        }>;
      };
      user: {
        list: (req: { path: { department_id: string }; params: Record<string, unknown> }) => Promise<{
          code: number;
          msg?: string;
          data?: {
            has_more?: boolean;
            page_token?: string;
            items?: Array<{ open_id?: string; name?: string; email?: string; enterprise_email?: string }>;
          };
        }>;
      };
    };

    let departmentIds: Set<string>;
    try {
      departmentIds = await this.listContactDepartmentIds(contact);
    } catch (error) {
      throw new Error(this.describeContactError("list departments", error));
    }

    const byOpenId = new Map<string, LarkDirectoryUser>();
    for (const departmentId of departmentIds) {
      let userPageToken: string | undefined;
      do {
        let res;
        try {
          res = await contact.user.list({
            path: { department_id: departmentId },
            params: {
              department_id_type: "open_department_id",
              user_id_type: "open_id",
              page_size: 50,
              ...(userPageToken ? { page_token: userPageToken } : {}),
            },
          });
        } catch (error) {
          throw new Error(this.describeContactError(`list users for department ${departmentId}`, error));
        }
        if (res.code !== 0) {
          throw new Error(`Failed to list Lark users for department ${departmentId}: ${res.msg}`);
        }
        for (const item of res.data?.items ?? []) {
          if (!item.open_id) continue;
          byOpenId.set(item.open_id, {
            openId: item.open_id,
            name: item.name ?? "",
            email: item.email ?? item.enterprise_email ?? null,
          });
        }
        userPageToken = res.data?.has_more ? res.data?.page_token : undefined;
      } while (userPageToken);
    }
    this.logger.log(
      `Loaded ${byOpenId.size} Lark contact users across ${departmentIds.size} departments (app ${this.appId})`,
    );
    return [...byOpenId.values()];
  }

  /** All department ids under root ("0"), including the root itself. */
  private async listContactDepartmentIds(contact: {
    department: {
      list: (req: { path: { department_id: string }; params: Record<string, unknown> }) => Promise<{
        code: number;
        msg?: string;
        data?: {
          has_more?: boolean;
          page_token?: string;
          items?: Array<{ open_department_id?: string }>;
        };
      }>;
    };
  }): Promise<Set<string>> {
    const departmentIds = new Set<string>(["0"]);
    let pageToken: string | undefined;
    do {
      const res = await contact.department.list({
        path: { department_id: "0" },
        params: {
          department_id_type: "open_department_id",
          fetch_child: true,
          page_size: 50,
          ...(pageToken ? { page_token: pageToken } : {}),
        },
      });
      if (res.code !== 0) {
        throw new Error(`Failed to list Lark departments: ${res.msg}`);
      }
      for (const item of res.data?.items ?? []) {
        if (item.open_department_id) departmentIds.add(item.open_department_id);
      }
      pageToken = res.data?.has_more ? res.data?.page_token : undefined;
    } while (pageToken);
    return departmentIds;
  }

  /**
   * Extract the platform message from an SDK contact-API failure: the SDK
   * throws axios-style errors whose Lark code/msg live on response.data.
   */
  private describeContactError(action: string, error: unknown): string {
    const lark = (
      error as {
        response?: { data?: { code?: number; msg?: string } };
        code?: number;
        msg?: string;
      }
    )?.response?.data;
    const detail = lark?.msg ?? (error as Error)?.message ?? String(error);
    const scopeHint =
      lark?.code === 99991672 ? " The app needs contact read scopes granted in the Lark developer console." : "";
    return `Failed to ${action}: ${detail}.${scopeHint}`;
  }

  async addReaction(messageId: string, emojiType: string = "OK") {
    try {
      const res = await this.client.im.messageReaction.create({
        path: { message_id: messageId },
        data: {
          reaction_type: { emoji_type: emojiType },
        },
      });

      if (res.code !== 0) {
        this.logger.warn(`Failed to add reaction to message ${messageId}: ${res.msg}`);
      }
    } catch (error) {
      this.logger.warn(`Error adding reaction to message ${messageId}: ${(error as Error)?.message}`);
    }
  }
}

/**
 * Recognise a card action on either envelope shape: the legacy root-level
 * `action`, or the v2 `card.action.trigger` body where the clicker and card
 * message sit in `event.operator` / `event.context`.
 */
function extractCardAction(body: LarkWebhookBody):
  | {
      action: LarkCardAction;
      openId?: string;
      openMessageId?: string;
    }
  | undefined {
  if (body.header?.event_type === "card.action.trigger") {
    const event = body.event as LarkCardActionEvent | undefined;
    if (!event?.action) return undefined;
    return {
      action: event.action,
      openId: event.operator?.open_id,
      openMessageId: event.context?.open_message_id,
    };
  }
  if (body.action?.value) {
    return { action: body.action, openId: body.open_id, openMessageId: body.open_message_id };
  }
  return undefined;
}

/** Constant-time token comparison; false on length mismatch (timingSafeEqual throws). */
function tokensEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
