import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invitations: [] as Record<string, unknown>[],
  familyNames: {} as Record<string, string>,
  emails: {} as Record<string, string | null>,
  inserts: [] as Record<string, unknown>[],
  insertError: null as { code: string } | null,
  deletes: [] as string[],
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "family_invitations") {
        return {
          select: () => ({
            eq: () => ({
              lt: () => ({
                gt: () => ({
                  limit: async () => ({ data: mocks.invitations, error: null }),
                }),
              }),
            }),
          }),
        };
      }
      if (table === "families") {
        return {
          select: () => ({
            eq: (_col: string, familyId: string) => ({
              maybeSingle: async () => ({
                data: mocks.familyNames[familyId]
                  ? { name: mocks.familyNames[familyId] }
                  : null,
                error: null,
              }),
            }),
          }),
        };
      }
      if (table === "lifecycle_emails") {
        return {
          insert: async (row: Record<string, unknown>) => {
            if (mocks.insertError) return { error: mocks.insertError };
            mocks.inserts.push(row);
            return { error: null };
          },
          delete: () => ({
            eq: () => ({
              eq: async (_col: string, kind: string) => {
                mocks.deletes.push(kind);
                return { error: null };
              },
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

import { processExpiredInvitationNotices } from "./invitation-expiry.server";

describe("processExpiredInvitationNotices", () => {
  beforeEach(() => {
    process.env["RESEND_API_KEY"] = "re_test";
    mocks.invitations = [];
    mocks.familyNames = {};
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
    const result = await processExpiredInvitationNotices();
    expect(result.notified).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("notifies the inviter once per expired invitation, with the final copy", async () => {
    mocks.invitations = [
      { id: "inv-1", family_id: "fam-1", invited_by: "user-1", expires_at: "x" },
    ];
    mocks.familyNames["fam-1"] = "Obitelj Horvat";
    mocks.emails["user-1"] = "vlasnik@example.com";

    const result = await processExpiredInvitationNotices();

    expect(result.notified).toBe(1);
    expect(mocks.inserts).toEqual([{ family_id: "fam-1", kind: "invite-expired:inv-1" }]);
    const body = JSON.parse(
      String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1]!.body),
    );
    expect(body.to).toEqual(["vlasnik@example.com"]);
    expect(body.subject).toBe("Pozivnica za tvoj obiteljski prostor je istekla");
    expect(body.text).toContain("prostor Obitelj Horvat istekla je prije nego");
  });

  it("skips invitations already claimed in an earlier round", async () => {
    mocks.invitations = [
      { id: "inv-1", family_id: "fam-1", invited_by: "user-1", expires_at: "x" },
    ];
    mocks.emails["user-1"] = "vlasnik@example.com";
    mocks.insertError = { code: "23505" };

    const result = await processExpiredInvitationNotices();

    expect(result.notified).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("releases the claim when the send fails", async () => {
    mocks.invitations = [
      { id: "inv-1", family_id: "fam-1", invited_by: "user-1", expires_at: "x" },
    ];
    mocks.emails["user-1"] = "vlasnik@example.com";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("err", { status: 500 })),
    );

    const result = await processExpiredInvitationNotices();

    expect(result.notified).toBe(0);
    expect(mocks.inserts).toHaveLength(1);
    expect(mocks.deletes).toEqual(["invite-expired:inv-1"]);
  });
});
