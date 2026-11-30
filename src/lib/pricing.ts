/**
 * Prikazne cijene pretplate (Matejin cjenik, 30.11.2026.). Stvarni iznosi
 * zive u Stripe price objektima (STRIPE_PRICE_MONTHLY/_YEARLY); ove
 * konstante su SAMO za prikaz i moraju se mijenjati zajedno sa Stripeom.
 */
export const PRICING = {
  monthly: {
    interval: "monthly" as const,
    title: "Mjesečna pretplata",
    price: "7,99 €",
    note: "mjesečno",
  },
  yearly: {
    interval: "yearly" as const,
    title: "Godišnja pretplata",
    price: "69,99 €",
    note: "samo 5,83 € mjesečno",
    badge: "Ušteda 27 %",
  },
  tagline: "Jedna pretplata za cijelu obitelj.",
  trialLine: "14 dana besplatno, bez kartice.",
};

export type BillingInterval = "monthly" | "yearly";
