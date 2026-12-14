import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: null as Record<string, unknown> | null,
  families: [] as { id: string }[],
  familiesCutoff: "",
  sentRows: [] as { family_id: string }[],
  subRows: [] as { family_id: string }[],
  owners: {} as Record<string, string | null>,
  emails: {} as Record<string, string | null>,
  inserts: [] as Record<string, unknown>[],
  insertError: null as { code: string } | null,
  deletes: [] as string[],
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "billing_settings") {
        return {
          select: () => ({
            limit: () => ({
              maybeSingle: async () => ({ data: mocks.settings, error: null }),
            }),
          }),
        };
      }
      if (table === "families") {
        return {
          select: () => ({
            gt: (_col: string, cutoff: string) => {
              mocks.familiesCutoff = cutoff;
              return { limit: async () => ({ data: mocks.families, error: null }) };
            },
          }),
        };
      }
      if (table === "lifecycle_emails") {
        return {
          select: () => ({
            eq: () => ({
              in: async () => ({ data: mocks.sentRows, error: null }),
            }),
          }),
          insert: async (row: Record<string, unknown>) => {
            if (mocks.insertError) return { error: mocks.insertError };
            mocks.inserts.push(row);
            return { error: null };
          },
          delete: () => ({
            eq: () => ({
              eq: async () => {
                mocks.deletes.push("deleted");
                return { error: null };
              },
            }),
          }),
        };
      }
      if (table === "family_subscriptions") {
        return {
          select: () => ({
            in: async () => ({ data: mocks.subRows, error: null }),
          }),
        };
      }
      if (table === "family_users") {
        return {
          select: () => ({
            eq: (_col: string, familyId: string) => ({
              eq: () => ({
                maybeSingle: async () => ({
                  data: mocks.owners[familyId] ? { user_id: mocks.owners[familyId] } : null,
                  error: null,
                }),
              }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
    auth: {
      admin: {
        getUserById: async (userId: string) => ({
          data: { user: mocks.emails[userId] ? { email: mocks.emails[userId] } : null },
          error: null,
        }),
      },
    },
  },
}));

import { processLifecycleEmails } from "./lifecycle-emails.server";

const ENFORCED_AT = new Date(Date.now() - 86_400_000).toISOString();

function liveSettings(): Record<string, unknown> {
  return {
    enforced: true,
    enforced_at: ENFORCED_AT,
    trial_days: 14,
    referral_reward_cents: 100,
  };
}

describe("processLifecycleEmails", () => {
  beforeEach(() => {
    process.env["RESEND_API_KEY"] = "re_test";
    mocks.settings = liveSettings();
    mocks.families = [];
    mocks.familiesCutoff = "";
    mocks.sentRows = [];
    mocks.subRows = [];
    mocks.owners = {};
    mocks.emails = {};
    mocks.inserts = [];
    mocks.insertError = null;
    mocks.deletes = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env["RESEND_API_KEY"];
  });

  it("does nothing without RESEND_API_KEY", async () => {
    delete process.env["RESEND_API_KEY"];
    const result = await processLifecycleEmails();
    expect(result.trialWelcomesSent).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does nothing while billing is not enforced", async () => {
    mocks.settings = { ...liveSettings(), enforced: false };
    mocks.families = [{ id: "fam-1" }];
    const result = await processLifecycleEmails();
    expect(result.trialWelcomesSent).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does nothing when trial is disabled", async () => {
    mocks.settings = { ...liveSettings(), trial_days: 0 };
    mocks.families = [{ id: "fam-1" }];
    const result = await processLifecycleEmails();
    expect(result.trialWelcomesSent).toBe(0);
  });

  it("sends the welcome to the family owner and records the claim first", async () => {
    mocks.families = [{ id: "fam-1" }];
    mocks.owners["fam-1"] = "user-1";
    mocks.emails["user-1"] = "vlasnica@example.com";

    const result = await processLifecycleEmails();

    expect(result.trialWelcomesSent).toBe(1);
    expect(mocks.inserts).toEqual([{ family_id: "fam-1", kind: "trial-welcome" }]);
    const body = JSON.parse(
      String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1]!.body),
    );
    expect(body.to).toEqual(["vlasnica@example.com"]);
    expect(body.subject).toBe("Tvoja 14-dnevna proba u Tejli je počela");
    expect(body.text).toContain("Imaš 14 dana besplatno, bez kartice");
    expect(body.text).toContain("dobivaš 1 € kredita");
    expect(mocks.familiesCutoff).toBe(ENFORCED_AT);
  });

  it("skips families that already got the mail or already have a subscription", async () => {
    mocks.families = [{ id: "fam-1" }, { id: "fam-2" }, { id: "fam-3" }];
    mocks.sentRows = [{ family_id: "fam-1" }];
    mocks.subRows = [{ family_id: "fam-2" }];
    mocks.owners["fam-3"] = "user-3";
    mocks.emails["user-3"] = "treca@example.com";

    const result = await processLifecycleEmails();

    expect(result.trialWelcomesSent).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1]!.body),
    );
    expect(body.to).toEqual(["treca@example.com"]);
  });

  it("releases the claim when the send fails so the next round retries", async () => {
    mocks.families = [{ id: "fam-1" }];
    mocks.owners["fam-1"] = "user-1";
    mocks.emails["user-1"] = "vlasnica@example.com";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("err", { status: 500 })),
    );

    const result = await processLifecycleEmails();

    expect(result.trialWelcomesSent).toBe(0);
    expect(mocks.inserts).toHaveLength(1);
    expect(mocks.deletes).toHaveLength(1);
  });

  it("skips the family silently when the claim insert conflicts", async () => {
    mocks.families = [{ id: "fam-1" }];
    mocks.owners["fam-1"] = "user-1";
    mocks.emails["user-1"] = "vlasnica@example.com";
    mocks.insertError = { code: "23505" };

    const result = await processLifecycleEmails();

    expect(result.trialWelcomesSent).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });
});
