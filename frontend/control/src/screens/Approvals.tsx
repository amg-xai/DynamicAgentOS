// The approvals inbox. Approve is always press-and-hold, the exact digest is visible and sent
// back, and nothing is ever approved automatically.
import { useState, type ReactNode } from "react";
import { isStudyPlan, prepareActionTab, prepareApprovalTab, siteFor } from "@/lib/approvalSites";
import { AnimatePresence, motion } from "motion/react";
import { api, ApiError, type ActionApproval, type Approval, type Mission } from "@/api";
import ArtifactViewer from "@/components/ArtifactViewer";
import ElectricBorder from "@/components/rb/ElectricBorder";
import { useDeck } from "@/lib/deck";
import { useFeedback } from "@/lib/feedback";
import { useApi } from "@/lib/hooks";
import { usePerf } from "@/lib/perf";
import { go } from "@/lib/router";
import { lookOf } from "@/roles";
import { Button, Empty, ErrorBox, HoldButton, JsonView, Mono, Panel, ScreenTitle, StatusPill, timeAgo } from "@/ui";

const conflictText = (e: unknown) =>
  e instanceof ApiError && e.status === 409 ? "This changed since you opened it; reload." : e instanceof Error ? e.message : String(e);

function Glow({ children, color = "#ffb020" }: { children: ReactNode; color?: string }) {
  const { lite } = usePerf();
  if (lite) return <div className="rounded-2xl ring-1 ring-amber/40">{children}</div>;
  return (
    <ElectricBorder color={color} speed={0.8} chaos={0.4} thickness={1.5} borderRadius={18} glow={0.7}>
      {children}
    </ElectricBorder>
  );
}

function Digest({ value }: { value: string }) {
  return (
    <div className="rounded-xl bg-black/40 px-3 py-2">
      <div className="text-[10px] font-semibold uppercase tracking-[0.25em] text-slate-500">You are approving digest</div>
      <div className="mt-1 break-all font-mono text-xs text-amber">{value}</div>
    </div>
  );
}

function Decision({ onApprove, onDeny, label }: { onApprove: () => Promise<string>; onDeny: () => Promise<string>; label: string }) {
  const notify = useFeedback();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    setError(null);
    try {
      const outcome = await fn();
      notify({ kind: "ok", title: outcome });
    } catch (e) {
      setError(conflictText(e));
      notify({ kind: "error", title: "Decision not recorded", body: conflictText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <ErrorBox error={error} />
      <div className="flex flex-wrap items-center gap-3">
        <HoldButton disabled={busy} onConfirm={() => void act(onApprove)}>
          Hold to {label}
        </HoldButton>
        <Button variant="ghost" disabled={busy} onClick={() => void act(onDeny)}>
          Deny
        </Button>
        <span className="text-xs text-slate-500">Hold for 1.5 s (mouse, Space or Enter)</span>
      </div>
    </div>
  );
}

function ResultReview({ mission, onDone }: { mission: Mission; onDone: () => void }) {
  const approvals = useApi(() => api.approvals(mission.id), [mission.id, mission.version]);
  const artifacts = useApi(() => api.artifacts(mission.id), [mission.id, mission.version]);
  const pending = approvals.data?.filter((a: Approval) => a.status === "PENDING") ?? [];
  const look = lookOf(mission.role_id);
  return (
    <>
      {pending.map((a) => (
        <motion.div key={a.id} layout initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.9, filter: "blur(10px)" }}>
          <Glow>
            <div className="glass space-y-4 rounded-2xl p-5">
              <div className="flex flex-wrap items-center gap-3">
                <span className="rounded-md px-2 py-0.5 text-xs font-bold text-void" style={{ background: look.color }}>
                  {mission.role_id}
                </span>
                <span className="font-semibold text-white">Result review</span>
                <Mono>task {a.task_id} · {timeAgo(a.created_at)}</Mono>
                <button type="button" onClick={() => go("missions", mission.id)} className="ml-auto text-xs text-cyan hover:underline">
                  Open mission →
                </button>
              </div>
              <div className="text-lg text-slate-100">{mission.goal}</div>
              {artifacts.data && <ArtifactViewer artifacts={artifacts.data.filter((x) => a.payload.artifact_refs.length === 0 || a.payload.artifact_refs.includes(x.id) || x.task_id === a.task_id)} />}
              <details className="text-sm text-slate-400">
                <summary className="cursor-pointer select-none">Exact reviewed outputs</summary>
                <JsonView value={a.payload.outputs} className="mt-2" />
              </details>
              <Digest value={a.payload_digest} />
              <OpensOn mission={mission} />
              <Decision
                label="approve result"
                onApprove={async () => {
                  // Open the result's site now (within your press); it loads with the details
                  // filled in once the approval is recorded, and closes if approval fails.
                  const store = prepareApprovalTab(mission);
                  try {
                    const updated = await api.decide(a, mission.version, "approve");
                    onDone();
                    store.approved();
                    return `Result approved: mission is ${updated.status.toLowerCase().replaceAll("_", " ")}`;
                  } catch (e) {
                    store.failed();
                    throw e;
                  }
                }}
                onDeny={async () => {
                  await api.decide(a, mission.version, "deny");
                  onDone();
                  return "Result denied: nothing will be applied";
                }}
              />
            </div>
          </Glow>
        </motion.div>
      ))}
      <ErrorBox error={approvals.error} />
    </>
  );
}

