import { createFileRoute, Link } from "@tanstack/react-router";
import { SectionBody } from "@/components/LegalPage";
import { StorageSettingsCard } from "@/components/StorageConsent";
import {
  LEGAL_VERSION,
  STORAGE_NOTICE_EFFECTIVE,
  STORAGE_NOTICE_INTRO,
  STORAGE_NOTICE_SECTIONS,
  STORAGE_NOTICE_TITLE,
} from "@/lib/legal";

/**
 * Obavijest o kolačićima i pohrani na uređaju (konačni tekst, 16.12.2026.)
 * + postavke pohrane, dostupne i PRIJE prijave (Matejin mail 16.12.2026.):
 * korisnik u svakom trenutku moze promijeniti ili povuci svoj izbor.
 * Klijentska ruta (odabir zivi u pregledniku), zato bez SSR-a.
 */
export const Route = createFileRoute("/pohrana")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Pohrana na uređaju · Tejla" },
      {
        name: "description",
        content: "Obavijest o kolačićima i pohrani na uređaju te postavke pohrane.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: StorageSettingsPage,
});

function StorageSettingsPage() {
  return (
    <main className="mx-auto w-full max-w-2xl bg-background px-5 py-10">
      <p className="text-sm font-semibold text-muted-foreground">Tejla</p>
      <h1 className="mt-1 text-[28px] font-bold leading-tight tracking-tight text-foreground">
        {STORAGE_NOTICE_TITLE}
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Verzija {LEGAL_VERSION} · Primjenjuje se od {STORAGE_NOTICE_EFFECTIVE}
      </p>
      <p className="mt-4 text-sm text-muted-foreground">{STORAGE_NOTICE_INTRO}</p>

      <div className="mt-8">
        <StorageSettingsCard />
      </div>

      <div className="mt-8 space-y-6">
        {STORAGE_NOTICE_SECTIONS.map((section) => (
          <section key={section.title}>
            <h2 className="text-base font-bold text-foreground">{section.title}</h2>
            <SectionBody body={section.body} />
          </section>
        ))}
      </div>

      <div className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-6 text-sm font-semibold">
        <Link to="/privatnost" className="text-primary underline underline-offset-4">
          Pravila privatnosti
        </Link>
        <Link to="/auth" className="text-muted-foreground underline underline-offset-4">
          Natrag na prijavu
        </Link>
      </div>
    </main>
  );
}
