// The Deck's live activity feed: one plain line per meaningful event, newest first, capped.
// Pure, so it is tested; the same events drive the 3D crew.
import type { DeckEvent } from "./reducer";
import { STATIONS, stationOfTool } from "./stations";

export type FeedKind = "status" | "tool" | "step" | "approval";
export interface FeedItem {
  id: number;
  at: number;
  agentId: string;
  kind: FeedKind;
  text: string;
  tone: "info" | "ok" | "warn" | "bad";
  demo: boolean;
}

export const FEED_LIMIT = 80;
const STATUS_TEXT: Record<string, [string, FeedItem["tone"]]> = {
  RUNNING: ["started", "info"],
  COMPLETED: ["finished", "ok"],
  WAITING_APPROVAL: ["is waiting for you", "warn"],
  FAILED: ["failed", "bad"],
  BLOCKED: ["is blocked", "bad"],
  CANCELLED: ["was cancelled", "bad"],
};

/** A feed line for an event, or null for events not worth a line (e.g. task_created). */
export function feedLine(event: DeckEvent): Pick<FeedItem, "kind" | "text" | "tone"> | null {
  const activity = (event.details.activity ?? null) as { verb?: string; subject?: string } | null;
  const task = event.title.toLowerCase();
  switch (event.action) {
    case "task_state_changed": {
      const hit = STATUS_TEXT[String(event.details.to)];
      return hit ? { kind: "status", text: `${hit[0]} ${task}`, tone: hit[1] } : null;
    }
    case "tool_started": {
      const station = STATIONS.find((s) => s.id === stationOfTool(String(event.details.tool_id ?? "")));
      const mode = event.details.provider_mode ? ` (${String(event.details.provider_mode)})` : "";
      return { kind: "tool", text: `${activity?.subject ?? `called ${String(event.details.tool_id)}`}${station ? ` · ${station.label}` : ""}${mode}`, tone: "info" };
    }
    case "tool_failed":
      return { kind: "tool", text: `tool failed: ${String(event.details.tool_id ?? "")}`, tone: "bad" };
    case "agent_activity":
      return activity?.subject ? { kind: "step", text: activity.subject, tone: "info" } : null;
    case "approval_requested":
      return { kind: "approval", text: `asks you to approve ${task}`, tone: "warn" };
    default:
      return null;
  }
}

let nextId = 1;
export function pushFeed(feed: FeedItem[], event: DeckEvent, at: number, demo: boolean): FeedItem[] {
  const line = feedLine(event);
  if (!line) return feed;
  // Newest first by event time: history from several missions loads out of order.
  const item = { id: nextId++, at, agentId: event.agentId, demo, ...line };
  const index = feed.findIndex((f) => f.at <= at);
  const next = index < 0 ? [...feed, item] : [...feed.slice(0, index), item, ...feed.slice(index)];
  return next.slice(0, FEED_LIMIT);
}

export const FILTERS: { id: "all" | FeedKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "status", label: "Status" },
  { id: "tool", label: "Tools" },
  { id: "step", label: "Steps" },
  { id: "approval", label: "Approvals" },
];
