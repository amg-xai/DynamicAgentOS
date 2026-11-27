import { describe, expect, it } from "vitest";
import { FEED_LIMIT, feedLine, pushFeed, type FeedItem } from "./activity";
import { cueOf } from "./sound";

const ev = (action: string, details: Record<string, unknown> = {}) => ({ action, agentId: "trip_research", title: "Research destination", details });

describe("live activity feed", () => {
  it("writes one plain line per meaningful event", () => {
    expect(feedLine(ev("task_state_changed", { to: "COMPLETED" }))).toEqual({ kind: "status", text: "finished research destination", tone: "ok" });
    expect(feedLine(ev("task_state_changed", { to: "WAITING_APPROVAL" }))?.tone).toBe("warn");
    expect(feedLine(ev("tool_started", { tool_id: "route_matrix", provider_mode: "offline", activity: { subject: "Routing 6 stops" } }))?.text).toBe("Routing 6 stops · Maps (offline)");
    expect(feedLine(ev("approval_requested"))?.kind).toBe("approval");
    expect(feedLine(ev("task_created"))).toBeNull();
    expect(feedLine(ev("agent_activity", {}))).toBeNull(); // no subject, no line
  });

  it("is newest first, capped, and marks demo lines", () => {
    let feed: FeedItem[] = [];
    for (let i = 0; i < FEED_LIMIT + 10; i++) feed = pushFeed(feed, ev("task_state_changed", { to: "RUNNING" }), i, i % 2 === 0);
    expect(feed).toHaveLength(FEED_LIMIT);
    expect(feed[0].at).toBe(FEED_LIMIT + 9);
    expect(feed.some((f) => f.demo)).toBe(true);
    expect(pushFeed(feed, ev("task_created"), 0, false)).toBe(feed);
  });

  it("orders by event time even when history arrives out of order", () => {
    let feed: FeedItem[] = [];
    for (const at of [300, 100, 500, 200]) feed = pushFeed(feed, ev("task_state_changed", { to: "RUNNING" }), at, false);
    expect(feed.map((f) => f.at)).toEqual([500, 300, 200, 100]);
  });

  it("sound cues only for tool calls, results and approvals", () => {
    expect(cueOf("tool_started", {})).toBe("tool");
    expect(cueOf("task_state_changed", { to: "COMPLETED" })).toBe("done");
    expect(cueOf("task_state_changed", { to: "RUNNING" })).toBeNull();
    expect(cueOf("approval_requested", {})).toBe("wait");
  });
});
