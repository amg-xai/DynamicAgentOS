// One agent at work: who it is, what it is doing right now (logged steps with their sites and
// tool icons), what its model is writing, and how its result landed.
import { CheckCircle2, ExternalLink, Hand, Loader2, XCircle } from "lucide-react";
import { motion } from "motion/react";
import type { AgentInfo } from "@/api";
import ActivityIcon, { agentIcon } from "@/components/ActivityIcon";
import { FocusLines } from "@/components/Comic";
import { duration } from "@/deck/time";
import { go } from "@/lib/router";
import { lookOf } from "@/roles";
import type { AgentRun } from "./model";
import Terminal from "./Terminal";

const STATUS: Record<string, { label: string; color: string }> = {
  RUNNING: { label: "working", color: "#8b5cf6" },
  WAITING_APPROVAL: { label: "waiting for you", color: "#ffb020" },
  COMPLETED: { label: "done", color: "#34d399" },
  FAILED: { label: "failed", color: "#f43f5e" },
  BLOCKED: { label: "blocked", color: "#f43f5e" },
  CANCELLED: { label: "cancelled", color: "#64748b" },
  READY: { label: "ready", color: "#64748b" },
  PENDING: { label: "queued", color: "#475569" },
};

const VERB: Record<string, string> = {
  think: "Thinking about",
  read: "Reading",
  search: "Searching",
  compare: "Comparing",
  select: "Picking",
  draft: "Drafting",
  handoff: "Handing off",
  wait_approval: "Waiting for you on",
  schedule: "Scheduling",
};

export default function AgentCard({ run, agent, now, spotlight }: { run: AgentRun; agent: AgentInfo | undefined; now: number; spotlight: boolean }) {
  const role = agent?.role ?? run.mission.role_id;
  const accent = lookOf(role).color;
  const status = STATUS[run.status] ?? { label: run.status.toLowerCase(), color: "#64748b" };
  const working = run.status === "RUNNING";
  const queued = run.status === "PENDING" || run.status === "READY";
  const elapsed = run.startedAt ? ((run.finishedAt ?? (working ? now : run.startedAt)) - run.startedAt) / 1000 : null;
  const icon = run.steps.at(-1)?.icon ?? agentIcon(run.agentId);
  const steps = run.steps.slice(-4);

  const body = (
    <article
      className="cm-panel"
      data-working={working || undefined}
      data-queued={queued || undefined}
      data-spot={spotlight || undefined}
      style={{ ["--accent" as string]: accent }}
    >
      <div className="cm-panel-name" title={agent?.name ?? run.agentId}>
        {agent?.name ?? run.agentId}
      </div>
      <span className="cm-balloon" style={{ ["--dot" as string]: status.color }}>
        {working ? <Loader2 size={11} className="animate-spin" /> : <i />}
        {status.label}
      </span>

      <div className="flex items-start gap-3">
        <div className="cm-panel-icon">
          <ActivityIcon name={icon} size={18} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="cm-panel-goal" title={run.mission.goal}>
            {run.mission.goal}
          </div>
          <div className="cm-panel-task" title={run.task.title}>
            {run.task.title}
          </div>
        </div>
      </div>

      <div className="cm-meta mt-2 flex flex-wrap gap-x-3 gap-y-0.5">
        {elapsed !== null && <span>{working ? "running" : "took"} {duration(Math.max(0, elapsed))}</span>}
        {run.toolCalls > 0 && <span>{run.toolCalls} tool call{run.toolCalls === 1 ? "" : "s"}</span>}
        {run.text && <span>{run.text.text.length.toLocaleString()} chars written</span>}
      </div>

      {steps.length > 0 && (
        <ol className="cm-steps">
          {steps.map((s) => (
            <motion.li key={s.seq} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }}>
              <span className="cm-step-icon" data-failed={s.failed || undefined}>
                <ActivityIcon name={s.icon} size={12} />
              </span>
              <span title={s.subject}>
                <span className="cm-verb">{VERB[s.verb] ?? s.verb}</span> {s.subject}
                {s.count != null ? <span className="cm-verb"> · {s.count}</span> : null}
              </span>
              {s.site && <span className="cm-chip">{s.site}</span>}
              {s.mode && <span className="cm-chip" data-mode={s.mode}>{s.mode}</span>}
              {s.url && (
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="shrink-0 hover:text-[#e2581c]" aria-label={`Open ${s.subject} on ${s.site ?? "the site"}`}>
                  <ExternalLink size={11} />
                </a>
              )}
            </motion.li>
          ))}
        </ol>
      )}

      {run.text && (
        <div className="theme-dark mt-3">
          <Terminal live={run.text} accent={accent} />
        </div>
      )}

      <div className="cm-result">
        {run.status === "WAITING_APPROVAL" ? (
          <button type="button" onClick={() => go("missions", run.mission.id)} className="cm-btn">
            <Hand size={12} /> Review its result
          </button>
        ) : run.status === "COMPLETED" ? (
          <span className="inline-flex items-center gap-1.5 text-[#2f6b3a]">
            <CheckCircle2 size={12} /> {run.text?.state === "done" || !run.text ? "validated" : run.text.state} · {run.outputKeys.length} output{run.outputKeys.length === 1 ? "" : "s"}
            {run.task.artifact_refs.length ? ` · ${run.task.artifact_refs.length} file${run.task.artifact_refs.length === 1 ? "" : "s"}` : ""}
          </span>
        ) : run.status === "FAILED" || run.text?.state === "rejected" ? (
          <span className="inline-flex items-start gap-1.5 text-[#b3261e]">
            <XCircle size={12} className="mt-0.5 shrink-0" /> {run.text?.state === "rejected" ? "Output rejected by validation; not used." : run.task.error ?? "Failed"}
          </span>
        ) : queued ? (
          <span className="cm-verb">Waits for {run.task.dependencies.length ? run.task.dependencies.join(", ") : "its turn"}</span>
        ) : null}
      </div>
    </article>
  );

  return (
    <motion.div layout initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} className="h-full">
      {spotlight ? (
        <div className="cm-spot-wrap">
          <FocusLines />
          {body}
        </div>
      ) : (
        body
      )}
    </motion.div>
  );
}
