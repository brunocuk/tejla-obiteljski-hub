import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * Izvoz podataka obiteljskog prostora (Matejin zahtjev uz 30 dana uvida:
 * "uvid s izvozom"). Sve ide kroz korisnikov vlastiti Supabase klijent, pa
 * RLS prirodno ogranicava sadrzaj na ono sto korisnik ionako vidi u
 * aplikaciji (npr. dijete s ogranicenom vidljivoscu izveze samo svoje).
 */
export const exportFamilyData = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const supabase = context.supabase;

    const { data: membership, error: membershipError } = await supabase
      .from("family_users")
      .select("family_id, role")
      .eq("user_id", context.userId)
      .limit(1)
      .maybeSingle();
    if (membershipError) throw new Error("Izvoz nije uspio. Pokušaj ponovno.");
    if (!membership) throw new Error("Nemaš obiteljski prostor za izvoz.");

    const familyId = membership.family_id;

    const [familyRes, membersRes, eventsRes] = await Promise.all([
      supabase.from("families").select("id, name, created_at").eq("id", familyId).maybeSingle(),
      supabase
        .from("family_members")
        .select("id, name, member_type, age_group, created_at, archived_at")
        .eq("family_id", familyId)
        .order("created_at", { ascending: true }),
      supabase
        .from("family_events")
        .select("*, event_members(family_member_id), event_reminders(*)")
        .eq("family_id", familyId)
        .order("date", { ascending: true, nullsFirst: false }),
    ]);
    if (familyRes.error || membersRes.error || eventsRes.error) {
      throw new Error("Izvoz nije uspio. Pokušaj ponovno.");
    }

    return {
      exportedAt: new Date().toISOString(),
      app: "Tejla (tejla.app)",
      family: familyRes.data,
      members: membersRes.data ?? [],
      events: eventsRes.data ?? [],
    };
  });
