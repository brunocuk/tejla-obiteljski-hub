import type { ConsentPurpose } from "@/lib/consents";

// Server helperi evidencije privola; koriste ih consents.functions.ts,
// invitations.functions.ts (privola roditelja uz pozivnicu 10-15) i AI rute
// (provjera privole prije slanja sadrzaja Azureu).

export type MemberRow = {
  id: string;
  family_id: string;
  name: string | null;
  member_type: string | null;
  linked_user_id: string | null;
  age_group: string | null;
  sixteen_confirmed_at: string | null;
};

export async function loadMember(familyMemberId: string): Promise<MemberRow> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("family_members")
    .select("id, family_id, name, member_type, linked_user_id, age_group, sixteen_confirmed_at")
    .eq("id", familyMemberId)
    .maybeSingle();
  if (error || !data) throw new Error("Član ne postoji.");
  return data as MemberRow;
}

export async function isFamilyAdult(userId: string, familyId: string): Promise<boolean> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("family_users")
    .select("role")
    .eq("family_id", familyId)
    .eq("user_id", userId)
    .maybeSingle();
  return data?.role === "owner" || data?.role === "parent";
}

export function teenSelfManaged(member: Pick<MemberRow, "member_type" | "age_group" | "sixteen_confirmed_at">): boolean {
  return (
    member.member_type === "child" &&
    (member.age_group === "16-17" || Boolean(member.sixteen_confirmed_at))
  );
}

export async function insertConsent(row: {
  family_id?: string | null;
  family_member_id?: string | null;
  subject_user_id?: string | null;
  purpose: ConsentPurpose;
  text_version: string;
  granted_by: string;
  granted_via: "pozivnica" | "aktivacija-racuna" | "postavke" | "onboarding";
}): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.from("member_consents").insert(row);
  // 23505 = aktivna privola vec postoji (duplikat je bezopasan)
  if (error && error.code !== "23505") {
    console.error("CONSENT_STORE_ERROR", error.code);
    throw new Error("Spremanje privole nije uspjelo. Pokušaj ponovno.");
  }
}

export async function revokeActiveConsent(filter: {
  family_member_id?: string;
  subject_user_id?: string;
  purpose: ConsentPurpose;
  revoked_by: string;
}): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  let query = supabaseAdmin
    .from("member_consents")
    .update({ revoked_at: new Date().toISOString(), revoked_by: filter.revoked_by })
    .eq("purpose", filter.purpose)
    .is("revoked_at", null);
  if (filter.family_member_id) query = query.eq("family_member_id", filter.family_member_id);
  if (filter.subject_user_id) {
    query = query.eq("subject_user_id", filter.subject_user_id).is("family_member_id", null);
  }
  const { error } = await query;
  if (error) {
    console.error("CONSENT_REVOKE_ERROR", error.code);
    throw new Error("Povlačenje privole nije uspjelo. Pokušaj ponovno.");
  }
}

// Matejina odluka (23.11.2026., opcija b): povlacenje privole za SPREMANJE
// brise zdravstvene termine te osobe i povezane podsjetnike. Kod zajednickih
// termina uklanja se samo veza te osobe; termin i podaci ostalih clanova
// (cija privola i dalje vrijedi) ostaju. Povlacenje AI privole NE brise nista,
// samo zaustavlja daljnju AI obradu (postojece ponasanje).

export type DetachedHealthEvent = {
  id: string;
  title: string | null;
  date: string | null;
  notes: string | null;
};

export type HealthDataImpact = {
  /** termini (i zadaci) u kojima je clan jedina osoba: brisu se u cijelosti */
  deleteEventIds: string[];
  /** zajednicki termini: uklanja se samo veza clana, ostatak ostaje */
  detachEventIds: string[];
  /** podsjetnici koji nestaju s terminima iz deleteEventIds (kaskada) */
  reminderCount: number;
  /** detalji zajednickih termina, za naknadni pregled naslova i biljeski
      (Matejin zahtjev 7.12./11.12.: zdravstveni podatak moze ostati u
      slobodnom tekstu termina i nakon uklanjanja osobe) */
  detachedEvents: DetachedHealthEvent[];
};

