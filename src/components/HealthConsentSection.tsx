import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { HeartPulse } from "lucide-react";
import {
  canManageHealthConsents,
  healthAiConsentText,
  healthSaveConsentText,
  useMemberConsents,
  type HealthPurpose,
} from "@/lib/consents";
import {
  getHealthRevokeImpact,
  grantHealthConsent,
  revokeHealthConsent,
} from "@/lib/consents.functions";
import { supabase } from "@/integrations/supabase/client";
import { HealthDetachedReview } from "@/components/HealthDetachedReview";
import type { DetachedHealthEvent } from "@/lib/consents.server";
import type { FamilyMemberRow } from "@/lib/family-workspace";

/** Hrvatski oblik uz broj: hrCount(2, "termin", "termina", "termina") → "2 termina". */
function hrCount(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
}

type RevokePreview = {
  loading: boolean;
  deleteCount: number;
  detachCount: number;
  reminderCount: number;
};

/**
 * Dvije zdravstvene opcije po clanu (mail "PRIVOLE" 16.11.): spremanje
 * zdravstvenih termina i AI izdvajanje iz uputnice/slike. Obje su pocetno
 * iskljucene; ukljucivanje trazi izricitu privolu (tekst se prikazuje prije
 * potvrde), povlacenje ide odmah. Tko smije mijenjati odreduje
 * canManageHealthConsents (server provjerava isto pravilo).
 */
