import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../authentication/public/public.decorator";
import type { UserRequest } from "../security.interface";

export const OAUTH_SCOPE_KEY = "oauth-scope";
export const OAUTH_ALLOWED_KEY = "oauth-allowed";

/**
 * Explicitly allow OAuth sessions to reach protocol endpoints without a
 * business scope. Only for endpoints that carry their own OAuth semantics,
 * such as /userinfo and /oauth/revoke.
 */
export const AllowOAuth = () => SetMetadata(OAUTH_ALLOWED_KEY, true);

/**
 * Marks a route as requiring an OAuth scope.
 *
 * Web-UI sessions (oauthScope === null) always pass: this guard only restricts
 * sessions minted by the OAuth authorize flow. When the caller is an OAuth
 * client, the granted scope string must include every listed scope token.
 *
 * Scope tokens are space-separated in the grant (RFC 6749 §3.3). A route that
 * declares @RequireScope("resource:read") passes when oauthScope contains
 * "resource:read" anywhere in its token list.
 */
export const RequireScope = (...scopes: string[]) => SetMetadata(OAUTH_SCOPE_KEY, scopes);

@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<UserRequest>();
    const user = req.user;

    // Installation-token routes authenticate req.installation instead of req.user.
    if (!user) return true;

    // Web sessions are not OAuth clients and are not scope-limited.
    if (user.oauthScope === null || user.oauthScope === undefined) {
      return true;
    }

    const allowed = this.reflector.getAllAndOverride<boolean>(OAUTH_ALLOWED_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (allowed) {
      return true;
    }

    const required = this.reflector.getAllAndOverride<string[]>(OAUTH_SCOPE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    // OAuth sessions deny by default: a business route that declares no scope must not
    // implicitly inherit the user's full rights.
    if (!required || required.length === 0) {
      throw new ForbiddenException({
        error: "insufficient_scope",
        error_description: "this route does not allow OAuth access tokens",
      });
    }

    const granted = new Set(user.oauthScope.split(/\s+/).filter(Boolean));
    const missing = required.filter((s) => !granted.has(s));
    if (missing.length > 0) {
      throw new ForbiddenException({
        error: "insufficient_scope",
        error_description: `OAuth scope missing: ${missing.join(", ")}`,
      });
    }
    return true;
  }
}
