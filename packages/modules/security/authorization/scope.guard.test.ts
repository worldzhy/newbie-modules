import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExecutionContext } from "@nestjs/common";
import { ForbiddenException } from "@nestjs/common";
import type { Reflector } from "@nestjs/core";
import { IS_PUBLIC_KEY } from "../authentication/public/public.decorator";
import { OAUTH_ALLOWED_KEY, OAUTH_SCOPE_KEY, ScopeGuard } from "./scope.guard";

function buildGuard(metadata: { required?: string[]; allowed?: boolean; isPublic?: boolean }) {
  const reflector = {
    getAllAndOverride: (key: string) => {
      if (key === OAUTH_SCOPE_KEY) return metadata.required;
      if (key === OAUTH_ALLOWED_KEY) return metadata.allowed;
      if (key === IS_PUBLIC_KEY) return metadata.isPublic;
      return undefined;
    },
  } as unknown as Reflector;
  return new ScopeGuard(reflector);
}

function contextWithScope(oauthScope: string | null | undefined): ExecutionContext {
  return {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ user: { userId: "user-1", oauthScope } }) }),
  } as unknown as ExecutionContext;
}

test("public routes pass before reading an unauthenticated request user", async () => {
  const guard = buildGuard({ isPublic: true });
  const context = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({}) }),
  } as unknown as ExecutionContext;
  assert.equal(await guard.canActivate(context), true);
});

test("installation-token routes pass without a request user", async () => {
  const guard = buildGuard({});
  const context = {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ installation: { id: "installation-1" } }) }),
  } as unknown as ExecutionContext;
  assert.equal(await guard.canActivate(context), true);
});

test("web sessions pass without an OAuth scope declaration", async () => {
  const guard = buildGuard({});
  assert.equal(await guard.canActivate(contextWithScope(null)), true);
  assert.equal(await guard.canActivate(contextWithScope(undefined)), true);
});

test("OAuth sessions are denied by default on an unannotated route", async () => {
  const guard = buildGuard({});
  await assert.rejects(
    () => guard.canActivate(contextWithScope("account.read")),
    (error: unknown) =>
      error instanceof ForbiddenException && (error.getResponse() as { error: string }).error === "insufficient_scope",
  );
});

test("OAuth sessions pass when every required scope was granted", async () => {
  const guard = buildGuard({ required: ["account.read"] });
  assert.equal(await guard.canActivate(contextWithScope("openid account.read")), true);
});

test("OAuth sessions are rejected when a required scope is missing", async () => {
  const guard = buildGuard({ required: ["account.read", "account.write"] });
  await assert.rejects(
    () => guard.canActivate(contextWithScope("openid account.read")),
    (error: unknown) =>
      error instanceof ForbiddenException &&
      (error.getResponse() as { error_description: string }).error_description.includes("account.write"),
  );
});

test("an explicitly allowlisted OAuth protocol route passes without a business scope", async () => {
  const guard = buildGuard({ allowed: true });
  assert.equal(await guard.canActivate(contextWithScope("openid account.read")), true);
});
