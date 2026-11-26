// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionApproval, Mission } from "@/api";

// The API is mocked: these tests prove what the card sends, and that nothing is sent
// without a deliberate decision.
const decideAction = vi.fn(async () => ({}));
const decide = vi.fn(async () => ({}));
vi.mock("@/api", async (original) => ({
  ...(await original<typeof import("@/api")>()),
  api: {
    artifacts: vi.fn(async () => []),
    mission: vi.fn(async () => ({ version: 7 })),
    decide: (...args: unknown[]) => decide(...(args as [])),
    decideAction: (...args: unknown[]) => decideAction(...(args as [])),
  },
}));

const { default: ApprovalCard } = await import("./ApprovalCard");

const mission = { id: "m1", goal: "Triage my inbox", tasks: [] } as unknown as Mission;
const hostile = '<img src=x onerror="window.__pwned=1">Re: invoice';
const action: ActionApproval = {
  id: "a1",
  mission_id: "m1",
  task_id: "draft",
  agent_id: "mail_draft",
  tool_id: "gmail_send",
  summary: `Send reply to boss@example.com: ${hostile}`,
  inputs: { to: "boss@example.com", subject: hostile, body: "Thanks!" },
  payload_digest: "d1g3st0000000000000000000000000000000000000000000000000000000000",
  provider_mode: "offline",
  status: "PENDING",
  created_at: "2026-11-27T00:00:00Z",
  result: null,
  error: null,
};

function open(onDecided = vi.fn(async () => [])) {
  const onClose = vi.fn();
  render(<ApprovalCard item={{ kind: "action", action, mission, agentId: "mail_draft" }} onClose={onClose} onDecided={onDecided} />);
  return { onClose, onDecided };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  decide.mockClear();
  decideAction.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("approval card", () => {
  it("shows the exact staged action and digest, with focus inside the dialog", () => {
    open();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("gmail_send");
    expect(dialog.textContent).toContain('"to": "boss@example.com"');
    expect(dialog.textContent).toContain(action.payload_digest);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("renders hostile email text as inert text, never as HTML", () => {
    open();
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector("img")).toBeNull();
    expect(dialog.textContent).toContain("<img src=x onerror=");
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("a click is not an approval; only a 1.5 s hold approves", async () => {
    open();
    const hold = screen.getByRole("button", { name: /hold/i });
    fireEvent.pointerDown(hold);
    await act(async () => vi.advanceTimersByTime(400));
    fireEvent.pointerUp(hold);
    await act(async () => vi.advanceTimersByTime(2000));
    expect(decideAction).not.toHaveBeenCalled();

    fireEvent.pointerDown(hold);
    await act(async () => vi.advanceTimersByTime(1600));
    expect(decideAction).toHaveBeenCalledTimes(1);
    expect(decideAction).toHaveBeenCalledWith(action, "approve");
  });

  it("Reject sends only a denial; nothing is approved or executed", async () => {
    const { onDecided } = open();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    });
    expect(decideAction).toHaveBeenCalledTimes(1);
    expect(decideAction).toHaveBeenCalledWith(action, "deny");
    expect(onDecided).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Rejected: nothing will run/)).toBeTruthy();
  });

  it("Esc closes without deciding", () => {
    const { onClose } = open();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
    expect(decideAction).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });
});
