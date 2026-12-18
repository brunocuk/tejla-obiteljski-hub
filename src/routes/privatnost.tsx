import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";
import { LEGAL_EFFECTIVE, PRIVACY_INTRO, PRIVACY_SECTIONS, PRIVACY_TITLE } from "@/lib/legal";

export const Route = createFileRoute("/privatnost")({
  head: () => ({
    meta: [
      { title: "Pravila privatnosti · Tejla" },
      {
        name: "description",
        content: "Kako Tejla obrađuje osobne podatke: računi, obitelj, djeca, AI i vaša prava.",
      },
    ],
  }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <LegalPage
      title={PRIVACY_TITLE}
      intro={PRIVACY_INTRO}
      effective={LEGAL_EFFECTIVE}
      sections={PRIVACY_SECTIONS}
      links={[
        { label: "Uvjeti korištenja", to: "/uvjeti" },
        { label: "Uvjeti pretplate", to: "/pretplata" },
        { label: "Pohrana na uređaju", to: "/pohrana" },
      ]}
    />
  );
}