const EMPTY_IMPACT: HealthDataImpact = {
  deleteEventIds: [],
  detachEventIds: [],
  reminderCount: 0,
  detachedEvents: [],
};

export async function collectHealthDataImpact(familyMemberId: string): Promise<HealthDataImpact> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: links, error: linksError } = await supabaseAdmin
    .from("event_members")
    .select("event_id")
    .eq("family_member_id", familyMemberId);
  if (linksError) throw new Error("Provjera zdravstvenih termina nije uspjela. Pokušaj ponovno.");
  const eventIds = [...new Set((links ?? []).map((l: { event_id: string }) => l.event_id))];
  if (!eventIds.length) return EMPTY_IMPACT;

  const { data: healthEvents, error: eventsError } = await supabaseAdmin
    .from("family_events")
    .select("id")
    .in("id", eventIds)
    .eq("is_health", true);
  if (eventsError) throw new Error("Provjera zdravstvenih termina nije uspjela. Pokušaj ponovno.");
  const healthIds = (healthEvents ?? []).map((e: { id: string }) => e.id);
  if (!healthIds.length) return EMPTY_IMPACT;

  const { data: allLinks, error: allLinksError } = await supabaseAdmin
    .from("event_members")
    .select("event_id, family_member_id")
    .in("event_id", healthIds);
  if (allLinksError) throw new Error("Provjera zdravstvenih termina nije uspjela. Pokušaj ponovno.");
  const rows = (allLinks ?? []) as Array<{ event_id: string; family_member_id: string }>;
  const deleteEventIds = healthIds.filter((id) =>
    rows.filter((r) => r.event_id === id).every((r) => r.family_member_id === familyMemberId),
  );
  const detachEventIds = healthIds.filter((id) => !deleteEventIds.includes(id));

  let reminderCount = 0;
  if (deleteEventIds.length) {
    const { count } = await supabaseAdmin
      .from("event_reminders")
      .select("id", { count: "exact", head: true })
      .in("event_id", deleteEventIds);
    reminderCount = count ?? 0;
  }

  let detachedEvents: DetachedHealthEvent[] = [];
  if (detachEventIds.length) {
    const { data: detailRows, error: detailsError } = await supabaseAdmin
      .from("family_events")
      .select("id, title, date, notes")
      .in("id", detachEventIds)
      .eq("is_health", true);
    if (detailsError) {
      throw new Error("Provjera zdravstvenih termina nije uspjela. Pokušaj ponovno.");
    }
    detachedEvents = (detailRows ?? []) as DetachedHealthEvent[];
  }

  return { deleteEventIds, detachEventIds, reminderCount, detachedEvents };
}

export async function deleteMemberHealthData(familyMemberId: string): Promise<HealthDataImpact> {
  const impact = await collectHealthDataImpact(familyMemberId);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  if (impact.detachEventIds.length) {
    const { error } = await supabaseAdmin
      .from("event_members")
      .delete()
      .eq("family_member_id", familyMemberId)
      .in("event_id", impact.detachEventIds);
    if (error) {
      console.error("HEALTH_DETACH_ERROR", error.code);
      throw new Error("Brisanje zdravstvenih termina nije dovršeno. Pokušaj ponovno.");
    }
  }
  if (impact.deleteEventIds.length) {
    const { error } = await supabaseAdmin
      .from("family_events")
      .delete()
      .in("id", impact.deleteEventIds);
    if (error) {
      console.error("HEALTH_DELETE_ERROR", error.code);
      throw new Error("Brisanje zdravstvenih termina nije dovršeno. Pokušaj ponovno.");
    }
  }
  return impact;
}

export async function hasActiveConsent(
  familyMemberId: string,
  purpose: ConsentPurpose,
): Promise<boolean> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("member_consents")
    .select("id")
    .eq("family_member_id", familyMemberId)
    .eq("purpose", purpose)
    .is("revoked_at", null)
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("CONSENT_CHECK_ERROR", error.code);
    return false;
  }
  return Boolean(data);
}
