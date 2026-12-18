import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";
import {
  SUBSCRIPTION_EFFECTIVE,
  SUBSCRIPTION_INTRO,
  SUBSCRIPTION_SECTIONS,
  SUBSCRIPTION_TITLE,
} from "@/lib/legal";

export const Route = createFileRoute("/pretplata")({
  head: () => ({
    meta: [
      { title: "Uvjeti pretplate · Tejla" },
      {
        name: "description",
        content: "Uvjeti pretplate na Tejlu: cijene, naplata, obnova, raskid i povrat.",
      },
    ],
  }),
  component: SubscriptionTermsPage,
});

function SubscriptionTermsPage() {
  return (
    <LegalPage
      title={SUBSCRIPTION_TITLE}
      intro={SUBSCRIPTION_INTRO}
      effective={SUBSCRIPTION_EFFECTIVE}
      sections={SUBSCRIPTION_SECTIONS}
      links={[
        { label: "Uvjeti korištenja", to: "/uvjeti" },
        { label: "Pravila privatnosti", to: "/privatnost" },
        { label: "Pohrana na uređaju", to: "/pohrana" },
      ]}
    />
  );
}
