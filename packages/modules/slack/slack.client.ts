import { ChatPostMessageArguments, WebAPICallResult, WebClient } from "@slack/web-api";

export interface SlackClientConfig {
  /** Bot token of one Slack workspace. */
  token: string;
  /** Optional base URL override for Slack-compatible gateways. */
  slackApiUrl?: string;
}

/**
 * Keep the SDK's default rate-limit behaviour (ADR-033: a tuning knob nobody
 * tuned stays code, not environment surface): a throttled call waits out
 * Slack's `Retry-After` and is retried by the SDK instead of throwing. Every
 * other failure reaches the caller as a thrown error with Slack's own text.
 */
const REJECT_RATE_LIMITED_CALLS = false;

/**
 * One Slack workspace's surface, built from one bot token.
 *
 * A deployment may talk to several workspaces, so the token is a constructor
 * argument rather than configuration: the host decides which token a given
 * operation uses. Every method either returns the Slack result or throws with
 * the platform's own error text — nothing here knows about the host.
 */
export class SlackClient {
  private readonly client: WebClient;

  constructor(config: SlackClientConfig) {
    if (!config.token) {
      throw new Error("A Slack bot token is required to create a client");
    }
    this.client = new WebClient(config.token, {
      slackApiUrl: config.slackApiUrl || undefined,
      rejectRateLimitedCalls: REJECT_RATE_LIMITED_CALLS,
    });
  }

  /**
   * Send one message and wait for the outcome. The caller gets the API result
   * and a rejected promise on failure instead of a swallowed error.
   */
  async postMessage(options: ChatPostMessageArguments): Promise<WebAPICallResult> {
    const result = await this.client.chat.postMessage(options);
    if (!result.ok) {
      throw new Error(`Failed to send message to ${options.channel}: ${result.error ?? "unknown error"}`);
    }
    return result;
  }

  /** Workspace identity behind the token; also validates the token. */
  async authTest(): Promise<{ teamId: string | null; teamName: string | null; botUserId: string | null }> {
    const result = (await this.client.auth.test()) as WebAPICallResult & {
      /** Present on `ok: false` responses; the SDK type omits it. */
      error?: string;
      team_id?: string;
      team?: string;
      user_id?: string;
    };
    if (!result.ok) {
      throw new Error(`Failed to read the Slack workspace identity: ${result.error ?? "unknown error"}`);
    }
    return {
      teamId: result.team_id ?? null,
      teamName: result.team ?? null,
      botUserId: result.user_id ?? null,
    };
  }

  /**
   * Which of the directory scopes this token lacks. `auth.test` answers for a
   * token that cannot read anything, so each scope is probed through the call it
   * guards instead of guessed from the token. `chat:write` has no read-only
   * probe and stays unchecked here. Any failure other than `missing_scope` is
   * thrown rather than reported: a revoked token or a transport error must not
   * read as a scope gap.
   */
  async checkScopes(): Promise<string[]> {
    const probes: Array<{ scope: string; call: () => Promise<WebAPICallResult> }> = [
      { scope: "channels:read", call: () => this.client.conversations.list({ types: "public_channel", limit: 1 }) },
      { scope: "groups:read", call: () => this.client.conversations.list({ types: "private_channel", limit: 1 }) },
      { scope: "users:read", call: () => this.client.users.list({ limit: 1 }) },
    ];
    const missing: string[] = [];
    for (const probe of probes) {
      const result = (await probe.call()) as WebAPICallResult & { error?: string };
      if (result.ok) continue;
      if (result.error !== "missing_scope") {
        throw new Error(`Failed to check the ${probe.scope} scope: ${result.error ?? "unknown error"}`);
      }
      missing.push(probe.scope);
    }
    return missing;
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
   * module (mirroring the Lark client's `searchDirectoryUsers`) so a host only
   * maps the result to its own DTO instead of reimplementing the matching rule.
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
}
