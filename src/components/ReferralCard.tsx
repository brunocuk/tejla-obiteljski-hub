import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Gift } from "lucide-react";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { getReferralOverview } from "@/lib/referrals.functions";

/**
 * "Preporuči Tejlu. Plaćaj manje." (Matejin mockup, 30.11.2026.): kredit,
 * brojke preporuka i link za dijeljenje. Vidljiva tek kad je naplata
 * uključena (billing_settings.enforced): prije lansiranja preporuke se ne
 * mogu kvalificirati (nema kupnji), a link bi vodio na zatvorenu
 * registraciju.
 */
export function ReferralCard({ isAdult }: { isAdult: boolean }) {
  const [copied, setCopied] = useState(false);
  const overviewFn = useServerFn(getReferralOverview);

  const { data: enforced = false } = useQuery({
    queryKey: ["billing-enforced"],
    enabled: isAdult,
    queryFn: async () => {
      const { data } = await supabase.from("billing_settings").select("enforced").maybeSingle();
      return data?.enforced === true;
    },
  });

  const { data: overview } = useQuery({
    queryKey: ["referral-overview"],
    enabled: isAdult && enforced,
    staleTime: 60 * 1000,
    queryFn: async () => overviewFn(),
  });

  if (!isAdult || !enforced || !overview) return null;

  const rewardLabel = overview.rewardEur.toFixed(2).replace(".", ",");

  async function share() {
    const text = `Isprobaj Tejlu, obiteljskog organizatora: ${overview!.link}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: "Tejla", text, url: overview!.link });
        return;
      }
    } catch {
      /* korisnik odustao od dijeljenja: nije greska */
      return;
    }
    try {
      await navigator.clipboard.writeText(overview!.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* clipboard nedostupan: link je ionako ispisan na kartici */
    }
  }

  return (
    <section className="mt-7 rounded-3xl border border-border p-5">
      <div className="flex items-center gap-2">
        <Gift className="size-5 text-accent-foreground" strokeWidth={2} />
        <h2 className="text-base font-bold tracking-tight">Preporuči Tejlu. Plaćaj manje.</h2>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        Za svaku uspješnu preporuku poklanjamo ti {rewardLabel} € za tvoju pretplatu.
      </p>

      <div className="card-soft mt-4 space-y-3 p-4">
        {overview.creditEur !== null ? (
          <div>
            <p className="text-xs font-semibold text-muted-foreground">Tvoj Tejla kredit</p>
            <p className="text-2xl font-bold tracking-tight">
              {overview.creditEur.toFixed(2).replace(".", ",")} €
            </p>
          </div>
        ) : null}
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Registrirane preporuke</span>
          <span className="font-semibold">{overview.registered}</span>
        </div>
        <div className="flex items-center justify-between text-sm">
          <span className="text-muted-foreground">Uspješne preporuke</span>
          <span className="font-semibold">{overview.credited}</span>
        </div>
        {overview.nextChargeEur !== null && overview.creditEur ? (
          <div className="rounded-2xl bg-accent px-4 py-3 text-sm">
            Tvoja sljedeća naplata:{" "}
            <span className="font-bold">
              {overview.nextChargeEur.toFixed(2).replace(".", ",")} €
            </span>
          </div>
        ) : null}
      </div>

      <p className="mt-4 break-all text-xs text-muted-foreground">{overview.link}</p>
      <button
        type="button"
        onClick={() => void share()}
        className="mt-3 flex w-full items-center justify-center gap-2 rounded-3xl border border-border px-6 py-3 text-sm font-semibold text-accent-foreground"
      >
        {copied ? "Link kopiran!" : "Podijeli svoj link"}
      </button>
      <p className="mt-3 text-xs text-muted-foreground">
        Kredit se obračunava kad osoba koju si preporučio/la kupi pretplatu i završi 30 dana
        plaćenog korištenja. Automatski umanjuje tvoju sljedeću naplatu; isplata u novcu nije
        moguća.
      </p>
    </section>
  );
}
