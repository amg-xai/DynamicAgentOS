// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { MissionProgress, TaskProgress } from "@/api";
import Timeline, { stepText } from "./Timeline";

const task = (over: Partial<TaskProgress>): TaskProgress => ({
  id: "t",
  title: "Task",
  agent_id: "a",
  status: "PENDING",
  started_at: null,
  finished_at: null,
  elapsed_seconds: null,
  estimated_seconds: 10,
  low_seconds: 8,
  high_seconds: 14,
  samples: 3,
  predicted_start_seconds: 0,
  predicted_end_seconds: 10,
  overdue: false,
  waiting_for_you: false,
  after_approval: false,
  capability: null,
  ...over,
});

describe("timeline steps", () => {
  it("describes running, overdue, waiting and later work honestly", () => {
    expect(stepText(task({ status: "RUNNING", elapsed_seconds: 4 })).text).toBe("running 4 s of ~10 s");
    expect(stepText(task({ status: "RUNNING", elapsed_seconds: 30, overdue: true })).text).toContain("longer than usual");
    expect(stepText(task({ status: "WAITING_APPROVAL", waiting_for_you: true })).text).toContain("not counted in the ETA");
    expect(stepText(task({ after_approval: true })).text).toBe("after your approval, ~8–14 s");
  });

  it("lists after-approval work apart from the clocked bars", () => {
    const p: MissionProgress = {
      mission_id: "m",
      status: "WAITING_APPROVAL",
      computed_at: "2026-11-27T10:00:00Z",
      percent: 50,
      eta_seconds: 0,
      eta_low_seconds: 0,
      eta_high_seconds: 0,
      eta_at: null,
      after_approval_seconds: 10,
      waiting_for_you: ["b"],
      confidence: "medium",
      basis: "Median of earlier runs.",
      tasks: [
        task({ id: "a", title: "Research", status: "COMPLETED", started_at: "2026-11-27T09:59:50Z", finished_at: "2026-11-27T10:00:00Z" }),
        task({ id: "b", title: "Review", status: "WAITING_APPROVAL", waiting_for_you: true }),
        task({ id: "c", title: "Book list", after_approval: true }),
      ],
    };
    render(<Timeline progress={p} now={new Date("2026-11-27T10:00:05Z").getTime()} role="trip" />);
    expect(screen.getByText("Waiting for you")).toBeTruthy();
    expect(screen.getByText("After your approval")).toBeTruthy();
    expect(screen.getByText("done in 10 s")).toBeTruthy();
  });
});
