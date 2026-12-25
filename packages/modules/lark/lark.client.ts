import { ForbiddenException, Logger } from "@nestjs/common";
import * as Lark from "@larksuiteoapi/node-sdk";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import type { GetChatHistoryRequestDto, SendCardDto, SendTextDto, UpdateCardDto } from "./lark.dto";
import { decryptLarkEvent } from "./lark-event.util";
import { LarkDirectory, type LarkDirectoryUser } from "./lark-directory";
import { LarkInbound, tokensEqual, type LarkClientHandlers, type MessageDispatchInput } from "./lark-inbound";
import type { LarkCardAction, LarkCardActionResult, LarkCredentials, LarkWebhookBody } from "./lark-types";

export type { LarkDirectoryUser } from "./lark-directory";
export type { LarkClientHandlers, MessageDispatchInput } from "./lark-inbound";

type ReceiveIdType = "open_id" | "user_id" | "union_id" | "email" | "chat_id";

/**
 * One Lark app: OpenAPI calls + inbound dispatch for a single credential set.
 *
 * REST calls go through the official SDK client, which owns tenant access
 * token acquisition, caching and refresh for this app. Inbound delivery
 * (webhook verification, message dispatch, dedupe) is delegated to
 * {@link LarkInbound} and the contact directory to {@link LarkDirectory}; both
 * share this client's lazy SDK instance, so a malformed credential only fails
 * the first API call.
 *
 * Per-app caches (contact directory, bot chat membership) live here rather
 * than in the registry: two apps have nothing to share.
 */
export class LarkClient {
  private readonly logger = new Logger(LarkClient.name);
  private readonly appCredentials: LarkCredentials;
  private readonly inbound: LarkInbound;
  private readonly directory: LarkDirectory;
  private clientInstance?: Lark.Client;

  // Chat ids the bot currently belongs to. Every history read is checked
  // against this set, so a caller holding "List LarkMessage" cannot pull
  // arbitrary tenant chats — only chats the bot itself was added to.
  private botChatsCache: { chatIds: Set<string>; expiresAt: number } | null = null;
  private readonly BOT_CHAT_CACHE_TTL_MS = 5 * 60_000;

  constructor(credentials: LarkCredentials, handlers: LarkClientHandlers) {
    this.appCredentials = credentials;
    this.inbound = new LarkInbound(this.logger, credentials, handlers);
    this.directory = new LarkDirectory(credentials.appId, () => this.client, this.logger);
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

  /** Webhook entry point for this app; verification and dispatch live in {@link LarkInbound}. */
  async handleWebhook(body: LarkWebhookBody): Promise<unknown> {
    return this.inbound.handleWebhook(body);
  }

  /** Shared message dispatch for the webhook and WebSocket paths. */
  async dispatchMessage(input: MessageDispatchInput): Promise<void> {
    return this.inbound.dispatchMessage(input);
  }

  /** Card action dispatch for the WebSocket long-connection path. */
  async dispatchCardAction(input: {
    action: LarkCardAction;
    operatorOpenId?: string;
    messageId?: string;
  }): Promise<LarkCardActionResult | undefined> {
    return this.inbound.dispatchCardAction(input);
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

  /** Search tenant contacts by name or email; the directory cache lives in {@link LarkDirectory}. */
  async searchDirectoryUsers(query: string, limit = 20): Promise<LarkDirectoryUser[]> {
    return this.directory.searchDirectoryUsers(query, limit);
  }

  /** Whether an app-scoped open_id resolves to a real tenant contact. */
  async directoryUserExists(openId: string): Promise<boolean> {
    return this.directory.directoryUserExists(openId);
  }

  /** All tenant contact users (cached). */
  async listDirectoryUsers(): Promise<LarkDirectoryUser[]> {
    return this.directory.listDirectoryUsers();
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
