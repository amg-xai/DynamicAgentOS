// One agent at work: who it is, what it is doing right now (logged steps with their sites and
// tool icons), what its model is writing, and how its result landed.
import { CheckCircle2, ExternalLink, Hand, Loader2, XCircle } from "lucide-react";
import { motion } from "motion/react";
import { useMemo } from "react";
import type { AgentInfo } from "@/api";
import ActivityIcon, { agentIcon } from "@/components/ActivityIcon";
import ElectricBorder from "@/components/rb/ElectricBorder";
import SpotlightCard from "@/components/rb/SpotlightCard";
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
  const landed = useMemo(() => run.status === "COMPLETED" || run.status === "WAITING_APPROVAL", [run.status]);

  const body = (
    <SpotlightCard
      spotlightColor={`${accent}55`}
      className={`h-full rounded-2xl border border-white/10 bg-[#0b0d18]/85 p-4 ${working ? "live-beam" : ""} ${landed ? "live-landed" : ""} ${queued ? "opacity-55" : ""}`}
      style={{ ["--beam" as string]: accent }}
    >
      <div className="flex items-start gap-3">
        <motion.div
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-white"
          style={{ background: `linear-gradient(135deg, ${accent}, ${accent}55)`, boxShadow: working ? `0 0 22px -4px ${accent}` : undefined }}
          animate={working ? { rotate: [0, -6, 6, 0] } : { rotate: 0 }}
          transition={working ? { duration: 2.4, repeat: Infinity, ease: "easeInOut" } : undefined}
        >
          <ActivityIcon name={icon} size={18} />
        </motion.div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-sm font-semibold text-white" title={agent?.name ?? run.agentId}>
              {agent?.name ?? run.agentId}
            </h3>
          </div>
          <p className="truncate font-mono text-[10px] text-slate-500" title={run.mission.goal}>
            {run.task.title} · {run.mission.goal}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ color: status.color, background: `${status.color}1a` }}>
          {working ? <Loader2 size={11} className="animate-spin" /> : <span className="h-1.5 w-1.5 rounded-full" style={{ background: status.color }} />}
          {status.label}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-slate-500">
        {elapsed !== null && <span>{working ? "running" : "took"} {duration(Math.max(0, elapsed))}</span>}
        {run.toolCalls > 0 && <span>{run.toolCalls} tool call{run.toolCalls === 1 ? "" : "s"}</span>}
        {run.text && <span>{run.text.text.length.toLocaleString()} chars written</span>}
      </div>

      {steps.length > 0 && (
        <ol className="mt-3 space-y-1">
          {steps.map((s) => (
            <motion.li key={s.seq} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} className="flex items-center gap-2 text-[11px]">
              <span className={`grid h-5 w-5 shrink-0 place-items-center rounded-md ${s.failed ? "bg-rose-500/20 text-rose-300" : "bg-white/5 text-slate-300"}`}>
                <ActivityIcon name={s.icon} size={12} />
              </span>
              <span className="min-w-0 flex-1 truncate text-slate-300" title={s.subject}>
                <span className="text-slate-500">{VERB[s.verb] ?? s.verb}</span> {s.subject}
                {s.count != null ? <span className="text-slate-500"> · {s.count}</span> : null}
              </span>
              {s.site && <span className="shrink-0 rounded bg-white/5 px-1.5 font-mono text-[9px] uppercase text-slate-400">{s.site}</span>}
              {s.mode && <span className={`shrink-0 font-mono text-[9px] uppercase ${s.mode === "live" ? "text-rose-300" : s.mode === "free" ? "text-cyan-300" : "text-slate-600"}`}>{s.mode}</span>}
              {s.url && (
                <a href={s.url} target="_blank" rel="noopener noreferrer" className="shrink-0 text-slate-500 hover:text-white" aria-label={`Open ${s.subject} on ${s.site ?? "the site"}`}>
                  <ExternalLink size={11} />
                </a>
              )}
            </motion.li>
          ))}
        </ol>
      )}

      {run.text && (
        <div className="mt-3">
          <Terminal live={run.text} accent={accent} />
        </div>
      )}

      <div className="mt-3 text-[11px]">
        {run.status === "WAITING_APPROVAL" ? (
          <button type="button" onClick={() => go("missions", run.mission.id)} className="inline-flex items-center gap-1.5 rounded-lg bg-amber/15 px-2.5 py-1 font-semibold text-amber hover:bg-amber/25">
            <Hand size={12} /> Review its result
          </button>
        ) : run.status === "COMPLETED" ? (
          <span className="inline-flex items-center gap-1.5 text-emerald-300">
            <CheckCircle2 size={12} /> {run.text?.state === "done" || !run.text ? "validated" : run.text.state} · {run.outputKeys.length} output{run.outputKeys.length === 1 ? "" : "s"}
            {run.task.artifact_refs.length ? ` · ${run.task.artifact_refs.length} file${run.task.artifact_refs.length === 1 ? "" : "s"}` : ""}
          </span>
        ) : run.status === "FAILED" || run.text?.state === "rejected" ? (
          <span className="inline-flex items-start gap-1.5 text-rose-300">
            <XCircle size={12} className="mt-0.5 shrink-0" /> {run.text?.state === "rejected" ? "Output rejected by validation; not used." : run.task.error ?? "Failed"}
          </span>
        ) : queued ? (
          <span className="text-slate-500">Waits for {run.task.dependencies.length ? run.task.dependencies.join(", ") : "its turn"}</span>
        ) : null}
      </div>
    </SpotlightCard>
  );

  return (
    <motion.div layout initial={{ opacity: 0, y: 16, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} className="h-full">
      {spotlight ? (
        <ElectricBorder color={accent} speed={0.8} chaos={0.4} thickness={1.5} borderRadius={16} className="h-full">
          {body}
        </ElectricBorder>
      ) : (
        body
      )}
    </motion.div>
  );
}
