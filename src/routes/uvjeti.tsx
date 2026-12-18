import { createFileRoute } from "@tanstack/react-router";
import { LegalPage } from "@/components/LegalPage";
import { LEGAL_EFFECTIVE, TERMS_INTRO, TERMS_SECTIONS, TERMS_TITLE } from "@/lib/legal";

export const Route = createFileRoute("/uvjeti")({
  head: () => ({
    meta: [
      { title: "Uvjeti korištenja · Tejla" },
      {
        name: "description",
        content: "Uvjeti korištenja Tejle: registracija, probno razdoblje, obitelj i raskid.",
      },
    ],
  }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <LegalPage
      title={TERMS_TITLE}
      intro={TERMS_INTRO}
      effective={LEGAL_EFFECTIVE}
      sections={TERMS_SECTIONS}
      links={[
        { label: "Pravila privatnosti", to: "/privatnost" },
        { label: "Uvjeti pretplate", to: "/pretplata" },
        { label: "Pohrana na uređaju", to: "/pohrana" },
      ]}
    />
  );
}
