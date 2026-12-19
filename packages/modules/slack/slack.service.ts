import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { ChatPostMessageArguments, WebAPICallResult, WebClient } from "@slack/web-api";
import PQueue from "p-queue";
import pRetry from "p-retry";

/// Fixed delivery behaviour (ADR-033: a tuning knob nobody tuned stays code,
/// not environment surface). Rate-limit rejections are accepted silently and
/// failed sends are retried three times before being dropped.
const REJECT_RATE_LIMITED_CALLS = false;
const SEND_RETRIES = 3;

@Injectable()
export class SlackService {
  private config: {
    token: any;
    slackApiUrl: any;
  };
  private client: WebClient;
  private logger = new Logger(SlackService.name);
  private queue = new PQueue({ concurrency: 1 });

  constructor(private configService: ConfigService) {
    this.config = this.configService.getOrThrow("modules.slack");

    // The client is always constructed so an unconfigured deployment still
    // boots; an empty token surfaces as a Slack API error on first send
    // instead of a missing client.
    this.client = new WebClient(this.config.token, {
      slackApiUrl: this.config.slackApiUrl,
      rejectRateLimitedCalls: REJECT_RATE_LIMITED_CALLS,
    });
  }

  send(options: ChatPostMessageArguments) {
    this.queue
      .add(() =>
        pRetry(() => this.sendMessage(options), {
          retries: SEND_RETRIES,
          onFailedAttempt: (error) => {
            this.logger.error(
              `Message to ${options.channel} failed, retrying (${error.retriesLeft} attempts left)`,
              error.stack,
            );
          },
        }),
      )
      .then(() => {})
      .catch(() => {});
  }

  sendToChannel(channelName: string, text: string) {
    this.queue
      .add(() =>
        pRetry(() => this.sendMessageToChannel(channelName, text), {
          retries: SEND_RETRIES,
          onFailedAttempt: (error) => {
            this.logger.error(
              `Message to ${channelName} failed, retrying (${error.retriesLeft} attempts left)`,
              error.stack,
            );
          },
        }),
      )
      .then(() => {})
      .catch(() => {});
  }

  /**
   * Send one message and wait for the outcome. Unlike `send`, the caller gets
   * the API result and a rejected promise on failure instead of a swallowed
   * error.
   */
  async postMessage(options: ChatPostMessageArguments): Promise<WebAPICallResult> {
    const result = await this.client.chat.postMessage(options);
    if (!result.ok) {
      throw new Error(`Failed to send message to ${options.channel}: ${result.error ?? "unknown error"}`);
    }
    return result;
  }

  /** Channels the bot can see (archived channels excluded). */
  async listChannels(): Promise<Array<{ id: string; name: string }>> {
    const channels: Array<{ id: string; name: string }> = [];
    let cursor: string | undefined;
    do {
      const result = (await this.client.conversations.list({
        types: "public_channel,private_channel",
        limit: 200,
        ...(cursor ? { cursor } : {}),
      })) as WebAPICallResult & {
        /** Present on `ok: false` responses; the SDK type omits it. */
        error?: string;
        channels?: Array<{ id?: string; name?: string; is_archived?: boolean }>;
        response_metadata?: { next_cursor?: string };
      };
      if (!result.ok) {
        throw new Error(`Failed to list Slack channels: ${result.error ?? "unknown error"}`);
      }
      for (const channel of result.channels ?? []) {
        if (channel.id && !channel.is_archived) {
          channels.push({ id: channel.id, name: channel.name ?? channel.id });
        }
      }
      const next = result.response_metadata?.next_cursor;
      cursor = next ? next : undefined;
    } while (cursor);
    return channels;
  }

  /** Workspace members the bot can message; bots and deleted members excluded. */
  async listUsers(): Promise<Array<{ id: string; name: string; email: string | null }>> {
    const users: Array<{ id: string; name: string; email: string | null }> = [];
    let cursor: string | undefined;
    do {
      const result = (await this.client.users.list({
        limit: 200,
        ...(cursor ? { cursor } : {}),
      })) as WebAPICallResult & {
        /** Present on `ok: false` responses; the SDK type omits it. */
        error?: string;
        members?: Array<{
          id?: string;
          name?: string;
          real_name?: string;
          deleted?: boolean;
          is_bot?: boolean;
          profile?: { email?: string; display_name?: string; real_name?: string };
        }>;
        response_metadata?: { next_cursor?: string };
      };
      if (!result.ok) {
        throw new Error(`Failed to list Slack users: ${result.error ?? "unknown error"}`);
      }
      for (const member of result.members ?? []) {
        if (!member.id || member.deleted || member.is_bot) continue;
        users.push({
          id: member.id,
          name:
            member.profile?.real_name ?? member.real_name ?? member.profile?.display_name ?? member.name ?? member.id,
          email: member.profile?.email ?? null,
        });
      }
      const next = result.response_metadata?.next_cursor;
      cursor = next ? next : undefined;
    } while (cursor);
    return users;
  }

  /**
   * Search members by display name or email. The vendor query stays inside the
   * module (mirroring `LarkService.searchDirectoryUsers`) so a host only maps
   * the result to its own DTO instead of reimplementing the matching rule.
   */
  async searchUsers(query: string, limit = 20): Promise<Array<{ id: string; name: string; email: string | null }>> {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    const users = await this.listUsers();
    return users
      .filter(
        (user) =>
          user.name.toLowerCase().includes(normalized) ||
          (user.email !== null && user.email.toLowerCase().includes(normalized)),
      )
      .slice(0, limit);
  }

  private async sendMessageToChannel(channelName: string, text: string) {
    const conversations = (await this.client.conversations.list()) as WebAPICallResult & {
      channels: { name: string; id: string }[];
    };
    const channel = conversations.channels.find((channel) => channel.name === channelName);
    if (channel) {
      const options: ChatPostMessageArguments = { text, channel: channel.id };
      return this.client.chat.postMessage(options);
    } else {
      throw new NotFoundException("Your channel does not exist.");
    }
  }
  private async sendMessage(options: ChatPostMessageArguments) {
    return this.client.chat.postMessage(options);
  }
}
