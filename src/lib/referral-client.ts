/**
 * Klijentska strana programa preporuka: kod iz linka cuva se lokalno do
 * registracije (link vodi na /preporuka/<kod>, a racun nastaje kasnije,
 * kroz beta pozivnicu ili buducu otvorenu registraciju).
 */

const STORAGE_KEY = "tejla_ref";

export function storeReferralCode(raw: string): void {
  const code = raw.trim().toUpperCase();
  if (!/^[A-Z2-9]{6,12}$/.test(code)) return;
  try {
    localStorage.setItem(STORAGE_KEY, code);
  } catch {
    /* privatni mod i sl.: preporuka se tiho gubi, registracija radi dalje */
  }
}

export function readReferralCode(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

export function clearReferralCode(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* nista */
  }
}
