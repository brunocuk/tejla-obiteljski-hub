import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Onboarding regression tests for the "Tejline poruke" step.
 * Core rule: Tejla's messages are a pure preference — the step must never
 * touch push permission, subscriptions or the user's own reminders.
 */

const mocks = vi.hoisted(() => ({
  installApplies: true,
  push: "default" as string,
  clientKind: "web" as "web" | "native",
  enabled: false as boolean | undefined,
  setEnabled: vi.fn(),
  enablePush: vi.fn(),
  syncSubscription: vi.fn(),
}));

vi.mock("@/lib/push", () => ({
  enablePush: mocks.enablePush,
  syncSubscription: mocks.syncSubscription,
  pushStatus: () => mocks.push,
}));

vi.mock("@/lib/pwa-install", () => ({
  canPromptInstall: () => false,
  detectPlatform: () => "ios",
  getClientKind: () => mocks.clientKind,
  installStepApplies: () => mocks.installApplies,
  isInstalled: () => !mocks.installApplies,
  onInstallAvailabilityChange: () => () => {},
  promptInstall: vi.fn(),
}));

vi.mock("@/lib/family-workspace", () => ({
  useMyUserId: () => ({ data: "user-1" }),
}));

vi.mock("@/lib/notification-prefs", () => ({
  TEJLA_MESSAGES_DEFAULT: false,
  useTejlaMessagesEnabled: () => ({ data: mocks.enabled, isLoading: false }),
  useSetTejlaMessages: () => ({
    mutate: mocks.setEnabled,
    mutateAsync: mocks.setEnabled,
    isPending: false,
  }),
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to, ...rest }: { children: React.ReactNode; to: string }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

/* Zavrsetak vodica zivi u bazi (onboarding_progress); mock drzi stanje
   servera u memoriji da gate testovi pokriju i "Samo nuzno" korisnike. */
const db = vi.hoisted(() => ({
  serverStatus: null as "done" | "skipped" | null,
  upsert: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: db.serverStatus ? { status: db.serverStatus } : null,
            error: null,
          }),
        }),
      }),
      upsert: db.upsert,
    }),
  },
}));

import { OnboardingGate } from "./Onboarding";
import { STORAGE_NOTICE_VERSION } from "@/lib/storage-consent";

function renderGate() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <OnboardingGate>
        <div>APP_CONTENT</div>
      </OnboardingGate>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  // Onboarding flagovi su iza privole za pohranu (svrha "postavke"):
  // testovi gatea pretpostavljaju danu privolu.
  window.localStorage.setItem(
    "tejla-storage-consent",
    JSON.stringify({
      version: STORAGE_NOTICE_VERSION,
      at: new Date().toISOString(),
      purposes: { postavke: true, unosi: true, preporuke: true },
    }),
  );
  mocks.installApplies = true;
  mocks.push = "default";
  mocks.clientKind = "web";
  mocks.enabled = false;
  mocks.setEnabled.mockReset().mockResolvedValue(true);
  mocks.enablePush.mockReset();
  db.serverStatus = null;
  db.upsert.mockReset().mockResolvedValue({ error: null });
});

