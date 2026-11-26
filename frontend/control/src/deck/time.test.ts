import { describe, expect, it } from "vitest";
import type { MissionProgress } from "@/api";
import { countdown, duration, etaLine, range } from "./time";

const base: MissionProgress = {
  mission_id: "m",
  status: "RUNNING",
  computed_at: "2026-11-27T10:00:00Z",
  percent: 40,
  eta_seconds: 42,
  eta_low_seconds: 30,
  eta_high_seconds: 70,
  eta_at: "2026-11-27T10:00:42Z",
  after_approval_seconds: 0,
  waiting_for_you: [],
  confidence: "medium",
  basis: "Median of earlier runs from now (at least 3 samples per step).",
  tasks: [],
};
const T = new Date("2026-11-27T10:00:00Z").getTime();

describe("honest time text", () => {
  it("formats durations, ranges and countdowns without false precision", () => {
    expect(duration(0.02)).toBe("<1 s");
    expect(duration(65)).toBe("1 min 5 s");
    expect(range(0.01, 0.4)).toBe("<1 s");
    expect(range(10.4, 24.2)).toBe("~10–25 s");
    expect(range(61, 110)).toBe("~1–2 min");
    expect(range(130, 170)).toBe("~2–3 min");
    expect(range(30, 70)).toBe("~30 s–2 min");
    expect(countdown(42.4)).toBe("00:42");
    expect(countdown(-5)).toBe("00:00");
  });

  it("counts down while running and states range and confidence", () => {
    const line = etaLine(base, T + 2000);
    expect(line.headline).toBe("ETA 00:40");
    expect(line.detail).toContain("~30 s–2 min (medium confidence)");
  });

  it("never folds a wait for you into the ETA", () => {
    const waiting = { ...base, status: "WAITING_APPROVAL" as const, eta_seconds: 0, eta_at: null, waiting_for_you: ["review"], after_approval_seconds: 40 };
    const line = etaLine(waiting, T);
    expect(line.headline).toBe("Waiting for you");
    expect(line.detail).toBe("Not counted in any estimate, then ~20 s–2 min after you approve.");
  });

  it("plans say 'if started now' with their basis; finished and failed say so", () => {
    expect(etaLine({ ...base, status: "PENDING", eta_at: null, confidence: "low" }, T).headline).toBe("~30 s–2 min if started now");
    expect(etaLine({ ...base, status: "COMPLETED" }, T).headline).toBe("Done");
    expect(etaLine({ ...base, status: "FAILED" }, T).headline).toBe("Stopped");
  });
});
