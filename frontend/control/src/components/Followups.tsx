// "Approving will do this": the exact actions the agent takes once you approve the result.
// One approval covers the result and these actions; nothing else is asked of you.
import { useEffect, useState } from "react";
import type { Mission } from "@/api";
import {
  actsAfterApproval,
  loadFollowUps,
  type FollowUpPlan,
} from "@/lib/followups";

type Event = { summary: string; start: string };

function details(inputs: Record<string, unknown>): string[] {
  const events =
    (inputs.events as Event[] | undefined) ??
    (inputs.start ? [inputs as unknown as Event] : []);
  if (events.length)
    return events.map(
      (e) => `${e.start.slice(0, 10)} ${e.start.slice(11, 16)}  ${e.summary}`,
    );
  if (typeof inputs.to === "string")
    return [`To ${inputs.to}`, String(inputs.body ?? "")];
  return [];
}

const STATUS: Record<string, string> = {
  EXECUTED: "done",
  FAILED: "failed",
  EXECUTING: "running",
  APPROVED: "running",
  PENDING: "waiting",
};

export default function Followups({ mission }: { mission: Mission }) {
  const [plan, setPlan] = useState<FollowUpPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadFollowUps(mission)
      .then((p) => live && setPlan(p))
      .catch(
        (e: unknown) =>
          live && setError(e instanceof Error ? e.message : String(e)),
      );
    return () => {
      live = false;
    };
  }, [mission]);
  if (!actsAfterApproval(mission)) return null;
  if (error)
    return (
      <p className="text-xs text-rose-300">
        Could not load what approving will do: {error}
      </p>
    );
  if (!plan) return null;
  if (plan.followups.length === 0)
    return (
      <p className="text-xs text-slate-400">
        Approving saves this result. There is nothing for the agent to send or
        schedule.
      </p>
    );
  return (
    <div className="rounded-xl border border-cyan/30 bg-cyan/5 px-4 py-3 text-sm text-slate-200">
      <div className="mb-1 font-semibold text-cyan">
        Approving will do this for you:
      </div>
      <ul className="space-y-1">
        {plan.followups.map((f, i) => (
          <li key={i}>
            <details>
              <summary className="cursor-pointer select-none">
                {f.summary}
                {f.action && (
                  <span className="ml-2 text-xs text-slate-400">
                    ({STATUS[f.action.status] ?? f.action.status.toLowerCase()})
                  </span>
                )}
                {!f.available && (
                  <span className="ml-2 text-xs text-amber-300">
                    (no installed agent may do this; it will be skipped)
                  </span>
                )}
              </summary>
              <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap text-xs text-slate-400">
                {details(f.inputs).join("\n")}
              </pre>
            </details>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-400">
        Nothing is booked or paid. Deny, and none of it happens.
      </p>
    </div>
  );
}
