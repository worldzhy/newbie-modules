import { test } from "node:test";
import assert from "node:assert/strict";
import { OidcUserinfoController } from "./oidc-userinfo.controller";
import type { Response } from "express";

/**
 * ADR-039 phase 2: /userinfo is gated by the openid scope and returns claims such as sub.
 * Instantiates the controller directly with a fake PrismaService and req.user, so the
 * test focuses on the controller's own logic.
 */

type FakeUser = {
  id: string;
  email: string | null;
  name: string | null;
  emails: Array<{ email: string; isVerified: boolean }>;
} | null;

function buildController(user: FakeUser) {
  const prisma = {
    user: {
      findUnique: async () => user,
    },
  };
  return new OidcUserinfoController(prisma as never);
}

const req = (userId: string, oauthScope?: string | null) => ({ user: { userId, oauthScope } }) as never;

async function captureJson<T>(invoke: (response: Response) => Promise<void>): Promise<T> {
  let body!: T;
  const response = {
    json(value: T): void {
      body = value;
    },
  };
  await invoke(response as unknown as Response);
  return body;
}

test("userinfo returns sub + claims for an openid oauth session", async () => {
  const controller = buildController({
    id: "user-1",
    email: "ada@example.com",
    name: "Ada",
    emails: [{ email: "ada@example.com", isVerified: true }],
  });
  const res = await captureJson((response) => controller.userinfo(req("user-1", "openid account.read"), response));
  assert.deepEqual(res, { sub: "user-1", email: "ada@example.com", email_verified: true, name: "Ada" });
});

test("userinfo reports an unverified UserEmail as email_verified=false", async () => {
  const controller = buildController({
    id: "user-1",
    email: "ada@example.com",
    name: null,
    emails: [{ email: "ada@example.com", isVerified: false }],
  });
  const res = await captureJson((response) => controller.userinfo(req("user-1", "openid"), response));
  assert.deepEqual(res, { sub: "user-1", email: "ada@example.com", email_verified: false });
});

test("userinfo rejects an oauth session lacking the openid scope", async () => {
  const controller = buildController({ id: "user-1", email: null, name: null, emails: [] });
  await assert.rejects(
    () => captureJson((response) => controller.userinfo(req("user-1", "account.read"), response)),
    (err: any) => err.getResponse?.().error === "insufficient_scope",
  );
});

test("userinfo allows a plain web session without an oauth scope", async () => {
  const controller = buildController({ id: "user-1", email: null, name: null, emails: [] });
  const res = await captureJson((response) => controller.userinfo(req("user-1"), response));
  assert.deepEqual(res, { sub: "user-1" });
});

test("userinfo fails when the user no longer exists", async () => {
  const controller = buildController(null);
  await assert.rejects(
    () => captureJson((response) => controller.userinfo(req("ghost", "openid"), response)),
    (err: any) => err.getResponse?.().error === "invalid_token",
  );
});
