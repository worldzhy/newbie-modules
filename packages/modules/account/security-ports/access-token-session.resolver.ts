import { Injectable } from "@nestjs/common";
import { UserStatus } from "@generated/prisma/client";
import { PrismaService } from "@devbie/newbie/prisma/prisma.service";
import { NewbieException, NewbieExceptionType } from "@devbie/newbie/exceptions/newbie.exception";
import {
  AccessTokenSessionResolver,
  ResolvedAccessTokenSession,
} from "@modules/security/ports/access-token-session.resolver";
import { inactiveAccountError } from "@modules/account/auth/inactive-account";

/**
 * Account-side binding of security's AccessTokenSessionResolver port:
 * resolves the session id carried by an access token to its live session row
 * and enforces that the owning user is still active.
 */
@Injectable()
// eslint-disable-next-line @darraghor/nestjs-typed/injectable-should-be-provided -- bound via the ACCESS_TOKEN_SESSION_RESOLVER useClass provider
export class AccountAccessTokenSessionResolver implements AccessTokenSessionResolver {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(sessionId: number): Promise<ResolvedAccessTokenSession> {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: {
        id: true,
        oauthScope: true,
        oauthClientId: true,
        user: {
          select: {
            id: true,
            status: true,
            roles: { select: { role: { select: { name: true } } } },
          },
        },
      },
    });

    // The token verified, but its session row is gone: signed out, kicked, or
    // the owning account was deleted (sessions cascade). Nothing can bring this
    // credential back, so the client must sign in again.
    if (!session) {
      throw new NewbieException(NewbieExceptionType.Session_Revoked);
    }

    // Disabled/deleted users keep no valid access until re-enabled,
    // regardless of unexpired tokens issued earlier.
    if (session.user.status !== UserStatus.ACTIVE) {
      throw inactiveAccountError();
    }

    const roles = session.user.roles.map((ur) => ur.role.name);
    return {
      userId: session.user.id,
      sessionId: session.id,
      roles,
      oauthScope: session.oauthScope,
      oauthClientId: session.oauthClientId,
    };
  }
}
