import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SlackClient } from "./slack.client";

/**
 * Factory for per-workspace Slack clients.
 *
 * A deployment may talk to several Slack workspaces, so the bot token is a
 * parameter, not configuration: the host owns where tokens live. The only
 * deployment-wide setting left is the optional API base URL used by
 * Slack-compatible gateways.
 */
@Injectable()
export class SlackService {
  constructor(private readonly configService: ConfigService) {}

  /** Build the client for one bot token. */
  createClient(token: string): SlackClient {
    const slackApiUrl = this.configService.get<string>("modules.slack.slackApiUrl");
    return new SlackClient({ token, slackApiUrl });
  }
}
