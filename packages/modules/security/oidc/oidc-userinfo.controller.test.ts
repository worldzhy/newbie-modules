import { test } from "node:test";
import assert from "node:assert/strict";
import { OidcUserinfoController } from "./oidc-userinfo.controller";

/**
 * ADR-039 阶段 2：/userinfo 受 openid scope 约束，并返回 sub 等 claims。
 * 直接实例化控制器 + 伪造 PrismaService 与 req.user，聚焦控制器自身逻辑。
 */

type FakeUser = { id: string; email: string | null; name: string | null } | null;

function buildController(user: FakeUser) {
  const prisma = {
    user: {
      findUnique: async () => user,
    },
  };
  return new OidcUserinfoController(prisma as never);
}

const req = (userId: string, oauthScope?: string | null) => ({ user: { userId, oauthScope } }) as never;

test("userinfo returns sub + claims for an openid oauth session", async () => {
  const controller = buildController({ id: "user-1", email: "ada@example.com", name: "Ada" });
  const res = await controller.userinfo(req("user-1", "openid account.read"));
  assert.deepEqual(res, { sub: "user-1", email: "ada@example.com", name: "Ada" });
});

test("userinfo rejects an oauth session lacking the openid scope", async () => {
  const controller = buildController({ id: "user-1", email: null, name: null });
  await assert.rejects(
    () => controller.userinfo(req("user-1", "account.read")),
    (err: any) => err.getResponse?.().error === "insufficient_scope",
  );
});

test("userinfo allows a plain web session without an oauth scope", async () => {
  const controller = buildController({ id: "user-1", email: null, name: null });
  const res = await controller.userinfo(req("user-1"));
  assert.deepEqual(res, { sub: "user-1" });
});

test("userinfo fails when the user no longer exists", async () => {
  const controller = buildController(null);
  await assert.rejects(
    () => controller.userinfo(req("ghost", "openid")),
    (err: any) => err.getResponse?.().error === "invalid_token",
  );
});
