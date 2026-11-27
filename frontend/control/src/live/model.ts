// Pure: one card per task, from the mission and its log. Nothing here is invented: steps are
// logged activity events, times come from task_state_changed, text is the live stream.
import type { Mission, MissionEvent, Task, TaskStatus } from "@/api";
import type { LiveText, MissionLive } from "./useLive";

export interface Step {
  seq: number;
  at: string;
  verb: string;
  icon: string;
  subject: string;
  site?: string;
  url?: string;
  count?: number;
  mode?: string;
  failed?: boolean;
}

export interface AgentRun {
  mission: Mission;
  task: Task;
  agentId: string;
  status: TaskStatus;
  startedAt: number | null;
  finishedAt: number | null;
  steps: Step[];
  toolCalls: number;
  text: LiveText | undefined;
  outputKeys: string[];
}

type Activity = { verb?: string; icon?: string; subject?: string; site?: string; url?: string; count?: number; mode?: string };

export function stepsOf(events: MissionEvent[], taskId: string): Step[] {
  const steps: Step[] = [];
  for (const e of events) {
    if (e.task_id !== taskId) continue;
    const activity = e.details.activity as Activity | undefined;
    if (!activity?.verb || e.action === "tool_completed") continue; // one line per call, not two
    steps.push({
      seq: e.sequence,
      at: e.timestamp,
      verb: activity.verb,
      icon: activity.icon ?? "sparkles",
      subject: activity.subject ?? "",
      site: activity.site,
      url: activity.url,
      count: activity.count,
      mode: (e.details.provider_mode as string | undefined) ?? activity.mode,
      failed: e.action === "tool_failed",
    });
  }
  return steps;
}

export function runsOf(mission: Mission, live: MissionLive | undefined): AgentRun[] {
  const events = live?.events ?? [];
  return mission.tasks.map((task) => {
    const mine = events.filter((e) => e.task_id === task.id);
    const changes = mine.filter((e) => e.action === "task_state_changed");
    const start = changes.find((e) => e.details.to === "RUNNING");
    const end = [...changes].reverse().find((e) => ["COMPLETED", "WAITING_APPROVAL", "FAILED"].includes(String(e.details.to)));
    return {
      mission,
      task,
      agentId: task.agent_id,
      status: task.status,
      startedAt: start ? Date.parse(start.timestamp) : null,
      finishedAt: end && start && Date.parse(end.timestamp) >= Date.parse(start.timestamp) ? Date.parse(end.timestamp) : null,
      steps: stepsOf(events, task.id),
      toolCalls: mine.filter((e) => e.action === "tool_started").length,
      text: live?.text[task.id],
      outputKeys: Object.keys(task.outputs ?? {}),
    };
  });
}

const ORDER: Record<string, number> = { RUNNING: 0, WAITING_APPROVAL: 1, READY: 2, PENDING: 3, FAILED: 4, BLOCKED: 4, COMPLETED: 5, CANCELLED: 6 };

/** Working first, then waiting for you, then queued, then finished (newest first). */
export function wallOrder(runs: AgentRun[]): AgentRun[] {
  return [...runs].sort(
    (a, b) => (ORDER[a.status] ?? 9) - (ORDER[b.status] ?? 9) || (b.finishedAt ?? b.startedAt ?? 0) - (a.finishedAt ?? a.startedAt ?? 0),
  );
}

export interface Totals {
  working: number;
  waiting: number;
  toolCalls: number;
  words: number;
}

export function totals(runs: AgentRun[]): Totals {
  return {
    working: runs.filter((r) => r.status === "RUNNING").length,
    waiting: runs.filter((r) => r.status === "WAITING_APPROVAL").length,
    toolCalls: runs.reduce((n, r) => n + r.toolCalls, 0),
    words: runs.reduce((n, r) => n + (r.text?.text.match(/[A-Za-z0-9]+/g)?.length ?? 0), 0),
  };
}
