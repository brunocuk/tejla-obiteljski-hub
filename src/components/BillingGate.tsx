import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useMyFamilyId, useMyFamilyRole } from "@/lib/family-workspace";
import { startBillingFlow } from "@/lib/billing-client";
import { BillingReviewContext } from "@/lib/billing-review";
import { downloadFamilyExport } from "@/lib/export-client";
import { PricingOptions } from "@/components/PricingOptions";
import { ReviewBanner, ReviewCard } from "@/components/ReviewMode";
import type { BillingInterval } from "@/lib/pricing";

/**
 * Paywall s razdobljem uvida: kad je naplata ukljucena
 * (billing_settings.enforced) i obitelj NEMA pristup po family_has_access,
 * jos family_review_until (30 dana) vrijedi NACIN UVIDA: pri otvaranju se
 * prikazuje kartica "Odaberi pretplatu" s informacijom o uvidu (Matejin
 * prijedlog), a "Nastavi pregledavati" otvara aplikaciju u pregledu
 * (novi unosi gase se kroz BillingReviewContext, a na razini baze ih brani
 * postojeci RESTRICTIVE INSERT policy). Nakon isteka uvida ostaje puni
 * paywall. Svaka greska provjere propusta korisnika (fail-open): kvar
 * naplate ne smije zakljucati aplikaciju.
 */
export function BillingGate({ children }: { children: ReactNode }) {
  const { data: familyId, isLoading: familyLoading } = useMyFamilyId();
  const [introDismissed, setIntroDismissed] = useState(false);

  const { data: enforced } = useQuery({
    queryKey: ["billing-enforced"],
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      const { data } = await supabase.from("billing_settings").select("enforced").maybeSingle();
      return data?.enforced === true;
    },
  });

  const { data: hasAccess } = useQuery({
    queryKey: ["family-has-access", familyId],
    enabled: enforced === true && Boolean(familyId),
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("family_has_access", {
        _family_id: familyId!,
      });
      if (error) throw error;
      return data === true;
    },
  });

  const { data: reviewUntil, isPending: reviewLoading } = useQuery({
    queryKey: ["family-review-until", familyId],
    enabled: enforced === true && hasAccess === false && Boolean(familyId),
    staleTime: 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("family_review_until", {
        _family_id: familyId!,
      });
      if (error) throw error;
      return (data as string | null) ?? null;
    },
  });

  // Paywall se pokazuje tek kad provjera IZRICITO kaze "nema pristupa".
  if (familyLoading || !familyId || enforced !== true || hasAccess !== false) {
    return <>{children}</>;
  }

  // Bez pristupa: dok se rok uvida jos dohvaca, ne treperi ni app ni
  // paywall. Greska dohvata (reviewUntil undefined nakon pendinga) pada na
  // puni paywall, pristup je ionako istekao.
  if (reviewLoading) {
    return null;
  }

  const reviewActive = Boolean(reviewUntil && Date.parse(reviewUntil) > Date.now());
  if (!reviewActive) {
    return <Paywall familyId={familyId} />;
  }

  if (!introDismissed) {
    return (
      <ReviewScreen
        familyId={familyId}
        reviewUntil={reviewUntil ?? null}
        onContinue={() => setIntroDismissed(true)}
      />
    );
  }

  return (
    <BillingReviewContext.Provider
      value={{
        review: true,
        reviewUntil: reviewUntil ?? null,
        openSubscribe: () => setIntroDismissed(false),
      }}
    >
      <ReviewBanner
        reviewUntil={reviewUntil ?? null}
        onOpenSubscribe={() => setIntroDismissed(false)}
      />
      {children}
    </BillingReviewContext.Provider>
  );
}

const STATUS_TEXT: Record<string, string> = {
  none: "Tvoje besplatno razdoblje je isteklo. Za nastavak korištenja Tejle potrebna je pretplata.",
  past_due: "Zadnja naplata nije uspjela i pristup je pauziran. Provjeri način plaćanja.",
  canceled: "Pretplata je istekla.",
  unpaid: "Zadnja naplata nije uspjela i pristup je pauziran. Provjeri način plaćanja.",
  incomplete: "Kupnja nije dovršena. Pokušaj ponovno.",
  incomplete_expired: "Kupnja nije dovršena. Pokušaj ponovno.",
  paused: "Pretplata je pauzirana.",
};

