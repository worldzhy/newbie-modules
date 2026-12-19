import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import { LarkClient } from "./lark.client";
import type {
  LarkCardActionResult,
  LarkCredentials,
  LarkInboundCardAction,
  LarkInboundMessage,
  LarkWebhookBody,
} from "./lark-types";

/**
 * Multi-app registry for the Lark integration.
 *
 * A deployment may connect several Lark apps (one per organisation), so the
 * module no longer owns a single credential set: the host pushes the account
 * list in with `configure()` and addresses one app at a time through
 * `getClient(appId)`. Credentials are never read from Nest config — the host
 * decides where they live (and how they are protected); this module only knows
 * how to turn one credential set into a working client.
 *
 * Inbound callbacks arrive on one shared URL, so `handleWebhook` resolves the
 * owning app before dispatching: by `header.app_id` when Lark supplies it, by
 * verification-token match otherwise, and by trial decryption for encrypted
 * payloads. Handlers registered here are app-agnostic; every inbound event
 * carries the `appId` it arrived on so the host can map it back to its account.
 */
@Injectable()
export class LarkService {
  private readonly logger = new Logger(LarkService.name);
  private readonly clients = new Map<string, LarkClient>();

  private messageHandler?: (message: LarkInboundMessage) => Promise<void>;
  private cardActionHandler?: (event: LarkInboundCardAction) => Promise<LarkCardActionResult | void>;

  private readonly clientsChangedListeners: Array<(clients: LarkClient[]) => void> = [];

  /**
   * Replace the configured app set. Clients whose credentials are unchanged are
   * reused (they carry caches and in-flight dedupe state); apps absent from the
   * argument are dropped. Safe to call on every account mutation.
   */
  configure(credentials: LarkCredentials[]): void {
    const next = new Map<string, LarkClient>();
    for (const candidate of credentials) {
      const existing = this.clients.get(candidate.appId);
      const client = existing && existing.hasCredentials(candidate) ? existing : this.buildClient(candidate);
      next.set(candidate.appId, client);
    }
    this.clients.clear();
    for (const [appId, client] of next) this.clients.set(appId, client);
    this.logger.log(`Lark app registry now holds ${this.clients.size} app(s): ${[...this.clients.keys()].join(", ")}`);
    const snapshot = this.listClients();
    for (const listener of this.clientsChangedListeners) {
      try {
        listener(snapshot);
      } catch (error) {
        this.logger.error(`Lark client-change listener failed: ${getErrorMessage(error)}`);
      }
    }
  }

  /** Clients currently configured, in registration order. */
  listClients(): LarkClient[] {
    return [...this.clients.values()];
  }

  /** The client for one app; callers address accounts by their Lark app id. */
  getClient(appId: string): LarkClient {
    const client = this.clients.get(appId);
    if (!client) {
      throw new NotFoundException(`No Lark app is configured with id ${appId}.`);
    }
    return client;
  }

  hasClient(appId: string): boolean {
    return this.clients.has(appId);
  }

  /**
   * Subscribe to app-set changes. The listener fires immediately with the
   * current set, so a late subscriber (e.g. the long-connection manager whose
   * own `onModuleInit` order is not guaranteed) never misses an earlier
   * `configure()`.
   */
  onClientsChanged(listener: (clients: LarkClient[]) => void): void {
    this.clientsChangedListeners.push(listener);
    listener(this.listClients());
  }

  /**
   * Register the single message handler. Last writer wins; every inbound
   * message carries its app id, so one handler serves all apps.
   */
  onMessageReceived(handler: (message: LarkInboundMessage) => Promise<void>): void {
    this.messageHandler = handler;
  }

  /**
   * Register the single card-action handler. Identity must only be taken from
   * the envelope, never from the button value.
   */
  onCardActionReceived(handler: (event: LarkInboundCardAction) => Promise<LarkCardActionResult | void>): void {
    this.cardActionHandler = handler;
  }

  /**
   * Shared webhook entry point. Resolves the owning app, then delegates: the
   * client performs its own token check, decryption, dedupe and dispatch.
   * An unroutable callback is acknowledged and dropped — Lark retries a
   * non-2xx response, which would only scale the noise.
   */
  async handleWebhook(body: LarkWebhookBody): Promise<unknown> {
    if (this.clients.size === 0) {
      this.logger.error("Received a Lark callback but no app is configured; event dropped.");
      return { code: 0, msg: "success" };
    }

    const client = body.encrypt ? this.clientForCiphertext(body.encrypt) : this.clientForPlainCallback(body);
    if (!client) {
      this.logger.error("Received a Lark callback that matches no configured app; event dropped.");
      return { code: 0, msg: "success" };
    }
    return client.handleWebhook(body);
  }

  private clientForCiphertext(encrypt: string): LarkClient | undefined {
    for (const client of this.clients.values()) {
      if (client.canDecrypt(encrypt)) return client;
    }
    return undefined;
  }

  private clientForPlainCallback(body: LarkWebhookBody): LarkClient | undefined {
    const appId = body.header?.app_id;
    if (appId) return this.clients.get(appId);

    const token = body.header?.token ?? body.token;
    if (token) {
      const matches = this.listClients().filter((client) => client.matchesVerificationToken(token));
      if (matches.length === 1) return matches[0];
      if (matches.length > 1) {
        // Every app shares one callback URL, so a token two apps accept makes
        // the owner undecidable. Picking the first match would attribute the
        // callback to an arbitrary app; drop it and name the offenders.
        this.logger.error(
          `Ambiguous Lark callback: ${matches.length} apps accept the same verification token ` +
            `(${matches.map((client) => client.appId).join(", ")}); event dropped. ` +
            "Give every app a distinct verification token, or keep header.app_id in the callback.",
        );
        return undefined;
      }
    }

    // Legacy `url_verification` requests carry no app id, and a single-app
    // deployment has no ambiguity to resolve; the client still verifies the
    // token itself before answering the challenge.
    if (this.clients.size === 1) return this.listClients()[0];
    return undefined;
  }

  private buildClient(credentials: LarkCredentials): LarkClient {
    return new LarkClient(credentials, {
      onMessage: (message) => this.messageHandler?.(message) ?? Promise.resolve(),
      onCardAction: (event) => this.cardActionHandler?.(event) ?? Promise.resolve(undefined),
    });
  }
}
