import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ReviewBanner, ReviewCard } from "./ReviewMode";
import { formatReviewDate } from "@/lib/billing-review";

const base = {
  reviewUntil: "2027-01-15T10:00:00.000Z",
  statusText: "Tvoje besplatno razdoblje je isteklo.",
  hasStripeSubscription: false,
  busy: false,
  error: "",
  exporting: false,
  exportError: "",
  onSubscribe: () => {},
  onPortal: () => {},
  onContinue: () => {},
  onExport: () => {},
  onSignOut: () => {},
};

describe("formatReviewDate", () => {
  it("formats an ISO date in Croatian and tolerates junk", () => {
    expect(formatReviewDate("2027-01-15T10:00:00.000Z")).toContain("2027");
    expect(formatReviewDate(null)).toBe("");
    expect(formatReviewDate("nije datum")).toBe("");
  });
});

describe("ReviewCard", () => {
  it("shows pricing, the review deadline and all actions to the owner", async () => {
    const onContinue = vi.fn();
    const onExport = vi.fn();
    render(<ReviewCard {...base} isOwner onContinue={onContinue} onExport={onExport} />);

    expect(screen.getByRole("heading", { name: "Odaberi pretplatu" })).toBeInTheDocument();
    expect(screen.getByText(base.statusText)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pretplati se" })).toBeInTheDocument();
    expect(screen.getByText(formatReviewDate(base.reviewUntil))).toBeInTheDocument();
    expect(screen.getByText(/novi unosi traže pretplatu/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Nastavi pregledavati" }));
    expect(onContinue).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /Preuzmi svoje podatke/ }));
    expect(onExport).toHaveBeenCalled();
  });

  it("hides purchase controls from non-owners but keeps review and export", () => {
    render(<ReviewCard {...base} isOwner={false} />);
    expect(screen.queryByRole("button", { name: "Pretplati se" })).not.toBeInTheDocument();
    expect(screen.getByText(/Pretplatom upravlja vlasnik/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Nastavi pregledavati" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Preuzmi svoje podatke/ })).toBeInTheDocument();
  });

  it("offers the Stripe portal only when a subscription exists", () => {
    const { rerender } = render(<ReviewCard {...base} isOwner hasStripeSubscription />);
    expect(screen.getByRole("button", { name: "Upravljaj pretplatom" })).toBeInTheDocument();
    rerender(<ReviewCard {...base} isOwner hasStripeSubscription={false} />);
    expect(screen.queryByRole("button", { name: "Upravljaj pretplatom" })).not.toBeInTheDocument();
  });
});

describe("ReviewBanner", () => {
  it("shows the deadline and reopens the subscribe screen", async () => {
    const onOpenSubscribe = vi.fn();
    render(<ReviewBanner reviewUntil={base.reviewUntil} onOpenSubscribe={onOpenSubscribe} />);
    expect(screen.getByText(/samo pregled/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Odaberi pretplatu" }));
    expect(onOpenSubscribe).toHaveBeenCalled();
  });
});