/** Zajednicko stanje kupnje/portala za ekran uvida i puni paywall. */
function useBillingState(familyId: string) {
  const { data: myRole } = useMyFamilyRole();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");

  const { data: subscription } = useQuery({
    queryKey: ["family-subscription", familyId],
    queryFn: async () => {
      const { data, error: qError } = await supabase
        .from("family_subscriptions")
        .select("status, stripe_subscription_id")
        .eq("family_id", familyId)
        .maybeSingle();
      if (qError) throw qError;
      return data;
    },
  });

  async function open(
    path: "/api/billing/checkout" | "/api/billing/portal",
    interval: BillingInterval = "monthly",
  ) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      window.location.assign(await startBillingFlow(path, familyId, interval));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function exportData() {
    if (exporting) return;
    setExporting(true);
    setExportError("");
    try {
      await downloadFamilyExport();
    } catch {
      setExportError("Izvoz nije uspio. Pokušaj ponovno.");
    } finally {
      setExporting(false);
    }
  }

  return {
    isOwner: myRole === "owner",
    status: subscription?.status ?? "none",
    hasStripeSubscription: Boolean(subscription?.stripe_subscription_id),
    busy,
    error,
    exporting,
    exportError,
    open,
    exportData,
  };
}

function signOut() {
  void supabase.auth.signOut().then(() => window.location.assign("/auth"));
}

function ReviewScreen({
  familyId,
  reviewUntil,
  onContinue,
}: {
  familyId: string;
  reviewUntil: string | null;
  onContinue: () => void;
}) {
  const state = useBillingState(familyId);
  return (
    <ReviewCard
      isOwner={state.isOwner}
      reviewUntil={reviewUntil}
      statusText={STATUS_TEXT[state.status] ?? STATUS_TEXT["none"]!}
      hasStripeSubscription={state.hasStripeSubscription}
      busy={state.busy}
      error={state.error}
      exporting={state.exporting}
      exportError={state.exportError}
      onSubscribe={(interval) => void state.open("/api/billing/checkout", interval)}
      onPortal={() => void state.open("/api/billing/portal")}
      onContinue={onContinue}
      onExport={() => void state.exportData()}
      onSignOut={signOut}
    />
  );
}

function Paywall({ familyId }: { familyId: string }) {
  const state = useBillingState(familyId);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-5 py-10">
      <h1 className="text-2xl font-bold tracking-tight">Tejla čeka tebe.</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        {STATUS_TEXT[state.status] ?? STATUS_TEXT["none"]}
      </p>
      <div className="card-soft mt-6 space-y-4 p-5">
        {state.isOwner ? (
          <>
            {state.hasStripeSubscription ? (
              <button
                type="button"
                disabled={state.busy}
                onClick={() => void state.open("/api/billing/portal")}
                className="w-full rounded-3xl px-6 py-4 text-base font-bold text-primary-foreground disabled:opacity-60"
                style={{
                  backgroundImage: "var(--gradient-primary)",
                  boxShadow: "var(--shadow-float)",
                }}
              >
                Upravljaj pretplatom
              </button>
            ) : null}
            <PricingOptions
              busy={state.busy}
              onSubscribe={(interval) => void state.open("/api/billing/checkout", interval)}
            />
            {state.error ? (
              <p className="text-sm font-medium text-destructive">{state.error}</p>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            Pretplatom upravlja vlasnik vašeg obiteljskog prostora. Zamoli ga da je obnovi pa se
            vrati ovdje.
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Tvoji podaci su sigurni i čekaju te: ništa se ne briše dok je pretplata neaktivna.
        </p>
        <button
          type="button"
          disabled={state.exporting}
          onClick={() => void state.exportData()}
          className="w-full rounded-3xl px-6 py-2 text-sm font-semibold text-accent-foreground underline underline-offset-2 disabled:opacity-60"
        >
          {state.exporting ? "Pripremam izvoz..." : "Preuzmi svoje podatke (JSON)"}
        </button>
        {state.exportError ? (
          <p className="text-sm font-medium text-destructive">{state.exportError}</p>
        ) : null}
        <button
          type="button"
          onClick={signOut}
          className="w-full rounded-3xl border border-border px-6 py-3 text-sm font-semibold text-muted-foreground"
        >
          Odjavi se
        </button>
      </div>
    </main>
  );
}
