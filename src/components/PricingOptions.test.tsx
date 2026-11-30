import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PricingOptions } from "./PricingOptions";

describe("PricingOptions", () => {
  it("defaults to the yearly plan and shows both prices with the savings badge", () => {
    render(<PricingOptions busy={false} onSubscribe={() => {}} />);
    expect(screen.getByText("7,99 €")).toBeInTheDocument();
    expect(screen.getByText("69,99 €")).toBeInTheDocument();
    expect(screen.getByText("Ušteda 27 %")).toBeInTheDocument();
    expect(screen.getByText("Jedna pretplata za cijelu obitelj.")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Godišnja pretplata/ }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("subscribes with the selected interval", async () => {
    const onSubscribe = vi.fn();
    render(<PricingOptions busy={false} onSubscribe={onSubscribe} />);

    await userEvent.click(screen.getByRole("button", { name: "Pretplati se" }));
    expect(onSubscribe).toHaveBeenLastCalledWith("yearly");

    await userEvent.click(screen.getByRole("button", { name: /Mjesečna pretplata/ }));
    await userEvent.click(screen.getByRole("button", { name: "Pretplati se" }));
    expect(onSubscribe).toHaveBeenLastCalledWith("monthly");
  });

  it("shows the no-card trial line only when asked", () => {
    const { rerender } = render(
      <PricingOptions busy={false} onSubscribe={() => {}} showTrialLine />,
    );
    expect(screen.getByText("14 dana besplatno, bez kartice.")).toBeInTheDocument();
    rerender(<PricingOptions busy={false} onSubscribe={() => {}} />);
    expect(screen.queryByText("14 dana besplatno, bez kartice.")).not.toBeInTheDocument();
  });
});
