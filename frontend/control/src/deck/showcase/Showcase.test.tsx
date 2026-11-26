// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Mission } from "@/api";
import { LiveShowcase } from "./Showcase";

afterEach(cleanup);

const mission = (role: string, tasks: Partial<Mission["tasks"][number]>[]): Mission =>
  ({
    id: "m",
    goal: "g",
    role_id: role,
    status: "RUNNING",
    version: 1,
    tasks: tasks.map((t) => ({ id: "x", title: "", agent_id: "a", dependencies: [], inputs: {}, input_bindings: {}, review_required: false, status: "COMPLETED", attempts: 1, outputs: {}, error: null, artifact_refs: [], ...t })),
  }) as unknown as Mission;

describe("live role showcases", () => {
  it("renders an <img onerror> email subject as inert text", () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    render(
      <LiveShowcase
        mission={mission("mail", [{ id: "summarize", outputs: { messages: [{ id: "e1", subject: evil, sender_name: "<b>x</b>" }] } }])}
        actions={[]}
      />,
    );
    expect(screen.getByText(evil)).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("only shows outputs of tasks that have finished", () => {
    const m = mission("mail", [{ id: "summarize", status: "RUNNING", outputs: { messages: [{ id: "e1", subject: "Hello" }] } }]);
    render(<LiveShowcase mission={m} actions={[]} />);
    expect(screen.queryByText("Hello")).toBeNull();
    expect(screen.getByText("Waiting for the first results…")).toBeTruthy();
  });

  it("home proposals stay 'proposed' until an action exists for that device", () => {
    const m = mission("home", [
      { id: "devices", outputs: { devices: [{ entity_id: "light.bedroom", name: "Bedroom light", domain: "light", state: "on" }] } },
      { id: "energy", outputs: { proposals: [{ entity_id: "light.bedroom", domain: "light", service: "turn_off", reason: "Bedtime" }] } },
    ]);
    render(<LiveShowcase mission={m} actions={[]} />);
    expect(screen.getByText("proposed")).toBeTruthy();
    expect(screen.getByLabelText("Bedroom light is on")).toBeTruthy();
  });

  it("roles without a showcase render nothing", () => {
    const { container } = render(<LiveShowcase mission={mission("developer", [])} actions={[]} />);
    expect(container.textContent).toBe("");
  });
});
