import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CreditCard } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cancelSubscriptionFlow, startBillingFlow } from "@/lib/billing-client";
import { PricingOptions } from "@/components/PricingOptions";
import type { BillingInterval } from "@/lib/pricing";

const STATUS_LABELS: Record<string, string> = {
  active: "Aktivna",
  trialing: "Probno razdoblje",
  past_due: "Čeka naplatu",
  canceled: "Otkazana",
  unpaid: "Neplaćena",
  incomplete: "Nedovršena kupnja",
  incomplete_expired: "Nedovršena kupnja",
  paused: "Pauzirana",
  none: "Nije aktivirana",
};

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  try {
    return new Intl.DateTimeFormat("hr-HR", { dateStyle: "medium" }).format(new Date(iso));
  } catch {
    return null;
  }
}

/**
 * Kartica pretplate na stranici Članovi. Vidi je samo vlasnik (platitelj), i
 * to tek kad naplata postane relevantna: kad postoji zapis pretplate ili kad
 * je enforcement ukljucen. Beta korisnici je prije lansiranja ne vide.
 */
export function SubscriptionCard({
  familyId,
  isOwner,
}: {
  familyId: string | undefined;
  isOwner: boolean;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Jednostrani raskid (EU zahtjev): potvrda prije, poruka s rokom poslije.
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [cancelDone, setCancelDone] = useState<string | null>(null);

  const { data: subscription } = useQuery({
    queryKey: ["family-subscription", familyId],
    enabled: Boolean(familyId) && isOwner,
    queryFn: async () => {
      const { data, error: qError } = await supabase
        .from("family_subscriptions")
        .select("status, cancel_at_period_end, current_period_end")
        .eq("family_id", familyId!)
        .maybeSingle();
      if (qError) throw qError;
      return data;
    },
  });

  const { data: billingSettings } = useQuery({
    queryKey: ["billing-settings"],
    enabled: isOwner,
    queryFn: async () => {
      const { data } = await supabase
        .from("billing_settings")
        .select("enforced, enforced_at, trial_days")
        .maybeSingle();
      return data ?? null;
    },
  });
  const enforced = billingSettings?.enforced === true;

  /* Comp oznaka (besplatni prostori, npr. Matejini): bez naplate, pa se
     umjesto ponude pretplate pokazuje samo status. RLS pušta članove. */
  const { data: complimentary } = useQuery({
    queryKey: ["family-complimentary", familyId],
    enabled: Boolean(familyId) && isOwner,
    queryFn: async () => {
      const { data, error: qError } = await supabase
        .from("complimentary_families")
        .select("family_id")
        .eq("family_id", familyId!)
        .maybeSingle();
      if (qError) throw qError;
      return Boolean(data);
    },
  });

  /* Kraj besplatnog razdoblja: max(kreiranje obitelji, uključenje naplate)
     + trial_days; zrcali family_has_access u bazi, samo za prikaz. */
  const { data: trialEndsAt } = useQuery({
    queryKey: ["family-trial-end", familyId, billingSettings?.enforced_at],
    enabled: Boolean(familyId) && isOwner && enforced,
    queryFn: async () => {
      const { data } = await supabase
        .from("families")
        .select("created_at")
        .eq("id", familyId!)
        .maybeSingle();
      if (!data?.created_at) return null;
      const start = Math.max(
        new Date(data.created_at).getTime(),
        billingSettings?.enforced_at ? new Date(billingSettings.enforced_at).getTime() : 0,
      );
      return new Date(start + (billingSettings?.trial_days ?? 14) * 86_400_000).toISOString();
    },
  });

  if (!familyId || !isOwner) return null;
  if (!subscription && !enforced) return null;

  const status = subscription?.status ?? "none";
  const hasLiveSubscription = ["active", "trialing", "past_due"].includes(status);
  const isComp = complimentary === true && !hasLiveSubscription;
  const periodEnd = formatDate(subscription?.current_period_end ?? null);
  const inTrial =
    !isComp && !hasLiveSubscription && trialEndsAt !== null && trialEndsAt !== undefined
      ? Date.parse(trialEndsAt) > Date.now()
      : false;

  async function open(
    path: "/api/billing/checkout" | "/api/billing/portal",
    interval: BillingInterval = "monthly",
  ) {
    setBusy(true);
    setError("");
    try {
      window.location.assign(await startBillingFlow(path, familyId!, interval));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function cancelNow() {
    setBusy(true);
    setError("");
    try {
      const result = await cancelSubscriptionFlow(familyId!);
      const until = formatDate(result.accessUntil);
      setCancelDone(
        `Raskid je proveden${until ? `, pretplata vrijedi do ${until}` : ""}. ${
          result.emailed
            ? "Potvrda primitka raskida poslana je na tvoj e-mail."
            : "Potvrdu primitka nismo uspjeli poslati e-mailom; raskid svejedno vrijedi."
        }`,
      );
      setCancelConfirm(false);
      await queryClient.invalidateQueries({ queryKey: ["family-subscription", familyId] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-7 rounded-3xl border border-border p-5">
      <div className="flex items-center gap-2">
        <CreditCard className="size-5 text-accent-foreground" strokeWidth={2} />
        <h2 className="text-base font-bold tracking-tight">Pretplata</h2>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        Status:{" "}
        <span className="font-semibold">
          {isComp
            ? "Besplatan pristup"
            : inTrial
              ? "Besplatno razdoblje"
              : (STATUS_LABELS[status] ?? status)}
        </span>
        {inTrial && trialEndsAt
          ? ` · traje do ${formatDate(trialEndsAt)}`
          : status === "active" && subscription?.cancel_at_period_end && periodEnd
            ? ` · vrijedi do ${periodEnd}`
            : status === "active" && periodEnd
              ? ` · obnavlja se ${periodEnd}`
              : status === "canceled" && periodEnd
                ? ` · pristup do ${periodEnd}`
                : null}
      </p>
      {hasLiveSubscription ? (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => void open("/api/billing/portal")}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-3xl border border-border px-6 py-3 text-sm font-semibold text-accent-foreground disabled:opacity-60"
          >
            Upravljaj pretplatom
          </button>
          {!subscription?.cancel_at_period_end && !cancelDone ? (
            cancelConfirm ? (
              <div className="mt-3 space-y-3 rounded-2xl bg-primary-soft p-4">
                <p className="text-sm leading-relaxed text-accent-foreground">
                  Raskidom pretplata prestaje na kraju plaćenog razdoblja
                  {periodEnd ? ` (${periodEnd})` : ""} i daljnjih naplata nema. Potvrdu primitka
                  raskida šaljemo ti e-mailom.
                </p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setCancelConfirm(false)}
                    className="flex-1 rounded-2xl border border-border bg-background px-4 py-2.5 text-sm font-semibold text-muted-foreground"
                  >
                    Odustani
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void cancelNow()}
                    className="flex-1 rounded-2xl bg-destructive px-4 py-2.5 text-sm font-bold text-destructive-foreground disabled:opacity-60"
                  >
                    {busy ? "Raskidam…" : "Potvrdi raskid"}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setCancelConfirm(true)}
                className="mt-2 w-full rounded-3xl px-6 py-2 text-sm font-semibold text-muted-foreground underline underline-offset-2"
              >
                Raskini pretplatu
              </button>
            )
          ) : null}
          {cancelDone ? (
            <p className="mt-3 rounded-2xl bg-primary-soft px-4 py-3 text-sm leading-relaxed text-accent-foreground">
              {cancelDone}
            </p>
          ) : null}
        </>
      ) : isComp ? (
        <p className="mt-3 rounded-2xl bg-primary-soft px-4 py-3 text-sm leading-relaxed text-accent-foreground">
          Ovaj prostor koristi Tejlu bez naplate. Pretplata nije potrebna.
        </p>
      ) : (
        <div className="mt-4">
          <PricingOptions
            busy={busy}
            showTrialLine={inTrial}
            onSubscribe={(interval) => void open("/api/billing/checkout", interval)}
          />
        </div>
      )}
      {error ? (
        <p className="mt-3 text-center text-sm font-semibold text-destructive">{error}</p>
      ) : null}
    </section>
  );
}
