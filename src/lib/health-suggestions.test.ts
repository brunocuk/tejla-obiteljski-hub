import { describe, expect, it } from "vitest";
import {
  applyHealthSuggestionGuard,
  healthEntryBlocker,
  healthGuardNotices,
} from "./health-suggestions";
import { normalizeItem } from "./hub-store";

const MEMBERS = [
  { id: "m-mateja", name: "Mateja" },
  { id: "m-lucija", name: "Lucija" },
  { id: "m-lara", name: "Lara" },
];

/* Lucija NEMA privolu zdravstveno-ai, Mateja i Lara imaju. */
const CONSENTS = {
  "m-mateja": { ai: true },
  "m-lara": { ai: true },
  "m-lucija": { ai: false },
};

const item = (raw: Record<string, unknown>) => normalizeItem(raw);

describe("applyHealthSuggestionGuard", () => {
  it("flags AI-detected health content sent without the user mark", () => {
    const result = applyHealthSuggestionGuard(
      [item({ title: "Pregled", person: "Mateja", is_health: true })],
      { members: MEMBERS, consents: CONSENTS, healthMemberId: null },
    );
    expect(result.detectedWithoutMark).toBe(true);
    expect(result.items[0]!.is_health).toBe(true);
    expect(result.items[0]!.person).toBe("Mateja");
    expect(healthGuardNotices(result)[0]).toContain("prepoznala zdravstveni sadržaj");
  });

  it("strips the suggested person on a health item when they lack the AI consent", () => {
    const result = applyHealthSuggestionGuard(
      [item({ title: "Transfuzijska medicina", person: "Lucija", is_health: true })],
      { members: MEMBERS, consents: CONSENTS, healthMemberId: null },
    );
    expect(result.items[0]!.person).toBe("");
    expect(result.items[0]!.assignee).toBe("");
    expect(result.blockedNames).toEqual(["Lucija"]);
    expect(healthGuardNotices(result).some((n) => n.includes("Lucija"))).toBe(true);
  });

  it("matches the person case-insensitively", () => {
    const result = applyHealthSuggestionGuard(
      [item({ title: "Pregled", person: "lucija", is_health: true })],
      { members: MEMBERS, consents: CONSENTS, healthMemberId: null },
    );
    expect(result.items[0]!.person).toBe("");
    expect(result.blockedNames).toEqual(["Lucija"]);
  });

  it("leaves non-health items alone even without consent", () => {
    const result = applyHealthSuggestionGuard(
      [item({ title: "Rođendan", person: "Lucija" })],
      { members: MEMBERS, consents: CONSENTS, healthMemberId: null },
    );
    expect(result.items[0]!.person).toBe("Lucija");
    expect(result.detectedWithoutMark).toBe(false);
    expect(result.blockedNames).toEqual([]);
    expect(healthGuardNotices(result)).toEqual([]);
  });

  it("keeps the whole-family suggestion untouched", () => {
    const result = applyHealthSuggestionGuard(
      [item({ title: "Cijepljenje", person: "svi", is_health: true })],
      { members: MEMBERS, consents: CONSENTS, healthMemberId: null },
    );
    expect(result.items[0]!.person).toBe("svi");
    expect(result.blockedNames).toEqual([]);
  });

  it("health mode marks every item and assigns the selected member by default", () => {
    const result = applyHealthSuggestionGuard(
      [item({ title: "Vaditi krv" }), item({ title: "Kontrola", assignee_ids: ["m-mateja"] })],
      { members: MEMBERS, consents: CONSENTS, healthMemberId: "m-lara" },
    );
    expect(result.items.every((it) => it.is_health)).toBe(true);
    expect(result.items[0]!.assignee_ids).toEqual(["m-lara"]);
    expect(result.items[1]!.assignee_ids).toEqual(["m-mateja"]);
    expect(result.detectedWithoutMark).toBe(false);
  });

  it("health mode still strips another recognized member without consent", () => {
    const result = applyHealthSuggestionGuard(
      [item({ title: "Uputnica", person: "Lucija", assignee_ids: ["m-lucija"] })],
      { members: MEMBERS, consents: CONSENTS, healthMemberId: "m-lara" },
    );
    expect(result.items[0]!.person).toBe("");
    expect(result.items[0]!.assignee_ids).toEqual([]);
    expect(result.blockedNames).toEqual(["Lucija"]);
  });

  it("never blocks the member the content was explicitly marked for", () => {
    const result = applyHealthSuggestionGuard(
      [item({ title: "Pregled", person: "Lucija" })],
      {
        members: MEMBERS,
        consents: { ...CONSENTS, "m-lucija": { ai: true } },
        healthMemberId: "m-lucija",
      },
    );
    expect(result.items[0]!.person).toBe("Lucija");
    expect(result.items[0]!.assignee_ids).toEqual(["m-lucija"]);
    expect(result.blockedNames).toEqual([]);
  });
});

describe("healthEntryBlocker (obavezni odabir prije AI obrade)", () => {
  it("bez odabira blokira svaki AI unos", () => {
    expect(healthEntryBlocker(null, null)).toBe(
      "Prije slanja odaberi sadrži li unos zdravstvene podatke.",
    );
    // Osoba odabrana ranije ne smije preskociti samo pitanje.
    expect(healthEntryBlocker(null, "m-lara")).toBe(
      "Prije slanja odaberi sadrži li unos zdravstvene podatke.",
    );
  });

  it("odabir 'da' bez osobe i dalje blokira", () => {
    expect(healthEntryBlocker("yes", null)).toBe(
      "Odaberi čiji je zdravstveni sadržaj prije slanja.",
    );
  });

  it("'da' s osobom i 'ne' propustaju unos", () => {
    expect(healthEntryBlocker("yes", "m-lara")).toBeNull();
    expect(healthEntryBlocker("no", null)).toBeNull();
  });
});
