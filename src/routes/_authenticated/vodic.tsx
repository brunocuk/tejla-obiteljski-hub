import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { OnboardingScreen } from "@/components/Onboarding";
import { useMyUserId } from "@/lib/family-workspace";

/**
 * Rucno otvaranje uvodnog vodica iz postavki (Matejin mail 18.12.2026.):
 * vodic se automatski prikazuje samo pri prvoj aktivaciji racuna, a ovdje
 * ga korisnik moze ponovno proci kad god pozeli.
 */
export const Route = createFileRoute("/_authenticated/vodic")({
  component: GuidePage,
});

function GuidePage() {
  const { data: uid } = useMyUserId();
  const navigate = useNavigate();

  if (!uid) return null;

  return (
    <OnboardingScreen
      uid={uid}
      onDone={() => void navigate({ to: "/inbox" })}
      onSkip={() => void navigate({ to: "/obitelj" })}
    />
  );
}
