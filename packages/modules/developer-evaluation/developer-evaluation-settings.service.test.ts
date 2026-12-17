import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DeveloperEvaluationSettingsService } from "./developer-evaluation-settings.service";

const now = new Date("2026-12-08T02:00:00.000Z");

function buildService() {
  const calls: unknown[] = [];
  const prisma = {
    developerEvaluationSettings: {
      upsert: async (input: { create: { cadence?: string }; update: { cadence?: string } }) => {
        calls.push(input);
        return { cadence: input.update.cadence ?? input.create.cadence ?? "MONTHLY" };
      },
    },
  };
  return {
    calls,
    service: new DeveloperEvaluationSettingsService(prisma as never, {} as never, {} as never),
  };
}

describe("DeveloperEvaluationSettingsService", () => {
  it("creates the singleton with MONTHLY by default", async () => {
    const { service, calls } = buildService();
    const settings = await service.getSettings(now);
    assert.equal(settings.cadence, "MONTHLY");
    assert.equal(settings.window.key, "2026-11");
    assert.deepEqual(calls[0], { where: { id: "default" }, create: { id: "default" }, update: {} });
  });

  it("updates only cadence and returns the corresponding fixed window", async () => {
    const { service, calls } = buildService();
    const settings = await service.updateSettings({ cadence: "WEEKLY" }, now);
    assert.equal(settings.cadence, "WEEKLY");
    assert.equal(settings.window.key, "2026-W49");
    assert.deepEqual(calls[0], {
      where: { id: "default" },
      create: { id: "default", cadence: "WEEKLY" },
      update: { cadence: "WEEKLY" },
    });
  });
});
