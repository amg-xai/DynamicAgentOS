// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Mission, MissionEvent, Task } from "@/api";
import { runsOf, stepsOf, totals, wallOrder } from "./model";
import Terminal, { tokenize, unescape } from "./Terminal";
import { applyDelta } from "./useLive";

afterEach(cleanup);

const task = (id: string, status: Task["status"], extra: Partial<Task> = {}): Task =>
  ({ id, title: id, agent_id: `${id}_agent`, dependencies: [], inputs: {}, input_bindings: {}, review_required: false, status, attempts: 0, outputs: null, error: null, artifact_refs: [], ...extra }) as Task;
const ev = (seq: number, action: string, task_id: string, details: Record<string, unknown>, t = seq): MissionEvent => ({
  sequence: seq,
  timestamp: new Date(Date.UTC(2026, 10, 27, 10, 0, t)).toISOString(),
  actor: "agent",
  action,
  task_id,
  details,
});

describe("live text deltas", () => {
  it("appends at the offset and notes a gap when joined late", () => {
    let t = applyDelta(undefined, { agent_id: "a", offset: 0, delta: '{"no', state: "streaming" });
    t = applyDelta(t, { agent_id: "a", offset: 4, delta: 'tes":', state: "streaming" });
    expect(t.text).toBe('{"notes":');
    expect(t.gap).toBe(false);
    t = applyDelta(t, { agent_id: "a", offset: 9, delta: "", state: "done" });
    expect(t.state).toBe("done");
    const late = applyDelta(undefined, { agent_id: "a", offset: 500, delta: "tail", state: "streaming" });
    expect(late.gap).toBe(true);
    expect(late.text).toBe("tail");
  });
});

describe("agent wall model", () => {
  const mission = {
    id: "m",
    goal: "Jaipur trip",
    role_id: "trip",
    status: "RUNNING",
    tasks: [task("research", "COMPLETED", { outputs: { attractions: [], center: {} } }), task("budget", "RUNNING"), task("review", "PENDING", { dependencies: ["budget"] })],
  } as unknown as Mission;
  const events = [
    ev(1, "task_state_changed", "research", { to: "RUNNING" }, 0),
    ev(2, "tool_started", "research", { provider_mode: "free", activity: { verb: "search", icon: "map-pin", subject: "Jaipur", site: "openstreetmap" } }, 1),
    ev(3, "tool_completed", "research", { activity: { verb: "search", icon: "map-pin", subject: "Jaipur", count: 11 } }, 4),
    ev(4, "task_state_changed", "research", { to: "COMPLETED" }, 5),
    ev(5, "task_state_changed", "budget", { to: "RUNNING" }, 6),
  ];

  it("turns logged events into one step per call with its mode and site", () => {
    const steps = stepsOf(events, "research");
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ verb: "search", subject: "Jaipur", site: "openstreetmap", mode: "free" });
  });

  it("times each task from its state changes and orders the wall", () => {
    const runs = runsOf(mission, { events, text: { budget: { agentId: "budget_agent", text: '{"budget": 12', state: "streaming", gap: false } } });
    const research = runs.find((r) => r.task.id === "research")!;
    expect((research.finishedAt! - research.startedAt!) / 1000).toBe(5);
    expect(research.toolCalls).toBe(1);
    expect(research.outputKeys).toEqual(["attractions", "center"]);
    expect(wallOrder(runs).map((r) => r.task.id)).toEqual(["budget", "review", "research"]);
    expect(totals(runs)).toMatchObject({ working: 1, toolCalls: 1, words: 2 });
  });
});

describe("terminal", () => {
  it("colours partial JSON and renders hostile text as plain text", () => {
    expect(tokenize('{"a": 1}').map((t) => t.kind)).toEqual(["punct", "key", "punct", "plain", "number", "punct"]);
    const partial = tokenize('{"note": "unfinish');
    expect(partial.at(-1)).toEqual({ text: '"unfinish', kind: "string" }); // still streaming
    expect(partial.map((t) => t.text).join("")).toBe('{"note": "unfinish');
    expect(unescape('"line one\\n\\nsaid \\"hi\\"\\\\"')).toBe('"line one\n\nsaid "hi"\\"');
    const evil = '{"x": "<img src=x onerror=alert(1)>"}';
    const { container } = render(<Terminal live={{ agentId: "a", text: evil, state: "rejected", gap: false }} accent="#fff" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(container.querySelector("pre")?.className).toContain("line-through");
  });
});
