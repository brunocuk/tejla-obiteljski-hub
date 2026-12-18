import { useState } from "react";
import { PRICING, type BillingInterval } from "@/lib/pricing";

/**
 * Izbor pretplate po Matejinom cjeniku (30.11.2026.): dvije kartice
 * (mjesečna/godišnja s istaknutom uštedom), jedna pretplata za cijelu
 * obitelj. Gumb pokreće Stripe checkout s odabranim intervalom.
 */
export function PricingOptions({
  busy,
  onSubscribe,
  showTrialLine = false,
}: {
  busy: boolean;
  onSubscribe: (interval: BillingInterval) => void;
  showTrialLine?: boolean;
}) {
  const [interval, setInterval] = useState<BillingInterval>("yearly");

  const option = (plan: typeof PRICING.monthly | typeof PRICING.yearly) => {
    const selected = interval === plan.interval;
    return (
      <button
        key={plan.interval}
        type="button"
        onClick={() => setInterval(plan.interval)}
        aria-pressed={selected}
        className={`flex-1 rounded-3xl border p-4 text-left transition-colors ${
          selected ? "border-accent-foreground bg-accent" : "border-border"
        }`}
      >
        <p className="text-xs font-semibold text-muted-foreground">{plan.title}</p>
        <p className="mt-1 text-xl font-bold tracking-tight">{plan.price}</p>
        <p className="text-xs text-muted-foreground">{plan.note}</p>
        {"badge" in plan ? (
          <p className="mt-1 inline-block rounded-full bg-primary/10 px-2 py-0.5 text-xs font-bold text-accent-foreground">
            {plan.badge}
          </p>
        ) : null}
      </button>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex gap-3">
        {option(PRICING.monthly)}
        {option(PRICING.yearly)}
      </div>
      <p className="text-center text-sm font-semibold">{PRICING.tagline}</p>
      {showTrialLine ? (
        <p className="text-center text-xs text-muted-foreground">{PRICING.trialLine}</p>
      ) : null}
      <button
        type="button"
        disabled={busy}
        onClick={() => onSubscribe(interval)}
        className="w-full rounded-3xl px-6 py-4 text-base font-bold text-primary-foreground disabled:opacity-60"
        style={{ backgroundImage: "var(--gradient-primary)", boxShadow: "var(--shadow-float)" }}
      >
        Pretplati se
      </button>
      <p className="text-center text-xs text-muted-foreground">
        Kupnjom prihvaćaš{" "}
        <a
          href="/pretplata"
          target="_blank"
          rel="noreferrer"
          className="font-semibold underline underline-offset-2"
        >
          Uvjete pretplate
        </a>
        .
      </p>
    </div>
  );
}
