import { allowsStorage } from "./storage-consent";

/**
 * Klijentska strana programa preporuka: kod iz linka cuva se lokalno do
 * registracije (link vodi na /preporuka/<kod>, a racun nastaje kasnije,
 * kroz beta pozivnicu ili buducu otvorenu registraciju).
 * Pamti se SAMO uz privolu za svrhu "preporuke", zajedno s vremenom klika,
 * i vrijedi najdulje 30 dana od klika (Matejin mail 16.12.2026.).
 */

const STORAGE_KEY = "tejla_ref";
const CLICKED_AT_KEY = "tejla_ref_at";
const MAX_REF_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function storeReferralCode(raw: string): void {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z2-9]{6,12}$/.test(code)) return;
  if (!allowsStorage("preporuke")) return;
  try {
    localStorage.setItem(STORAGE_KEY, code);
    localStorage.setItem(CLICKED_AT_KEY, new Date().toISOString());
  } catch {
    /* privatni mod i sl.: preporuka se tiho gubi, registracija radi dalje */
  }
}

export function readReferralCode(): string {
  if (!allowsStorage("preporuke")) return "";
  try {
    const code = localStorage.getItem(STORAGE_KEY) ?? "";
    if (!code) return "";
    const clickedAt = Date.parse(localStorage.getItem(CLICKED_AT_KEY) ?? "");
    // Bez vremena klika (stari zapis) ili stariji od 30 dana: kod vise ne vrijedi.
    if (!Number.isFinite(clickedAt) || Date.now() - clickedAt > MAX_REF_AGE_MS) {
      clearReferralCode();
      return "";
    }
    return code;
  } catch {
    return "";
  }
}

export function clearReferralCode(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(CLICKED_AT_KEY);
  } catch {
    /* nista */
  }
}
