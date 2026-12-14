import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type AccountDeletionPreview = {
  has_family: boolean;
  is_owner: boolean;
  other_users: number;
  deletes_family: boolean;
  needs_owner_transfer: boolean;
  blocked: boolean;
  adult_candidates: { user_id: string; name: string }[];
};

/** What happens if I delete my account right now. Reads only my own situation. */
export const previewAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase.rpc("account_deletion_preview");
    if (error) throw new Error("Provjera računa nije uspjela.");
    return data as unknown as AccountDeletionPreview;
  });

/**
 * Permanently deletes the signed-in user's account.
 *
 * Two phases: app data (via a security-definer routine that only ever touches
 * auth.uid()), then the auth account itself. A ledger row survives the auth
 * user, so a failed second phase can be finished by simply calling this again.
 */
export const deleteMyAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: { newOwnerUserId?: string | null } | undefined) => ({
    newOwnerUserId: input?.newOwnerUserId ? String(input.newOwnerUserId) : null,
  }))
  .handler(async ({ data, context }) => {
    const userId = context.userId;

    // Platiteljeva pretplata se raskida PRIJE brisanja (bug nadjen 7.12.:
    // brisanje racuna nije otkazivalo Stripe pretplatu pa bi naplate
    // nastavile). Best-effort: pad raskida ne blokira pravo na brisanje,
    // ali se glasno zabiljezi za rucnu intervenciju.
    try {
      const { cancelOwnerSubscriptionOnDeletion } = await import("@/lib/billing/cancel.server");
      await cancelOwnerSubscriptionOnDeletion(userId);
    } catch (err) {
      const { reportServerError } = await import("@/lib/observability.server");
      await reportServerError(
        "account-delete",
        `SUB_CANCEL_FAILED ${(err as Error).message}`,
      );
    }

    const args = data.newOwnerUserId ? { _new_owner_user_id: data.newOwnerUserId } : {};
    const { error } = await context.supabase.rpc("delete_my_account", args);
    if (error) {
      throw new Error(error.message || "Brisanje računa nije uspjelo.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Adresa se biljezi prije brisanja auth racuna: potvrda brisanja
    // (Matejin predlozak br. 22) ide tek nakon dovrsetka.
    const { data: userData } = await supabaseAdmin.auth.admin.getUserById(userId);
    const email = userData?.user?.email ?? "";

    const { error: authError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    // "not found" means a previous attempt already got this far - keep going.
    if (authError && !/not\s*found/i.test(authError.message)) {
      throw new Error("Račun je pripremljen za brisanje, ali nije dovršen. Pokušaj ponovno.");
    }

    // Audit trail keeps only request id, status and timestamps - no link to the person.
    await supabaseAdmin
      .from("account_deletion_requests")
      .update({ status: "completed", completed_at: new Date().toISOString(), user_id: null })
      .eq("user_id", userId);

    if (email) {
      const { sendAccountDeletionConfirmation } = await import(
        "@/lib/account-deletion-email.server"
      );
      await sendAccountDeletionConfirmation(email);
    }

    return { ok: true };
  });

/** Finishes an interrupted deletion when the user manages to sign in again. */
export const finishPendingAccountDeletion = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data } = await context.supabase
      .from("account_deletion_requests")
      .select("status")
      .eq("user_id", context.userId)
      .maybeSingle();

    if (!data || data.status === "completed") return { pending: false };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: userData } = await supabaseAdmin.auth.admin.getUserById(context.userId);
    const email = userData?.user?.email ?? "";

    const { error } = await supabaseAdmin.auth.admin.deleteUser(context.userId);
    if (error && !/not\s*found/i.test(error.message)) return { pending: true };

    await supabaseAdmin
      .from("account_deletion_requests")
      .update({ status: "completed", completed_at: new Date().toISOString(), user_id: null })
      .eq("user_id", context.userId);

    if (email) {
      const { sendAccountDeletionConfirmation } = await import(
        "@/lib/account-deletion-email.server"
      );
      await sendAccountDeletionConfirmation(email);
    }

    return { pending: false, finished: true };
  });
