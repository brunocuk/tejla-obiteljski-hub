import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sendAccountDeletionConfirmation } from "./account-deletion-email.server";

describe("sendAccountDeletionConfirmation", () => {
  beforeEach(() => {
    process.env["RESEND_API_KEY"] = "re_test";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 200 })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env["RESEND_API_KEY"];
  });

  it("sends the confirmation with the final copy", async () => {
    const ok = await sendAccountDeletionConfirmation("bivsa@example.com");
    expect(ok).toBe(true);
    const body = JSON.parse(
      String((fetch as ReturnType<typeof vi.fn>).mock.calls[0]![1]!.body),
    );
    expect(body.to).toEqual(["bivsa@example.com"]);
    expect(body.subject).toBe("Tvoj račun u Tejli je izbrisan");
    expect(body.text).toContain("Brisanje tvojeg računa u Tejli dovršeno je");
    expect(body.reply_to).toBe("tejla@tejla.app");
  });

  it("is a no-op without RESEND_API_KEY or a usable address", async () => {
    delete process.env["RESEND_API_KEY"];
    expect(await sendAccountDeletionConfirmation("bivsa@example.com")).toBe(false);
    process.env["RESEND_API_KEY"] = "re_test";
    expect(await sendAccountDeletionConfirmation("nije-adresa")).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("reports failure without throwing when Resend errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("err", { status: 500 })),
    );
    expect(await sendAccountDeletionConfirmation("bivsa@example.com")).toBe(false);
  });
});
