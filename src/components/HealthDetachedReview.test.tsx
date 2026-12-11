import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HealthDetachedReview } from "./HealthDetachedReview";

const EVENTS = [
  { id: "e1", title: "Pregled kod dr. Novak", date: "2026-12-20", notes: "ponijeti uputnicu" },
  { id: "e2", title: "Obiteljski izlet", date: null, notes: null },
];

describe("HealthDetachedReview", () => {
  it("lists detached shared events with editable title and notes", () => {
    render(
      <HealthDetachedReview
        memberName="Lucija"
        events={EVENTS}
        onSave={async () => {}}
        onDone={() => {}}
      />,
    );
    expect(screen.getByText(/Lucija/)).toBeInTheDocument();
    expect(screen.getByDisplayValue("Pregled kod dr. Novak")).toBeInTheDocument();
    expect(screen.getByDisplayValue("ponijeti uputnicu")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Obiteljski izlet")).toBeInTheDocument();
    expect(screen.getByText("Bez datuma")).toBeInTheDocument();
  });

  it("saves edited title and notes and shows confirmation", async () => {
    const onSave = vi.fn(async () => {});
    render(
      <HealthDetachedReview
        memberName="Lucija"
        events={[EVENTS[0]!]}
        onSave={onSave}
        onDone={() => {}}
      />,
    );
    const title = screen.getByDisplayValue("Pregled kod dr. Novak");
    await userEvent.clear(title);
    await userEvent.type(title, "Termin");
    await userEvent.click(screen.getByRole("button", { name: "Spremi" }));
    expect(onSave).toHaveBeenCalledWith("e1", "Termin", "ponijeti uputnicu");
    expect(await screen.findByText("Spremljeno.")).toBeInTheDocument();
  });

  it("disables saving until something changed and reports failures", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("RLS");
    });
    render(
      <HealthDetachedReview
        memberName="Lucija"
        events={[EVENTS[0]!]}
        onSave={onSave}
        onDone={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Spremi" })).toBeDisabled();
    await userEvent.type(screen.getByDisplayValue("Pregled kod dr. Novak"), "!");
    await userEvent.click(screen.getByRole("button", { name: "Spremi" }));
    expect(await screen.findByText(/Spremanje nije uspjelo/)).toBeInTheDocument();
  });

  it("closes through Gotovo", async () => {
    const onDone = vi.fn();
    render(
      <HealthDetachedReview memberName="L" events={EVENTS} onSave={async () => {}} onDone={onDone} />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Gotovo" }));
    expect(onDone).toHaveBeenCalled();
  });
});