function ActionCard({ action, onDone }: { action: ActionApproval; onDone: () => void }) {
  return (
    <motion.div layout initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.9, filter: "blur(10px)" }}>
      <Glow color={action.provider_mode === "live" ? "#f43f5e" : "#ffb020"}>
        <div className="glass space-y-4 rounded-2xl p-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="rounded-md bg-violet/20 px-2 py-0.5 font-mono text-xs text-violet-200">{action.tool_id}</span>
            <span
              className="rounded-md px-2 py-0.5 font-mono text-xs font-bold"
              style={action.provider_mode === "live" ? { background: "#f43f5e", color: "white" } : { background: "#ffffff14", color: "#cbd5e1" }}
            >
              {action.provider_mode === "live" ? "LIVE: real effect" : `${action.provider_mode}: simulated`}
            </span>
            <Mono>
              {action.agent_id} · {timeAgo(action.created_at)}
            </Mono>
            <button type="button" onClick={() => go("missions", action.mission_id)} className="ml-auto text-xs text-cyan hover:underline">
              Open mission →
            </button>
          </div>
          <div className="text-lg text-slate-100">{action.summary}</div>
          <div>
            <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.25em] text-slate-500">Exact inputs that will be sent</div>
            <JsonView value={action.inputs} />
          </div>
          <Digest value={action.payload_digest} />
          <Decision
            label={action.provider_mode === "live" ? "execute for real" : "approve"}
            onApprove={async () => {
              // A calendar batch that runs for real opens Google Calendar on its first day.
              const calendar = prepareActionTab(action);
              let done: ActionApproval;
              try {
                done = await api.decideAction(action, "approve");
              } catch (e) {
                calendar.failed();
                throw e;
              }
              onDone();
              const said = calendar.done(done);
              const source = (done.result?.provenance as { source?: string } | undefined)?.source;
              if (done.status === "FAILED") throw new Error(done.error ?? "The tool reported a failure");
              return said ?? `${action.tool_id} executed${source === "fixture" ? " (offline: simulated, nothing real was sent)" : source === "live" ? " for real" : ""}`;
            }}
            onDeny={async () => {
              await api.decideAction(action, "deny");
              onDone();
              return "Action denied: it will not run";
            }}
          />
        </div>
      </Glow>
    </motion.div>
  );
}

export default function Approvals() {
  const deck = useDeck();
  const waiting = useApi(() => api.missions("&status=WAITING_APPROVAL"), [], 8000);
  const actions = useApi(() => api.actions("PENDING"), [], 8000);
  const history = useApi(() => api.actions("EXECUTED"), [], 15000);
  const done = () => {
    void waiting.reload();
    void actions.reload();
    void history.reload();
    deck.refresh();
  };
  const count = (waiting.data?.length ?? 0) + (actions.data?.length ?? 0);
  return (
    <div>
      <ScreenTitle kicker="Human in the loop" title="Approvals">
        <div className="font-mono text-sm text-amber">{count} waiting</div>
      </ScreenTitle>
      <ErrorBox error={waiting.error ?? actions.error} />
      <div className="grid gap-10">
        <section>
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-[0.2em] text-slate-300">External actions</h2>
          <div className="space-y-5">
            <AnimatePresence>
              {actions.data?.map((a) => (
                <ActionCard key={a.id} action={a} onDone={done} />
              ))}
            </AnimatePresence>
            {actions.data?.length === 0 && <Empty>No actions waiting. Emails, calendar events, purchases and devices stop here first.</Empty>}
          </div>
        </section>
        <section>
          <h2 className="mb-4 text-sm font-semibold uppercase tracking-[0.2em] text-slate-300">Mission results</h2>
          <div className="space-y-5">
            <AnimatePresence>
              {waiting.data?.map((m) => (
                <ResultReview key={m.id} mission={m} onDone={done} />
              ))}
            </AnimatePresence>
            {waiting.data?.length === 0 && <Empty>No mission results to review.</Empty>}
          </div>
        </section>
        {history.data && history.data.length > 0 && (
          <Panel title="Recently executed">
            <ul className="divide-y divide-white/5">
              {history.data.slice(0, 10).map((a) => {
                const provenance = (a.result?.provenance ?? null) as { source?: string } | null;
                return (
                  <li key={a.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                    <StatusPill status={a.status} />
                    <span className="min-w-0 flex-1 truncate text-slate-300">{a.summary}</span>
                    <Mono>{provenance?.source === "fixture" ? "offline sample" : provenance?.source ?? a.provider_mode}</Mono>
                  </li>
                );
              })}
            </ul>
          </Panel>
        )}
      </div>
    </div>
  );
}

/** Where approving this result takes you (filled in, never submitted for you). */
function OpensOn({ mission }: { mission: Mission }) {
  if (isStudyPlan(mission))
    return (
      <p className="text-xs text-slate-400">
        Approving stages <span className="font-semibold text-cyan">Add the study sessions to your Google Calendar</span> for one more approval; once that runs,
        Calendar opens on your first study day with the sessions on it.
      </p>
    );
  const site = mission.planning?.contract === "food_v1" ? { label: "your chosen store", copy: undefined } : siteFor(mission);
  if (!site) return null;
  return (
    <p className="text-xs text-slate-400">
      Approving opens <span className="font-semibold text-cyan">{site.label}</span> with the details filled in
      {site.copy ? " (the text is copied to your clipboard to paste)" : ""}. Nothing is booked, bought, sent or posted until you do it there.
    </p>
  );
}
