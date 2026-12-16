import { createFileRoute } from "@tanstack/react-router";
import { StorageSettingsCard } from "@/components/StorageConsent";

/**
 * Postavke pohrane, dostupne i PRIJE prijave (Matejin mail 16.12.2026.):
 * korisnik u svakom trenutku moze promijeniti ili povuci svoj izbor.
 * Klijentska ruta (odabir zivi u pregledniku), zato bez SSR-a.
 */
export const Route = createFileRoute("/pohrana")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Postavke pohrane · Tejla" },
      {
        name: "description",
        content: "Odaberi što Tejla smije pamtiti na tvom uređaju.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: StorageSettingsPage,
});

function StorageSettingsPage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-5 py-10">
      <StorageSettingsCard />
      <p className="mt-6 text-center text-xs text-muted-foreground">
        <a href="/auth" className="underline underline-offset-2">
          Natrag na prijavu
        </a>{" "}
        ·{" "}
        <a href="/privatnost" className="underline underline-offset-2">
          Pravila privatnosti
        </a>
      </p>
    </main>
  );
}
