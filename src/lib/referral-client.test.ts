import { beforeEach, describe, expect, it } from "vitest";
import { clearReferralCode, readReferralCode, storeReferralCode } from "./referral-client";
import { STORAGE_NOTICE_VERSION, saveStorageConsent } from "./storage-consent";

const DAY_MS = 24 * 60 * 60 * 1000;

function grantReferralConsent(preporuke = true) {
  saveStorageConsent({ postavke: false, unosi: false, preporuke });
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("referral-client (privola + rok 30 dana)", () => {
  it("bez privole za preporuke kod se uopce ne sprema", () => {
    storeReferralCode("ABC234");
    expect(window.localStorage.getItem("tejla_ref")).toBeNull();
    expect(readReferralCode()).toBe("");
  });

  it("uz privolu sprema kod i vrijeme klika", () => {
    grantReferralConsent();
    storeReferralCode("abc234");
    expect(window.localStorage.getItem("tejla_ref")).toBe("ABC234");
    const at = Date.parse(window.localStorage.getItem("tejla_ref_at") ?? "");
    expect(Number.isFinite(at)).toBe(true);
    expect(readReferralCode()).toBe("ABC234");
  });

  it("kod stariji od 30 dana vise ne vrijedi i brise se", () => {
    grantReferralConsent();
    storeReferralCode("ABC234");
    window.localStorage.setItem(
      "tejla_ref_at",
      new Date(Date.now() - 31 * DAY_MS).toISOString(),
    );
    expect(readReferralCode()).toBe("");
    expect(window.localStorage.getItem("tejla_ref")).toBeNull();
    expect(window.localStorage.getItem("tejla_ref_at")).toBeNull();
  });

  it("stari zapis bez vremena klika tretira se kao istekao", () => {
    grantReferralConsent();
    storeReferralCode("ABC234");
    window.localStorage.removeItem("tejla_ref_at");
    expect(readReferralCode()).toBe("");
    expect(window.localStorage.getItem("tejla_ref")).toBeNull();
  });

  it("povlacenje privole kroz saveStorageConsent uklanja kod", () => {
    grantReferralConsent();
    storeReferralCode("ABC234");
    saveStorageConsent({ postavke: false, unosi: false, preporuke: false });
    expect(window.localStorage.getItem("tejla_ref")).toBeNull();
    expect(readReferralCode()).toBe("");
  });

  it("nevaljan kod se ne sprema ni uz privolu", () => {
    grantReferralConsent();
    storeReferralCode("lo!"); // prekratko + nedopusteni znakovi
    expect(window.localStorage.getItem("tejla_ref")).toBeNull();
  });

  it("clearReferralCode brise i kod i vrijeme klika", () => {
    grantReferralConsent();
    storeReferralCode("ABC234");
    clearReferralCode();
    expect(window.localStorage.getItem("tejla_ref")).toBeNull();
    expect(window.localStorage.getItem("tejla_ref_at")).toBeNull();
    expect(STORAGE_NOTICE_VERSION).toBeTruthy();
  });
});
