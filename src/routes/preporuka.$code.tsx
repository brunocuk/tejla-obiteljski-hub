import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { StorageConsentDialog } from "@/components/StorageConsent";
import { storeReferralCode } from "@/lib/referral-client";
import { hasStorageChoice } from "@/lib/storage-consent";

/**
 * Ulaz kroz link preporuke: kod i vrijeme klika pamte se SAMO uz privolu za
 * svrhu "preporuke" (prozor se bez vazeceg odabira prikazuje odmah, prije
 * ikakvog neobveznog spremanja), zatim se ide na prijavu/registraciju.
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
  const [needsChoice, setNeedsChoice] = useState(false);

  useEffect(() => {
    if (hasStorageChoice()) {
      // storeReferralCode sam postuje odabir: bez svrhe "preporuke" ne sprema.
      storeReferralCode(code);
      void navigate({ to: "/auth", replace: true });
      return;
    }
    setNeedsChoice(true);
  }, [code, navigate]);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-5 py-10">
      <p className="text-sm text-muted-foreground">Samo trenutak...</p>
      {needsChoice ? (
        <StorageConsentDialog
          onDone={() => {
            storeReferralCode(code);
            void navigate({ to: "/auth", replace: true });
          }}
        />
      ) : null}
    </main>
  );
}
