import { describe, expect, it } from "vitest";
import type { ProviderHealth } from "@/api";
import recorded from "./demo-runs.json";
import { demoSchedule } from "./demo";
import { EMPTY, reduce, toDeckEvent, type DeckLive, type RecordedTask } from "./reducer";
import { topoOrder } from "./order";
import { STATIONS, stationMode, stationOfTool } from "./stations";

interface Run {
  role: string;
  status: string;
  tasks: (RecordedTask & { review_required: boolean })[];
  events: { action: string; task: string | null; details: Record<string, unknown> }[];
}
const RUNS = recorded.runs as unknown as Run[];
const name = (id: string) => id;

function replay(run: Run): DeckLive {
  let state = EMPTY;
  let t = 0;
  for (const raw of run.events) {
    const event = toDeckEvent(raw, run.tasks);
    if (event) state = reduce(state, event, (t += 100), name);
  }
  return state;
}

describe("reducer replays recorded runs", () => {
  it.each(RUNS.map((r) => [r.role, r] as const))("%s ends where the backend ended", (_, run) => {
    const state = replay(run);
    for (const task of run.tasks) {
      const status = state.agents[task.agent_id]?.status;
      // Every run stopped at its review: that task waits for you, the rest are done.
      expect(status, task.id).toBe(task.review_required && run.status === "WAITING_APPROVAL" ? "waiting_approval" : "done");
    }
    expect(state.announcement).toMatch(/waiting for your approval|finished/);
  });

  it("tool calls send the agent to the right station and back", () => {
    const mail = RUNS.find((r) => r.role === "mail")!;
    let state = EMPTY;
    for (const raw of mail.events) {
      const event = toDeckEvent(raw, mail.tasks);
      if (!event) continue;
      state = reduce(state, event, 1, name);
      if (raw.action === "tool_started" && raw.details.tool_id === "gmail_read") {
        expect(state.agents[event.agentId]).toMatchObject({ status: "using_tool", station: "gmail" });
        expect(state.stationHits.gmail).toBe(1);
      }
      if (raw.action === "tool_completed") expect(state.agents[event.agentId].status).toBe("thinking");
    }
  });

  it("the scheduler's logged solver step reaches the Calc station", () => {
    const student = RUNS.find((r) => r.role === "student")!;
    const steps = student.events.filter((e) => (e.details.activity as { verb?: string } | undefined)?.verb === "schedule");
    expect(steps.length).toBe(2);
    let state = EMPTY;
    for (const raw of student.events) {
      const event = toDeckEvent(raw, student.tasks);
      if (!event) continue;
      state = reduce(state, event, 5, name);
      if (raw === steps[0]) expect(state.agents[event.agentId]).toMatchObject({ status: "using_tool", station: "calc" });
    }
    expect(state.stationHits.calc).toBe(5);
  });

  it("ignores mission-level and unknown events", () => {
    expect(toDeckEvent({ action: "run_claimed", task: null, details: {} }, [])).toBeNull();
    const event = { action: "something_new", agentId: "a", title: "x", details: {} };
    expect(reduce(EMPTY, event, 1, name)).toBe(EMPTY);
  });
});

describe("stations and demo schedule", () => {
  it("maps every real tool used in the recordings to a station", () => {
    const tools = new Set(RUNS.flatMap((r) => r.events.map((e) => e.details.tool_id).filter(Boolean) as string[]));
    for (const tool of tools) expect(stationOfTool(tool), tool).not.toBeNull();
  });

  it("badges show the most capable provider mode, LOCAL without providers", () => {
    const search = STATIONS.find((s) => s.id === "search")!;
    const health: ProviderHealth[] = [
      { provider: "web_research", mode: "offline", status: "offline", detail: "", credentials: [] },
      { provider: "product_search", mode: "live", status: "ready", detail: "", credentials: [] },
    ];
    expect(stationMode(search, health)).toBe("LIVE");
    expect(stationMode(STATIONS.find((s) => s.id === "calc")!, [])).toBe("LOCAL");
  });

  it("the demo replays every recorded task event once, in time order", () => {
    const schedule = demoSchedule();
    const expected = RUNS.reduce((n, r) => n + r.events.filter((e) => e.task).length, 0);
    expect(schedule.length).toBe(expected);
    for (let i = 1; i < schedule.length; i++) expect(schedule[i].at).toBeGreaterThanOrEqual(schedule[i - 1].at);
  });
});

describe("task graph order", () => {
  it.each(RUNS.map((r) => [r.role, r] as const))("%s unfolds every task after its dependencies", (_, run) => {
    const tasks = run.tasks as unknown as { id: string; dependencies: string[] }[];
    const order = topoOrder(tasks);
    expect(order.length).toBe(tasks.length);
    for (const task of tasks) for (const dep of task.dependencies) expect(order.indexOf(dep)).toBeLessThan(order.indexOf(task.id));
  });

  it("never loops on a malformed graph", () => {
    expect(topoOrder([{ id: "a", dependencies: ["b"] }, { id: "b", dependencies: ["a"] }])).toEqual([]);
  });
});
