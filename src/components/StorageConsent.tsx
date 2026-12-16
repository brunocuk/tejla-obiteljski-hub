import { useEffect, useState, type ReactNode } from "react";
import {
  ALL_PURPOSES,
  NECESSARY_ONLY,
  STORAGE_NOTICE_VERSION,
  hasStorageChoice,
  purgeOptionalStorage,
  saveStorageConsent,
  useStorageConsent,
  type StorageChoice,
  type StoragePurpose,
} from "@/lib/storage-consent";

/**
 * Privola za lokalnu pohranu (Matejin mail 16.12.2026., kopija doslovno):
 * jedan diskretan prozor prije prvog neobveznog spremanja, tri zasebne
 * svrhe (sve pocetno iskljucene), "Prihvati sve" i "Samo nuzno" jednako
 * vidljivi, promjena u svakom trenutku kroz Postavke pohrane (i prije
 * prijave, na /pohrana).
 */

const PURPOSES: { key: StoragePurpose; title: string; description: string }[] = [
  {
    key: "postavke",
    title: "Postavke aplikacije",
    description:
      "Pamćenje završetka uvodnog vodiča, dodavanja aplikacije na početni zaslon i stanja bočne trake.",
  },
  {
    key: "unosi",
    title: "Započeti i nedavni unosi",
    description:
      "Pamćenje nedovršenog nacrta te vrste, vremena i broja izdvojenih obveza u nedavnim unosima.",
  },
  {
    key: "preporuke",
    title: "Preporuke",
    description:
      "Pamćenje koda preporuke i vremena klika te povezivanje registracije i statusa kupnje s preporukom radi ostvarivanja kredita.",
  },
];

function PurposeToggles({
  value,
  onChange,
}: {
  value: StorageChoice;
  onChange: (next: StorageChoice) => void;
}) {
  return (
    <div className="space-y-3">
      {PURPOSES.map(({ key, title, description }) => (
        <label key={key} className="flex items-start justify-between gap-3">
          <span className="min-w-0">
            <span className="block text-sm font-semibold">{title}</span>
            <span className="block text-xs leading-relaxed text-muted-foreground">
              {description}
            </span>
          </span>
          <input
            type="checkbox"
            checked={value[key]}
            onChange={(e) => onChange({ ...value, [key]: e.target.checked })}
            className="mt-0.5 size-5 shrink-0 accent-[var(--color-primary)]"
          />
        </label>
      ))}
    </div>
  );
}

export function StorageConsentDialog({ onDone }: { onDone?: () => void }) {
  const [customize, setCustomize] = useState(false);
  // Sve neobvezne mogucnosti pocetno su iskljucene.
  const [choice, setChoice] = useState<StorageChoice>({ ...NECESSARY_ONLY });

  // Postojeci neobvezni zapisi korisnika koji jos nisu dali privolu uklanjaju
  // se prije ponovnog koristenja: dialog se prikazuje tocno u tom trenutku.
  useEffect(() => {
    if (!hasStorageChoice()) purgeOptionalStorage();
  }, []);

  const finish = (purposes: StorageChoice) => {
    saveStorageConsent(purposes);
    onDone?.();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-foreground/30">
      <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-t-3xl bg-background p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
        <h2 className="text-lg font-bold tracking-tight">
          Želiš li da Tejla zapamti tvoje postavke?
        </h2>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Na ovom uređaju možemo pamtiti postavke aplikacije, započete i nedavne unose. Ako
          dođeš putem preporuke, možemo zapamtiti kod te povezati tvoju registraciju i status
          kupnje s preporukom radi dodjele kredita.
        </p>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          Podatke ne koristimo za oglašavanje ni analitiku. Izbor možeš promijeniti u
          Postavkama pohrane.
        </p>

        {customize ? (
          <div className="mt-4 space-y-4">
            <PurposeToggles value={choice} onChange={setChoice} />
            <button
              type="button"
              onClick={() => finish(choice)}
              className="w-full rounded-3xl px-6 py-3.5 text-sm font-bold text-primary-foreground"
              style={{ backgroundImage: "var(--gradient-primary)", boxShadow: "var(--shadow-float)" }}
            >
              Spremi odabir
            </button>
          </div>
        ) : (
          <div className="mt-4 grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => finish({ ...ALL_PURPOSES })}
              className="rounded-3xl border border-border px-4 py-3.5 text-sm font-bold"
            >
              Prihvati sve
            </button>
            <button
              type="button"
              onClick={() => finish({ ...NECESSARY_ONLY })}
              className="rounded-3xl border border-border px-4 py-3.5 text-sm font-bold"
            >
              Samo nužno
            </button>
          </div>
        )}

        <p className="mt-4 text-center text-xs text-muted-foreground">
          {customize ? null : (
            <>
              <button
                type="button"
                onClick={() => setCustomize(true)}
                className="font-semibold underline underline-offset-2"
              >
                Prilagodi postavke
              </button>{" "}
              ·{" "}
            </>
          )}
          <a
            href="/privatnost"
            target="_blank"
            rel="noreferrer"
            className="font-semibold underline underline-offset-2"
          >
            Saznaj više
          </a>
        </p>
      </div>
    </div>
  );
}

/** Kartica za promjenu/povlacenje odabira; radi i prije prijave (/pohrana). */
export function StorageSettingsCard() {
  const record = useStorageConsent();
  const [draft, setDraft] = useState<StorageChoice | null>(null);
  const [savedNote, setSavedNote] = useState(false);
  const value = draft ?? record?.purposes ?? { ...NECESSARY_ONLY };

  return (
    <section className="card-soft space-y-4 p-5">
      <div>
        <h2 className="text-base font-bold tracking-tight">Postavke pohrane</h2>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Što Tejla smije pamtiti na ovom uređaju. Prijava i osnovne funkcionalnosti rade
          neovisno o odabiru. Povlačenjem privole uklanjaju se pripadajući zapisi s uređaja.
        </p>
      </div>
      <PurposeToggles
        value={value}
        onChange={(next) => {
          setDraft(next);
          setSavedNote(false);
        }}
      />
      <button
        type="button"
        onClick={() => {
          saveStorageConsent(value);
          setDraft(null);
          setSavedNote(true);
        }}
        className="w-full rounded-3xl px-6 py-3 text-sm font-bold text-primary-foreground"
        style={{ backgroundImage: "var(--gradient-primary)", boxShadow: "var(--shadow-float)" }}
      >
        Spremi odabir
      </button>
      {savedNote ? (
        <p className="text-center text-xs font-semibold text-accent-foreground">
          Odabir je spremljen.
        </p>
      ) : null}
      <p className="text-xs leading-relaxed text-muted-foreground">
        {record
          ? `Zadnji odabir: ${new Date(record.at).toLocaleDateString("hr-HR")} · verzija obavijesti ${record.version}.`
          : `Odabir još nije napravljen · verzija obavijesti ${STORAGE_NOTICE_VERSION}.`}{" "}
        Odabir vrijedi najdulje šest mjeseci, odnosno do promjene, odjave ili brisanja računa.
      </p>
    </section>
  );
}

/**
 * Prikazuje prozor privole prijavljenim korisnicima koji (jos) nemaju vazeci
 * odabir. Aplikacija ispod normalno radi: guardovi do odabira ne diraju
 * neobveznu pohranu, pa prozor nista ne mora blokirati.
 */
export function StorageConsentGate({ children }: { children: ReactNode }) {
  const record = useStorageConsent();
  return (
    <>
      {children}
      {record ? null : <StorageConsentDialog />}
    </>
  );
}
