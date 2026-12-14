import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  candidates: [] as { user_id: string; email: string; last_activity: string }[],
  notices: [] as { user_id: string; email: string; delete_after: string }[],
  rpcCalls: [] as { fn: string; args: Record<string, unknown> | undefined }[],
  noticeInserts: [] as Record<string, unknown>[],
  noticeDeletes: [] as string[],
  deletionRequestUpdates: [] as string[],
  authDeletes: [] as string[],
  purgeError: null as { code: string } | null,
  errors: [] as string[],
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (fn: string, args?: Record<string, unknown>) => {
      mocks.rpcCalls.push({ fn, args });
      if (fn === "inactive_account_candidates") {
        return { data: mocks.candidates, error: null };
      }
      if (fn === "purge_account_data") {
        return { data: null, error: mocks.purgeError };
      }
      throw new Error(`unexpected rpc ${fn}`);
    },
    from: (table: string) => {
      if (table === "inactive_account_notices") {
        return {
          select: async () => ({ data: mocks.notices, error: null }),
          insert: async (row: Record<string, unknown>) => {
            mocks.noticeInserts.push(row);
            return { error: null };
          },
          delete: () => ({
            eq: async (_col: string, userId: string) => {
              mocks.noticeDeletes.push(userId);
              return { error: null };
            },
          }),
        };
      }
      if (table === "account_deletion_requests") {
        return {
          update: () => ({
            eq: async (_col: string, userId: string) => {
              mocks.deletionRequestUpdates.push(userId);
              return { error: null };
            },
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    auth: {
      admin: {
        deleteUser: async (userId: string) => {
          mocks.authDeletes.push(userId);
          return { data: null, error: null };
        },
      },
    },
  },
}));

vi.mock("./observability.server", () => ({
  reportServerError: async (scope: string, message: string) => {
    mocks.errors.push(`${scope}:${message}`);
  },
}));

const { processInactiveAccounts, inactiveMonths } = await import("./inactive-accounts.server");

function iso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

beforeEach(() => {
  mocks.candidates = [];
  mocks.notices = [];
  mocks.rpcCalls = [];
  mocks.noticeInserts = [];
  mocks.noticeDeletes = [];
  mocks.deletionRequestUpdates = [];
  mocks.authDeletes = [];
  mocks.purgeError = null;
  mocks.errors = [];
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("inactiveMonths", () => {
  it("defaults to 12, honours the env override and 0 as off", () => {
    expect(inactiveMonths()).toBe(12);
    vi.stubEnv("INACTIVE_ACCOUNT_MONTHS", "6");
    expect(inactiveMonths()).toBe(6);
    vi.stubEnv("INACTIVE_ACCOUNT_MONTHS", "0");
    expect(inactiveMonths()).toBe(0);
    vi.stubEnv("INACTIVE_ACCOUNT_MONTHS", "nesto");
    expect(inactiveMonths()).toBe(12);
  });
});

describe("processInactiveAccounts", () => {
  it("does nothing when disabled via INACTIVE_ACCOUNT_MONTHS=0", async () => {
    vi.stubEnv("INACTIVE_ACCOUNT_MONTHS", "0");
    const result = await processInactiveAccounts();
    expect(result).toEqual({ candidates: 0, warned: 0, deleted: 0, cleared: 0, skipped: 0 });
    expect(mocks.rpcCalls).toHaveLength(0);
  });

  it("warns a fresh candidate: mail first, then the notice row", async () => {
    mocks.candidates = [{ user_id: "u1", email: "stari@example.com", last_activity: iso(-400) }];
    const result = await processInactiveAccounts();
    expect(result.warned).toBe(1);
    expect(result.candidates).toBe(1);
    const sent = (fetch as ReturnType<typeof vi.fn>).mock.calls[0]!;
    const body = JSON.parse((sent[1] as RequestInit).body as string);
    expect(body.to).toEqual(["stari@example.com"]);
    expect(body.subject).toContain("Želiš li zadržati svoj račun");
    expect(mocks.noticeInserts).toHaveLength(1);
    expect(mocks.noticeInserts[0]).toMatchObject({ user_id: "u1", email: "stari@example.com" });
    const deleteAfter = Date.parse(mocks.noticeInserts[0]!["delete_after"] as string);
    expect((deleteAfter - Date.now()) / 86_400_000).toBeGreaterThan(29.9);
  });

  it("does not record a notice when the warning mail fails", async () => {
    mocks.candidates = [{ user_id: "u1", email: "stari@example.com", last_activity: iso(-400) }];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("err", { status: 500 })),
    );
    const result = await processInactiveAccounts();
    expect(result.warned).toBe(0);
    expect(mocks.noticeInserts).toHaveLength(0);
    expect(mocks.errors.join()).toContain("WARNING_SEND_FAILED");
  });

  it("does not warn again while a notice exists", async () => {
    mocks.candidates = [{ user_id: "u1", email: "stari@example.com", last_activity: iso(-400) }];
    mocks.notices = [{ user_id: "u1", email: "stari@example.com", delete_after: iso(10) }];
    const result = await processInactiveAccounts();
    expect(result.warned).toBe(0);
    expect(mocks.noticeInserts).toHaveLength(0);
    expect(result.deleted).toBe(0);
  });

  it("clears the notice when the user became active again", async () => {
    mocks.notices = [{ user_id: "u1", email: "stari@example.com", delete_after: iso(-1) }];
    const result = await processInactiveAccounts();
    expect(result.cleared).toBe(1);
    expect(mocks.noticeDeletes).toEqual(["u1"]);
    expect(mocks.authDeletes).toHaveLength(0);
  });

  it("purges and deletes the account once the notice expires", async () => {
    mocks.candidates = [{ user_id: "u1", email: "stari@example.com", last_activity: iso(-400) }];
    mocks.notices = [{ user_id: "u1", email: "stari@example.com", delete_after: iso(-1) }];
    const result = await processInactiveAccounts();
    expect(result.deleted).toBe(1);
    const purge = mocks.rpcCalls.find((c) => c.fn === "purge_account_data");
    expect(purge?.args).toMatchObject({ _uid: "u1", _auto_transfer: true });
    expect(mocks.authDeletes).toEqual(["u1"]);
    expect(mocks.deletionRequestUpdates).toEqual(["u1"]);
  });

  it("skips (and reports) when the purge fails, e.g. owner without another adult", async () => {
    mocks.candidates = [{ user_id: "u1", email: "stari@example.com", last_activity: iso(-400) }];
    mocks.notices = [{ user_id: "u1", email: "stari@example.com", delete_after: iso(-1) }];
    mocks.purgeError = { code: "P0001" };
    const result = await processInactiveAccounts();
    expect(result.skipped).toBe(1);
    expect(result.deleted).toBe(0);
    expect(mocks.authDeletes).toHaveLength(0);
    expect(mocks.errors.join()).toContain("PURGE_FAILED");
  });
});
