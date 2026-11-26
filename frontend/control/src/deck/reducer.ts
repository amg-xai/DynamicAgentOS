// Event log -> per-agent state for the deck. Pure: the demo replay (phase 2) and the live
// stream (phase 3) feed the same reducer, and tests replay recorded runs through it.
import { stationOfTool } from "./stations";

export type AgentStatus = "idle" | "queued" | "thinking" | "using_tool" | "waiting_approval" | "done" | "failed";

export interface AgentLive {
  status: AgentStatus;
  station: string | null; // set while using a tool
  step: string | null; // current step text, from the task title or a logged activity
  since: number; // ms timestamp of the last change (drives tweening and decay)
}

export interface DeckEvent {
  action: string;
  agentId: string; // resolved by the caller from the mission's task -> agent map
  title: string; // the task's title
  details: Record<string, unknown>;
}

export interface DeckLive {
  agents: Record<string, AgentLive>;
  stationHits: Record<string, number>; // station -> last time a call reached it
  announcement: string | null; // latest line for the aria-live region
}

export const EMPTY: DeckLive = { agents: {}, stationHits: {}, announcement: null };

const FROM_STATUS: Record<string, AgentStatus> = {
  PENDING: "queued",
  READY: "queued",
  RUNNING: "thinking",
  WAITING_APPROVAL: "waiting_approval",
  COMPLETED: "done",
  FAILED: "failed",
  BLOCKED: "failed",
  CANCELLED: "idle",
};

interface Activity {
  verb?: string;
  subject?: string;
}

/** `quiet`: loading history; update states but keep the announcement (nothing new happened). */
export function reduce(
  state: DeckLive,
  event: DeckEvent,
  now: number,
  name: (agentId: string) => string,
  quiet = false,
): DeckLive {
  const current = state.agents[event.agentId] ?? { status: "idle", station: null, step: null, since: now };
  const activity = (event.details.activity ?? null) as Activity | null;
  let next: AgentLive = current;
  let announcement: string | null = null;
  let stationHits = state.stationHits;

  switch (event.action) {
    case "task_created": {
      next = { status: "queued", station: null, step: event.title, since: now };
      break;
    }
    case "task_state_changed": {
      const status = FROM_STATUS[String(event.details.to)] ?? current.status;
      next = { status, station: null, step: event.title, since: now };
      if (status === "done") announcement = `${name(event.agentId)} finished ${event.title.toLowerCase()}`;
      if (status === "waiting_approval") announcement = `${name(event.agentId)} is waiting for your approval`;
      if (status === "failed") announcement = `${name(event.agentId)} failed: ${event.title.toLowerCase()}`;
      break;
    }
    case "tool_started": {
      const station = stationOfTool(String(event.details.tool_id ?? ""));
      next = { status: "using_tool", station, step: activity?.subject ?? current.step, since: now };
      if (station) stationHits = { ...stationHits, [station]: now };
      break;
    }
    case "tool_completed":
    case "tool_failed": {
      next = { status: "thinking", station: null, step: activity?.subject ?? current.step, since: now };
      break;
    }
    case "agent_activity": {
      // The scheduler's in-process solver is the one logged step that reaches a station.
      if (activity?.verb === "schedule") {
        next = { status: "using_tool", station: "calc", step: activity.subject ?? current.step, since: now };
        stationHits = { ...stationHits, calc: now };
      } else {
        next = { ...current, step: activity?.subject ?? current.step, since: now };
      }
      break;
    }
    case "approval_requested": {
      next = { status: "waiting_approval", station: null, step: current.step, since: now };
      break;
    }
    default:
      return state;
  }
  return {
    agents: { ...state.agents, [event.agentId]: next },
    stationHits,
    announcement: quiet ? state.announcement : (announcement ?? state.announcement),
  };
}

export interface RecordedTask {
  id: string;
  title: string;
  agent_id: string;
}

/** Turns a mission's raw event into a deck event (null for mission-level events). */
export function toDeckEvent(
  raw: { action: string; task: string | null; details: Record<string, unknown> },
  tasks: RecordedTask[],
): DeckEvent | null {
  if (!raw.task) return null;
  const task = tasks.find((t) => t.id === raw.task);
  const agentId = (raw.details.agent_id as string | undefined) ?? task?.agent_id;
  if (!agentId) return null;
  return { action: raw.action, agentId, title: task?.title ?? raw.task, details: raw.details };
}
