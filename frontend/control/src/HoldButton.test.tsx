// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HoldButton } from "@/ui";

describe("HoldButton", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("confirms only after the full hold", () => {
    const onConfirm = vi.fn();
    render(<HoldButton onConfirm={onConfirm}>Hold to approve</HoldButton>);
    fireEvent.pointerDown(screen.getByRole("button"));
    act(() => void vi.advanceTimersByTime(1500));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("says how long to hold when let go too early", () => {
    const onConfirm = vi.fn();
    render(<HoldButton onConfirm={onConfirm}>Hold to approve</HoldButton>);
    const button = screen.getByRole("button");
    fireEvent.pointerDown(button);
    act(() => void vi.advanceTimersByTime(300));
    fireEvent.pointerUp(button);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(button.textContent).toBe("Hold 1.5 s, until it fills");
    act(() => void vi.advanceTimersByTime(2600));
    expect(button.textContent).toBe("Hold to approve");
  });
});