export function HealthConsentSection({
  member,
  familyId,
  familyName,
  myUserId,
  iAmFamilyAdult,
}: {
  member: FamilyMemberRow;
  familyId: string;
  familyName: string;
  myUserId: string | null | undefined;
  iAmFamilyAdult: boolean;
}) {
  const queryClient = useQueryClient();
  const grant = useServerFn(grantHealthConsent);
  const revoke = useServerFn(revokeHealthConsent);
  const loadRevokeImpact = useServerFn(getHealthRevokeImpact);
  const { data: consents = {} } = useMemberConsents(familyId);
  const state = consents[member.id] ?? { save: false, ai: false, account: null };
  const [confirming, setConfirming] = useState<HealthPurpose | null>(null);
  // Povlacenje privole za spremanje brise zdravstvene termine (Matejina
  // odluka 23.11., opcija b), pa prije potvrde prikazujemo sto ce se izbrisati.
  const [revokePreview, setRevokePreview] = useState<RevokePreview | null>(null);
  // Nakon povlacenja: zajednicki termini s kojih je osoba uklonjena, za
  // pregled naslova/biljeski (zdravstveni podatak u slobodnom tekstu).
  const [reviewEvents, setReviewEvents] = useState<DetachedHealthEvent[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const canManage = canManageHealthConsents(
    {
      id: member.id,
      member_type: member.member_type,
      linked_user_id: member.linked_user_id,
      age_group: member.age_group ?? null,
      sixteen_confirmed_at: member.sixteen_confirmed_at ?? null,
    },
    myUserId,
    iAmFamilyAdult,
  );

  const isSelf = Boolean(myUserId && member.linked_user_id === myUserId);
  const teenManagesOwn =
    member.member_type === "child" &&
    Boolean(member.linked_user_id) &&
    (member.age_group === "16-17" || Boolean(member.sixteen_confirmed_at));

  const name = member.name?.trim() || "člana";
  const texts: Record<HealthPurpose, string> = {
    "zdravstveno-spremanje": healthSaveConsentText(name, familyName),
    "zdravstveno-ai": healthAiConsentText(name, familyName),
  };
  const labels: Record<HealthPurpose, string> = {
    "zdravstveno-spremanje": "Spremanje zdravstvenih termina",
    "zdravstveno-ai": "AI izdvajanje termina iz uputnice ili slike",
  };
  const active: Record<HealthPurpose, boolean> = {
    "zdravstveno-spremanje": state.save,
    "zdravstveno-ai": state.ai,
  };

  const apply = async (purpose: HealthPurpose, enable: boolean) => {
    setBusy(true);
    setError("");
    try {
      if (enable) {
        await grant({ data: { familyMemberId: member.id, purpose } });
      } else {
        const result = await revoke({ data: { familyMemberId: member.id, purpose } });
        if (purpose === "zdravstveno-spremanje" && result.detachedForReview.length) {
          setReviewEvents(result.detachedForReview);
        }
      }
      await queryClient.invalidateQueries({ queryKey: ["member-consents", familyId] });
      if (!enable && purpose === "zdravstveno-spremanje") {
        // Uz privolu su obrisani i zdravstveni termini clana.
        await queryClient.invalidateQueries({ queryKey: ["family-events", familyId] });
      }
      setConfirming(null);
      setRevokePreview(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Spremanje nije uspjelo.");
    } finally {
      setBusy(false);
    }
  };

  const startSaveRevoke = async () => {
    setError("");
    setConfirming(null);
    setRevokePreview({ loading: true, deleteCount: 0, detachCount: 0, reminderCount: 0 });
    try {
      const impact = await loadRevokeImpact({ data: { familyMemberId: member.id } });
      setRevokePreview({ loading: false, ...impact });
    } catch (err) {
      setRevokePreview(null);
      setError(err instanceof Error && err.message ? err.message : "Provjera nije uspjela.");
    }
  };

  return (
    <div className="space-y-3">
      <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        <HeartPulse className="size-4" strokeWidth={2.2} />
        Zdravstveni termini
      </h3>
      {!canManage ? (
        <p className="rounded-2xl border border-border px-4 py-3 text-sm font-medium text-muted-foreground">
          {teenManagesOwn
            ? `Ove opcije uključuje i isključuje ${name} u svojem računu. Trenutno: spremanje ${state.save ? "uključeno" : "isključeno"}, AI izdvajanje ${state.ai ? "uključeno" : "isključeno"}.`
            : "Ove opcije potvrđuje svaki punoljetni član za sebe."}
        </p>
      ) : (
        (Object.keys(labels) as HealthPurpose[]).map((purpose) => (
          <div key={purpose} className="rounded-2xl border border-border p-4">
            <label className="flex items-center justify-between gap-3 text-sm font-semibold">
              {labels[purpose]}
              <input
                type="checkbox"
                checked={active[purpose]}
                disabled={busy}
                onChange={(e) => {
                  if (e.target.checked) {
                    setRevokePreview(null);
                    setConfirming(purpose);
                  } else if (purpose === "zdravstveno-spremanje") {
                    // Brise podatke, pa prvo potvrda s predpregledom.
                    void startSaveRevoke();
                  } else {
                    // AI privola: samo zaustavlja daljnju obradu, nista se ne brise.
                    void apply(purpose, false);
                  }
                }}
                className="size-5 shrink-0 accent-[var(--color-primary)]"
              />
            </label>
            {confirming === purpose && !active[purpose] ? (
              <div className="mt-3 space-y-3 rounded-2xl bg-primary-soft p-4">
                {isSelf && teenManagesOwn ? (
                  <p className="text-xs font-medium text-accent-foreground">
                    Kad uključiš ovu opciju, zdravstveni unos za tebe može napraviti i tvoj
                    ovlašteni roditelj ili skrbnik u ovom prostoru.
                  </p>
                ) : null}
                <p className="text-sm leading-relaxed text-accent-foreground">{texts[purpose]}</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirming(null)}
                    className="flex-1 rounded-2xl border border-border bg-background px-4 py-2.5 text-sm font-semibold text-muted-foreground"
                  >
                    Odustani
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void apply(purpose, true)}
                    className="flex-1 rounded-2xl px-4 py-2.5 text-sm font-bold text-primary-foreground disabled:opacity-60"
                    style={{ backgroundImage: "var(--gradient-primary)" }}
                  >
                    {busy ? "Spremam…" : "Izričito pristajem"}
                  </button>
                </div>
              </div>
            ) : null}
            {purpose === "zdravstveno-spremanje" && revokePreview && active[purpose] ? (
              <div className="mt-3 space-y-3 rounded-2xl bg-primary-soft p-4">
                {revokePreview.loading ? (
                  <p className="text-sm font-medium text-accent-foreground">
                    Provjeravam što će se izbrisati…
                  </p>
                ) : (
                  <>
                    <p className="text-sm leading-relaxed text-accent-foreground">
                      Povlačenjem privole Tejla prestaje spremati zdravstvene termine za{" "}
                      <strong>{name}</strong>
                      {revokePreview.deleteCount || revokePreview.detachCount
                        ? " i trajno briše postojeće:"
                        : ". Spremljenih zdravstvenih termina trenutno nema, pa se ništa ne briše."}
                    </p>
                    {revokePreview.deleteCount || revokePreview.detachCount ? (
                      <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-accent-foreground">
                        {revokePreview.deleteCount ? (
                          <li>
                            {hrCount(
                              revokePreview.deleteCount,
                              "zdravstveni termin",
                              "zdravstvena termina",
                              "zdravstvenih termina",
                            )}
                            {revokePreview.reminderCount
                              ? ` s ${hrCount(revokePreview.reminderCount, "podsjetnikom", "podsjetnika", "podsjetnika")}`
                              : ""}
                          </li>
                        ) : null}
                        {revokePreview.detachCount ? (
                          <li>
                            iz{" "}
                            {hrCount(
                              revokePreview.detachCount,
                              "zajedničkog termina",
                              "zajednička termina",
                              "zajedničkih termina",
                            )}{" "}
                            uklanja se samo {name}; termin i podaci ostalih osoba ostaju
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </>
                )}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setRevokePreview(null)}
                    className="flex-1 rounded-2xl border border-border bg-background px-4 py-2.5 text-sm font-semibold text-muted-foreground"
                  >
                    Odustani
                  </button>
                  <button
                    type="button"
                    disabled={busy || revokePreview.loading}
                    onClick={() => void apply("zdravstveno-spremanje", false)}
                    className="flex-1 rounded-2xl bg-destructive px-4 py-2.5 text-sm font-bold text-destructive-foreground disabled:opacity-60"
                  >
                    {busy
                      ? "Povlačim…"
                      : revokePreview.deleteCount || revokePreview.detachCount
                        ? "Povuci i izbriši"
                        : "Povuci privolu"}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ))
      )}
      {reviewEvents?.length ? (
        <HealthDetachedReview
          memberName={name}
          events={reviewEvents}
          onSave={async (id, title, notes) => {
            const { error: saveError } = await supabase
              .from("family_events")
              .update({ title, notes: notes || null })
              .eq("id", id);
            if (saveError) throw new Error(saveError.message);
            await queryClient.invalidateQueries({ queryKey: ["family-events", familyId] });
          }}
          onDone={() => setReviewEvents(null)}
        />
      ) : null}
      {error ? <p className="text-sm font-medium text-destructive">{error}</p> : null}
      <p className="text-xs leading-relaxed text-muted-foreground">
        Obje opcije su početno isključene i mogu se povući zasebno u bilo kojem trenutku. Obične
        obveze rade i bez njih. Povlačenjem privole za spremanje brišu se spremljeni zdravstveni
        termini te osobe; povlačenjem AI privole zaustavlja se daljnja obrada, a spremljeni termini
        ostaju dok vrijedi privola za spremanje.
      </p>
    </div>
  );
}
