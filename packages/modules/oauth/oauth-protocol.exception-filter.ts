import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from "@nestjs/common";
import type { Response } from "express";

/** Serialize only OAuth protocol errors, without the host business envelope. */
@Catch(HttpException)
export class OAuthProtocolExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const payload = exception.getResponse();
    const protocolError =
      typeof payload === "object" &&
      payload !== null &&
      "error" in payload &&
      "error_description" in payload &&
      typeof payload.error === "string" &&
      typeof payload.error_description === "string"
        ? { error: payload.error, error_description: payload.error_description }
        : {
            error: "invalid_request",
            error_description:
              typeof payload === "object" && payload !== null && "message" in payload
                ? Array.isArray(payload.message)
                  ? payload.message.join("; ")
                  : String(payload.message)
                : exception.message,
          };

    response.status(exception.getStatus()).set({ "Cache-Control": "no-store", Pragma: "no-cache" }).json(protocolError);
  }
}
