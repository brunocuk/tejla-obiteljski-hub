import { createContext, useContext } from "react";

/**
 * Nacin uvida (30 dana nakon isteka pristupa): clanovi pregledavaju
 * postojece obveze, novi unosi traze pretplatu. Context puni BillingGate;
 * potrosaci (inbox, kalendar) po njemu gase povrsine za unos.
 */
export type BillingReview = {
  /** True dok traje razdoblje uvida (pristup istekao, uvid jos nije). */
  review: boolean;
  /** ISO trenutak do kojeg uvid traje (za prikaz datuma). */
  reviewUntil: string | null;
  /** Ponovno otvara ekran s izborom pretplate. */
  openSubscribe: () => void;
};

export const BillingReviewContext = createContext<BillingReview>({
  review: false,
  reviewUntil: null,
  openSubscribe: () => undefined,
});

export function useBillingReview(): BillingReview {
  return useContext(BillingReviewContext);
}

export function formatReviewDate(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("hr-HR", { dateStyle: "medium" }).format(date);
}
