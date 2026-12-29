import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { UnauthorizedException } from "@nestjs/common";
import { PERMISSION_KEY } from "@modules/security/authorization/require-permission.decorator";
import { OWNER_KEY } from "@modules/security/authorization/require-owner.decorator";
import type { UserRequest } from "@modules/security/security.interface";
import { LicenseController } from "./license.controller";
import type { LicenseService } from "./license.service";

/**
 * Controller contract (ADR-103 D4): every route carries exactly one gate
 * (`@RequirePermission` for admin routes, `@RequireOwner` for self-service),
 * and a missing caller identity fails closed before the service is called.
 */

const ADMIN_ROUTES = [
  "listProducts",
  "createProduct",
  "getProduct",
  "updateProduct",
  "listLicenses",
  "createLicense",
  "getLicense",
  "updateLicense",
  "revokeLicense",
  "listDevices",
  "bindDevice",
  "getDevice",
  "revokeDevice",
  "issueToken",
] as const;

const SELF_ROUTES = ["listSelfLicenses", "issueSelfToken"] as const;

function buildController() {
  const calls: string[] = [];
  const service = new Proxy(
    {},
    {
      get: (_target, property: string) => {
        return async (...args: unknown[]) => {
          calls.push(`${property}:${JSON.stringify(args)}`);
          return { id: "result" };
        };
      },
    },
  ) as unknown as LicenseService;
  return { controller: new LicenseController(service), calls };
}

void describe("LicenseController", () => {
  void it("gates every admin route with a permission atom and every self route with ownership", () => {
    const prototype = LicenseController.prototype as unknown as Record<string, unknown>;
    const handlers = Object.getOwnPropertyNames(prototype).filter((name) => name !== "constructor");
    const gated = new Set<string>([...ADMIN_ROUTES, ...SELF_ROUTES]);
    assert.deepEqual([...gated].sort(), handlers.sort());

    for (const method of ADMIN_ROUTES) {
      const permission = Reflect.getMetadata(PERMISSION_KEY, prototype[method] as object) as
        { action: string; resource: string } | undefined;
      assert.ok(permission, `${method} must declare @RequirePermission`);
      assert.match(permission.action, /^(List|Get|Create|Update|Delete)$/);
      assert.match(permission.resource, /^License(Product|Device)?$/);
      assert.equal(
        Reflect.getMetadata(OWNER_KEY, prototype[method] as object),
        undefined,
        `${method} must not be owner-only`,
      );
    }

    for (const method of SELF_ROUTES) {
      assert.equal(
        Reflect.getMetadata(OWNER_KEY, prototype[method] as object),
        true,
        `${method} must require ownership`,
      );
      assert.equal(
        Reflect.getMetadata(PERMISSION_KEY, prototype[method] as object),
        undefined,
        `${method} must not require an admin atom`,
      );
    }
  });

  void it("fails closed with 401 when the resolved caller identity is missing", async () => {
    const { controller, calls } = buildController();
    const anonymous = {} as UserRequest;

    await assert.rejects(
      async () =>
        controller.createProduct(anonymous, {
          productKey: "example-product",
          displayName: "Example Product",
        }),
      UnauthorizedException,
    );
    await assert.rejects(
      async () =>
        controller.issueSelfToken(anonymous, {
          productKey: "example-product",
          fingerprint: "fingerprint-a",
        }),
      UnauthorizedException,
    );
    await assert.rejects(async () => controller.listSelfLicenses(anonymous), UnauthorizedException);
    await assert.rejects(async () => controller.revokeLicense(anonymous, "license-1"), UnauthorizedException);
    assert.deepEqual(calls, []);
  });

  void it("passes the resolved caller identity to the service as scope", async () => {
    const { controller, calls } = buildController();
    const request = { user: { userId: "user-1" } } as UserRequest;

    await controller.issueSelfToken(request, {
      productKey: "example-product",
      fingerprint: "fingerprint-a",
      label: "Laptop",
      term: "quarter",
    });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].startsWith("issueSelfToken:"));
    assert.ok(calls[0].includes('"ownerUserId":"user-1"'));
    assert.ok(calls[0].includes('"productKey":"example-product"'));
    assert.ok(calls[0].includes('"term":"quarter"'));
  });

  void it("scopes the self license list by the resolved caller identity", async () => {
    const { controller, calls } = buildController();
    const request = { user: { userId: "user-1" } } as UserRequest;

    await controller.listSelfLicenses(request);

    assert.equal(calls.length, 1);
    assert.equal(calls[0], 'listSelfLicenses:["user-1"]');
  });
});
