import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import * as Lark from "@larksuiteoapi/node-sdk";
import { getErrorMessage } from "@devbie/newbie/utilities/error-message.util";
import type { LarkClient } from "./lark.client";
import type { LarkCardActionSocketEvent } from "./lark-types";
import { LarkService } from "./lark.service";

/** One app's long connection and the credential set it was opened with. */
interface SocketEntry {
  socket: Lark.WSClient;
  /** appId + appSecret fingerprint; a rotated secret must replace the socket. */
  signature: string;
}

/**
 * Lark WebSocket long connections, one per configured app.
 *
 * Receives `im.message.receive_v1` events and `card.action.trigger` callbacks
 * via the SDK and dispatches them through the owning client's
 * `dispatchMessage` / `dispatchCardAction` — the same paths webhook events take
 * — so message parsing, bot-mention detection, card handling and deduplication
 * stay in one place.
 *
 * The socket set follows the app registry: `LarkService.configure()` is the
 * single source of truth, and this service reconciles on every change (an
 * account added, re-credentialed or deleted).
 *
 * Lifecycle note: the SDK's `start()` resolves as soon as its own reconnect loop
 * is scheduled (it does not await `reConnect`), so a resolved `start()` says
 * nothing about the connection state. An entry therefore lives in the map until
 * this service closes it — on account removal, on credential rotation, or on
 * module destroy. The SDK owns reconnection from there.
 */
@Injectable()
export class LarkWebSocketService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LarkWebSocketService.name);
  private readonly sockets = new Map<string, SocketEntry>();

  constructor(private readonly larkService: LarkService) {}

  onModuleInit(): void {
    // Fires immediately with the current set, so a registry populated before
    // this provider initialised is still picked up.
    this.larkService.onClientsChanged((clients) => this.reconcile(clients));
  }

  onModuleDestroy(): void {
    for (const appId of [...this.sockets.keys()]) {
      this.close(appId, "module destroyed");
    }
    this.logger.log("Lark WebSocket clients stopped.");
  }

  /**
   * Align sockets with the registry: open the missing ones, replace sockets
   * whose credentials rotated, and drop sockets for apps that are gone.
   */
  private reconcile(clients: LarkClient[]): void {
    const wanted = new Map(clients.map((client) => [client.appId, client]));

    for (const [appId, entry] of this.sockets) {
      const client = wanted.get(appId);
      if (client && signatureOf(client) === entry.signature) continue;
      this.close(appId, client ? "credentials rotated" : "no longer configured");
    }

    for (const client of wanted.values()) {
      if (!this.sockets.has(client.appId)) this.connect(client);
    }
  }

  private connect(client: LarkClient): void {
    const { appId, appSecret } = client.credentials;
    if (!appId || !appSecret) {
      this.logger.warn(`Lark app ${appId} has no app secret; skipping its WebSocket client.`);
      return;
    }

    this.logger.log(`Initializing Lark WebSocket client for app ${appId}...`);
    const socket = new Lark.WSClient({ appId, appSecret, loggerLevel: Lark.LoggerLevel.info });
    this.sockets.set(appId, { socket, signature: signatureOf(client) });

    void socket
      .start({
        eventDispatcher: new Lark.EventDispatcher({}).register({
          "im.message.receive_v1": async (data) => {
            const message = data.message;
            if (!message) return;

            const chatType = message.chat_type || "";
            const msgType = message.message_type || "";
            const mentions = message.mentions || [];

            if (msgType !== "text" && msgType !== "post") {
              this.logger.debug(`[WebSocket] Ignored non-text message (type: ${msgType}): ${message.message_id}`);
              return;
            }

            const senderOpenId = data.sender?.sender_id?.open_id || "unknown";

            this.logger.log(
              `[WebSocket] Received message: ${message.message_id} from chat: ${message.chat_id} (app ${appId})`,
            );

            try {
              await client.dispatchMessage({
                chatId: message.chat_id,
                chatType,
                msgType,
                content: message.content,
                mentions,
                senderOpenId,
                parentMessageId: message.parent_id,
                messageId: message.message_id,
              });
            } catch (error) {
              this.logger.error(
                `[WebSocket] Error dispatching message ${message.message_id}: ${getErrorMessage(error)}`,
              );
            }
          },
          "card.action.trigger": async (data: LarkCardActionSocketEvent) => {
            this.logger.log(
              `[WebSocket] Card action: ${JSON.stringify({
                messageId: data.open_message_id || data.context?.open_message_id || data.message_id,
                operator: data.operator?.open_id,
                value: data.action?.value,
              })}`,
            );
            // Returning the result lets the WebSocket SDK deliver the toast in the
            // response frame (long-connection equivalent of the webhook HTTP
            // response body).
            return await client.dispatchCardAction({
              action: data.action ?? {},
              operatorOpenId: data.operator?.open_id,
              messageId: data.open_message_id || data.context?.open_message_id || data.message_id,
            });
          },
        }),
      })
      .then(() => {
        // Not a stop signal: the SDK resolves `start()` as soon as it has
        // scheduled its reconnect loop, so the socket stays registered.
        this.logger.log(`Lark WebSocket client for app ${appId} started.`);
      })
      .catch((error: unknown) => {
        // A rejected start means nothing was opened (bad credentials, invalid
        // app id): drop the entry so the next reconcile retries.
        this.logger.error(`Failed to start the Lark WebSocket client for app ${appId}: ${getErrorMessage(error)}`);
        if (this.sockets.get(appId)?.socket === socket) this.sockets.delete(appId);
      });
  }

  /** Close one app's socket. The SDK marks the client closed and stops its loops. */
  private close(appId: string, reason: string): void {
    const entry = this.sockets.get(appId);
    if (!entry) return;
    this.sockets.delete(appId);
    try {
      entry.socket.close({ force: true });
    } catch (error) {
      this.logger.warn(`Failed to close the Lark socket for app ${appId}: ${getErrorMessage(error)}`);
    }
    this.logger.log(`Closed the Lark WebSocket client for app ${appId} (${reason}).`);
  }
}

/** Credential fingerprint for socket reuse; never logged. */
function signatureOf(client: LarkClient): string {
  const { appId, appSecret } = client.credentials;
  return `${appId}\u0000${appSecret}`;
}
