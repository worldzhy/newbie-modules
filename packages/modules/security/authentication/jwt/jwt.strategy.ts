import { Inject, Injectable, InternalServerErrorException } from "@nestjs/common";
import { Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PassportStrategy } from "@nestjs/passport";
import { ExtractJwt, Strategy } from "passport-jwt";
import { decode } from "jsonwebtoken";
import { Request } from "express";
import { NewbieException, NewbieExceptionType } from "@devbie/newbie/exceptions/newbie.exception";
import { AccessTokenKeyConfig, AccessTokenKeyring } from "../../token/access-token-keyring";
import { TokenSubject, WEB_ACCESS_TOKEN_AUDIENCE } from "../../token/token.constants";
import { ACCESS_TOKEN_SESSION_RESOLVER, AccessTokenSessionResolver } from "../../ports/access-token-session.resolver";

/**
 * Bearer extractor shared by the passport option and validate().
 *
 * Header (`Authorization: Bearer ...`) takes priority for SPA / API clients.
 * Cookie (`access_token`) is the fallback for browser-initiated OAuth flows
 * (RFC 6749 §3.1.2): when a 302 redirect carries the browser to
 * `/oauth/authorize`, the browser cannot attach an Authorization header, so
 * the access token must be readable from an HttpOnly cookie set at login.
 * The cookie is only read when the header is absent — existing callers that
 * send the header are unaffected.
 */
const extractBearerToken = (req: Request): string | null =>
  ExtractJwt.fromAuthHeaderAsBearerToken()(req) ?? (req.cookies?.["access_token"] as string | undefined) ?? null;

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, "jwt") {
  constructor(
    private readonly config: ConfigService,
    @Optional()
    @Inject(ACCESS_TOKEN_SESSION_RESOLVER)
    private readonly sessionResolver?: AccessTokenSessionResolver,
  ) {
    const tokenConfig = config.getOrThrow<{ userAccess: AccessTokenKeyConfig }>("modules.security.token");
    // Same key material the TokenService signs with: verification is by the
    // header `kid` against the published public keys, and only RS256 is
    // accepted. Loading it here also fails startup on unusable key material.
    const keyring = AccessTokenKeyring.load(tokenConfig.userAccess);

    super({
      jwtFromRequest: extractBearerToken,
      ignoreExpiration: false,
      passReqToCallback: true, // Pass request via the first parameter of validate
      algorithms: ["RS256"],
      // Key selection follows the token header so a rotation window (old kid
      // retired but still published) keeps verifying already-issued tokens.
      secretOrKeyProvider: (
        _request: Request,
        rawJwtToken: string,
        done: (err: Error | null, key?: string) => void,
      ) => {
        const header = decode(rawJwtToken, { complete: true })?.header as { kid?: unknown } | undefined;
        const kid = typeof header?.kid === "string" ? header.kid : undefined;
        // An empty key makes jsonwebtoken reject the token, which passport
        // reports as a failed authentication (401) instead of a server error.
        done(null, keyring.verificationKeyPem(kid) ?? "");
      },
      // Access tokens are the only subject accepted here. The subject check
      // keeps a refresh token (still HS256, signed with a shared secret) from
      // being replayed as a bearer credential even though both are JWTs.
      jsonWebTokenOptions: { subject: TokenSubject.USER_ACCESS_TOKEN },
    });
  }

  /**
   * Called by passport only after the signature, the expiry and the access-token
   * subject have all been verified, so this resolves the live session rather
   * than re-verifying the token.
   *
   * The token names its session through the `sid` claim, not through the token
   * string (devbie ADR-051): the same session keeps authenticating across
   * refreshes, and revoking the row revokes every token that names it.
   *
   * The live session/role lookup is delegated to the identity provider via
   * the AccessTokenSessionResolver port: security must not know session tables.
   */
  async validate(req: Request, payload: { userId?: string; sid?: number; aud?: string }) {
    // A request without a bearer token never reaches validate(): passport fails
    // it first and JwtAuthGuard reports that as Session_Missing (1105). An
    // empty extraction here therefore means the strategy and its extractor
    // disagree — a wiring bug, not a client error.
    const accessToken = extractBearerToken(req);
    if (!accessToken) {
      throw new InternalServerErrorException("JWT strategy ran without a bearer token");
    }

    if (!this.sessionResolver) {
      throw new InternalServerErrorException(
        "JWT authentication is active but no ACCESS_TOKEN_SESSION_RESOLVER is bound. Did the identity provider module load?",
      );
    }

    // Fail closed on a token that cannot name a session: tokens signed before
    // ADR-051 carry no `sid`, and passing an undefined id to the resolver would
    // drop the id filter on the query — an arbitrary session would match.
    const { sid } = payload;
    if (typeof sid !== "number" || !Number.isInteger(sid)) {
      throw new NewbieException(NewbieExceptionType.Session_Revoked);
    }

    const session = await this.sessionResolver.resolve(sid);

    // aud must be bound to the live session: first-party tokens accept only nw-web,
    // OAuth tokens only the client_id they were issued for. A missing or cross-client
    // audience is rejected as an invalid credential.
    const expectedAudience = session.oauthClientId ?? WEB_ACCESS_TOKEN_AUDIENCE;
    if (payload.aud !== expectedAudience) {
      throw new NewbieException(NewbieExceptionType.Session_Revoked);
    }

    // Unified request.user shape across every authenticated strategy:
    // { userId, sessionId, roles, oauthScope }. userId comes from the resolved
    // session row so the token payload cannot disagree with the stored identity.
    return {
      userId: session.userId,
      sessionId: session.sessionId,
      roles: session.roles,
      oauthScope: session.oauthScope ?? null,
    };
  }
}
