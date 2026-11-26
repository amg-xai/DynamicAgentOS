// Home showcase: rooms with their devices. A switch shows the device's real state; a
// proposal shows what the plan would change and whether you have approved it. Nothing here
// changes a device: proposals are staged and approved in Home, one at a time.
import type { ActionApproval } from "@/api";
import { go } from "@/lib/router";
import type { HomeView } from "./views";

function Switch({ on, label }: { on: boolean; label: string }) {
  return (
    <span role="img" aria-label={label} className={`relative inline-block h-3.5 w-6 shrink-0 rounded-full ${on ? "bg-emerald-400/80" : "bg-white/15"}`}>
      <span className={`absolute top-0.5 h-2.5 w-2.5 rounded-full bg-white transition-all ${on ? "left-3" : "left-0.5"}`} />
    </span>
  );
}

const STATUS: Record<string, string> = {
  PENDING: "staged, waiting for you",
  APPROVED: "approved",
  EXECUTING: "running",
  EXECUTED: "done",
  DENIED: "rejected",
  FAILED: "failed",
};

export default function HomeShowcase({ view, actions, missionId }: { view: HomeView; actions: ActionApproval[]; missionId: string | null }) {
  const staged = new Map(actions.map((a) => [String(a.inputs.entity_id ?? ""), a]));
  return (
    <div>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {view.rooms.map((room) => (
          <section key={room.name} className="rounded-lg bg-white/[0.03] p-2.5" aria-label={room.name}>
            <h4 className="mb-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-emerald-300">{room.name}</h4>
            <ul className="space-y-1.5">
              {room.devices.map((d) => {
                const action = staged.get(d.id);
                const target = d.proposal === "turn_off" ? false : d.proposal === "turn_on" ? true : null;
                return (
                  <li key={d.id} className="text-[11px]">
                    <div className="flex items-center gap-2">
                      <Switch on={d.on} label={`${d.name} is ${d.state}`} />
                      <span className="min-w-0 flex-1 truncate text-slate-200">{d.name}</span>
                      <span className="font-mono text-[10px] text-slate-500">{d.watts ? `${d.watts} W` : d.state}</span>
                    </div>
                    {target !== null && (
                      <div className="ml-8 mt-0.5 flex items-center gap-1.5 text-[10px]" title={d.reason}>
                        <span className="text-slate-500">→</span>
                        <Switch on={target} label={`Proposed: turn ${target ? "on" : "off"}`} />
                        <span className={action ? "text-emerald-300" : "text-amber-300"}>
                          {action ? STATUS[action.status] ?? action.status.toLowerCase() : "proposed"}
                        </span>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      <div className="mt-3 grid gap-3 text-[11px] sm:grid-cols-2">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-widest text-slate-400">Energy (estimate)</div>
          <div className="text-slate-200">
            {view.kwh !== null ? `${view.kwh.toFixed(1)} kWh/day` : "—"}
            {view.cost !== null ? ` · about ₹${Math.round(view.cost)}/day` : ""}
          </div>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-500">
            {view.findings.slice(0, 3).map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
        <div>
          <div className="font-mono text-[10px] uppercase tracking-widest text-slate-400">Due soon</div>
          <ul className="mt-1 space-y-0.5 text-slate-400">
            {[...view.reminders, ...view.maintenance].slice(0, 5).map((r) => (
              <li key={r.title} className={r.overdue ? "text-rose-300" : undefined}>
                {r.due} · {r.title}
                {r.overdue ? " (overdue)" : ""}
              </li>
            ))}
            {!view.reminders.length && !view.maintenance.length && <li>Nothing due.</li>}
          </ul>
        </div>
      </div>
      <p className="mt-2 text-[11px] text-slate-500">
        {view.source ? `${view.source}. ` : ""}Proposals change nothing until you stage and approve each one
        {missionId ? (
          <>
            {" "}
            in{" "}
            <button type="button" className="text-cyan underline" onClick={() => go("missions", missionId)}>
              the mission
            </button>
          </>
        ) : null}
        .
      </p>
    </div>
  );
}
