import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { storeReferralCode } from "@/lib/referral-client";

/**
 * Ulaz kroz link preporuke: zapamti kod i odvedi na prijavu/registraciju.
 * Kod se veze uz racun tek kad registracija stvarno prodje.
 */
export const Route = createFileRoute("/preporuka/$code")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Tejla preporuka" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: ReferralEntryPage,
});

function ReferralEntryPage() {
  const { code } = Route.useParams();
  const navigate = useNavigate();

  useEffect(() => {
    storeReferralCode(code);
    void navigate({ to: "/auth", replace: true });
  }, [code, navigate]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-5 py-10">
      <p className="text-sm text-muted-foreground">Samo trenutak...</p>
    </main>
  );
}
