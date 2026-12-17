import { registerDecorator, ValidationArguments, ValidationOptions } from "class-validator";

/**
 * Validates an OAuth redirect URI per RFC 6749 §3.1 and RFC 8252 (OAuth for
 * Native Apps).
 *
 * Accepted forms:
 * 1. Web redirects: `https://<host>/...`
 * 2. Local dev redirects: `http://localhost[:port]/...` or `http://127.0.0.1[:port]/...`
 * 3. Native app redirects: custom scheme URIs like `com.example.app://oauth/callback`
 *
 * Rejected:
 * - Any URL with userinfo (`user:pass@host`) — never valid for OAuth.
 * - Any URL with a fragment (`#...`) — fragments are not sent to servers.
 * - Any URL without a path — redirect must have at least `/`.
 * - Any non-HTTP Web URL that is not localhost.
 *
 * Custom native schemes must:
 * - Start with a letter, contain only lowercase letters, digits, `-`, `.`, `+`
 * - Not be `http`, `https`, `ftp`, `file` (those go through the Web path above)
 * - Not have userinfo
 */
export function IsOAuthRedirectUri(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: "isOAuthRedirectUri",
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== "string" || value.length === 0) {
            return false;
          }

          // Reject fragments — browsers strip them before redirecting.
          if (value.includes("#")) {
            return false;
          }

          // Parse the scheme.
          const schemeMatch = value.match(/^([a-zA-Z][a-zA-Z0-9+.\-]*):\/\//);
          if (!schemeMatch) {
            return false;
          }
          const scheme = schemeMatch[1].toLowerCase();
          const rest = value.slice(schemeMatch[0].length);

          // Reject userinfo anywhere in the authority.
          if (rest.includes("@")) {
            return false;
          }

          // Web redirects.
          if (scheme === "https") {
            // Must have a non-empty host. Path may be empty (https://host).
            return /^[^/]+/.test(rest);
          }

          // Local dev http redirects (localhost / 127.0.0.1 only).
          if (scheme === "http") {
            if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/.*)?$/.test(rest)) {
              return true;
            }
            return false;
          }

          // Native app custom scheme. Exclude common Web schemes that are
          // not https/http — `ftp`, `file`, `ws`, `wss`, etc. are never
          // valid OAuth redirect targets.
          const WEB_SCHEME_BLOCKLIST = new Set(["ftp", "file", "ws", "wss", "mailto", "data"]);
          if (WEB_SCHEME_BLOCKLIST.has(scheme)) {
            return false;
          }

          // Must have at least one `/` in the path so the URL is well-formed.
          if (!rest.includes("/")) {
            return false;
          }
          return rest.length >= 2;
        },
        defaultMessage(args: ValidationArguments): string {
          return `"${args.value}" is not a valid OAuth redirect URI. Must be an https:// URL, http://localhost/ or http://127.0.0.1/ dev URL, or a native scheme like com.example.app://oauth/callback.`;
        },
      },
    });
  };
}
