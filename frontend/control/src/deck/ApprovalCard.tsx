// The approval moment: a glass card over the dimmed deck with the exact staged evidence.
// Approve is the same press-and-hold + exact digest as the Approvals screen; nothing is
// ever approved automatically. Reject leaves nothing staged to run. Esc closes without
// deciding. After a decision, the events it produced (from the log) slide in as an audit trail.
import { useEffect, useRef, useState } from "react";
import { prepareActionTab, prepareApprovalTab } from "@/lib/approvalSites";
import { AnimatePresence, motion } from "motion/react";
import { api, ApiError, type ActionApproval, type Approval, type Mission, type MissionEvent } from "@/api";
import ArtifactViewer from "@/components/ArtifactViewer";
import { useApi } from "@/lib/hooks";
import { Button, ErrorBox, HoldButton, JsonView, Mono } from "@/ui";

export type HeroItem =
  | { kind: "result"; approval: Approval; mission: Mission; agentId: string }
  | { kind: "action"; action: ActionApproval; mission: Mission; agentId: string };

const conflict = (e: unknown) =>
  e instanceof ApiError && e.status === 409 ? "This changed since you opened it. Close and reopen to see the current state." : e instanceof Error ? e.message : String(e);

export default function ApprovalCard({
  item,
  onClose,
  onDecided,
}: {
  item: HeroItem;
  onClose: () => void;
  /** Called after a decision; returns the new events it produced (for the audit trail). */
  onDecided: (mission: Mission) => Promise<MissionEvent[]>;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<"approved" | "rejected" | null>(null);
  const [note, setNote] = useState<string | null>(null); // e.g. "offline demo: nothing added"
  const [trail, setTrail] = useState<MissionEvent[]>([]);
  const artifacts = useApi(() => (item.kind === "result" ? api.artifacts(item.mission.id) : Promise.resolve([])), [item.mission.id]);

  // Focus into the dialog; Esc closes without deciding; focus returns afterwards.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      before?.focus?.();
    };
  }, [onClose]);

  const decide = async (decision: "approve" | "deny") => {
    setBusy(true);
    setError(null);
    try {
      if (item.kind === "result") {
        // Open the result's site now (within your press); it loads, filled in, once approved.
        const store = decision === "approve" ? prepareApprovalTab(item.mission) : null;
        try {
          const current = await api.mission(item.mission.id); // the decision binds to the current version
          await api.decide(item.approval, current.version, decision);
          store?.approved();
        } catch (e) {
          store?.failed();
          throw e;
        }
      } else {
        // A calendar batch that runs for real opens Google Calendar on its first day.
        const calendar = decision === "approve" ? prepareActionTab(item.action) : null;
        try {
          const done = await api.decideAction(item.action, decision);
          const said = calendar?.done(done);
          if (said) setNote(said);
        } catch (e) {
          calendar?.failed();
          throw e;
        }
      }
      setOutcome(decision === "approve" ? "approved" : "rejected");
      setTrail(await onDecided(item.mission));
      if (decision === "deny") window.setTimeout(onClose, 900); // dissolve
    } catch (e) {
      setError(conflict(e));
    } finally {
      setBusy(false);
    }
  };

  const live = item.kind === "action" && item.action.provider_mode === "live";
  const digest = item.kind === "result" ? item.approval.payload_digest : item.action.payload_digest;
  const refs = item.kind === "result" ? item.approval.payload.artifact_refs : [];
  const evidence = (artifacts.data ?? []).filter((a) => !refs.length || refs.includes(a.id) || (item.kind === "result" && a.task_id === item.approval.task_id));

  return (
    <motion.div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-labelledby="approval-card-title"
      initial={{ opacity: 0, y: 30, scale: 0.94, filter: "blur(8px)" }}
      animate={outcome === "rejected" ? { opacity: 0, scale: 0.9, filter: "blur(14px)" } : { opacity: 1, y: 0, scale: 1, filter: "blur(0px)" }}
      transition={{ duration: outcome === "rejected" ? 0.8 : 0.45, ease: [0.22, 1, 0.36, 1] }}
      className="absolute inset-x-4 bottom-4 top-24 z-30 mx-auto flex max-w-2xl flex-col overflow-hidden rounded-3xl border border-amber/40 bg-panel/90 shadow-[0_0_80px_-20px_#ffb020] backdrop-blur-xl"
    >
      <div className="flex items-start justify-between gap-3 border-b border-white/10 px-6 py-4">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.3em] text-amber">Waiting for you · {item.agentId}</div>
          <h2 id="approval-card-title" className="mt-1 text-lg font-semibold text-white">
            {item.kind === "result" ? `Approve the result of “${item.mission.goal}”` : item.action.summary}
          </h2>
        </div>
        <button type="button" onClick={onClose} className="rounded-lg px-2 py-1 text-sm text-slate-400 hover:bg-white/10 hover:text-white" aria-label="Close without deciding">
          ✕
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-auto px-6 py-4">
        {item.kind === "action" ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-md bg-violet/20 px-2 py-0.5 font-mono text-xs text-violet-200">{item.action.tool_id}</span>
              <span className="rounded-md px-2 py-0.5 font-mono text-xs font-bold" style={live ? { background: "#f43f5e", color: "white" } : { background: "#ffffff14", color: "#cbd5e1" }}>
                {live ? "LIVE: real effect" : `${item.action.provider_mode}: simulated`}
              </span>
            </div>
            <div>
              <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.25em] text-slate-500">Exact inputs that will be sent</div>
              <JsonView value={item.action.inputs} className="max-h-56" />
            </div>
          </>
        ) : (
          <div>
            <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.25em] text-slate-500">Evidence</div>
            {artifacts.data ? <ArtifactViewer key={evidence.map((a) => a.id).join()} artifacts={evidence} /> : <Mono>Loading evidence…</Mono>}
          </div>
        )}
        <div className="rounded-xl bg-black/40 px-3 py-2">
          <div className="text-[10px] font-semibold uppercase tracking-[0.25em] text-slate-500">You are approving digest</div>
          <div className="mt-1 break-all font-mono text-xs text-amber">{digest}</div>
        </div>

        <AnimatePresence>
          {trail.length > 0 && (
            <motion.div initial={{ opacity: 0, x: 30 }} animate={{ opacity: 1, x: 0 }} className="rounded-xl border border-emerald-400/30 bg-emerald-400/5 p-3">
              <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.25em] text-emerald-300">Audit trail</div>
              <ul className="space-y-1">
                {trail.map((e, i) => (
                  <motion.li key={e.sequence} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.12 }} className="flex gap-3 font-mono text-[11px] text-slate-300">
                    <span className="text-slate-500">#{e.sequence}</span>
                    <span>{e.action.replaceAll("_", " ")}</span>
                    {typeof e.details.tool_id === "string" && <span className="text-violet-200">{e.details.tool_id}</span>}
                  </motion.li>
                ))}
              </ul>
            </motion.div>
          )}
        </AnimatePresence>
        <ErrorBox error={error} />
      </div>

      <div className="flex flex-wrap items-center gap-3 border-t border-white/10 px-6 py-4">
        {outcome === "approved" ? (
          <>
            <span className="text-sm font-semibold text-emerald-300">Approved.</span>
            {note && <span className="text-xs text-slate-300">{note}</span>}
            <Button onClick={onClose}>Close</Button>
          </>
        ) : outcome === "rejected" ? (
          <span className="text-sm text-slate-400">Rejected: nothing will run.</span>
        ) : (
          <>
            <HoldButton disabled={busy} onConfirm={() => void decide("approve")}>
              {live ? "Hold to execute for real" : "Hold to approve"}
            </HoldButton>
            <Button disabled={busy} onClick={() => void decide("deny")}>
              Reject
            </Button>
            <span className="text-xs text-slate-500">Hold 1.5 s (mouse, Space or Enter). Esc closes without deciding.</span>
          </>
        )}
      </div>
    </motion.div>
  );
}
