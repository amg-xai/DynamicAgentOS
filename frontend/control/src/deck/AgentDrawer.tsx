// Click an agent: its role, capability, tools and permissions, and, for the mission on the deck,
// the task's real inputs, outputs, evidence files and tool calls from the event log.
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { api, type AgentInfo, type Mission } from "@/api";
import { useApi } from "@/lib/hooks";
import { go } from "@/lib/router";
import { accentOf } from "./palette";

const json = (v: unknown) => {
  const text = JSON.stringify(v, null, 2) ?? "";
  return text.length > 4000 ? `${text.slice(0, 4000)}\n… (truncated; open the mission for everything)` : text;
};

export default function AgentDrawer({ agent, roleName, mission, demo = false, onClose }: { agent: AgentInfo; roleName: string; mission: Mission | null; demo?: boolean; onClose: () => void }) {
  const task = mission?.tasks.find((t) => t.agent_id === agent.id) ?? null;
  const events = useApi(async () => (mission && task ? api.events(mission.id) : []), [mission?.id, mission?.version, task?.id]);
  const calls = (events.data ?? []).filter((e) => e.task_id === task?.id && e.action.startsWith("tool_"));
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const accent = accentOf(agent.role);

  return (
    <aside role="dialog" aria-modal="false" aria-label={`Agent ${agent.name}`} className="glass fixed inset-y-4 right-4 z-40 flex w-[min(28rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-white/10 shadow-2xl">
      <header className="flex items-start gap-3 border-b border-white/10 p-4">
        <span className="mt-1 h-3 w-3 shrink-0 rounded-full" style={{ background: accent, boxShadow: `0 0 10px ${accent}` }} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold text-white">{agent.name}</h3>
          <p className="font-mono text-[11px] text-slate-400">
            {agent.id} · {roleName}
          </p>
        </div>
        <button ref={close} type="button" onClick={onClose} className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white" aria-label="Close agent details">
          <X size={16} />
        </button>
      </header>
      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        <dl className="grid grid-cols-[6.5rem_1fr] gap-y-1 text-slate-300">
          <dt className="text-slate-500">Capability</dt>
          <dd className="font-mono">{agent.capability ?? "—"}</dd>
          <dt className="text-slate-500">Tools</dt>
          <dd className="font-mono">{agent.tools.length ? agent.tools.join(", ") : "none"}</dd>
          <dt className="text-slate-500">Permissions</dt>
          <dd className="font-mono">{agent.permissions.length ? agent.permissions.join(", ") : "none"}</dd>
        </dl>
        {!task ? (
          <p className="text-slate-500">{demo ? "The demo replays recordings, not saved missions: inputs, outputs and tool calls show here for real missions." : "This agent has no task in the mission on the deck."}</p>
        ) : (
          <>
            <section>
              <h4 className="mb-1 font-mono text-[10px] uppercase tracking-widest text-slate-400">Task</h4>
              <p className="text-slate-200">
                {task.title} · <span className="text-slate-400">{task.status.toLowerCase().replaceAll("_", " ")}</span>
              </p>
              {task.error && <p className="mt-1 text-rose-300">{task.error}</p>}
            </section>
            <section>
              <h4 className="mb-1 font-mono text-[10px] uppercase tracking-widest text-slate-400">Tool calls ({calls.length})</h4>
              {calls.length ? (
                <ol className="space-y-0.5 font-mono text-[11px] text-slate-300">
                  {calls.map((e) => (
                    <li key={e.sequence}>
                      <span className={e.action === "tool_failed" ? "text-rose-300" : e.action === "tool_completed" ? "text-emerald-300" : "text-cyan"}>{e.action.replace("tool_", "")}</span> {String(e.details.tool_id ?? "")}
                      {e.details.provider_mode ? <span className="text-slate-500"> · {String(e.details.provider_mode)}</span> : null}
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-slate-500">{events.loading ? "Loading…" : "No tool calls logged for this task."}</p>
              )}
            </section>
            <section>
              <h4 className="mb-1 font-mono text-[10px] uppercase tracking-widest text-slate-400">Inputs</h4>
              <pre className="max-h-48 overflow-auto rounded-lg bg-black/40 p-2 text-[10px] leading-snug text-slate-300">{json(task.inputs)}</pre>
            </section>
            <section>
              <h4 className="mb-1 font-mono text-[10px] uppercase tracking-widest text-slate-400">Outputs</h4>
              <pre className="max-h-64 overflow-auto rounded-lg bg-black/40 p-2 text-[10px] leading-snug text-slate-300">{task.outputs ? json(task.outputs) : "Not produced yet."}</pre>
            </section>
            <section>
              <h4 className="mb-1 font-mono text-[10px] uppercase tracking-widest text-slate-400">Evidence</h4>
              <p className="text-slate-400">
                {task.artifact_refs.length} artifact{task.artifact_refs.length === 1 ? "" : "s"}.{" "}
                {mission && (
                  <button type="button" className="text-cyan underline" onClick={() => go("missions", mission.id)}>
                    Open the mission
                  </button>
                )}
              </p>
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
