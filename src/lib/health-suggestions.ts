import { WHOLE_FAMILY, resolveAssignee } from "./family";
import type { ExtractedItem } from "./hub-store";

/**
 * Sigurnosna mreza zdravstvenog AI toka (dorada nakon Matejinog nalaza
 * 7.12.2026.): model uz izdvajanje vraca i oznaku is_health po obvezi.
 *  - Sadrzaj poslan BEZ zdravstvene oznake, a AI ga prepozna kao zdravstveni:
 *    obveze ostaju oznacene kao zdravstveni termini (spremanje tada trazi
 *    privolu zdravstveno-spremanje svake osobe, kroz UI gate i RLS branu),
 *    a korisnik dobiva jasnu obavijest.
 *  - Clan bez privole zdravstveno-ai ne smije biti PREDLOZEN kao vlasnik
 *    zdravstvene obveze (AI ga zna prepoznati imenom iz dokumenta iako je
 *    sadrzaj oznacen za drugu osobu): prijedlog dodjele se uklanja, uz poruku.
 * Obrada koja se dogodila bez oznake ne moze se unaprijed sprijeciti (sustav
 * sadrzaj upoznaje tek citanjem); ovo ogranicava posljedice i vodi korisnika
 * na privole.
 */

export type HealthGuardInput = {
  /** Clanovi kojima se obveze smiju dodjeljivati (id + ime). */
  members: { id: string; name: string }[];
  /** Aktivne privole po clanu; vazna je zdravstveno-ai (kljuc `ai`). */
  consents: Record<string, { ai: boolean } | undefined>;
  /** Clan za kojeg je korisnik oznacio zdravstveni sadrzaj, ili null. */
  healthMemberId: string | null;
};

export type HealthGuardResult = {
  items: ExtractedItem[];
  /** AI je prepoznao zdravstveni sadrzaj, a korisnik ga nije oznacio. */
  detectedWithoutMark: boolean;
  /** Imena clanova bez AI privole kojima zato nije predlozena dodjela. */
  blockedNames: string[];
};

export function applyHealthSuggestionGuard(
  items: ExtractedItem[],
  { members, consents, healthMemberId }: HealthGuardInput,
): HealthGuardResult {
  const names = members.map((m) => m.name);
  const memberByName = new Map(members.map((m) => [m.name, m] as const));
  const blocked = new Set<string>();

  const next = items.map((raw) => {
    // Zdravstveni nacin: sve obveze pripadaju odabranoj osobi i nose oznaku.
    const it: ExtractedItem = healthMemberId
      ? {
          ...raw,
          is_health: true,
          assignee_ids: raw.assignee_ids.length ? raw.assignee_ids : [healthMemberId],
        }
      : raw;
    if (!it.is_health) return it;

    const resolved = resolveAssignee(it.person, names);
    if (!resolved || resolved === WHOLE_FAMILY) return it;
    const member = memberByName.get(resolved);
    if (!member || member.id === healthMemberId) return it;
    if (consents[member.id]?.ai) return it;

    // Clan bez AI privole: makni prijedlog (osoba iz teksta, legacy assignee
    // i eventualni id), korisnik dodjelu bira svjesno.
    blocked.add(member.name);
    return {
      ...it,
      person: "",
      assignee: it.assignee === resolved ? "" : it.assignee,
      assignee_ids: it.assignee_ids.filter((id) => id !== member.id),
    };
  });

  return {
    items: next,
    detectedWithoutMark: !healthMemberId && next.some((it) => Boolean(it.is_health)),
    blockedNames: [...blocked],
  };
}

/**
 * Obavezni odabir prije AI obrade (Matejin zahtjev 16.12.2026.): korisnik za
 * svaki unos eksplicitno bira sadrzi li zdravstvene podatke, bez unaprijed
 * odabrane opcije. Vrijedi za SVE AI kanale (tekst, glas, kamera, galerija,
 * PDF); rucni unos nema AI obrade pa odabir ne treba.
 */
export type HealthEntryChoice = "yes" | "no" | null;

/** Poruka koja blokira slanje, ili null kad je unos spreman za AI obradu. */
export function healthEntryBlocker(
  choice: HealthEntryChoice,
  healthFor: string | null,
): string | null {
  if (choice === null) return "Prije slanja odaberi sadrži li unos zdravstvene podatke.";
  if (choice === "yes" && !healthFor) return "Odaberi čiji je zdravstveni sadržaj prije slanja.";
  return null;
}

/** Poruke za korisnika; prazan niz kad nema sto reci. */
export function healthGuardNotices(result: HealthGuardResult): string[] {
  const notices: string[] = [];
  if (result.detectedWithoutMark) {
    notices.push(
      "Tejla je prepoznala zdravstveni sadržaj, pa su obveze označene kao zdravstveni termini. Spremanje traži uključenu privolu za spremanje zdravstvenih termina svake odabrane osobe (Članovi).",
    );
  }
  if (result.blockedNames.length > 0) {
    notices.push(
      `Za ${result.blockedNames.join(", ")} nije uključena privola za AI izdvajanje zdravstvenih termina, pa Tejla nije predložila dodjelu. Privole se uključuju pod Članovi.`,
    );
  }
  return notices;
}
