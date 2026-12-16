import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALL_PURPOSES,
  NECESSARY_ONLY,
  STORAGE_CONSENT_KEY,
  STORAGE_NOTICE_VERSION,
  allowsStorage,
  hasStorageChoice,
  purgeOptionalStorage,
  readStorageConsent,
  saveStorageConsent,
} from "./storage-consent";

function seedOptionalKeys() {
  window.localStorage.setItem("tejla-pwa-installed", "1");
  window.localStorage.setItem("tejla-onboarding-user-1", "done");
  window.localStorage.setItem("family-hub-events", "[]");
  window.localStorage.setItem("family-hub-recent", "[]");
  window.localStorage.setItem("tejla_ref", "ABC234");
  window.localStorage.setItem("tejla_ref_at", new Date().toISOString());
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("storage-consent", () => {
  it("bez zapisa nema odabira i nista neobvezno nije dopusteno", () => {
    expect(hasStorageChoice()).toBe(false);
    expect(allowsStorage("postavke")).toBe(false);
    expect(allowsStorage("unosi")).toBe(false);
    expect(allowsStorage("preporuke")).toBe(false);
  });

  it("saveStorageConsent evidentira svrhe, vrijeme i verziju obavijesti", () => {
    saveStorageConsent({ postavke: true, unosi: false, preporuke: true });
    const record = readStorageConsent();
    expect(record).not.toBeNull();
    expect(record!.version).toBe(STORAGE_NOTICE_VERSION);
    expect(Number.isFinite(Date.parse(record!.at))).toBe(true);
    expect(allowsStorage("postavke")).toBe(true);
    expect(allowsStorage("unosi")).toBe(false);
    expect(allowsStorage("preporuke")).toBe(true);
  });

  it("odbijanje ('Samo nuzno') je takodjer zapamcen odabir", () => {
    saveStorageConsent({ ...NECESSARY_ONLY });
    expect(hasStorageChoice()).toBe(true);
    expect(allowsStorage("postavke")).toBe(false);
  });

  it("spremanje odabira uklanja zapise svrha koje nisu dopustene", () => {
    seedOptionalKeys();
    saveStorageConsent({ postavke: true, unosi: false, preporuke: false });
    expect(window.localStorage.getItem("tejla-pwa-installed")).toBe("1");
    expect(window.localStorage.getItem("tejla-onboarding-user-1")).toBe("done");
    expect(window.localStorage.getItem("family-hub-events")).toBeNull();
    expect(window.localStorage.getItem("family-hub-recent")).toBeNull();
    expect(window.localStorage.getItem("tejla_ref")).toBeNull();
    expect(window.localStorage.getItem("tejla_ref_at")).toBeNull();
  });

  it("purgeOptionalStorage bez argumenta cisti sve neobvezne zapise", () => {
    seedOptionalKeys();
    purgeOptionalStorage();
    expect(window.localStorage.getItem("tejla-pwa-installed")).toBeNull();
    expect(window.localStorage.getItem("tejla-onboarding-user-1")).toBeNull();
    expect(window.localStorage.getItem("family-hub-events")).toBeNull();
    expect(window.localStorage.getItem("tejla_ref")).toBeNull();
  });

  it("odabir istjece nakon sest mjeseci pa se trazi ponovno", () => {
    const old = new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString();
    window.localStorage.setItem(
      STORAGE_CONSENT_KEY,
      JSON.stringify({ version: STORAGE_NOTICE_VERSION, at: old, purposes: { ...ALL_PURPOSES } }),
    );
    expect(hasStorageChoice()).toBe(false);
    expect(allowsStorage("unosi")).toBe(false);
  });

  it("nova verzija obavijesti ponistava stari odabir", () => {
    window.localStorage.setItem(
      STORAGE_CONSENT_KEY,
      JSON.stringify({
        version: "POHRANA 0.9",
        at: new Date().toISOString(),
        purposes: { ...ALL_PURPOSES },
      }),
    );
    expect(hasStorageChoice()).toBe(false);
  });

  it("neispravan zapis se tretira kao da odabira nema", () => {
    window.localStorage.setItem(STORAGE_CONSENT_KEY, "nije json");
    expect(hasStorageChoice()).toBe(false);
    window.localStorage.setItem(STORAGE_CONSENT_KEY, JSON.stringify({ version: STORAGE_NOTICE_VERSION }));
    expect(hasStorageChoice()).toBe(false);
  });
});
