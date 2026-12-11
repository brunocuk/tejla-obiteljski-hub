import { PricingOptions } from "@/components/PricingOptions";
import { formatReviewDate } from "@/lib/billing-review";
import type { BillingInterval } from "@/lib/pricing";

/**
 * Nacin uvida: 30 dana nakon isteka pristupa clanovi jos pregledavaju
 * postojece obveze (Matejin prijedlog kartice "Odaberi pretplatu" s
 * informacijom o uvidu, mail 7.12./11.12.2026.). ReviewCard je ekran koji
 * se prikazuje pri svakom otvaranju aplikacije u uvidu; ReviewBanner je
 * stalna traka iznad sadrzaja nakon "Nastavi pregledavati".
 */

export function ReviewCard({
  isOwner,
  reviewUntil,
  statusText,
  hasStripeSubscription,
  busy,
  error,
  exporting,
  exportError,
  onSubscribe,
  onPortal,
  onContinue,
  onExport,
  onSignOut,
}: {
  isOwner: boolean;
  reviewUntil: string | null;
  statusText: string;
  hasStripeSubscription: boolean;
  busy: boolean;
  error: string;
  exporting: boolean;
  exportError: string;
  onSubscribe: (interval: BillingInterval) => void;
  onPortal: () => void;
  onContinue: () => void;
  onExport: () => void;
  onSignOut: () => void;
}) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-5 py-10">
      <h1 className="text-2xl font-bold tracking-tight">Odaberi pretplatu</h1>
      <p className="mt-2 text-sm text-muted-foreground">{statusText}</p>
      <div className="card-soft mt-6 space-y-4 p-5">
        {isOwner ? (
          <>
            {hasStripeSubscription ? (
              <button
                type="button"
                disabled={busy}
                onClick={onPortal}
                className="w-full rounded-3xl border border-border px-6 py-3 text-sm font-semibold disabled:opacity-60"
              >
                Upravljaj pretplatom
              </button>
            ) : null}
            <PricingOptions busy={busy} onSubscribe={onSubscribe} />
            {error ? <p className="text-sm font-medium text-destructive">{error}</p> : null}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">
            Pretplatom upravlja vlasnik vašeg obiteljskog prostora. Zamoli ga da je obnovi pa se
            vrati ovdje.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Do <span className="font-semibold text-foreground">{formatReviewDate(reviewUntil)}</span>{" "}
          još možeš pregledavati postojeće obveze; novi unosi traže pretplatu. Ništa se ne briše.
        </p>
        <button
          type="button"
          onClick={onContinue}
          className="w-full rounded-3xl border border-border px-6 py-3 text-sm font-semibold"
        >
          Nastavi pregledavati
        </button>
        <button
          type="button"
          disabled={exporting}
          onClick={onExport}
          className="w-full rounded-3xl px-6 py-2 text-sm font-semibold text-accent-foreground underline underline-offset-2 disabled:opacity-60"
        >
          {exporting ? "Pripremam izvoz..." : "Preuzmi svoje podatke (JSON)"}
        </button>
        {exportError ? <p className="text-sm font-medium text-destructive">{exportError}</p> : null}
        <button
          type="button"
          onClick={onSignOut}
          className="w-full rounded-3xl border border-border px-6 py-3 text-sm font-semibold text-muted-foreground"
        >
          Odjavi se
        </button>
      </div>
    </main>
  );
}

export function ReviewBanner({
  reviewUntil,
  onOpenSubscribe,
}: {
  reviewUntil: string | null;
  onOpenSubscribe: () => void;
}) {
  return (
    <div className="sticky top-0 z-30 mx-auto w-full max-w-md bg-accent px-5 py-2.5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-accent-foreground">
          Uvid do {formatReviewDate(reviewUntil)} · samo pregled
        </p>
        <button
          type="button"
          onClick={onOpenSubscribe}
          className="shrink-0 rounded-full bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground"
        >
          Odaberi pretplatu
        </button>
      </div>
    </div>
  );
}
