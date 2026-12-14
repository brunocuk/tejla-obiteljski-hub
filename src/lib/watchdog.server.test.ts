import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  heartbeats: [] as { name: string; last_ok_at: string }[],
  errors: [] as { scope: string }[],
  deletes: [] as string[],
  retentionDeletes: [] as { table: string; edge: string }[],
  alerts: [] as { subject: string; lines: string[] }[],
  alertResult: true,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "cron_heartbeats") {
        return { select: async () => ({ data: mocks.heartbeats, error: null }) };
      }
      if (table === "app_errors") {
        return {
          select: () => ({
            gte: () => ({ limit: async () => ({ data: mocks.errors, error: null }) }),
          }),
          delete: () => ({
            lt: async (_col: string, edge: string) => {
              mocks.deletes.push(edge);
              return { error: null };
            },
          }),
        };
      }
      if (table === "notification_deliveries" || table === "notification_events") {
        return {
          delete: () => ({
            lt: async (_col: string, edge: string) => {
              mocks.retentionDeletes.push({ table, edge });
              return { error: null };
            },
          }),
        };
      }
      if (table === "family_invitations") {
        return {
          delete: () => ({
            eq: (_col: string, status: string) => ({
              lt: async (col: string, edge: string) => {
                mocks.retentionDeletes.push({ table: `${table}:${status}:${col}`, edge });
                return { error: null };
              },
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  },
}));

vi.mock("./observability.server", () => ({
  sendAdminAlert: async (subject: string, lines: string[]) => {
    mocks.alerts.push({ subject, lines });
    return mocks.alertResult;
  },
}));

const inactiveMock = vi.hoisted(() => ({
  calls: 0,
  result: { candidates: 0, warned: 0, deleted: 0, cleared: 0, skipped: 0 },
}));

vi.mock("./inactive-accounts.server", () => ({
  processInactiveAccounts: async () => {
    inactiveMock.calls += 1;
    return inactiveMock.result;
  },
}));

const invitationNoticesMock = vi.hoisted(() => ({ calls: 0, result: { notified: 0 } }));

vi.mock("./invitation-expiry.server", () => ({
  processExpiredInvitationNotices: async () => {
    invitationNoticesMock.calls += 1;
    return invitationNoticesMock.result;
  },
}));

const { runWatchdog } = await import("./watchdog.server");

function fresh(): string {
  return new Date(Date.now() - 60_000).toISOString();
}
function old(): string {
  return new Date(Date.now() - 2 * 60 * 60_000).toISOString();
}

beforeEach(() => {
  mocks.heartbeats = [];
  mocks.errors = [];
  mocks.deletes = [];
  mocks.retentionDeletes = [];
  mocks.alerts = [];
  inactiveMock.calls = 0;
  invitationNoticesMock.calls = 0;
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("runWatchdog", () => {
  it("is quiet when everything beats freshly", async () => {
    mocks.heartbeats = [
      { name: "send-reminders", last_ok_at: fresh() },
      { name: "tejla-messages", last_ok_at: fresh() },
    ];
    const result = await runWatchdog();
    expect(result.ok).toBe(true);
    expect(result.stale).toEqual([]);
    expect(mocks.alerts).toHaveLength(0);
    expect(mocks.deletes).toHaveLength(1);
  });

  it("alerts on a stale and on a missing heartbeat", async () => {
    mocks.heartbeats = [{ name: "send-reminders", last_ok_at: old() }];
    const result = await runWatchdog();
    expect(result.ok).toBe(false);
    expect(result.stale.map((s) => s.name).sort()).toEqual(["send-reminders", "tejla-messages"]);
    expect(mocks.alerts).toHaveLength(1);
    expect(mocks.alerts[0]!.subject).toContain("cron ne radi");
    expect(mocks.alerts[0]!.lines.join("\n")).toContain("NIKAD");
  });

  it("checks invoice-jobs only when FIRA is enabled", async () => {
    mocks.heartbeats = [
      { name: "send-reminders", last_ok_at: fresh() },
      { name: "tejla-messages", last_ok_at: fresh() },
    ];
    const without = await runWatchdog();
    expect(without.ok).toBe(true);

    vi.stubEnv("FIRA_ENABLED", "true");
    const withFira = await runWatchdog();
    expect(withFira.stale.map((s) => s.name)).toEqual(["invoice-jobs"]);
  });

  it("sends the daily digest with error counts even when all is well", async () => {
    mocks.heartbeats = [
      { name: "send-reminders", last_ok_at: fresh() },
      { name: "tejla-messages", last_ok_at: fresh() },
    ];
    mocks.errors = [{ scope: "transcribe" }, { scope: "transcribe" }, { scope: "auth-email" }];
    const result = await runWatchdog({ digest: true });
    expect(result.ok).toBe(true);
    expect(result.errors24h).toEqual({ transcribe: 2, "auth-email": 1 });
    expect(mocks.alerts).toHaveLength(1);
    expect(mocks.alerts[0]!.subject).toContain("dnevni pregled");
    expect(mocks.alerts[0]!.lines.join("\n")).toContain("transcribe: 2");
    expect(mocks.alerts[0]!.lines.join("\n")).toContain("Neaktivni racuni");
    expect(mocks.alerts[0]!.lines.join("\n")).toContain("isteklim pozivnicama");
    expect(inactiveMock.calls).toBe(1);
    expect(result.inactiveAccounts).toEqual(inactiveMock.result);
    expect(invitationNoticesMock.calls).toBe(1);
    expect(result.invitationNotices).toEqual(invitationNoticesMock.result);
  });

  it("skips the inactive-accounts pass on hourly (non-digest) runs", async () => {
    mocks.heartbeats = [
      { name: "send-reminders", last_ok_at: fresh() },
      { name: "tejla-messages", last_ok_at: fresh() },
    ];
    const result = await runWatchdog();
    expect(inactiveMock.calls).toBe(0);
    expect(result.inactiveAccounts).toBeUndefined();
    expect(invitationNoticesMock.calls).toBe(0);
    expect(result.invitationNotices).toBeUndefined();
  });

  it("cleans delivery logs and stale invitations with a 90 day edge", async () => {
    mocks.heartbeats = [
      { name: "send-reminders", last_ok_at: fresh() },
      { name: "tejla-messages", last_ok_at: fresh() },
    ];
    await runWatchdog();
    const tables = mocks.retentionDeletes.map((d) => d.table);
    expect(tables).toEqual([
      "notification_deliveries",
      "notification_events",
      "family_invitations:pending:expires_at",
      "family_invitations:cancelled:cancelled_at",
    ]);
    for (const d of mocks.retentionDeletes) {
      const days = (Date.now() - Date.parse(d.edge)) / 86_400_000;
      expect(days).toBeGreaterThan(89.9);
      expect(days).toBeLessThan(90.1);
    }
  });
});