describe("Onboarding — Tejline poruke step", () => {
  it("a new user sees the step", async () => {
    renderGate();
    expect(await screen.findByText("Tejline poruke ✨")).toBeInTheDocument();
    expect(screen.getByText("Ovo nisu podsjetnici za tvoje obveze.")).toBeInTheDocument();
    expect(
      screen.getByText("Podsjetnici za tvoje obveze rade neovisno o ovoj postavci."),
    ).toBeInTheDocument();
  });

  it("„Želim Tejline poruke” enables the preference", async () => {
    renderGate();
    await userEvent.click(await screen.findByRole("button", { name: "Želim Tejline poruke" }));
    await waitFor(() => expect(mocks.setEnabled).toHaveBeenCalledWith(true));
    expect(mocks.enablePush).not.toHaveBeenCalled();
  });

  it("„Ne sada” leaves it false and onboarding still finishes", async () => {
    renderGate();
    await userEvent.click(await screen.findByRole("button", { name: "Ne sada" }));
    expect(mocks.setEnabled).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Gotovo, nastavi|Nastavi/ }));
    await userEvent.click(await screen.findByRole("link", { name: "Daj Tejli prvu stvar" }));
    expect(await screen.findByText("APP_CONTENT")).toBeInTheDocument();
    expect(window.localStorage.getItem("tejla-onboarding-user-1")).toBe("done");
  });

  it("an existing user with status 'done' never sees onboarding", async () => {
    window.localStorage.setItem("tejla-onboarding-user-1", "done");
    renderGate();
    expect(await screen.findByText("APP_CONTENT")).toBeInTheDocument();
    expect(screen.queryByText("Tejline poruke ✨")).not.toBeInTheDocument();
  });

  it("an existing user with status 'skipped' never sees onboarding", async () => {
    window.localStorage.setItem("tejla-onboarding-user-1", "skipped");
    renderGate();
    expect(await screen.findByText("APP_CONTENT")).toBeInTheDocument();
    expect(screen.queryByText("Tejline poruke ✨")).not.toBeInTheDocument();
  });

  it("new device + preference already true does not ask again", async () => {
    mocks.enabled = true;
    renderGate();
    expect(await screen.findByText("Tejline poruke su uključene ✨")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Želim Tejline poruke" })).not.toBeInTheDocument();
    expect(
      screen.getByText("Povremene poruke izvan tvojih podsjetnika."),
    ).toBeInTheDocument();
    expect(mocks.setEnabled).not.toHaveBeenCalled();
  });

  it("status after „Ne sada” shows not enabled, without a green check", async () => {
    renderGate();
    await userEvent.click(await screen.findByRole("button", { name: "Ne sada" }));
    const title = await screen.findByText("Tejline poruke nisu uključene");
    expect(title).toBeInTheDocument();
    expect(screen.getByText("Možeš ih uključiti kasnije na ekranu Članovi.")).toBeInTheDocument();
    const card = title.closest(".card-soft")!;
    expect(card.querySelector("svg.lucide-check")).toBeNull();
    expect(mocks.setEnabled).not.toHaveBeenCalled();
  });

  it("status after enabling shows the enabled state with a check", async () => {
    const { unmount } = renderGate();
    await userEvent.click(await screen.findByRole("button", { name: "Želim Tejline poruke" }));
    await waitFor(() => expect(mocks.setEnabled).toHaveBeenCalledWith(true));
    unmount();
    // The preference now resolves to true, so the status reflects the DB value.
    mocks.enabled = true;
    renderGate();
    const title = await screen.findByText("Tejline poruke su uključene ✨");
    const card = title.closest(".card-soft")!;
    expect(card.textContent).toContain("Povremene poruke izvan tvojih podsjetnika.");
    expect(card.querySelector("svg")).not.toBeNull();
  });



  it("auto-skip does not fire before the messages question was answered", async () => {
    mocks.installApplies = false;
    mocks.push = "granted";
    renderGate();
    expect(await screen.findByText("Tejline poruke ✨")).toBeInTheDocument();
    expect(window.localStorage.getItem("tejla-onboarding-user-1")).toBeNull();
  });

  it("auto-skips once install, push and the messages question are all settled", async () => {
    mocks.installApplies = false;
    mocks.push = "granted";
    window.localStorage.setItem("tejla-onboarding-messages-user-1", "answered");
    renderGate();
    expect(await screen.findByText("APP_CONTENT")).toBeInTheDocument();
    expect(window.localStorage.getItem("tejla-onboarding-user-1")).toBe("done");
    await waitFor(() =>
      expect(db.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ user_id: "user-1", status: "done" }),
      ),
    );
  });

  it("„Samo nužno”: zapis u bazi preskače vodič i bez lokalne pohrane", async () => {
    // Bez privole za svrhu "postavke" lokalni flag ne postoji; odluka s
    // računa (onboarding_progress) svejedno mora preskočiti vodič.
    window.localStorage.removeItem("tejla-storage-consent");
    db.serverStatus = "done";
    renderGate();
    expect(await screen.findByText("APP_CONTENT")).toBeInTheDocument();
    expect(screen.queryByText("Tejline poruke ✨")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("tejla-onboarding-user-1")).toBeNull();
  });

  it("„Samo nužno”: dovršetak vodiča ide u bazu, ne na uređaj", async () => {
    window.localStorage.removeItem("tejla-storage-consent");
    renderGate();
    await userEvent.click(await screen.findByRole("button", { name: "Ne sada" }));
    await userEvent.click(screen.getByRole("button", { name: /Gotovo, nastavi|Nastavi/ }));
    await userEvent.click(await screen.findByRole("link", { name: "Daj Tejli prvu stvar" }));
    expect(await screen.findByText("APP_CONTENT")).toBeInTheDocument();
    expect(window.localStorage.getItem("tejla-onboarding-user-1")).toBeNull();
    await waitFor(() =>
      expect(db.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ user_id: "user-1", status: "done" }),
      ),
    );
  });

  it("postojeći lokalni flag se backfilla u bazu", async () => {
    window.localStorage.setItem("tejla-onboarding-user-1", "skipped");
    renderGate();
    expect(await screen.findByText("APP_CONTENT")).toBeInTheDocument();
    await waitFor(() =>
      expect(db.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ user_id: "user-1", status: "skipped" }),
      ),
    );
  });

  it("iOS/PWA order: install, then notifications, then Tejla messages", async () => {
    renderGate();
    await screen.findByText("Tejline poruke ✨");
    const html = document.body.innerHTML;
    expect(html.indexOf("Postavi Tejlu na po")).toBeLessThan(html.indexOf("Uključi obavijesti"));
    expect(html.indexOf("Uključi obavijesti")).toBeLessThan(html.indexOf("Tejline poruke"));
  });
});
