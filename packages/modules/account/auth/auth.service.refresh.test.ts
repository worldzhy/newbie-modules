import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AuthService } from "./auth.service";
import { CookieName } from "../../security/cookie/cookie.service";

/**
 * ADR-084: `refreshAccessToken` must keep the short-lived `access_token`
 * cookie fresh, not only rotate the `refreshToken` cookie. The access cookie
 * is set once at login and never refreshed by the SPA's header-based token
 * exchange, so without this it expires after one access-token lifetime and a
 * later top-level browser navigation to `/oauth/authorize` carries no identity.
 */
function buildService() {
  const setCookies: string[] = [];
  const service = new AuthService(
    { getOrThrow: () => "https://nw.example.com" } as never, // config
    {} as never, // prisma
    {
      refresh: async () => ({ refreshToken: "rt", accessToken: "at" }),
    } as never, // sessionService
    {
      verifyUserAccessToken: () => ({ exp: 100, iat: 0, userId: "u", sid: 1 }),
      verifyUserRefreshToken: () => ({ exp: 200 }),
    } as never, // tokenService
    {
      generateForRefreshToken: () => ({ name: CookieName.REFRESH_TOKEN, value: "rt", options: {} }),
      generateForAccessToken: () => ({ name: CookieName.ACCESS_TOKEN, value: "at", options: {} }),
      set: (_res: unknown, cookie: { name: string }) => setCookies.push(cookie.name),
    } as never, // cookieService
    {} as never, // approvedSubnetService
    {} as never, // auditLogService
    {} as never, // geolocationService
    {} as never, // ses
    {} as never, // limitLoginByUserService
    {} as never, // twoFactorService
  );
  return { service, setCookies, response: {} as never };
}

void describe("AuthService.refreshAccessToken", () => {
  void it("rotates the refresh cookie and keeps the access_token cookie fresh", async () => {
    const { service, setCookies, response } = buildService();

    const result = await service.refreshAccessToken({ refreshToken: "rt", response });

    assert.deepEqual(setCookies, [CookieName.REFRESH_TOKEN, CookieName.ACCESS_TOKEN]);
    assert.equal(result.token, "at");
    assert.equal(result.tokenExpiresInSeconds, 100);
  });
});
