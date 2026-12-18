import { useSyncExternalStore } from "react";

/**
 * Privola za neobveznu lokalnu pohranu (Matejin mail 16.12.2026.):
 * prije prvog neobveznog spremanja korisnik bira sto Tejla smije pamtiti
 * na uredjaju. Tri zasebne svrhe, sve pocetno iskljucene; Supabase sesija
 * i sam zapis odabira su tehnicki nuzni pa privolu ne trebaju.
 * Odabir (ukljucivo odbijanje) vrijedi najdulje 6 mjeseci, do promjene
 * odabira, odjave ili brisanja racuna (zapis je u clearTejlaLocalData).
 * Evidentiraju se odabrane svrhe, vrijeme i verzija obavijesti.
 */

export type StoragePurpose = "postavke" | "unosi" | "preporuke";

export type StorageChoice = Record<StoragePurpose, boolean>;

export type StorageConsentRecord = {
  version: string;
  at: string;
  purposes: StorageChoice;
};

/*
 * POHRANA 1.0 = radna kopija dialoga (16.12.2026.); POHRANA 2.0 = objavljena
 * "Obavijest o kolačićima i pohrani na uređaju, verzija 1.0" (paket
 * 16.12.2026., primjena od 19.12.2026.). Podizanje verzije namjerno
 * poništava stare zapise pa se odabir traži ponovno uz konačni tekst.
 */
export const STORAGE_NOTICE_VERSION = "POHRANA 2.0";
export const STORAGE_CONSENT_KEY = "tejla-storage-consent";

/** "Najdulje sest mjeseci": nakon isteka se odabir trazi ponovno. */
const MAX_CHOICE_AGE_MS = 183 * 24 * 60 * 60 * 1000;

export const NECESSARY_ONLY: StorageChoice = { postavke: false, unosi: false, preporuke: false };
export const ALL_PURPOSES: StorageChoice = { postavke: true, unosi: true, preporuke: true };

/** Neobvezni zapisi po svrsi; povlacenje privole ih uklanja. */
const PURPOSE_KEYS: Record<StoragePurpose, { exact: string[]; prefixes: string[] }> = {
  postavke: { exact: ["tejla-pwa-installed"], prefixes: ["tejla-onboarding-"] },
  unosi: { exact: ["family-hub-events", "family-hub-recent"], prefixes: [] },
  preporuke: { exact: ["tejla_ref", "tejla_ref_at"], prefixes: [] },
};

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedRecord: StorageConsentRecord | null = null;

function safeRead(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(STORAGE_CONSENT_KEY);
  } catch {
    return null;
  }
}

function parseRecord(raw: string | null): StorageConsentRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StorageConsentRecord> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.version !== STORAGE_NOTICE_VERSION) return null;
    const at = Date.parse(String(parsed.at ?? ""));
    if (!Number.isFinite(at) || Date.now() - at > MAX_CHOICE_AGE_MS) return null;
    const purposes = parsed.purposes as Partial<StorageChoice> | undefined;
    if (!purposes || typeof purposes !== "object") return null;
    return {
      version: STORAGE_NOTICE_VERSION,
      at: new Date(at).toISOString(),
      purposes: {
        postavke: purposes.postavke === true,
        unosi: purposes.unosi === true,
        preporuke: purposes.preporuke === true,
      },
    };
  } catch {
    return null;
  }
}

function snapshot(): StorageConsentRecord | null {
  const raw = safeRead();
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedRecord = parseRecord(raw);
  }
  return cachedRecord;
}

export function readStorageConsent(): StorageConsentRecord | null {
  return snapshot();
}

/** Je li korisnik uopce napravio (jos vazeci) odabir, ukljucivo "Samo nuzno". */
export function hasStorageChoice(): boolean {
  return snapshot() !== null;
}

/** Smije li se za ovu svrhu pisati/citati neobvezna lokalna pohrana. */
export function allowsStorage(purpose: StoragePurpose): boolean {
  return snapshot()?.purposes[purpose] === true;
}

function clearSidebarCookie() {
  if (typeof document === "undefined") return;
  try {
    document.cookie = "sidebar_state=; path=/; max-age=0";
  } catch {
    /* kolacici nedostupni: nema sto obrisati */
  }
}

/** Ukloni neobvezne zapise navedenih svrha (default: svih). */
export function purgeOptionalStorage(purposes: StoragePurpose[] = ["postavke", "unosi", "preporuke"]) {
  if (typeof window === "undefined") return;
  for (const purpose of purposes) {
    const { exact, prefixes } = PURPOSE_KEYS[purpose];
    for (const storage of [window.localStorage, window.sessionStorage]) {
      try {
        const keys: string[] = [];
        for (let i = 0; i < storage.length; i += 1) {
          const key = storage.key(i);
          if (!key) continue;
          if (exact.includes(key) || prefixes.some((p) => key.startsWith(p))) keys.push(key);
        }
        keys.forEach((key) => storage.removeItem(key));
      } catch {
        /* privatni mod i sl.: nema pohrane pa ni ciscenja */
      }
    }
    if (purpose === "postavke") clearSidebarCookie();
  }
}

/**
 * Spremi odabir i odmah ga provedi: svrhe koje (vise) nisu dopustene gube
 * svoje zapise. Vraca spremljeni zapis.
 */
export function saveStorageConsent(purposes: StorageChoice): StorageConsentRecord {
  const record: StorageConsentRecord = {
    version: STORAGE_NOTICE_VERSION,
    at: new Date().toISOString(),
    purposes: {
      postavke: purposes.postavke === true,
      unosi: purposes.unosi === true,
      preporuke: purposes.preporuke === true,
    },
  };
  try {
    window.localStorage.setItem(STORAGE_CONSENT_KEY, JSON.stringify(record));
  } catch {
    /* privatni mod: odabir vrijedi samo u memoriji ove kartice */
    cachedRaw = safeRead();
    cachedRecord = record;
  }
  purgeOptionalStorage(
    (Object.keys(record.purposes) as StoragePurpose[]).filter((p) => !record.purposes[p]),
  );
  listeners.forEach((l) => l());
  return record;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Reaktivni pogled na trenutni odabir (null = odabir se tek treba napraviti). */
export function useStorageConsent(): StorageConsentRecord | null {
  return useSyncExternalStore(subscribe, snapshot, () => null);
}
