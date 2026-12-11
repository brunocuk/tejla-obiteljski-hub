import { beforeEach, describe, expect, it, vi } from "vitest";

// Matejina odluka (23.11.2026., opcija b): povlacenje privole za spremanje
// brise zdravstvene termine clana i povezane podsjetnike; kod zajednickih
// termina samo vezu clana, podaci ostalih ostaju.

const db = {
  eventMembers: [] as Array<{ event_id: string; family_member_id: string }>,
  events: [] as Array<{
    id: string;
    is_health: boolean;
    title?: string | null;
    date?: string | null;
    notes?: string | null;
  }>,
  reminders: [] as Array<{ id: string; event_id: string }>,
  deletedEventIds: [] as string[],
  detachCalls: [] as Array<{ member: string; eventIds: string[] }>,
};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === "event_members") {
        return {
          select: () => ({
            eq: async (_col: string, memberId: string) => ({
              data: db.eventMembers
                .filter((r) => r.family_member_id === memberId)
                .map((r) => ({ event_id: r.event_id })),
              error: null,
            }),
            in: async (_col: string, eventIds: string[]) => ({
              data: db.eventMembers.filter((r) => eventIds.includes(r.event_id)),
              error: null,
            }),
          }),
          delete: () => ({
            eq: (_col: string, memberId: string) => ({
              in: async (_col2: string, eventIds: string[]) => {
                db.detachCalls.push({ member: memberId, eventIds });
                db.eventMembers = db.eventMembers.filter(
                  (r) => !(r.family_member_id === memberId && eventIds.includes(r.event_id)),
                );
                return { error: null };
              },
            }),
          }),
        };
      }
      if (table === "family_events") {
        return {
          select: () => ({
            in: (_col: string, ids: string[]) => ({
              eq: async () => ({
                data: db.events
                  .filter((e) => ids.includes(e.id) && e.is_health)
                  .map((e) => ({
                    id: e.id,
                    title: e.title ?? null,
                    date: e.date ?? null,
                    notes: e.notes ?? null,
                  })),
                error: null,
              }),
            }),
          }),
          delete: () => ({
            in: async (_col: string, ids: string[]) => {
              db.deletedEventIds.push(...ids);
              return { error: null };
            },
          }),
        };
      }
      if (table === "event_reminders") {
        return {
          select: () => ({
            in: async (_col: string, eventIds: string[]) => ({
              count: db.reminders.filter((r) => eventIds.includes(r.event_id)).length,
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  },
}));

const { collectHealthDataImpact, deleteMemberHealthData } = await import("./consents.server");

const MEMBER = "clan-1";
const OTHER = "clan-2";

beforeEach(() => {
  db.eventMembers = [];
  db.events = [];
  db.reminders = [];
  db.deletedEventIds = [];
  db.detachCalls = [];
});

describe("collectHealthDataImpact", () => {
  it("razdvaja samostalne i zajednicke zdravstvene termine, broji podsjetnike", async () => {
    db.events = [
      { id: "e-solo", is_health: true },
      { id: "e-shared", is_health: true, title: "Pregled kod dr. Novak", date: "2026-12-20" },
      { id: "e-obican", is_health: false },
    ];
    db.eventMembers = [
      { event_id: "e-solo", family_member_id: MEMBER },
      { event_id: "e-shared", family_member_id: MEMBER },
      { event_id: "e-shared", family_member_id: OTHER },
      { event_id: "e-obican", family_member_id: MEMBER },
    ];
    db.reminders = [
      { id: "r1", event_id: "e-solo" },
      { id: "r2", event_id: "e-solo" },
      { id: "r3", event_id: "e-shared" },
    ];
    const impact = await collectHealthDataImpact(MEMBER);
    expect(impact.deleteEventIds).toEqual(["e-solo"]);
    expect(impact.detachEventIds).toEqual(["e-shared"]);
    // broje se samo podsjetnici termina koji se brisu u cijelosti
    expect(impact.reminderCount).toBe(2);
    // zajednicki termini dolaze s detaljima za pregled naslova/biljeski
    expect(impact.detachedEvents).toEqual([
      { id: "e-shared", title: "Pregled kod dr. Novak", date: "2026-12-20", notes: null },
    ]);
  });

  it("clan bez zdravstvenih termina: nista za brisanje", async () => {
    db.events = [{ id: "e-obican", is_health: false }];
    db.eventMembers = [{ event_id: "e-obican", family_member_id: MEMBER }];
    const impact = await collectHealthDataImpact(MEMBER);
    expect(impact).toEqual({
      deleteEventIds: [],
      detachEventIds: [],
      reminderCount: 0,
      detachedEvents: [],
    });
  });

  it("clan bez ijednog termina: nista za brisanje", async () => {
    const impact = await collectHealthDataImpact(MEMBER);
    expect(impact).toEqual({
      deleteEventIds: [],
      detachEventIds: [],
      reminderCount: 0,
      detachedEvents: [],
    });
  });
});

describe("deleteMemberHealthData", () => {
  it("brise samostalne termine u cijelosti, sa zajednickih skida samo clana", async () => {
    db.events = [
      { id: "e-solo", is_health: true },
      { id: "e-shared", is_health: true },
    ];
    db.eventMembers = [
      { event_id: "e-solo", family_member_id: MEMBER },
      { event_id: "e-shared", family_member_id: MEMBER },
      { event_id: "e-shared", family_member_id: OTHER },
    ];
    const impact = await deleteMemberHealthData(MEMBER);
    expect(impact.deleteEventIds).toEqual(["e-solo"]);
    expect(db.deletedEventIds).toEqual(["e-solo"]);
    expect(db.detachCalls).toEqual([{ member: MEMBER, eventIds: ["e-shared"] }]);
    // veza drugog clana na zajednicki termin ostaje
    expect(db.eventMembers).toContainEqual({ event_id: "e-shared", family_member_id: OTHER });
  });

  it("bez zdravstvenih termina ne dira bazu", async () => {
    db.events = [{ id: "e-obican", is_health: false }];
    db.eventMembers = [{ event_id: "e-obican", family_member_id: MEMBER }];
    await deleteMemberHealthData(MEMBER);
    expect(db.deletedEventIds).toEqual([]);
    expect(db.detachCalls).toEqual([]);
  });
});
