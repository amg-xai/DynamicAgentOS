// Role showcase panel. Live: the focused mission's outputs, task by task as each one finishes.
// Demo: the recorded runs' outputs, revealed as the replay reaches each task (labelled DEMO).
import { MotionConfig } from "motion/react";
import { useMemo, useState } from "react";
import type { ActionApproval, Mission } from "@/api";
import { DEMO_RUNS } from "../demo";
import { accentOf } from "../palette";
import type { DeckLive } from "../reducer";
import HomeShowcase from "./Home";
import MailShowcase from "./Mail";
import SchedulerShowcase from "./Scheduler";
import ShoppingShowcase from "./Shopping";
import TripShowcase from "./Trip";
import { homeView, isShowcaseRole, mailView, schedulerView, shoppingView, SHOWCASE_ROLES, tripView, type Outputs, type ShowcaseRole } from "./views";

export const SHOWCASE_TITLE: Record<ShowcaseRole, string> = {
  student: "Scheduler · timetable",
  mail: "Mail · inbox lanes",
  shopping: "Shopping · ranking",
  trip: "Trip · route and budget",
  home: "Home · rooms and devices",
};

const FINISHED = new Set(["COMPLETED", "WAITING_APPROVAL"]);

/** Outputs of the tasks that have finished, so the panel fills in step by step. */
export function liveOutputs(mission: Mission): Outputs {
  return Object.fromEntries(mission.tasks.filter((t) => FINISHED.has(t.status) && t.outputs).map((t) => [t.id, t.outputs as Record<string, unknown>]));
}

export function demoOutputs(role: string, live: DeckLive): Outputs {
  const run = DEMO_RUNS.find((r) => r.role === role);
  if (!run) return {};
  return Object.fromEntries(
    run.tasks.filter((t) => ["done", "waiting_approval"].includes(live.agents[t.agent_id]?.status ?? "")).map((t) => [t.id, t.outputs ?? {}]),
  );
}

function Body({ role, outputs, budgetMax, actions, missionId }: { role: ShowcaseRole; outputs: Outputs; budgetMax: number | null; actions: ActionApproval[]; missionId: string | null }) {
  const empty = <p className="text-sm text-slate-500">Waiting for the first results…</p>;
  if (role === "student") {
    const v = schedulerView(outputs);
    return v ? <SchedulerShowcase view={v} /> : empty;
  }
  if (role === "mail") {
    const v = mailView(outputs);
    return v ? <MailShowcase view={v} /> : empty;
  }
  if (role === "shopping") {
    const v = shoppingView(outputs);
    return v ? <ShoppingShowcase view={v} /> : empty;
  }
  if (role === "trip") {
    const v = tripView(outputs, budgetMax);
    return v ? <TripShowcase view={v} /> : empty;
  }
  const v = homeView(outputs);
  return v ? <HomeShowcase view={v} actions={actions} missionId={missionId} /> : empty;
}

export function LiveShowcase({ mission, actions }: { mission: Mission; actions: ActionApproval[] }) {
  if (!isShowcaseRole(mission.role_id)) return null;
  const budget = mission.tasks.find((t) => t.id === "budget")?.inputs?.budget_max;
  return (
    <MotionConfig reducedMotion="user">
      <Body role={mission.role_id} outputs={liveOutputs(mission)} budgetMax={typeof budget === "number" ? budget : null} actions={actions} missionId={mission.id} />
    </MotionConfig>
  );
}

export function DemoShowcase({ live }: { live: DeckLive }) {
  const [picked, setPicked] = useState<ShowcaseRole | null>(null);
  // Until you pick a tab, follow the role whose agents changed most recently.
  const auto = useMemo(() => {
    let best: { role: ShowcaseRole; since: number } | null = null;
    for (const role of SHOWCASE_ROLES) {
      const run = DEMO_RUNS.find((r) => r.role === role);
      for (const t of run?.tasks ?? []) {
        const since = live.agents[t.agent_id]?.since ?? -1;
        if (since >= 0 && (!best || since > best.since)) best = { role, since };
      }
    }
    return best?.role ?? "student";
  }, [live]);
  const role = picked ?? auto;
  return (
    <MotionConfig reducedMotion="user">
      <div className="mb-3 flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Role showcases">
        {SHOWCASE_ROLES.map((r) => (
          <button
            key={r}
            type="button"
            role="tab"
            aria-selected={r === role}
            onClick={() => setPicked(r)}
            className="rounded-md px-2.5 py-1 text-xs"
            style={r === role ? { background: `${accentOf(r)}26`, color: accentOf(r), boxShadow: `inset 0 0 0 1px ${accentOf(r)}66` } : { color: "#94a3b8" }}
          >
            {SHOWCASE_TITLE[r].split(" · ")[0]}
          </button>
        ))}
        {picked && (
          <button type="button" className="ml-1 text-[11px] text-slate-500 underline" onClick={() => setPicked(null)}>
            follow the action
          </button>
        )}
        <span className="ml-auto rounded bg-amber/90 px-2 py-0.5 font-mono text-[10px] font-bold tracking-widest text-void">DEMO · RECORDED OFFLINE RUN</span>
      </div>
      <Body key={role} role={role} outputs={demoOutputs(role, live)} budgetMax={null} actions={[]} missionId={null} />
    </MotionConfig>
  );
}
