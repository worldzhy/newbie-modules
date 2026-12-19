import { Injectable } from "@nestjs/common";
import { SlackClient } from "./slack.client";

/**
 * Factory for per-workspace Slack clients.
 *
 * A deployment may talk to several Slack workspaces, so the bot token is a
 * parameter, not configuration: the host owns where tokens live.
 *
 * There is no deployment-wide setting. The API base URL is not environment
 * surface (ADR-053): every deployment talks to Slack's own endpoint, so it
 * stays a code-level injection point (`SlackClientConfig.slackApiUrl`) for
 * tests, or for a gateway if one ever becomes real, instead of a key every
 * host would have to declare empty.
 */
@Injectable()
export class SlackService {
  /** Build the client for one bot token. */
  createClient(token: string): SlackClient {
    return new SlackClient({ token });
  }
}
