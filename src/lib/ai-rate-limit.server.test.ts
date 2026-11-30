import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc },
}));

const { consumeAiQuota, aiDailyLimit, AI_LIMIT_MESSAGE } = await import("./ai-rate-limit.server");

beforeEach(() => {
  mocks.rpc.mockReset();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("aiDailyLimit", () => {
  it("defaults to 25 and tolerates junk values", () => {
    expect(aiDailyLimit()).toBe(25);
    vi.stubEnv("AI_DAILY_LIMIT", "30");
    expect(aiDailyLimit()).toBe(30);
    vi.stubEnv("AI_DAILY_LIMIT", "puno");
    expect(aiDailyLimit()).toBe(25);
    vi.stubEnv("AI_DAILY_LIMIT", "-5");
    expect(aiDailyLimit()).toBe(25);
  });
});

describe("consumeAiQuota", () => {
  it("allows requests under the limit and blocks over it", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: 25, error: null });
    await expect(consumeAiQuota("u1")).resolves.toBe(true);
    mocks.rpc.mockResolvedValueOnce({ data: 26, error: null });
    await expect(consumeAiQuota("u1")).resolves.toBe(false);
    expect(mocks.rpc).toHaveBeenCalledWith("consume_ai_quota", { _user_id: "u1" });
  });

  it("is disabled with AI_DAILY_LIMIT=0 (no RPC call)", async () => {
    vi.stubEnv("AI_DAILY_LIMIT", "0");
    await expect(consumeAiQuota("u1")).resolves.toBe(true);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("fails open on RPC error or throw", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000" } });
    await expect(consumeAiQuota("u1")).resolves.toBe(true);
    mocks.rpc.mockRejectedValueOnce(new Error("mreža"));
    await expect(consumeAiQuota("u1")).resolves.toBe(true);
  });

  it("has a Croatian user-facing message", () => {
    expect(AI_LIMIT_MESSAGE).toMatch(/Dnevni broj AI unosa/);
  });
});
